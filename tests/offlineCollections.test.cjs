const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

function load(name, globals = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../src/lib", `${name}.ts`), "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, Blob, URL, setTimeout, clearTimeout, console, ...globals });
  return exports;
}

const track = id => ({ id, title: `Song ${id}`, artist: "Artist", album: "Album", coverUrl: "", duration: 60 });
const group = { id: "playlist:first", kind: "playlist", title: "First", author: "Creator", artworkUrl: "/fixture.png" };
const ids = items => Array.from(items, item => item.id);
const eventually = async predicate => {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 8));
  }
  assert.fail("Timed out waiting for offline state");
};

test("passive manifest refresh preserves a shared download exclusion; explicit request restores it", async () => {
  const db = new Map();
  const h = collectionHarness(db, async () => new Response(null, { status: 404 }));
  const store = h.downloadCollections;
  await store.hydrate();
  await store.registerGroup(group, [track("a"), track("b")]);
  await store.releaseCollection(group.id, ["a"]);
  await store.registerGroup(group, [track("a"), track("b")]);
  let collection = store.getSnapshot().find(item => item.id === group.id);
  assert.deepEqual(ids(h.selectCollectionTracks(collection, new Set(["a", "b"]))), ["b"]);
  await store.registerGroup(group, [track("a")], true, true);
  collection = store.getSnapshot().find(item => item.id === group.id);
  assert.deepEqual(ids(h.selectCollectionTracks(collection, new Set(["a", "b"]))), ["a", "b"]);
});

function collectionHarness(db, fetch) {
  return load("downloadCollections", {
    require: name => ({
      "./audioStorage": { collectionStorage: {
        list: async () => [...db.values()].map(value => structuredClone(value)),
        save: async value => db.set(value.id, structuredClone(value)),
      } },
      "./artwork": { getDefaultArtworkFallbackUrl: () => "/fallback.svg" },
    })[name],
    fetch,
  });
}

test("offline manifests and cover bytes survive a fresh registry and select only verified tracks in order", async () => {
  const db = new Map();
  const artwork = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const first = collectionHarness(db, async () => new Response(artwork, { headers: { "Content-Type": "image/png" } }));
  const store = first.downloadCollections;
  await store.registerGroup(group, ["a", "b", "c", "d", "e"].map(track));
  await eventually(() => db.get(group.id)?.artworkBlob);
  // The three-dot action must not replace the previously browsed manifest.
  await store.registerGroup(group, [track("c")], true);
  const second = collectionHarness(db, async () => { assert.fail("Offline hydration must not fetch artwork"); });
  await second.downloadCollections.hydrate();
  const saved = second.downloadCollections.getSnapshot().find(item => item.id === group.id);
  assert.equal(saved.author, "Creator");
  assert.deepEqual(new Uint8Array(await saved.artworkBlob.arrayBuffer()), artwork);
  assert.deepEqual(ids(second.selectCollectionTracks(saved, new Set())), []);
  assert.deepEqual(ids(second.selectCollectionTracks(saved, new Set(["e", "b"]))), ["b", "e"]);
  assert.deepEqual(ids(second.selectCollectionTracks(saved, new Set(["a", "b", "c", "d", "e"]))), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(ids(second.selectCollectionTracks(saved)), ["a", "b", "c", "d", "e"]);
});

test("shared local audio makes both collections visible and deleting the last copy hides both without rewriting membership", async () => {
  const db = new Map();
  const { downloadCollections, selectCollectionTracks } = collectionHarness(db, async () => new Response(null, { status: 404 }));
  await downloadCollections.registerGroup(group, [track("a"), track("b")]);
  await downloadCollections.registerGroup({ ...group, id: "mix:daily", title: "Daily Mix" }, [track("b"), track("c")]);
  await downloadCollections.registerGroup({ ...group, id: "album:other", kind: "album" }, [track("z")]);
  const available = new Set(["b"]);
  const visible = () => ids(downloadCollections.getSnapshot().filter(item => selectCollectionTracks(item, available).length));
  assert.deepEqual(visible().sort(), ["mix:daily", group.id].sort());
  available.clear();
  await downloadCollections.purgeTrack("b");
  assert.deepEqual(visible(), []);
  const saved = downloadCollections.getSnapshot().find(item => item.id === group.id);
  assert.deepEqual(ids(selectCollectionTracks(saved)), ["a", "b"]);
});

test("offline traversal follows the selected shuffle order, skips unavailable IDs and stops without repeat", () => {
  const { offlineQueueCandidates } = load("offlineQueue");
  const queue = ["c", "a", "d", "b"].map(track);
  assert.deepEqual(ids(offlineQueueCandidates(queue, "a", 1, "off", true).filter(item => item.id !== "d")), ["b"]);
  assert.deepEqual(ids(offlineQueueCandidates(queue, "b", 1, "off", true)), []);
  assert.deepEqual(ids(offlineQueueCandidates(queue, "b", 1, "all", true)), ["c", "a", "d", "b"]);
  assert.deepEqual(ids(offlineQueueCandidates(queue, "a", 1, "one", true)), ["a", "d", "b"]);
  assert.deepEqual(ids(offlineQueueCandidates(queue, "b", -1, "off", false)), ["d", "a", "c"]);
});

test("native item transitions update state and repeated ended polls emit one completion", async () => {
  let state = { status: "idle", isPlaying: false, currentTime: 0, duration: 60, rate: 1, localQueue: false };
  let endCount = 0;
  let poll;
  const itemsSeen = [];
  const reply = () => JSON.stringify({ ok: true, state });
  const { createNativeAudioEngine } = load("nativeAudioEngine", {
    require: () => ({}),
    window: { addEventListener() {}, removeEventListener() {}, ShubhuNative: {
      initialize: reply,
      setLocalQueue(raw, selected) {
        assert.deepEqual(JSON.parse(raw).map(item => item.id), ["a", "b"]);
        state = { ...state, localQueue: true, localTrackId: selected };
        return reply();
      },
      play() { state = { ...state, status: "playing", isPlaying: true }; return reply(); },
      getState: reply,
    } },
    setInterval: callback => { poll = callback; return 1; },
    clearInterval() {},
  });
  const engine = createNativeAudioEngine({
    onState: next => itemsSeen.push(next.localTrackId),
    onEnded: () => endCount++,
    onError: error => assert.fail(error),
  });
  engine.loadNativeTrack({
    videoId: "a", title: "A", artist: "Creator",
    localQueue: { selected: "a", items: [
      { ...track("a"), uri: "file:///synthetic/a.audio" },
      { ...track("b"), uri: "file:///synthetic/b.audio" },
    ], options: { repeat: "off", shuffle: false, sleep: false } },
  });
  await eventually(() => poll && itemsSeen.at(-1) === "a");
  assert.equal(engine.ownsLocalQueue(), true);
  state = { ...state, localTrackId: "b" };
  poll();
  await eventually(() => itemsSeen.at(-1) === "b");
  assert.equal(endCount, 0);
  state = { ...state, status: "ended", isPlaying: false, currentTime: 60 };
  for (let i = 0; i < 3; i++) {
    poll();
    await new Promise(resolve => setTimeout(resolve, 8));
  }
  assert.equal(endCount, 1);
  engine.destroy();
});
