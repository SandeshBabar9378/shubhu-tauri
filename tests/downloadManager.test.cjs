// Isolate the actual manager with synthetic bytes and native/IDB test doubles.
// No music providers, network or device data are used by these tests.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const outcome = require("../.tmp-carousel/downloadOutcome.js");
const shellNavigation = require("../.tmp-carousel/shellNavigation.js");
const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, "../src/lib/downloadManager.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const notificationSource = ts.transpileModule(fs.readFileSync(path.join(__dirname, "../src/lib/downloadNotification.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const notificationExports = {};
vm.runInNewContext(notificationSource, { exports: notificationExports, Set, Math, Number });
const track = id => ({ id, title: id, artist: "Test", album: "Test", coverUrl: "", duration: 3 });
const payload = new Uint8Array(2048); payload.set([0x49, 0x44, 0x33]);
const record = (id, status) => ({ ...track(id), mimeType: "audio/webm", blob: new Blob([payload]), size: payload.length, savedAt: 1, publicStorage: { status } });
const waitFor = async predicate => { const deadline = Date.now() + 20000; while (Date.now() < deadline) { if (predicate()) return; await new Promise(r => setTimeout(r, 8)); } throw new Error("Timed out waiting for manager"); };
function harness({ records = [], online = true, failPublish = [], failFetch = [], permissionRequired = false,
  queueStorage = new Map(), partials = new Map(), respond, collectionPublishing = false,
  storage: legacyStorage = null, transport = null, groupCopies = false, nativeActions = null, warmShell = false } = {}) {
  const db = new Map(records.map(r => [r.id, r]));
  const failSet = new Set(failPublish);
  const transfer = new Map();
  const folders = new Map(), deleted = [];
  const storage = legacyStorage ?? queueStorage;
  const events = [];
  const publications = [];
  const retired = [];
  const notificationPayloads = [];
  const notifications = notificationPayloads;
  const scheduled = [];
  const intervals = [], navigations = [], opens = [];
  const target = new EventTarget();
  if (warmShell) target.addEventListener(shellNavigation.OPEN_DOWNLOADS_EVENT, event => { event.preventDefault(); opens.push("downloads"); });
  const networkEvents = new Map();
  const navigator = { onLine: online };
  let fetching = 0, maxFetch = 0, fetchCount = 0;
  const bridge = {
    setDownloadQueueState(json) { try { notificationPayloads.push(JSON.parse(json)); } catch {} },
    ...(nativeActions ? { consumeDownloadAction: () => nativeActions.shift() ?? "" } : {}),
    ...(transport ? { getDownloadNetwork: () => transport.value } : {}),
    ...(groupCopies ? { setDownloadCollection(id, folder) { folders.set(id, folder); }, deleteManagedDownload(uri, path) { deleted.push({ uri, path }); return JSON.stringify({ ok: true }); } } : {}),
    startDownload() { throw new Error("Synthetic direct sources should not use native resolver"); }, getDownloadState() {}, readDownloadChunk() {}, finishDownload() {}, cancelDownload() {},
    getDownloadPermissionStatus() { return JSON.stringify({ required: permissionRequired, granted: !permissionRequired }); },
    beginPublicPublish(id) { transfer.set(id, 0); return JSON.stringify({ ok: true }); },
    appendPublicPublishChunk(id, data) { transfer.set(id, transfer.get(id) + Buffer.from(data, "base64").length); return JSON.stringify({ ok: true, bytes: transfer.get(id) }); },
    finishPublicPublish(id) { const bytes = transfer.get(id); transfer.delete(id); return JSON.stringify({ ok: !failSet.has(id), verified: !failSet.has(id), sourceBytes: bytes, bytes: bytes + 32, uri: groupCopies ? "content://media/audio/"+id+"/"+(folders.get(id)||"single") : "content://media/audio/1", publicPath: `Music/Shubhu/Downloads/${folders.get(id)||id}/${id}.ogg` }); },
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
    "./shellNavigation": shellNavigation,
    "./downloadNotification": notificationExports,
    "@/lib/audioQuality": { getActiveAudioQuality: () => "medium" },
    "@/lib/videoId": { isValidVideoId: () => false },
    "./testDownloadProvider": { getDownloadTestFileSize: () => 2048, isDownloadTestTrack: () => true, resolveDownloadSource: t => t.id === "unavailable" ? null : ({ url: t.id, mimeType: "audio/mpeg", expectedSize: 2048, sourceId: "test-direct", label: "Synthetic" }) },
    "@/lib/lyrics/offlineLyricsPrefs": { isDownloadLyricsWithSongsEnabled: () => false },
    "@/lib/lyrics/offlineLyricsClient": {
      saveLyricsForDownloadedTrack: async () => null,
      deleteLyricsSidecarForCopy: async () => ({ ok: true }),
      removeOfflineLyricsLocal: async () => {},
      downloadMissingLyricsForRecords: async () => ({ total: 0, processed: 0, saved: 0, sidecarsVerified: 0, sidecarsFailed: 0, failed: 0, skipped: 0, alreadyHave: 0, messages: [] }),
    },
    "./audioStorage": { audioStorage: { list: async () => [...db.values()], get: async id => db.get(id), save: async r => db.set(r.id, r), remove: async id => db.delete(id) }, partialDownloadStorage: {
      get: async id => partials.get(id), save: async record => partials.set(record.id, record),
      remove: async id => partials.delete(id), clear: async () => partials.clear(),
    }, isQuotaExceededError: () => false, updateAudioMetadata: async (id, savedAt, update) => { const r = db.get(id); if (r?.savedAt === savedAt) db.set(id, { ...r, ...update }); } },
  };
  const localStore = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  vm.runInNewContext(source, { exports, require: name => { if (!(name in injected)) throw Error(name); return injected[name]; }, Blob, Uint8Array, AbortController, DOMException, TextEncoder, console, atob, btoa, Date, Map, Set, Promise, Math,
    window: { localStorage: localStore, ShubhuNative: bridge, addEventListener(name, cb) { networkEvents.set(name, cb); }, dispatchEvent: event => target.dispatchEvent(event), location: { assign: href => navigations.push(href) } }, navigator,
    localStorage: localStore,
    setTimeout: (fn, ms) => ms === 1500 ? scheduled.push(fn) : setTimeout(fn, ms), clearTimeout, setInterval: fn => intervals.push(fn),
    fetch: async (url, options) => { fetchCount++; fetching++; maxFetch = Math.max(maxFetch, fetching); await new Promise(r => setTimeout(r, 25)); fetching--; if (options.signal.aborted) throw new DOMException("Aborted", "AbortError"); if (failFetch.includes(url)) return new Response("error", { status: 500 }); return respond?.(url, options) ?? new Response(payload, { headers: { "Content-Type": "audio/mpeg", "Content-Length": String(payload.length) } }); },
  });
  const manager = exports.downloadManager;
  manager.subscribe(snapshot => events.push(snapshot));
  return { manager, db, failSet, events, notificationPayloads, notifications, scheduled, intervals, navigations, opens, storage, deleted, publications, retired, networkAllowed: exports.networkAllowed, network(connected) { navigator.onLine = connected; networkEvents.get(connected ? "online" : "offline")?.(); }, fetchCount: () => fetchCount, maxFetch: () => maxFetch };
}

test("cold-start native open is consumed immediately after download hydration", async () => {
  const actions = ["open"];
  const h = harness({ nativeActions: actions });
  await h.manager.hydrate();
  assert.deepEqual(h.navigations, [shellNavigation.DOWNLOADS_DEEP_LINK]);
  assert.equal(actions.length, 0);
  h.intervals.forEach(poll => poll());
  assert.equal(h.navigations.length, 1);
});

test("warm native notification opens the shell without reloading ongoing downloads", async () => {
  const actions = [];
  const h = harness({ nativeActions: actions, warmShell: true });
  await h.manager.hydrate();
  actions.push("open");
  h.intervals.forEach(poll => poll());
  assert.deepEqual(h.opens, ["downloads"]);
  assert.deepEqual(h.navigations, []);
  h.intervals.forEach(poll => poll());
  assert.equal(h.opens.length, 1);
});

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
  h.network(true); await waitFor(() => ["a","b","c"].every(id=>h.db.get(id)?.publicStorage.status === "published"));
});

test("paused collection releases workers and manual resume completes it", async () => {
  const h=harness(), group={kind:"playlist",id:"playlist:A",title:"A"};
  await h.manager.enqueue([track("a"),track("b"),track("c")],group);
  h.manager.pauseGroup(group.id);
  await h.manager.enqueue([track("d"),track("e")],{...group,id:"playlist:B"});
  await waitFor(()=>h.db.has("d")&&h.db.has("e"));
  assert.ok(h.manager.getSnapshot().jobs.filter(j=>["a","b","c"].includes(j.id)).every(j=>j.status==="paused"));
  h.manager.resumeGroup(group.id); await waitFor(()=>["a","b","c"].every(id=>h.db.has(id)));
  assert.ok(h.maxFetch()<=2);
});
test("shared active request survives cancellation of one collection", async () => {
  const h=harness(), a={kind:"playlist",id:"playlist:A",title:"A"};
  await h.manager.enqueue([track("shared"),track("a")],a);
  await h.manager.enqueue([track("shared")],{...a,id:"playlist:B",title:"B"});
  h.manager.cancelGroup(a.id);
  await waitFor(()=>h.db.has("shared"));
  assert.equal(h.manager.getSnapshot().jobs.find(j=>j.id==="a").status,"cancelled");
  assert.equal(h.manager.getSnapshot().jobs.find(j=>j.id==="shared").groupIds[0],"playlist:B");
});
test("paused queue persists across manager restart", async () => {
  const storage=new Map(), h=harness({online:false,storage});
  await h.manager.enqueue([track("a"),track("b")]);
  h.manager.pause("a");
  const restarted=harness({online:false,storage}); await restarted.manager.hydrate();
  assert.equal(restarted.manager.getSnapshot().jobs.find(j=>j.id==="a").status,"paused");
  restarted.network(true); await waitFor(()=>restarted.db.has("b"));
  assert.ok(!restarted.db.has("a")); restarted.manager.resumeAll(); await waitFor(()=>restarted.db.has("a"));
});
test("native transport enforces Wi-Fi preference, then allows resumption", async () => {
  const storage=new Map([["shubhu_download_network","wifi"]]), transport={value:"cellular"};
  const h=harness({storage,transport}); await h.manager.enqueue([track("a")]);
  assert.equal(h.manager.getSnapshot().jobs[0].status,"waiting-network");
  assert.equal(h.fetchCount(),0); transport.value="wifi";h.manager.networkChanged();
  await waitFor(()=>h.db.has("a"));
  assert.equal(h.networkAllowed("cellular","wifi"),false);assert.equal(h.networkAllowed("both","offline"),false);
});

test("collection copy reuses verified local bytes and deletes only the selected public copy",async()=>{
  const h=harness({groupCopies:true}),a={kind:"playlist",id:"playlist:A",title:"A"},b={...a,id:"playlist:B",title:"B"};
  await h.manager.enqueue([track("shared")],a);
  await waitFor(()=>h.manager.getSnapshot().jobs[0]?.status==="completed");
  await h.manager.enqueue([track("shared")],b);
  await waitFor(()=>h.db.get("shared")?.publicCopies?.[b.id]?.status==="published");
  assert.equal(h.fetchCount(),1);
  await h.manager.removeGroupCopy("shared",a.id);
  assert.ok(h.db.has("shared"));assert.equal(h.deleted.length,1);
  assert.equal(h.db.get("shared").publicCopies[b.id].status,"published");
  assert.equal(h.db.get("shared").publicCopies[a.id],undefined);
});

test("legacy grouped copies migrate without network and retain the original file reference", async () => {
  const old = {...record("legacy","published"),groupKind:"playlist",groupId:"playlist:old",groupTitle:"Old Collection",publicStorage:{status:"published",uri:"content://media/audio/legacy-old",path:"Music/Shubhu/Downloads/legacy/legacy.ogg",bytes:2048}};
  const h=harness({records:[old],online:false,groupCopies:true}); await h.manager.hydrate();h.scheduled.forEach(fn=>fn());
  await waitFor(()=>h.db.get("legacy")?.publicCopies?.["playlist:old"]?.status==="published");
  assert.equal(h.fetchCount(),0);assert.equal(h.deleted.length,0);assert.equal(h.db.get("legacy").publicCopies["@legacy"].uri,old.publicStorage.uri);
  assert.equal(h.db.get("legacy").blob.size,old.blob.size);
  const restarted=harness({records:[h.db.get("legacy")],online:false,groupCopies:true});await restarted.manager.hydrate();restarted.scheduled.forEach(fn=>fn());
  assert.equal(restarted.manager.getSnapshot().jobs.length,0);
});
test("failed migration preserves the legacy published path and retries the group",async()=>{
  const old={...record("legacy-fail","published"),groupKind:"album",groupId:"album:old",groupTitle:"Old Album",publicStorage:{status:"published",uri:"content://media/audio/original",path:"Music/Shubhu/Downloads/old/song.ogg",bytes:2048}};
  const h=harness({records:[old],online:false,groupCopies:true,failPublish:["legacy-fail"]});await h.manager.hydrate();h.scheduled.forEach(fn=>fn());
  await waitFor(()=>h.manager.getSnapshot().jobs[0]?.status==="failed");
  assert.equal(h.db.get("legacy-fail").publicStorage.uri,old.publicStorage.uri);assert.equal(h.deleted.length,0);
  h.failSet.delete("legacy-fail");assert.equal(h.manager.retry("legacy-fail"),true);
  await waitFor(()=>h.db.get("legacy-fail")?.publicCopies?.["album:old"]?.status==="published");
  assert.equal(h.fetchCount(),0);assert.equal(h.deleted.length,0);
});

test("cancelAll cancels unfinished work, preserves completed audio, persists cancellation, and never auto-restarts", async () => {
  const storage = new Map();
  const h = harness({ storage, records: [record("saved", "published")] });
  await h.manager.hydrate();
  await h.manager.enqueue([track("first"), track("second"), track("a"), track("b"), track("c")]);
  h.manager.pause("c");
  await waitFor(() => h.manager.getSnapshot().jobs.find(j => j.id === "first")?.status === "completed");
  assert.equal(h.manager.getSnapshot().jobs.find(j => j.id === "c").status, "paused");
  const cancelled = h.manager.cancelAll();
  assert.ok(cancelled.length >= 2);
  const jobs = h.manager.getSnapshot().jobs;
  assert.equal(jobs.find(j => j.id === "first").status, "completed");
  assert.equal(jobs.find(j => j.id === "c").status, "cancelled");
  assert.ok(jobs.filter(j => ["a", "b"].includes(j.id)).every(j => j.status === "cancelled"));
  assert.ok(h.db.has("first") && h.db.has("saved"));
  await waitFor(() => h.notificationPayloads.some(p => p.terminal === "cancelled"));
  const terminal = [...h.notificationPayloads].reverse().find(p => p.terminal === "cancelled");
  assert.ok(terminal, "cancelled notification payload was sent");
  assert.ok(terminal.completed >= 1 && terminal.cancelled >= 2);
  await new Promise(r => setTimeout(r, 60));
  assert.ok(h.manager.getSnapshot().jobs.filter(j => ["a", "b", "c"].includes(j.id)).every(j => j.status === "cancelled"));

  // Restart from the persistent queue: cancelled records stay cancelled and
  // are not fetched automatically. Retry then continues only eligible work.
  const restarted = harness({ storage, records: [...h.db.values()] });
  await restarted.manager.hydrate();
  await new Promise(r => setTimeout(r, 60));
  assert.equal(restarted.fetchCount(), 0);
  assert.equal(restarted.manager.getSnapshot().jobs.find(j => j.id === "a").status, "cancelled");
  assert.equal(restarted.manager.getSnapshot().jobs.find(j => j.id === "first").status, "completed");
  const retried = restarted.manager.retryCancelledForNotification();
  assert.ok(retried.includes("a") && retried.includes("b") && retried.includes("c"));
  assert.ok(!retried.includes("first"));
  await waitFor(() => ["a", "b", "c"].every(id => restarted.db.has(id)));
  assert.equal(restarted.manager.getSnapshot().jobs.find(j => j.id === "first").status, "completed");
  assert.ok(restarted.db.has("saved"));
});

test("individual retry and Retry All retry only cancelled jobs and preserve shared-track ownership", async () => {
  const h = harness();
  const a = { kind: "playlist", id: "playlist:A", title: "A" };
  const b = { kind: "playlist", id: "playlist:B", title: "B" };
  await h.manager.enqueue([track("shared"), track("keep"), track("other")], a);
  await h.manager.enqueue([track("shared")], b);
  h.manager.cancelAll();
  assert.ok(h.manager.getSnapshot().jobs.every(j => j.status === "cancelled"));
  assert.deepEqual([...h.manager.getSnapshot().jobs.find(j => j.id === "shared").groupIds].sort(), ["playlist:A", "playlist:B"]);
  const seenGroups = [];
  h.manager.onCompleted(record => seenGroups.push(record.groupId));

  assert.equal(h.manager.retry("keep"), true);
  await waitFor(() => h.db.has("keep"));
  assert.equal(h.manager.getSnapshot().jobs.find(j => j.id === "other").status, "cancelled");
  // Retry All (UI) targets only cancelled/unfinished rows; a completed job is ineligible.
  const retryAllIds = Array.from(h.manager.getSnapshot().jobs.filter(j => j.status === "cancelled").map(j => j.id));
  assert.deepEqual(retryAllIds.sort(), ["other", "shared"]);
  assert.equal(h.manager.retry("keep"), false);
  const retried = retryAllIds.filter(id => h.manager.retry(id));
  assert.deepEqual(retried.sort(), ["other", "shared"]);
  await waitFor(() => h.db.has("shared") && h.db.has("other"));
  assert.equal(h.manager.getSnapshot().jobs.find(j => j.id === "keep").status, "completed");
  assert.ok(h.manager.getSnapshot().jobs.find(j => j.id === "shared").groupIds.includes("playlist:A"));
  assert.ok(h.manager.getSnapshot().jobs.find(j => j.id === "shared").groupIds.includes("playlist:B"));
  await waitFor(() => seenGroups.includes("playlist:A") && seenGroups.includes("playlist:B"));
  assert.ok(seenGroups.includes("playlist:A") && seenGroups.includes("playlist:B"));
});

test("removing a cancelled record keeps completed audio, other queues and collection ownership", async () => {
  const h = harness({ records: [record("saved", "published")] });
  await h.manager.hydrate();
  await h.manager.enqueue([track("shared"), track("other")], { kind: "playlist", id: "playlist:A", title: "A" });
  await h.manager.enqueue([track("shared")], { kind: "playlist", id: "playlist:B", title: "B" });
  h.manager.cancelAll();
  const fetchBefore = h.fetchCount();
  assert.equal(h.manager.removeCancelledRecord("shared"), true);
  assert.equal(h.manager.removeCancelledRecord("shared"), false);
  assert.equal(h.manager.getSnapshot().jobs.some(j => j.id === "shared"), false);
  assert.equal(h.manager.getSnapshot().jobs.find(j => j.id === "other").status, "cancelled");
  assert.ok(h.db.has("saved"));
  assert.equal(h.fetchCount(), fetchBefore);
  assert.ok(h.manager.retry("other"));
  await waitFor(() => h.db.has("other"));
  assert.ok(h.db.has("saved"));
});

test("retry enforces Wi-Fi-only preference and resumes only when the allowed network returns", async () => {
  const storage = new Map([["shubhu_download_network", "wifi"]]);
  const transport = { value: "cellular" };
  const h = harness({ storage, transport });
  await h.manager.enqueue([track("a")]);
  assert.equal(h.manager.getSnapshot().jobs[0].status, "waiting-network");
  h.manager.cancelAll();
  assert.equal(h.manager.getSnapshot().jobs[0].status, "cancelled");
  assert.equal(h.manager.retry("a"), true);
  assert.equal(h.manager.getSnapshot().jobs[0].status, "waiting-network");
  await new Promise(r => setTimeout(r, 40));
  assert.equal(h.fetchCount(), 0);
  transport.value = "wifi";
  h.manager.networkChanged();
  await waitFor(() => h.db.has("a"));
  assert.ok(h.networkAllowed("wifi", "wifi"));
});

test("pauseAll and resumeAll update real queue states and notification transitions", async () => {
  const h = harness();
  await h.manager.hydrate();
  await h.manager.enqueue([track("a"), track("b"), track("c")]);
  await waitFor(() => h.manager.getSnapshot().jobs.some(j => j.status === "downloading"));
  h.manager.pauseAll();
  assert.ok(h.manager.getSnapshot().jobs.every(j => j.status === "paused"));
  await new Promise(r => setTimeout(r, 40));
  const pausedCount = h.fetchCount();
  const pausedPayload = [...h.notificationPayloads].reverse().find(p => p.paused === 3);
  assert.ok(pausedPayload && pausedPayload.terminal === null);
  assert.equal(pausedPayload.completed, 0);
  h.manager.resumeAll();
  await waitFor(() => ["a", "b", "c"].every(id => h.db.has(id)) && h.notificationPayloads.some(p => p.terminal === "done"));
  assert.ok(h.fetchCount() >= pausedCount);
  const done = [...h.notificationPayloads].reverse().find(p => p.terminal === "done");
  assert.ok(done && done.completed === 3 && done.progress === 100);
});

test("native cancel and retry notification actions act on the real queue", async () => {
  const actions = [];
  const h = harness({ nativeActions: actions });
  await h.manager.hydrate();
  await h.manager.enqueue([track("a"), track("b"), track("c")]);
  actions.push("cancel");
  h.intervals.forEach(poll => poll());
  assert.ok(h.manager.getSnapshot().jobs.every(j => j.status === "cancelled"));
  actions.push("retry");
  h.intervals.forEach(poll => poll());
  await waitFor(() => ["a", "b", "c"].every(id => h.db.has(id)) && h.manager.getSnapshot().jobs.every(j => j.status === "completed"));
  assert.ok(h.manager.getSnapshot().jobs.every(j => j.status === "completed"));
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
