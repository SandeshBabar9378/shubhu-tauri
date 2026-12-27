// Isolate the actual manager with synthetic bytes and native/IDB test doubles.
// No music providers, network or device data are used by these tests.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const outcome = require("../.tmp-carousel/downloadOutcome.js");
const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, "../src/lib/downloadManager.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const track = id => ({ id, title: id, artist: "Test", album: "Test", coverUrl: "", duration: 3 });
const payload = new Uint8Array(2048); payload.set([0x49, 0x44, 0x33]);
const record = (id, status) => ({ ...track(id), mimeType: "audio/webm", blob: new Blob([payload]), size: payload.length, savedAt: 1, publicStorage: { status } });
const waitFor = async predicate => { for (let i = 0; i < 250; i++) { if (predicate()) return; await new Promise(r => setTimeout(r, 8)); } throw new Error("Timed out waiting for manager"); };
function harness({ records = [], online = true, failPublish = [], failFetch = [], permissionRequired = false } = {}) {
  const db = new Map(records.map(r => [r.id, r]));
  const failSet = new Set(failPublish);
  const transfer = new Map();
  const events = [];
  const scheduled = [];
  const networkEvents = new Map();
  const navigator = { onLine: online };
  let fetching = 0, maxFetch = 0, fetchCount = 0;
  const bridge = {
    startDownload() { throw new Error("Synthetic direct sources should not use native resolver"); }, getDownloadState() {}, readDownloadChunk() {}, finishDownload() {}, cancelDownload() {},
    getDownloadPermissionStatus() { return JSON.stringify({ required: permissionRequired, granted: !permissionRequired }); },
    beginPublicPublish(id) { transfer.set(id, 0); return JSON.stringify({ ok: true }); },
    appendPublicPublishChunk(id, data) { transfer.set(id, transfer.get(id) + Buffer.from(data, "base64").length); return JSON.stringify({ ok: true, bytes: transfer.get(id) }); },
    finishPublicPublish(id) { const bytes = transfer.get(id); transfer.delete(id); return JSON.stringify({ ok: !failSet.has(id), verified: !failSet.has(id), sourceBytes: bytes, bytes: bytes + 32, uri: "content://media/audio/1", publicPath: `Music/Shubhu/Downloads/${id}/${id}.ogg` }); },
    cancelPublicPublish(id) { transfer.delete(id); return '{"ok":true}'; },
  };
  const exports = {};
  const injected = {
    "./downloadOutcome": outcome,
    "@/lib/audioQuality": { getActiveAudioQuality: () => "medium" },
    "@/lib/videoId": { isValidVideoId: () => false },
    "./testDownloadProvider": { getDownloadTestFileSize: () => 2048, isDownloadTestTrack: () => true, resolveDownloadSource: t => t.id === "unavailable" ? null : ({ url: t.id, mimeType: "audio/mpeg", expectedSize: 2048, sourceId: "test-direct", label: "Synthetic" }) },
    "./audioStorage": { audioStorage: { list: async () => [...db.values()], get: async id => db.get(id), save: async r => db.set(r.id, r), remove: async id => db.delete(id) }, isQuotaExceededError: () => false, updateAudioMetadata: async (id, savedAt, update) => { const r = db.get(id); if (r?.savedAt === savedAt) db.set(id, { ...r, ...update }); } },
  };
  vm.runInNewContext(source, { exports, require: name => { if (!(name in injected)) throw Error(name); return injected[name]; }, Blob, Uint8Array, AbortController, DOMException, TextEncoder, console, atob, btoa, Date, Map, Set, Promise, Math,
    window: { ShubhuNative: bridge, addEventListener(name, cb) { networkEvents.set(name, cb); } }, navigator,
    setTimeout: (fn, ms) => ms === 1500 ? scheduled.push(fn) : setTimeout(fn, ms), clearTimeout,
    fetch: async (url, options) => { fetchCount++; fetching++; maxFetch = Math.max(maxFetch, fetching); await new Promise(r => setTimeout(r, 25)); fetching--; if (options.signal.aborted) throw new DOMException("Aborted", "AbortError"); if (failFetch.includes(url)) return new Response("error", { status: 500 }); return new Response(payload, { headers: { "Content-Type": "audio/mpeg", "Content-Length": String(payload.length) } }); },
  });
  const manager = exports.downloadManager;
  manager.subscribe(snapshot => events.push(snapshot));
  return { manager, db, failSet, events, scheduled, network(connected) { navigator.onLine = connected; networkEvents.get(connected ? "online" : "offline")?.(); }, fetchCount: () => fetchCount, maxFetch: () => maxFetch };
}

test("bulk queue deduplicates a shared job, skips stored tracks, bounds workers, and continues after failure", async () => {
  const h = harness({ records: [record("saved", "published")], failFetch: ["bad"] });
  const group = { kind: "playlist", id: "playlist:one", title: "One" };
  const first = await h.manager.enqueue([track("saved"), track("one"), track("bad"), track("two"), track("three")], group);
  assert.deepEqual(Array.from(first.added), ["one", "bad", "two", "three"]);
  assert.deepEqual(Array.from(first.duplicates), ["saved"]);
  const shared = await h.manager.enqueue([track("one")], { ...group, id: "playlist:two" });
  assert.deepEqual(Array.from(shared.duplicates), ["one"]);
  await waitFor(() => h.manager.getSnapshot().batches.every(b => b.done));
  assert.equal(h.fetchCount(), 4); assert.ok(h.maxFetch() <= 2);
  assert.equal(h.manager.getSnapshot().jobs.find(j => j.id === "bad").status, "failed");
  assert.equal(h.db.get("three").publicStorage.status, "published");
});
test("unavailable entries do not finish a batch early or steal pending counts", async () => {
  const h = harness();
  for (const batchTracks of [[track("unavailable"), track("one")], [track("two"), track("unavailable")]]) {
    const r = await h.manager.enqueue(batchTracks);
    const getBatch = () => h.manager.getSnapshot().batches.find(b => b.id === r.batchId);
    assert.equal(getBatch().queued, 1);
    assert.equal(getBatch().done, false);
    await waitFor(() => getBatch().done);
    assert.equal(getBatch().unavailable, 1);
    assert.equal(getBatch().completed, 1);
    assert.equal(getBatch().successful, false);
  }
});
test("startup recovery and retry publish existing offline bytes without fetching, including a failure", async () => {
  const h = harness({ records: [record("old", "failed"), record("retry", "app-only"), record("already", "published")], online: false, failPublish: ["retry"] });
  await h.manager.hydrate(); h.scheduled.forEach(fn => fn());
  await waitFor(() => h.manager.getSnapshot().jobs.length === 2 && h.manager.getSnapshot().jobs.every(j => ["completed", "failed"].includes(j.status)));
  assert.equal(h.fetchCount(), 0); assert.equal(h.db.get("old").publicStorage.status, "published");
  assert.equal(h.db.get("retry").publicStorage.status, "failed"); assert.ok(h.db.get("retry").blob.size === payload.length);
  h.failSet.delete("retry"); assert.equal(h.manager.retry("retry"), true);
  await waitFor(() => h.db.get("retry").publicStorage.status === "published");
  assert.equal(h.fetchCount(), 0); assert.equal(h.manager.retry("old"), false);
  assert.ok(h.events.some(e => e.jobs.some(j => j.status === "publishing")));
});
test("cancelling queued work keeps completed audio and skips the cancelled transfer", async () => {
  const h = harness({ records: [record("saved", "published")] });
  await h.manager.enqueue([track("a"), track("b"), track("cancel"), track("saved")]);
  assert.equal(h.manager.cancel("cancel"), true);
  await waitFor(() => h.manager.getSnapshot().batches.every(b => b.done));
  assert.equal(h.fetchCount(), 2); assert.ok(h.db.has("saved")); assert.ok(!h.db.has("cancel"));
});

test("fresh audio remains offline after public failure and retry does not fetch again", async () => {
  const h = harness({ failPublish: ["new"] });
  await h.manager.enqueue([track("new")]);
  await waitFor(() => h.manager.getSnapshot().jobs[0]?.status === "failed");
  assert.equal(h.db.get("new").publicStorage.status, "failed"); assert.equal(h.fetchCount(), 1);
  h.failSet.delete("new"); h.manager.retry("new");
  await waitFor(() => h.db.get("new").publicStorage.status === "published");
  assert.equal(h.fetchCount(), 1);
});
test("startup recovery cannot prompt for legacy storage permission or start without it", async () => {
  const h = harness({ records: [record("old", "failed")], permissionRequired: true });
  await h.manager.hydrate(); h.scheduled.forEach(fn => fn());
  assert.equal(h.manager.getSnapshot().jobs.length, 0); assert.equal(h.db.get("old").publicStorage.status, "failed");
});
test("network interruption stops active bytes; queued work resumes after reconnect", async () => {
  const h = harness(); await h.manager.enqueue([track("a"), track("b"), track("c")]);
  h.network(false); await waitFor(() => h.manager.getSnapshot().jobs.filter(j => j.status === "failed").length === 2);
  assert.equal(h.manager.getSnapshot().jobs.find(j => j.id === "c").status, "queued");
  h.network(true); await waitFor(() => h.db.get("c")?.publicStorage.status === "published");
  assert.equal(h.manager.retry("a"), true); await waitFor(() => h.db.get("a")?.publicStorage.status === "published");
});
