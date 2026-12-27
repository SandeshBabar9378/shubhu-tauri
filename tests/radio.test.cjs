const test = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeCodec,
  normalizeRbStation,
  dedupeStations,
} = require("../.tmp-radio/normalize.js");
const {
  RADIO_COUNTRIES,
  countrySupportsState,
  canonicalizeState,
  normalizeStateForCountry,
  getLanguagesForCountry,
  sanitizeLanguages,
  parseLanguageQuery,
  detectScriptLanguage,
} = require("../.tmp-radio/options.js");
const { rankSimilarStations } = require("../.tmp-radio/recommend.js");
const { stationSubtitle, stationQuality } = require("../.tmp-radio/format.js");
const { formatRadioElapsed } = require("../.tmp-radio/clock.js");
const {
  POPULAR_STATIONS,
  AIR_STATIONS,
  CURATED_STATIONS,
} = require("../.tmp-radio/catalog.js");

// ─── Normalisation gates ─────────────────────────────────────────────────────

function rbRow(overrides = {}) {
  return {
    stationuuid: "uuid-1",
    name: "Chennai Live FM",
    url: "https://stream.example.com/live",
    url_resolved: "https://stream.example.com/live",
    homepage: "https://example.com/",
    favicon: "https://example.com/icon.png",
    tags: "tamil, hits, talk",
    countrycode: "in",
    state: "tamil nādu",
    language: "tamil,english",
    votes: 420,
    codec: "MP3",
    bitrate: 128,
    lastcheckok: 1,
    hls: 0,
    clickcount: 51,
    ...overrides,
  };
}

test("normalizeRbStation requires lastcheckok=1 and a real https stream", () => {
  assert.ok(normalizeRbStation(rbRow()));
  assert.equal(normalizeRbStation(rbRow({ lastcheckok: 0 })), null);
  assert.equal(normalizeRbStation(rbRow({ lastcheckok: undefined })), null);
  assert.equal(
    normalizeRbStation(rbRow({ url: "http://stream.example.com/live", url_resolved: "http://stream.example.com/live" })),
    null,
  );
  assert.equal(normalizeRbStation(null), null);
  assert.equal(normalizeRbStation({}), null);
});

test("normalizeRbStation falls back to url when url_resolved is invalid", () => {
  const station = normalizeRbStation(
    rbRow({ url: "https://fallback.example.com/stream.mp3", url_resolved: "http://insecure.example.com/x" }),
  );
  assert.ok(station);
  assert.equal(station.streamUrl, "https://fallback.example.com/stream.mp3");
});

test("normalizeRbStation maps the row into the internal shape", () => {
  const station = normalizeRbStation(
    rbRow({
      url: "https://fallback.example.com/stream.mp3#hash",
      url_resolved: "https://stream.example.com/live.mp3?token=abc#frag",
    }),
  );
  assert.ok(station);
  assert.equal(station.id, "rb:uuid-1");
  assert.equal(station.name, "Chennai Live FM");
  assert.equal(station.countryCode, "IN");
  assert.equal(station.state, "Tamil Nadu");
  assert.deepEqual(station.languages, ["tamil", "english"]);
  assert.deepEqual(station.tags, ["tamil", "hits", "talk"]);
  assert.equal(station.codec, "mp3");
  assert.equal(station.source, "radio-browser");
  assert.equal(station.bitrate, 128);
  assert.equal(station.votes, 420);
  assert.equal(station.clickCount, 51);
  assert.equal(station.streamUrl, "https://stream.example.com/live.mp3?token=abc");
  assert.ok(!("votes" in station) || typeof station.votes === "number");
});

test("normalizeRbStation rejects adult content, placeholder names and unsupported codecs", () => {
  assert.equal(normalizeRbStation(rbRow({ tags: "hits, adult" })), null);
  assert.equal(normalizeRbStation(rbRow({ tags: "xxx" })), null);
  assert.equal(normalizeRbStation(rbRow({ name: "Adult Hits Radio" })), null);
  assert.equal(normalizeRbStation(rbRow({ name: "radio" })), null);
  assert.equal(normalizeRbStation(rbRow({ name: "Unknown" })), null);
  assert.equal(normalizeRbStation(rbRow({ name: "A" })), null);
  assert.equal(normalizeRbStation(rbRow({ codec: "FLAC", url: "https://x.example.com/live.flac", url_resolved: "https://x.example.com/live.flac" })), null);
  assert.equal(normalizeRbStation(rbRow({ codec: "WMA", url: "https://x.example.com/live", url_resolved: "https://x.example.com/live" })), null);
});

test("normalizeCodec detects HLS from flag or .m3u8 and browser-playable codecs", () => {
  assert.equal(normalizeCodec({ hls: 1, codec: "MP3" }, "https://x.example.com/live"), "hls");
  assert.equal(normalizeCodec({ hls: 0, codec: "" }, "https://x.example.com/live.m3u8?x=1"), "hls");
  assert.equal(normalizeCodec({ hls: 0, codec: "AAC+" }, "https://x.example.com/live"), "aac+");
  assert.equal(normalizeCodec({ hls: 0, codec: "HE-AAC" }, "https://x.example.com/live"), "aac+");
  assert.equal(normalizeCodec({ hls: 0, codec: "" }, "https://x.example.com/live.mp3"), "mp3");
  assert.equal(normalizeCodec({ hls: 0, codec: "" }, "https://x.example.com/live.ogg"), "ogg");
  assert.equal(normalizeCodec({ hls: 0, codec: "Vorbis" }, "https://x.example.com/live"), "ogg");
  assert.equal(normalizeCodec({ hls: 0, codec: "OPUS" }, "https://x.example.com/live"), "opus");
  assert.equal(normalizeCodec({ hls: 0, codec: "FLAC" }, "https://x.example.com/live"), null);
});

test("dedupeStations keeps the first entry by stream host/path or name+state", () => {
  const a = normalizeRbStation(rbRow({ stationuuid: "a" }));
  const sameUrl = normalizeRbStation(
    rbRow({ stationuuid: "b", name: "Different Name", url: "https://stream.example.com/live", url_resolved: "https://stream.example.com/live" }),
  );
  const sameName = normalizeRbStation(
    rbRow({
      stationuuid: "c",
      name: "Chennai Live FM",
      url: "https://other.example.com/stream",
      url_resolved: "https://other.example.com/stream",
    }),
  );
  const other = normalizeRbStation(
    rbRow({ stationuuid: "d", name: "Madurai FM", url: "https://madurai.example.com/live", url_resolved: "https://madurai.example.com/live" }),
  );
  const result = dedupeStations([a, sameUrl, sameName, other]);
  assert.deepEqual(result.map((s) => s.id), ["rb:a", "rb:d"]);
});

// ─── Options ─────────────────────────────────────────────────────────────────

test("state filter is only offered for countries that support it (India)", () => {
  const withState = RADIO_COUNTRIES.filter((c) => c.supportsState).map((c) => c.code);
  assert.deepEqual(withState, ["IN"]);
  assert.equal(countrySupportsState("IN"), true);
  assert.equal(countrySupportsState("US"), false);
  assert.equal(countrySupportsState("GB"), false);
  assert.equal(normalizeStateForCountry("US", "Tamil Nadu"), null);
});

test("Indian state aliases normalise onto canonical names", () => {
  assert.equal(canonicalizeState("Orissa"), "Odisha");
  assert.equal(canonicalizeState("new delhi"), "Delhi");
  assert.equal(canonicalizeState("Tamil Nādu"), "Tamil Nadu");
  assert.equal(canonicalizeState("pondicherry"), "Puducherry");
  assert.equal(canonicalizeState("National"), null);
  assert.equal(canonicalizeState(""), null);
  assert.equal(normalizeStateForCountry("IN", "karnatak"), "Karnataka");
  assert.equal(normalizeStateForCountry("IN", "Atlantis"), null);
});

test("country language lists and sanitisation", () => {
  const india = getLanguagesForCountry("IN").map((l) => l.key);
  assert.ok(india.includes("hindi") && india.includes("tamil") && india.includes("english"));
  const us = getLanguagesForCountry("US").map((l) => l.key);
  assert.ok(us.includes("english") && us.includes("spanish"));
  assert.ok(!us.includes("tamil"));

  assert.deepEqual(sanitizeLanguages(["Tamil", "tamil", "Spanish", 42, "bogus", "English"], "IN"), ["tamil", "english"]);
  assert.deepEqual(sanitizeLanguages(["Tamil", "Spanish"], "US"), ["spanish"]);
  assert.deepEqual(parseLanguageQuery("tamil,spanish,invented,tamil"), ["tamil", "spanish"]);
});

test("detectScriptLanguage spots Indian scripts from song titles", () => {
  assert.equal(detectScriptLanguage("Tum Hi Ho"), null);
  assert.equal(detectScriptLanguage("காதல்"), "tamil");
  assert.equal(detectScriptLanguage("दिल"), "hindi");
  assert.equal(detectScriptLanguage("తెలుగు"), "telugu");
});

// ─── Formatting ──────────────────────────────────────────────────────────────

test("formatRadioElapsed renders mm:ss and h:mm:ss", () => {
  assert.equal(formatRadioElapsed(0), "00:00");
  assert.equal(formatRadioElapsed(9), "00:09");
  assert.equal(formatRadioElapsed(765), "12:45");
  assert.equal(formatRadioElapsed(3600), "1:00:00");
  assert.equal(formatRadioElapsed(3661), "1:01:01");
  assert.equal(formatRadioElapsed(-5), "00:00");
  assert.equal(formatRadioElapsed(Number.NaN), "00:00");
});

test("station meta helpers", () => {
  const station = POPULAR_STATIONS[0];
  assert.ok(station);
  assert.equal(typeof stationSubtitle(station), "string");
  assert.ok(stationSubtitle(station).length > 0);
  assert.match(stationQuality({ codec: "hls", bitrate: 0 }), /^HLS$/);
  assert.equal(stationQuality({ codec: "mp3", bitrate: 128 }), "MP3 · 128 kbps");
  assert.equal(stationSubtitle({ languages: [], state: null, countryCode: "SG" }), "Singapore");
});

// ─── Catalog integrity ───────────────────────────────────────────────────────

test("curated catalog contains only verified https streams with unique ids and urls", () => {
  assert.ok(CURATED_STATIONS.length >= 8);
  const ids = new Set();
  const urls = new Set();
  for (const station of CURATED_STATIONS) {
    assert.ok(station.id.startsWith("curated:"), `${station.id} should be curated`);
    assert.ok(!ids.has(station.id), `duplicate id ${station.id}`);
    ids.add(station.id);
    assert.ok(station.streamUrl.startsWith("https://"), `${station.id} must use https`);
    assert.ok(!/red\s*fm|big\s*fm|fever\s*fm/i.test(station.name), "unverified brand stream leaked in");
    assert.ok(
      ["mp3", "aac", "aac+", "ogg", "opus", "hls"].includes(station.codec),
      `${station.id} should be a browser-playable stream`,
    );
    urls.add(station.streamUrl);
  }
  assert.equal(urls.size, CURATED_STATIONS.length);
});

test("AIR section ships official Prasar Bharati / AIR stations", () => {
  assert.ok(AIR_STATIONS.length >= 5);
  const names = AIR_STATIONS.map((s) => s.name).join(" | ");
  assert.match(names, /Vividh Bharati/i);
  assert.match(names, /FM Gold/i);
  assert.match(names, /FM Rainbow/i);
  for (const station of AIR_STATIONS) {
    assert.equal(station.isAir, true, station.id);
    assert.equal(station.official, true, station.id);
    assert.equal(station.curated, true, station.id);
  }
});

// ─── Recommendation ranking ──────────────────────────────────────────────────

function makeStation(id, overrides = {}) {
  return {
    id,
    name: `Station ${id}`,
    countryCode: "IN",
    state: null,
    languages: [],
    tags: [],
    streamUrl: `https://streams.example.com/${id}`,
    codec: "mp3",
    bitrate: 128,
    source: "curated",
    curated: true,
    ...overrides,
  };
}

function baseInput(overrides = {}) {
  return {
    pool: [],
    preferredLanguages: [],
    state: null,
    countryCode: "IN",
    favorites: [],
    recent: [],
    lastPlayed: null,
    feedback: {},
    ...overrides,
  };
}

test("new users get an honest language-based basis, not invented history", () => {
  const pool = [
    makeStation("a", { name: "Tamil Hits FM", languages: ["tamil"] }),
    makeStation("b", { name: "Hindi Beats FM", languages: ["hindi"] }),
  ];
  const empty = rankSimilarStations(baseInput({ pool }));
  assert.equal(empty.tasteSource, "languages");
  assert.match(empty.basis, /Popular stations in India to get you started/);
  assert.ok(!/history/i.test(empty.basis));

  const picked = rankSimilarStations(baseInput({ pool, preferredLanguages: ["tamil"] }));
  assert.equal(picked.stations[0].id, "a");
  assert.match(picked.basis, /Based on your preferred languages: Tamil/);
  assert.ok(!/history/i.test(picked.basis));
  assert.match(picked.reasons.a, /Tamil .*matches your language pick/);
});

test("similar shelf excludes favorites, recently played, last played and wrong-country rows", () => {
  const fav = makeStation("fav", { name: "Loved FM", languages: ["hindi"] });
  const recent = makeStation("recent", { name: "Recent FM", languages: ["hindi"] });
  const last = makeStation("last", { name: "Last FM", languages: ["hindi"] });
  const foreign = makeStation("foreign", { name: "US FM", countryCode: "US", languages: ["english"] });
  const candidate = makeStation("fresh", { name: "Fresh FM", languages: ["hindi"] });
  const result = rankSimilarStations(
    baseInput({
      pool: [fav, recent, last, foreign, candidate],
      preferredLanguages: ["hindi"],
      favorites: [fav],
      recent: [recent],
      lastPlayed: last,
    }),
  );
  assert.deepEqual(result.stations.map((s) => s.id), ["fresh"]);
});

test("'more' boosts similar stations and 'less' pushes similar ones down without touching favorites", () => {
  const ratedMore = makeStation("rated-more", { name: "Bollywood Masala FM", tags: ["bollywood", "masala"] });
  const ratedLess = makeStation("rated-less", { name: "Rock Garage FM", tags: ["rock", "garage"] });
  const similarToMore = makeStation("sim-more", { name: "Masala Bollywood Radio", tags: ["bollywood", "masala"] });
  const similarToLess = makeStation("sim-less", { name: "Garage Rock Live", tags: ["rock", "garage"] });
  const neutral = makeStation("neutral", { name: "News Talk Daily", tags: ["news", "talk"] });

  const pool = [ratedMore, ratedLess, similarToMore, similarToLess, neutral];

  const withoutFeedback = rankSimilarStations(
    baseInput({ pool, preferredLanguages: ["hindi"], songLanguages: [], feedback: {} }),
  );
  assert.ok(withoutFeedback.stations.some((s) => s.id === "sim-more"));
  assert.ok(withoutFeedback.stations.some((s) => s.id === "sim-less"));

  const withMore = rankSimilarStations(
    baseInput({
      pool,
      preferredLanguages: ["hindi"],
      feedback: { "rated-more": "more" },
      // A station rated "more" stays out of the shelf only if it is favorite/recent/last; here it may appear as a seed.
    }),
  );
  const moreScore = withMore.scores["sim-more"] ?? -Infinity;
  const moreNeutralScore = withMore.scores["neutral"] ?? -Infinity;
  assert.ok(moreScore > moreNeutralScore, "similar-to-more should outrank neutral");
  assert.match(withMore.reasons["sim-more"], /Similar to Bollywood Masala FM/);

  const withLess = rankSimilarStations(
    baseInput({
      pool,
      preferredLanguages: ["hindi"],
      feedback: { "rated-less": "less" },
    }),
  );
  assert.ok(!withLess.stations.some((s) => s.id === "rated-less"), "station rated less is excluded");
  assert.ok(!withLess.stations.some((s) => s.id === "sim-less"), "similar-to-less station is pushed out of the shelf");

  // "less" on a station that is also a favorite must not mutate the favorites list.
  const favorites = [ratedLess];
  const favoritesCopy = favorites.slice();
  rankSimilarStations(
    baseInput({
      pool,
      preferredLanguages: ["hindi"],
      favorites,
      feedback: { "rated-less": "less" },
    }),
  );
  assert.deepEqual(favorites, favoritesCopy);
});

test("feedback snapshot stations can be passed for keys missing from the pool", () => {
  const missingFromPool = makeStation("missing", { name: "Bollywood Masala FM", tags: ["bollywood", "masala"] });
  const similar = makeStation("similar", { name: "Bollywood Masala Hits", tags: ["bollywood", "masala"] });
  const plain = makeStation("plain", { name: "Quiet Jazz Corner", tags: ["jazz"] });
  const result = rankSimilarStations(
    baseInput({
      pool: [similar, plain],
      preferredLanguages: ["hindi"],
      feedback: { missing: "more" },
      feedbackStations: { missing: missingFromPool },
    }),
  );
  assert.equal(result.stations[0].id, "similar");
  assert.match(result.reasons.similar, /Similar to Bollywood Masala FM/);
});

test("song history flips the basis to history only when real history exists", () => {
  const pool = [
    makeStation("english", { name: "English Top 40", languages: ["english"] }),
    makeStation("tamil", { name: "Tamil Gold", languages: ["tamil"] }),
  ];
  const result = rankSimilarStations(
    baseInput({ pool, preferredLanguages: ["hindi"], songLanguages: ["tamil"], hasSongHistory: true }),
  );
  assert.equal(result.tasteSource, "history");
  assert.match(result.basis, /Based on your listening history/);
  assert.equal(result.stations[0].id, "tamil");
});
