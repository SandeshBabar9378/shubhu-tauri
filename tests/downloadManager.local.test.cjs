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
const waitFor = async predicate => { const deadline = Date.now() + 6500; while (Date.now() < deadline) { if (predicate()) return; await new Promise(r => setTimeout(r, 8)); } throw new Error("Timed out waiting for manager"); };
function harness({ records = [], online = true, failPublish = [], failFetch = [], permissionRequired = false, storage = new Map(), transport = null, groupCopies = false, nativeActions = null, warmShell = false } = {}) {
  const db = new Map(records.map(r => [r.id, r]));
  const partials = new Map();
  const failSet = new Set(failPublish);
  const transfer = new Map();
  const folders = new Map(), deleted=[];
  const events = [];
  const scheduled = [];
  const intervals = [], navigations = [], opens = [], notifications = [];
  const target = new EventTarget();
  if (warmShell) target.addEventListener(shellNavigation.OPEN_DOWNLOADS_EVENT, event => { event.preventDefault(); opens.push("downloads"); });
  const networkEvents = new Map();
  const navigator = { onLine: online };
  let fetching = 0, maxFetch = 0, fetchCount = 0;
  const bridge = {
    setDownloadQueueState: json => notifications.push(JSON.parse(json)),
    ...(nativeActions ? { consumeDownloadAction: () => nativeActions.shift() ?? "" } : {}),
    ...(transport ? { getDownloadNetwork: () => transport.value } : {}),
    ...(groupCopies ? {setDownloadCollection(id,folder){folders.set(id,folder)},deleteManagedDownload(uri,path){deleted.push({uri,path});return JSON.stringify({ok:true})}} : {}),
    startDownload() { throw new Error("Synthetic direct sources should not use native resolver"); }, getDownloadState() {}, readDownloadChunk() {}, finishDownload() {}, cancelDownload() {},
    getDownloadPermissionStatus() { return JSON.stringify({ required: permissionRequired, granted: !permissionRequired }); },
    beginPublicPublish(id) { transfer.set(id, 0); return JSON.stringify({ ok: true }); },
    appendPublicPublishChunk(id, data) { transfer.set(id, transfer.get(id) + Buffer.from(data, "base64").length); return JSON.stringify({ ok: true, bytes: transfer.get(id) }); },
    finishPublicPublish(id) { const bytes = transfer.get(id); transfer.delete(id); return JSON.stringify({ ok: !failSet.has(id), verified: !failSet.has(id), sourceBytes: bytes, bytes: bytes + 32, uri: groupCopies ? "content://media/audio/"+id+"/"+(folders.get(id)||"single") : "content://media/audio/1", publicPath: `Music/Shubhu/Downloads/${folders.get(id)||id}/${id}.ogg` }); },
    cancelPublicPublish(id) { transfer.delete(id); return '{"ok":true}'; },
  };
  const exports = {};
  const injected = {
    "./downloadOutcome": outcome,
    "./shellNavigation": shellNavigation,
    "./downloadNotification": notificationExports,
    "@/lib/lyrics/offlineLyricsPrefs": { isDownloadLyricsWithSongsEnabled: () => false },
    "@/lib/lyrics/offlineLyricsClient": {
      saveLyricsForDownloadedTrack: async () => null,
      deleteLyricsSidecarForCopy: async () => ({ ok: true }),
      removeOfflineLyricsLocal: async () => {},
      downloadMissingLyricsForRecords: async () => ({ total: 0, processed: 0, saved: 0, sidecarsVerified: 0, sidecarsFailed: 0, failed: 0, skipped: 0, alreadyHave: 0, messages: [] }),
    },
    "@/lib/audioQuality": { getActiveAudioQuality: () => "medium" },
    "@/lib/videoId": { isValidVideoId: () => false },
    "./testDownloadProvider": { getDownloadTestFileSize: () => 2048, isDownloadTestTrack: () => true, resolveDownloadSource: t => t.id === "unavailable" ? null : ({ url: t.id, mimeType: "audio/mpeg", expectedSize: 2048, sourceId: "test-direct", label: "Synthetic" }) },
    "./audioStorage": { audioStorage: { list: async () => [...db.values()], get: async id => db.get(id), save: async r => db.set(r.id, r), remove: async id => db.delete(id) }, partialDownloadStorage: { get: async id => partials.get(id), save: async record => partials.set(record.id, record), remove: async id => partials.delete(id), clear: async () => partials.clear() }, isQuotaExceededError: () => false, updateAudioMetadata: async (id, savedAt, update) => { const r = db.get(id); if (r?.savedAt === savedAt) db.set(id, { ...r, ...update }); } },
  };
  vm.runInNewContext(source, { exports, require: name => { if (!(name in injected)) throw Error(name); return injected[name]; }, Blob, Uint8Array, AbortController, DOMException, TextEncoder, console, atob, btoa, Date, Map, Set, Promise, Math,
    window: { localStorage: { getItem:key=>storage.get(key)??null, setItem:(key,value)=>storage.set(key,value) }, ShubhuNative: bridge, addEventListener(name, cb) { networkEvents.set(name, cb); }, dispatchEvent: event => target.dispatchEvent(event), location: { assign: href => navigations.push(href) } }, navigator,
    setTimeout: (fn, ms) => ms === 1500 ? scheduled.push(fn) : setTimeout(fn, ms), clearTimeout, setInterval:fn=>intervals.push(fn),
    fetch: async (url, options) => { fetchCount++; fetching++; maxFetch = Math.max(maxFetch, fetching); await new Promise(r => setTimeout(r, 25)); fetching--; if (options.signal.aborted) throw new DOMException("Aborted", "AbortError"); if (failFetch.includes(url)) return new Response("error", { status: 500 }); return new Response(payload, { headers: { "Content-Type": "audio/mpeg", "Content-Length": String(payload.length) } }); },
  });
  const manager = exports.downloadManager;
  manager.subscribe(snapshot => events.push(snapshot));
  return { manager, db, failSet, events, scheduled, intervals, navigations, opens, notifications, storage, deleted, networkAllowed:exports.networkAllowed, network(connected) { navigator.onLine = connected; networkEvents.get(connected ? "online" : "offline")?.(); }, fetchCount: () => fetchCount, maxFetch: () => maxFetch };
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

test("native pause and resume notification actions preserve queue and network policy", async () => {
  const actions = [], transport = { value: "cellular" };
  const storage = new Map([["shubhu_download_network", "wifi"]]);
  const h = harness({ nativeActions: actions, storage, transport });
  await h.manager.enqueue([track("one"), track("two")]);
  assert.ok(h.notifications.at(-1).items.every(job => job.status === "waiting-network"));
  actions.push("pause"); h.intervals.forEach(poll => poll());
  assert.ok(h.notifications.at(-1).items.every(job => job.status === "paused"));
  actions.push("resume"); h.intervals.forEach(poll => poll());
  assert.ok(h.notifications.at(-1).items.every(job => job.status === "waiting-network"));
  assert.equal(h.fetchCount(), 0);
  transport.value = "wifi"; h.intervals.forEach(poll => poll());
  await waitFor(() => h.notifications.at(-1)?.items.every(job => job.status === "completed"));
  assert.equal(h.notifications.at(-1).items.length, 2);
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
