/**
 * The desktop coverflow only stops reloading and reshuffling when its slate is
 * stable. These tests pin the cache contract: one mode, fresh data, playable
 * ids only, no duplicates.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  readCachedHomeChart,
  writeCachedHomeChart,
} = require("../.tmp-carousel/homeChart.js");

const CACHE_KEY = "shubhu_home_chart_v1";

function installStorage() {
  const store = new Map();
  global.window = {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
  };
  return store;
}

function track(id, youtubeId = id) {
  return {
    id,
    youtubeId,
    title: `Title ${id}`,
    artist: "Artist",
    coverUrl: `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`,
    duration: 180,
  };
}

test("a fresh chart is returned with order preserved", () => {
  installStorage();
  const tracks = [track("aaaaaaaaaaa"), track("bbbbbbbbbbb"), track("ccccccccccc")];
  writeCachedHomeChart(tracks, "low");

  const cached = readCachedHomeChart("low");
  assert.deepEqual(
    cached.map((item) => item.id),
    ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"],
  );
});

test("a chart saved for another mode is ignored", () => {
  installStorage();
  writeCachedHomeChart([track("aaaaaaaaaaa")], "high");

  assert.equal(readCachedHomeChart("low"), null);
  assert.equal(readCachedHomeChart("high").length, 1);
});

test("invalid and duplicate ids never enter the cached slate", () => {
  installStorage();
  writeCachedHomeChart(
    [
      track("aaaaaaaaaaa"),
      track("aaaaaaaaaaa"),
      track("bad-id"),
      track("file", "also-bad"),
      track("bbbbbbbbbbb"),
    ],
    "low",
  );

  assert.deepEqual(
    readCachedHomeChart("low").map((item) => item.id),
    ["aaaaaaaaaaa", "bbbbbbbbbbb"],
  );
});

test("an expired chart is ignored", () => {
  const store = installStorage();
  writeCachedHomeChart([track("aaaaaaaaaaa")], "low");
  const cached = JSON.parse(store.get(CACHE_KEY));
  cached.savedAt = Date.now() - 7 * 60 * 60 * 1000;
  store.set(CACHE_KEY, JSON.stringify(cached));

  assert.equal(readCachedHomeChart("low"), null);
});
