/**
 * Objective tests for the seed-first Smart Queue.
 *
 * Compiles the pure modules first (see package.json "test:queue"); these tests
 * never touch the network, the DB or React.
 *
 *   node --test tests/queueSeeds.test.cjs
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const junk = require("../.tmp-queue/junkFilter.js");
const slots = require("../.tmp-queue/queueSlots.js");
const config = require("../.tmp-queue/config.js");

/** Minimal TrackFeature factory. */
function feature(id, overrides = {}) {
  return {
    songId: id,
    youtubeId: overrides.youtubeId === undefined ? `vid_${id}` : overrides.youtubeId,
    title: overrides.title || `Title ${id}`,
    artist: overrides.artist || `Artist ${id}`,
    artistKey: overrides.artistKey || `artist-${id}`,
    album: "",
    albumKey: "",
    coverUrl: "",
    genre: overrides.genre === undefined ? null : overrides.genre,
    language: overrides.language === undefined ? null : overrides.language,
    duration: overrides.duration === undefined ? 210 : overrides.duration,
  };
}

// ── 1. Junk filter: whole-word only ─────────────────────────────────────────
test("junk: whole-word test/sample are junk, substrings are not", () => {
  const keep = [
    "Greatest Hits",
    "Latest Songs",
    "Attest",
    "Contest Winner",
    "Sampler Pack", // "sampler" is one word, not "sample"
  ];
  for (const title of keep) {
    assert.equal(junk.isJunkItem({ title, duration: 210 }), false, `"${title}" must pass`);
  }

  const drop = ["Test Song", "my test", "sample", "Sample Track", "TEST"];
  for (const title of drop) {
    assert.equal(junk.isJunkItem({ title, duration: 210 }), true, `"${title}" must be junk`);
  }
});

test("junk: short known durations are junk, unknown (0) is not", () => {
  assert.equal(junk.isJunkItem({ title: "Real Song", duration: 45 }), true);
  assert.equal(junk.isJunkItem({ title: "Real Song", duration: 60 }), false);
  assert.equal(junk.isJunkItem({ title: "Real Song", duration: 0 }), false);
  assert.equal(junk.isJunkItem({ title: "Real Song", duration: 210 }), false);
});

// ── 2. Slot order: seed ×5, bridge ×5, profile … ────────────────────────────
test("slots: 5 seed, then 5 bridge, then profile; bridge needs a known genre", () => {
  const seed = feature("seedSong", {
    youtubeId: "seedVid",
    artist: "Seed Artist",
    artistKey: "seed-artist",
    genre: "hiphop",
    language: "en",
  });

  const seedCandidates = ["s1", "s2", "s3", "s4", "s5", "s6", "s7"].map((id) =>
    feature(id, { genre: "hiphop", artist: `Seed Peer ${id}`, artistKey: `peer-${id}` }),
  );

  // Ineligible candidates come FIRST so a buggy builder would pick them.
  const bridgeCandidates = [
    feature("b-unknown", { genre: null, artistKey: "b-unknown-artist" }),
    feature("b-wrong", { genre: "pop", artistKey: "b-wrong-artist" }),
    feature("b-same-artist", { genre: "hiphop", artistKey: "seed-artist" }),
    feature("b-top-taste", { genre: "hiphop", artistKey: "top-taste-artist" }),
    feature("b1", { genre: "hiphop", artistKey: "b1-artist" }),
    feature("b2", { genre: "hiphop", artistKey: "b2-artist" }),
    feature("b3", { genre: "hiphop", artistKey: "b3-artist" }),
    feature("b4", { genre: "hiphop", artistKey: "b4-artist" }),
    feature("b5", { genre: "hiphop", artistKey: "b5-artist" }),
    feature("b6", { genre: "hiphop", artistKey: "b6-artist" }),
  ];

  const profileCandidates = ["p1", "p2", "p3"].map((id) =>
    feature(id, { genre: "bollywood", artistKey: `${id}-artist` }),
  );

  const picks = slots.selectQueueSlots({
    seed,
    seedCandidates,
    bridgeCandidates,
    profileCandidates,
    topTasteArtistKeys: new Set(["top-taste-artist"]),
    seedSlots: config.QUEUE_SLOTS.SEED_SLOTS,
    bridgeSlots: config.QUEUE_SLOTS.BRIDGE_SLOTS,
    totalLimit: 12,
  });

  assert.deepEqual(
    picks.map((pick) => pick.source),
    ["seed", "seed", "seed", "seed", "seed", "bridge", "bridge", "bridge", "bridge", "bridge", "profile", "profile"],
  );

  const seedPicks = picks.filter((pick) => pick.source === "seed");
  assert.equal(seedPicks.length, 5);
  assert.ok(seedPicks.every((pick) => !pick.feature.songId.startsWith("b-")));

  const bridgeIds = picks.filter((pick) => pick.source === "bridge").map((pick) => pick.feature.songId);
  assert.deepEqual(bridgeIds, ["b1", "b2", "b3", "b4", "b5"]);
  for (const id of bridgeIds) {
    assert.ok(!id.startsWith("b-"), `ineligible bridge candidate ${id} leaked in`);
  }

  const bridgeFeatures = picks.filter((pick) => pick.source === "bridge").map((pick) => pick.feature);
  assert.ok(bridgeFeatures.every((f) => f.genre === "hiphop"));
  assert.ok(bridgeFeatures.every((f) => f.artistKey !== "seed-artist"));
  assert.ok(bridgeFeatures.every((f) => f.artistKey !== "top-taste-artist"));
});

test("slots: the seed song itself is never queued", () => {
  const seed = feature("seedSong", { youtubeId: "seedVid", artistKey: "seed-artist", genre: "hiphop" });
  const picks = slots.selectQueueSlots({
    seed,
    seedCandidates: [seed, feature("s1", { genre: "hiphop" })],
    bridgeCandidates: [],
    profileCandidates: [],
    seedSlots: 5,
    bridgeSlots: 5,
    totalLimit: 12,
  });
  assert.ok(!picks.some((pick) => pick.feature.songId === "seedSong"));
});

// ── 3. Shift gate: only plays OUTSIDE the seed cluster open it ───────────────
test("gate: seed-cluster plays never open it, two outside plays do", () => {
  // Seed context = hip-hop; its cluster holds the seed and its peers.
  const seedCluster = new Set(["seedSong", "seedVid", "s1", "s2", "s3", "s4"]);

  // Two seed-cluster plays -> weight 0 -> no re-rank.
  const clusterRecent = ["s1", "s2", "s3"];
  assert.equal(slots.shiftWeight(clusterRecent, seedCluster), 0);
  assert.equal(slots.shouldShiftProfile(clusterRecent, seedCluster), false);

  // One Bollywood play after a hip-hop seed -> 1.0 -> still no re-rank.
  assert.equal(slots.shiftWeight(["bolly1", "seedSong", "s1"], seedCluster), 1.0);
  assert.equal(slots.shouldShiftProfile(["bolly1", "seedSong", "s1"], seedCluster), false);

  // Two Bollywood plays -> 1.0 + 0.6 = 1.6 -> re-rank.
  assert.ok(Math.abs(slots.shiftWeight(["bolly1", "bolly2"], seedCluster) - 1.6) < 1e-9);
  assert.equal(slots.shouldShiftProfile(["bolly1", "bolly2"], seedCluster), true);

  // Weights follow recency: newest 1.0, then 0.6, then 0.3.
  assert.ok(Math.abs(slots.shiftWeight(["x", "y", "z"], new Set()) - 1.9) < 1e-9);
});
