const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const source = ts.transpileModule(
  fs.readFileSync(path.join(__dirname, "../src/lib/nativeAudioEngine.ts"), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
).outputText;

function harness() {
  const updates = [];
  const calls = [];
  const errors = [];
  let ended = 0;
  let javascriptSkips = 0;
  let networkResolutions = 0;
  let state = {
    localQueue: false, status: "idle", isPlaying: false, buffering: false,
    currentTime: 0, duration: 8, rate: 1,
  };
  const response = (change = {}) => {
    state = { ...state, ...change };
    return JSON.stringify({ ok: true, state });
  };
  const bridge = {
    initialize: () => response(),
    getState: () => response(),
    setLocalQueue(json, id, start, shuffle, repeat, sleep) {
      calls.push(["queue", JSON.parse(json), id, shuffle, repeat, sleep]);
      return response({ localQueue: true, localTrackId: id, currentTime: start });
    },
    play() { calls.push(["play"]); return response({ status: "playing", isPlaying: true }); },
    pause() { calls.push(["pause"]); return response({ status: "idle", isPlaying: false }); },
    seekTo(time) { calls.push(["seek", time]); return response({ currentTime: time }); },
    setLocalQueueOptions(...args) { calls.push(["options", ...args]); return response(); },
    stepLocalQueue(next) {
      calls.push(["step", next]);
      return response({ localTrackId: next ? "b" : "a", localTransitionReason: 2, currentTime: 0 });
    },
    swipeLocalQueue(next, fromId, targetId) {
      calls.push(["swipe", next, fromId, targetId]);
      const neighbour = next ? state.localNextId : state.localPreviousId;
      return state.localTrackId === fromId && neighbour === targetId
        ? response({ localTrackId: targetId, localTransitionReason: 2 })
        : response();
    },
    verifyPublicDownload: () => JSON.stringify({ ok: true, verified: true }),
    lookupLocalAudio: () => JSON.stringify({ ok: true, localUrl: "file:///cached-cover" }),
  };
  const exports = {};
  const network = () => { networkResolutions++; throw Error("Offline requests must not resolve a stream"); };
  vm.runInNewContext(source, {
    exports, console, Blob, setTimeout, setInterval, clearInterval, performance,
    window: { ShubhuNative: bridge, addEventListener() {}, removeEventListener() {} },
    require(name) {
      if (name === "@tauri-apps/plugin-http") return { fetch: network };
      if (name === "@/lib/ytStream") return { resolveAudioStreamWithFetch: network };
      throw Error(name);
    },
    fetch: url => String(url).startsWith("data:image/") ? fetch(url) : network(),
  });
  const engine = exports.createNativeAudioEngine({
    onState: value => updates.push(value),
    onEnded: () => ended++,
    onNext: () => javascriptSkips++,
    onPrevious: () => javascriptSkips++,
    onError: value => errors.push(value),
  });
  return {
    engine, calls, updates, errors, response,
    ended: () => ended, javascriptSkips: () => javascriptSkips, networkResolutions: () => networkResolutions,
  };
}

async function until(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw Error("Timed out waiting for native bridge state");
}

const item = (id, uri) => ({ id, uri, title: id.toUpperCase(), artist: "Fixture Artist", album: "Fixture Album" });
const options = { shuffle: false, repeat: "off", sleep: false };

test("offline playback sends stable item metadata and cached artwork, follows native transitions and keeps one queue owner", async t => {
  const h = harness();
  t.after(() => h.engine.destroy());
  h.engine.loadNativeTrack({
    videoId: "a", title: "A", artist: "Fixture Artist", startSeconds: 1,
    localQueue: {
      items: [
        {
          ...item("a"),
          audio: async () => ({
            blob: new Blob(["fixture"]), key: "a-key", artwork: "data:image/jpeg;base64,AA==",
            published: { uri: "content://media/audio/a", bytes: 7 },
          }),
        },
        { ...item("b", "content://media/audio/b"), artworkUri: "content://media/artwork/b" },
      ],
      selected: "a", options,
    },
  });
  await until(() => h.engine.ownsLocalQueue());
  assert.deepEqual(h.calls[0], ["queue", [
    { id: "a", title: "A", artist: "Fixture Artist", album: "Fixture Album", uri: "content://media/audio/a", artworkUrl: "file:///cached-cover" },
    { id: "b", title: "B", artist: "Fixture Artist", album: "Fixture Album", uri: "content://media/audio/b", artworkUrl: "content://media/artwork/b" },
  ], "a", false, "off", false]);

  h.response({ localTrackId: "b", localTransitionReason: 1, currentTime: 0, duration: 5 });
  h.engine.syncNow();
  await until(() => h.updates.at(-1)?.localTrackId === "b");
  assert.equal(h.engine.getDuration(), 5);
  assert.equal(h.ended(), 0);

  assert.equal(h.engine.stepLocalQueue(false), true);
  h.engine.setLocalQueueOptions({ shuffle: true, repeat: "all", sleep: false });
  h.engine.pauseVideo();
  h.engine.seekTo(2);
  h.engine.playVideo();
  h.engine.stepLocalQueue(true);
  h.engine.stepLocalQueue(false);
  await until(() => h.calls.filter(call => call[0] === "step").length === 3);
  assert.deepEqual(h.calls.slice(2), [
    ["step", false], ["options", true, "all", false], ["pause"], ["seek", 2],
    ["play"], ["step", true], ["step", false],
  ]);
  await until(() => h.updates.at(-1)?.localTrackId === "a");

  h.response({ status: "ended", isPlaying: false });
  h.engine.syncNow();
  await until(() => h.ended() === 1);
  h.engine.syncNow();
  await until(() => h.updates.at(-1)?.status === "ended");
  assert.equal(h.ended(), 1);
  assert.equal(h.javascriptSkips(), 0);
  assert.equal(h.networkResolutions(), 0);
  assert.deepEqual(h.errors, []);
});

test("swiping uses Media3's shuffled neighbour and rejects a stale preview without reloading", async t => {
  const h = harness();
  t.after(() => h.engine.destroy());
  h.engine.loadNativeTrack({
    videoId: "a", title: "A", artist: "Fixture Artist",
    localQueue: {
      items: ["a", "b", "c"].map(id => item(id, "content://media/audio/" + id)),
      selected: "a", options: { ...options, shuffle: true },
    },
  });
  await until(() => h.engine.ownsLocalQueue());
  h.response({ localNextId: "c" });
  h.engine.syncNow();
  await until(() => h.updates.at(-1)?.localNextId === "c");

  h.engine.swipeLocalQueue(true, "a", "b");
  await until(() => h.calls.some(call => call[0] === "swipe"));
  assert.equal(h.updates.at(-1).localTrackId, "a");

  h.engine.swipeLocalQueue(true, "a", "c");
  await until(() => h.updates.at(-1)?.localTrackId === "c");
  h.engine.swipeLocalQueue(true, "a", "c");
  await until(() => h.calls.filter(call => call[0] === "swipe").length === 3);
  assert.equal(h.updates.at(-1).localTrackId, "c");
  assert.equal(h.calls.filter(call => call[0] === "queue").length, 1);
  assert.equal(h.javascriptSkips(), 0);
  assert.equal(h.networkResolutions(), 0);
});

test("an unavailable native offline selection does not fall back to online resolution", async t => {
  const h = harness();
  t.after(() => h.engine.destroy());
  h.engine.loadNativeTrack({
    videoId: "missing", title: "Missing", artist: "Fixture Artist",
    localQueue: { selected: "missing", items: [item("missing")], options },
  });
  await until(() => h.errors.length > 0);
  assert.match(h.errors[0], /offline audio is unavailable/);
  assert.equal(h.networkResolutions(), 0);
});
