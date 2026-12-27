const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Compiled from src/lib/playlistImport.ts by the `npm test` script into
// .tmp-import/playlistImport.js before the tests run.
const { detectSource, songsFromText, readPlaylist } = require("../.tmp-import/playlistImport.js");

const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");

/**
 * Saved pages stand in for the live sites, so a change in their HTML shape
 * fails here instead of in front of a friend who is importing a playlist.
 */
function mockFetch(routes) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const key = String(url);
    const match = Object.keys(routes).find((part) => key.includes(part));
    if (!match) {
      return { ok: false, status: 404, url: key, text: async () => "" };
    }
    const route = routes[match];
    return {
      ok: route.status ? route.status < 400 : true,
      status: route.status ?? 200,
      url: route.finalUrl ?? key,
      text: async () => route.body,
    };
  };
  return () => {
    globalThis.fetch = original;
  };
}

test("detects the source from the link", () => {
  assert.equal(detectSource("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"), "spotify");
  assert.equal(detectSource("https://spotify.link/abc123"), "spotify");
  assert.equal(detectSource("https://music.apple.com/in/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb"), "apple");
  assert.equal(detectSource("https://www.jiosaavn.com/featured/hindi-hit-songs/ZodsPn39CSjwxP8tCU-flw__"), "jiosaavn");
  assert.equal(detectSource("Kesariya - Arijit Singh"), "text");
});

test("plain text list reads Song - Artist lines", () => {
  const songs = songsFromText("Kesariya - Arijit Singh\n2. Tum Hi Ho — Mithoon\nApna Bana Le by Arijit Singh\n\n");
  assert.equal(songs.length, 3);
  assert.deepEqual(songs[0], { title: "Kesariya", artist: "Arijit Singh" });
  assert.deepEqual(songs[1], { title: "Tum Hi Ho", artist: "Mithoon" });
  assert.deepEqual(songs[2], { title: "Apna Bana Le", artist: "Arijit Singh" });
});

test("Spotify embed page: title and songs are read from __NEXT_DATA__", async () => {
  const restore = mockFetch({ "open.spotify.com/embed/playlist/": { body: fixture("spotify-embed-playlist.html") } });
  try {
    const result = await readPlaylist("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=123");
    assert.equal(result.source, "spotify");
    assert.equal(result.title, "Today\u2019s Top Hits");
    assert.equal(result.songs.length, 5);
    // Subtitle is "Artist, Artist, Artist": only the first one is kept.
    assert.deepEqual(result.songs[0], {
      title: "VOGUE (feat. Tame Impala & FKA Twigs)",
      artist: "Don Toliver",
    });
    assert.equal(result.songs[3].artist, "Tate McRae");
  } finally {
    restore();
  }
});

test("Spotify short link follows the redirect to the playlist id", async () => {
  const restore = mockFetch({
    "spotify.link/": {
      body: "<html></html>",
      finalUrl: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M",
    },
    "open.spotify.com/embed/playlist/": { body: fixture("spotify-embed-playlist.html") },
  });
  try {
    const result = await readPlaylist("https://spotify.link/abc123");
    assert.equal(result.source, "spotify");
    assert.equal(result.songs.length, 5);
  } finally {
    restore();
  }
});

test("Spotify page without track data gives a clear error", async () => {
  const restore = mockFetch({ "open.spotify.com/embed/playlist/": { body: "<html><title>Sorry</title></html>" } });
  try {
    await assert.rejects(() => readPlaylist("https://open.spotify.com/playlist/abc"), /no track data/i);
  } finally {
    restore();
  }
});

test("Apple Music page: title and songs are read, duplicates dropped", async () => {
  const restore = mockFetch({ "music.apple.com/": { body: fixture("apple-music-playlist.html") } });
  try {
    const result = await readPlaylist("https://music.apple.com/in/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb");
    assert.equal(result.source, "apple");
    assert.equal(result.title, "Today\u2019s Hits");
    // The fixture holds 5 rows; the last one repeats the first song.
    assert.equal(result.songs.length, 4);
    assert.deepEqual(result.songs[0], {
      title: "VOGUE (feat. Tame Impala & FKA twigs)",
      artist: "Don Toliver",
    });
  } finally {
    restore();
  }
});

test("JioSaavn uses its public API and decodes HTML entities", async () => {
  const restore = mockFetch({ "jiosaavn.com/api.php": { body: fixture("jiosaavn-playlist.json") } });
  try {
    const result = await readPlaylist("https://www.jiosaavn.com/featured/hindi-hit-songs/ZodsPn39CSjwxP8tCU-flw__");
    assert.equal(result.source, "jiosaavn");
    assert.equal(result.title, "Hindi Hit Songs");
    assert.equal(result.songs.length, 5);
    assert.deepEqual(result.songs[0], {
      title: 'Tu Mil Jaaye (From "KING")',
      artist: "Sachin-Jigar",
    });
  } finally {
    restore();
  }
});

test("a link that does not open reports the status code", async () => {
  const restore = mockFetch({});
  try {
    await assert.rejects(
      () => readPlaylist("https://open.spotify.com/playlist/notfound"),
      /Could not read that Spotify link|Could not open that link/i,
    );
  } finally {
    restore();
  }
});
