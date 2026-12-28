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
const waitFor = async predicate => { const deadline = Date.now() + 6500; while (Date.now() < deadline) { if (predicate()) return; await new Promise(r => setTimeout(r, 8)); } throw new Error("Timed out waiting for manager"); };
function harness({ records = [], online = true, failPublish = [], failFetch = [], permissionRequired = false,
  queueStorage = new Map(), partials = new Map(), respond, collectionPublishing = false } = {}) {
  const db = new Map(records.map(r => [r.id, r]));
  const failSet = new Set(failPublish);
  const transfer = new Map();
  const events = [];
  const publications = [];
  const retired = [];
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
  if (collectionPublishing) {
    bridge.beginCollectionPublish = (id, title, mimeType, destination) => {
      publications.push({ id, destination: destination ? JSON.parse(destination) : null });
      return bridge.beginPublicPublish(id, title, mimeType);
    };
    const finish = bridge.finishPublicPublish;
    bridge.finishPublicPublish = id => {
      const result = JSON.parse(finish(id));
      const { destination } = publications.at(-1);
      const folder = destination?.title ?? "Downloads";
      return JSON.stringify({ ...result, uri: `content://media/audio/${publications.length + 1}`,
        publicPath: `Internal Storage/Music/Shubhu/Downloads/${folder}/${id}.ogg` });
    };
    bridge.retireSongFolderCopy = (...args) => { retired.push(args); return true; };
  }
  const exports = {};
  const injected = {
    "./downloadOutcome": outcome,
    "./shellNavigation": require("../.tmp-carousel/shellNavigation.js"),
    "@/lib/audioQuality": { getActiveAudioQuality: () => "medium" },
    "@/lib/videoId": { isValidVideoId: () => false },
    "./testDownloadProvider": { getDownloadTestFileSize: () => 2048, isDownloadTestTrack: () => true, resolveDownloadSource: t => t.id === "unavailable" ? null : ({ url: t.id, mimeType: "audio/mpeg", expectedSize: 2048, sourceId: "test-direct", label: "Synthetic" }) },
    "./audioStorage": { audioStorage: { list: async () => [...db.values()], get: async id => db.get(id), save: async r => db.set(r.id, r), remove: async id => db.delete(id) }, partialDownloadStorage: {
      get: async id => partials.get(id), save: async record => partials.set(record.id, record),
      remove: async id => partials.delete(id), clear: async () => partials.clear(),
    }, isQuotaExceededError: () => false, updateAudioMetadata: async (id, savedAt, update) => { const r = db.get(id); if (r?.savedAt === savedAt) db.set(id, { ...r, ...update }); } },
  };
  vm.runInNewContext(source, { exports, require: name => { if (!(name in injected)) throw Error(name); return injected[name]; }, Blob, Uint8Array, AbortController, DOMException, TextEncoder, console, atob, btoa, Date, Map, Set, Promise, Math,
    window: { ShubhuNative: bridge, addEventListener(name, cb) { networkEvents.set(name, cb); } }, navigator,
    localStorage: { getItem: key => queueStorage.get(key), setItem: (key, value) => queueStorage.set(key, value) },
    setTimeout: (fn, ms) => ms === 1500 ? scheduled.push(fn) : setTimeout(fn, ms), clearTimeout,
    fetch: async (url, options) => { fetchCount++; fetching++; maxFetch = Math.max(maxFetch, fetching); await new Promise(r => setTimeout(r, 25)); fetching--; if (options.signal.aborted) throw new DOMException("Aborted", "AbortError"); if (failFetch.includes(url)) return new Response("error", { status: 500 }); return respond?.(url, options) ?? new Response(payload, { headers: { "Content-Type": "audio/mpeg", "Content-Length": String(payload.length) } }); },
  });
  const manager = exports.downloadManager;
  manager.subscribe(snapshot => events.push(snapshot));
  return { manager, db, failSet, events, scheduled, publications, retired, network(connected) { navigator.onLine = connected; networkEvents.get(connected ? "online" : "offline")?.(); }, fetchCount: () => fetchCount, maxFetch: () => maxFetch };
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
  assert.equal(h.fetchCount(), 7); assert.ok(h.maxFetch() <= 2);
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
  h.network(false); await waitFor(() => h.manager.getSnapshot().jobs.every(j => j.status === "waiting-network"));
  h.network(true); await waitFor(() => ["a", "b", "c"].every(id => h.db.get(id)?.publicStorage.status === "published"));
});

test("pausing a collection releases its workers and preserves a shared active request", async () => {
  const h = harness();
  const a = { kind: "playlist", id: "playlist:a", title: "A" };
  const b = { ...a, id: "playlist:b", title: "B" };
  await h.manager.enqueue([track("shared"), track("first"), track("queued")], a);
  await h.manager.enqueue([track("shared")], b);
  h.manager.setGroupPaused(a.id, true);
  await waitFor(() => h.db.has("shared") && h.manager.getSnapshot().jobs.find(j => j.id === "shared")?.status === "completed");
  assert.equal(h.manager.getSnapshot().jobs.find(j => j.id === "first").status, "paused");
  assert.equal(h.manager.getSnapshot().jobs.find(j => j.id === "queued").status, "paused");
  assert.equal(h.db.has("first"), false);
  h.manager.setGroupPaused(a.id, false);
  await waitFor(() => h.manager.getSnapshot().jobs.every(j => j.status === "completed"));
  assert.equal(h.db.size, 3);
  assert.ok(h.maxFetch() <= 2);
});

test("pausing mid-stream saves real progress and resumes a validated range after restart", async () => {
  const queueStorage = new Map();
  const partials = new Map();
  const h = harness({ queueStorage, partials, respond(_url, { signal }) {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(payload.slice(0, 1200));
        signal.addEventListener("abort", () => controller.error(new DOMException("Paused", "AbortError")), { once: true });
      },
    });
    return new Response(body, { headers: { "Content-Type": "audio/mpeg", "Content-Length": "2048", ETag: '"fixture"' } });
  } });
  await h.manager.enqueue([track("long")]);
  await waitFor(() => h.manager.getSnapshot().jobs[0]?.loaded === 1200);
  assert.equal(h.manager.setPaused("long", true), true);
  await waitFor(() => partials.has("long"));
  const restored = harness({ queueStorage, partials, respond(_url, { headers }) {
    assert.deepEqual({ ...headers }, { Range: "bytes=1200-", "If-Range": '"fixture"' });
    return new Response(payload.slice(1200), { status: 206, headers: {
      "Content-Type": "audio/mpeg", "Content-Range": "bytes 1200-2047/2048", ETag: '"fixture"',
    } });
  } });
  await restored.manager.hydrate();
  assert.equal(restored.manager.getSnapshot().jobs[0].status, "paused");
  assert.equal(restored.manager.getSnapshot().jobs[0].loaded, 1200);
  assert.equal(restored.fetchCount(), 0);
  restored.manager.setPaused("long", false);
  await waitFor(() => restored.manager.getSnapshot().jobs[0]?.status === "completed");
  assert.deepEqual(new Uint8Array(await restored.db.get("long").blob.arrayBuffer()), payload);
  assert.equal(partials.has("long"), false);
});

test("an expired range request safely restarts with a full fresh response", async () => {
  const partial = { id: "old", url: "old", etag: '"old"', mimeType: "audio/mpeg", total: 2048, blob: new Blob([payload.slice(0, 1200)]) };
  const h = harness({ partials: new Map([["old", partial]]), respond(_url, { headers }) {
    if (headers) return new Response(null, { status: 403 });
    return new Response(payload, { headers: { "Content-Type": "audio/mpeg", "Content-Length": "2048", ETag: '"fresh"' } });
  } });
  await h.manager.enqueue([track("old")]);
  await waitFor(() => h.manager.getSnapshot().jobs[0]?.status === "completed");
  assert.equal(h.fetchCount(), 2);
  assert.equal(h.db.get("old").blob.size, payload.length);
});

test("a corrupt private record stays available for management but cannot count as offline audio", async () => {
  const corrupt = { ...record("corrupt", "published"), blob: new Blob([new Uint8Array(2048)]) };
  const h = harness({ records: [corrupt] });
  await h.manager.hydrate();
  assert.equal(h.manager.getSnapshot().records[0].playable, false);
  assert.equal(h.manager.hasCompleted("corrupt"), false);
  await h.manager.enqueue([track("corrupt")]);
  await waitFor(() => h.manager.getSnapshot().jobs[0]?.status === "completed");
  assert.equal(h.manager.hasCompleted("corrupt"), true);
});

test("a failed transfer is still available to retry after restart", async () => {
  const queueStorage = new Map();
  const first = harness({ queueStorage, failFetch: ["retry"] });
  await first.manager.enqueue([track("retry")]);
  await waitFor(() => first.manager.getSnapshot().jobs[0]?.status === "failed");
  const restarted = harness({ queueStorage });
  await restarted.manager.hydrate();
  assert.equal(restarted.manager.getSnapshot().jobs[0].status, "failed");
  assert.equal(restarted.manager.retry("retry"), true);
  await waitFor(() => restarted.manager.getSnapshot().jobs[0]?.status === "completed");
});

test("Android destination follows initiation context and standalone has no collection", async () => {
  const groups = [
    [{ id: "playlist:gym", kind: "playlist", title: "Gym Playlist" }, "playlist"],
    [{ id: "album:album", kind: "album", title: "Album Name" }, "album"],
    [{ id: "mix:daily", kind: "playlist", title: "Daily Mix 1" }, "mix"],
    [{ id: "playlist:liked", kind: "playlist", title: "Liked Songs" }, "liked"],
    [undefined, undefined],
  ];
  const h = harness({ collectionPublishing: true });
  for (const [index, [group, kind]] of groups.entries()) {
    const id = `song-${index}`;
    await h.manager.enqueue([track(id)], group);
    await waitFor(() => h.db.get(id)?.publicCopies);
    assert.deepEqual(h.publications.at(-1).destination, group ? { ...group, kind } : null);
    assert.equal(h.db.get(id).publicStorage.path, `Internal Storage/Music/Shubhu/Downloads/${group?.title ?? "Downloads"}/${id}.ogg`);
  }
});

test("a shared transfer publishes once per real destination and reuses stored bytes on a later request", async () => {
  const h = harness({ collectionPublishing: true });
  const gym = { id: "playlist:gym", kind: "playlist", title: "Gym" };
  const album = { id: "album:one", kind: "album", title: "Album" };
  const mix = { id: "mix:one", kind: "playlist", title: "Mix" };
  await h.manager.enqueue([track("shared")], gym);
  await h.manager.enqueue([track("shared")], album);
  await waitFor(() => h.db.get("shared")?.publicCopies?.[album.id]);
  await h.manager.enqueue([track("shared")], mix);
  await waitFor(() => h.db.get("shared")?.publicCopies?.[mix.id]);
  const duplicate = await h.manager.enqueue([track("shared")], gym);
  assert.deepEqual(Array.from(duplicate.duplicates), ["shared"]);
  assert.equal(h.fetchCount(), 1);
  assert.deepEqual(h.publications.map(row => row.destination.id), [gym.id, album.id, mix.id]);
  assert.equal(h.db.get("shared").publicStorage.path, "Internal Storage/Music/Shubhu/Downloads/Gym/shared.ogg");
});

test("paused jobs keep their destination through restart with a partial collection", async () => {
  const queueStorage = new Map();
  const group = { id: "playlist:gym", kind: "playlist", title: "Gym", total: 100 };
  const first = harness({ queueStorage, online: false, collectionPublishing: true });
  await first.manager.enqueue([track("partial")], group);
  assert.equal(first.manager.setPaused("partial", true), true);
  const restarted = harness({ queueStorage, collectionPublishing: true });
  await restarted.manager.hydrate();
  assert.equal(restarted.manager.getSnapshot().jobs[0].status, "paused");
  assert.equal(restarted.manager.setPaused("partial", false), true);
  await waitFor(() => restarted.db.get("partial")?.publicCopies);
  assert.equal(restarted.db.get("partial").groupTotal, 100);
  assert.deepEqual(restarted.publications[0].destination, { id: group.id, title: group.title, kind: group.kind });
});

test("legacy publication recovers from its stored Blob and then retires the previous receipt", async () => {
  const previous = { ...record("old", "published"), groupId: "playlist:gym", groupKind: "playlist",
    groupTitle: "Gym", publicStorage: { status: "published", uri: "content://media/audio/1" } };
  const h = harness({ records: [previous], online: false, collectionPublishing: true });
  await h.manager.hydrate();
  h.scheduled.forEach(fn => fn());
  await waitFor(() => h.db.get("old")?.publicCopies);
  assert.equal(h.fetchCount(), 0);
  assert.equal(h.db.get("old").publicStorage.uri, "content://media/audio/2");
  assert.deepEqual(h.retired, [["content://media/audio/1", "content://media/audio/2", "old"]]);
});

test("cancelling the primary owner during a shared transfer publishes only the surviving collection", async () => {
  const h = harness({ collectionPublishing: true });
  const first = { id: "playlist:first", kind: "playlist", title: "First" };
  const second = { id: "playlist:second", kind: "playlist", title: "Second" };
  await h.manager.enqueue([track("shared")], first);
  await h.manager.enqueue([track("shared")], second);
  h.manager.cancelGroup(first.id);
  await waitFor(() => h.manager.getSnapshot().jobs.find(job => job.id === "shared")?.status === "completed");
  assert.equal(h.fetchCount(), 1);
  assert.deepEqual(h.publications.map(item => item.destination.id), [second.id]);
  assert.equal(h.db.get("shared").publicCopies[first.id], undefined);
  assert.equal(h.db.get("shared").publicCopies[second.id].status, "published");
});

test("a paused shared owner resumes by publishing durable bytes without a repeat network transfer", async () => {
  const queueStorage = new Map();
  const h = harness({ queueStorage, collectionPublishing: true });
  const first = { id: "playlist:first", kind: "playlist", title: "First" };
  const second = { id: "playlist:second", kind: "playlist", title: "Second" };
  await h.manager.enqueue([track("shared")], first);
  await h.manager.enqueue([track("shared")], second);
  h.manager.pauseGroup(first.id);
  await waitFor(() => h.manager.getSnapshot().jobs[0]?.status === "completed");
  assert.deepEqual(h.publications.map(item => item.destination.id), [second.id]);
  const restored = harness({ queueStorage, collectionPublishing: true, records: [h.db.get("shared")], online: false });
  await restored.manager.hydrate();
  restored.manager.resumeGroup(first.id);
  await waitFor(() => restored.db.get("shared")?.publicCopies?.[first.id]?.status === "published");
  assert.equal(restored.fetchCount(), 0);
  assert.deepEqual(restored.publications.map(item => item.destination.id), [first.id]);
});

test("locally approved v2 queue migrates once with its destination and manual pause intact", async () => {
  const group = { id: "album:legacy", kind: "album", title: "Legacy" };
  const job = { ...track("legacy"), status: "paused", groupId: group.id, groupKind: group.kind, groupTitle: group.title, loaded: 0, total: 2048 };
  const queueStorage = new Map([["shubhu_download_queue_v2", JSON.stringify({ jobs: [job], entries: [{ track: track("legacy"), group, batchId: "old" }], groups: [["legacy", [group.id]]], groupInfo: [[group.id, group]], manuallyPaused: ["legacy"] })]]);
  const first = harness({ queueStorage, collectionPublishing: true });
  await first.manager.hydrate();
  assert.equal(first.manager.getSnapshot().jobs[0]?.status, "paused");
  first.manager.cancel("legacy");
  const restarted = harness({ queueStorage, collectionPublishing: true });
  await restarted.manager.hydrate();
  assert.equal(restarted.manager.getSnapshot().jobs.length, 0);
  assert.equal(restarted.fetchCount(), 0);
});
