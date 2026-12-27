/**
 * Tests for the phone Home featured carousel:
 * real-user cards, queue rotation, and the three-copy infinite loop math.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  buildFeaturedCards,
  dedupeFeaturedTracks,
  loopCorrection,
  nearestCentredIndex,
  queueFromFeaturedTracks,
  wrapFeaturedIndex,
} = require("../.tmp-carousel/featuredCarousel.js");

const TRACKS = Array.from({ length: 7 }, (_, index) => ({
  id: `track-${index}`,
  title: `Song ${index + 1}`,
  artist: `Artist ${index + 1}`,
  album: "Album",
  coverUrl: `https://i.ytimg.com/vi/video-${index}/hqdefault.jpg`,
  duration: 180,
}));

test("featured cards come from the supplied user tracks, deduped and in priority order", () => {
  const input = [TRACKS[3], TRACKS[0], TRACKS[3], TRACKS[1], TRACKS[2]];
  const cards = buildFeaturedCards(input, (track) => track.coverUrl, 4);

  assert.equal(dedupeFeaturedTracks(input).length, 4);
  assert.deepEqual(
    cards.map((card) => card.title),
    ["Song 4", "Song 1", "Song 2", "Song 3"],
  );
  assert.deepEqual(
    cards.map((card) => card.trackIndex),
    [0, 1, 2, 3],
  );
  assert.equal(cards[0].by, "Artist 4");
  assert.equal(cards[0].cover, TRACKS[3].coverUrl);
});

test("a card starts its queue on its own song and wraps past the end", () => {
  const queue = queueFromFeaturedTracks(TRACKS, 5, 4);
  assert.deepEqual(
    queue.map((track) => track.id),
    ["track-5", "track-6", "track-0", "track-1"],
  );
  assert.deepEqual(
    queueFromFeaturedTracks(TRACKS, -1, 2).map((track) => track.id),
    ["track-6", "track-0"],
  );
  assert.deepEqual(queueFromFeaturedTracks([], 0), []);
});

test("logical indices wrap in both directions", () => {
  assert.equal(wrapFeaturedIndex(5, 5), 0);
  assert.equal(wrapFeaturedIndex(-1, 5), 4);
  assert.equal(wrapFeaturedIndex(-6, 5), 4);
  assert.equal(wrapFeaturedIndex(2, 0), 0);
});

test("outer copies fold back into the middle copy of the three-copy strip", () => {
  assert.equal(loopCorrection(2, 5), 5, "first copy shifts forward one set");
  assert.equal(loopCorrection(7, 5), 0, "middle copy needs no shift");
  assert.equal(loopCorrection(11, 5), -5, "last copy shifts back one set");
  assert.equal(loopCorrection(5, 5), 0, "start of middle copy is stable");
  assert.equal(loopCorrection(10, 5), -5, "start of last copy folds back too");
});

test("the centred slide is chosen by distance to the viewport centre", () => {
  const centres = [10, 100, 190, 280];
  assert.equal(nearestCentredIndex(centres, 205), 2);
  assert.equal(nearestCentredIndex(centres, 0), 0);
  assert.equal(nearestCentredIndex([], 100), 0);
});

test("new mobile Home wires personalised tracks into the looping strip", () => {
  const home = fs.readFileSync(
    path.resolve(__dirname, "../src/components/home/MobileHome.tsx"),
    "utf8",
  );
  assert.match(home, /section: "for-you"/, "account taste profile is fetched");
  assert.match(home, /buildFeaturedCards\(/, "cards are built from real tracks");
  assert.match(home, /\[\.\.\.cards, \.\.\.cards, \.\.\.cards\]/, "three copies make the loop");
  assert.match(home, /loopCorrection\(/, "outer copies fold back seamlessly");
  assert.match(home, /prefers-reduced-motion/, "motion setting is respected");
  assert.doesNotMatch(home, /const FEATURED_CARDS/, "static editorial cards are gone");
});
