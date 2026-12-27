const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isIndianPodcastShow,
  scorePodcastShow,
  rankPodcastShows,
  buildMadeForYouShelf,
} = require("../.tmp-carousel/podcastRecommend.js");

test("Raj Shamani / BeerBiceps read as Indian podcasters", () => {
  assert.equal(isIndianPodcastShow({ title: "Figuring Out with Raj Shamani", author: "Raj Shamani" }), true);
  assert.equal(isIndianPodcastShow({ title: "The Ranveer Show", author: "Ranveer Allahbadia" }), true);
  assert.equal(isIndianPodcastShow({ title: "Crime Junkie", author: "audiochuck" }), false);
});

test("Indian shows rank ahead of global shows with no signals", () => {
  const shows = [
    { title: "Crime Junkie", author: "audiochuck" },
    { title: "Figuring Out with Raj Shamani", author: "Raj Shamani" },
    { title: "The Daily", author: "The New York Times" },
  ];
  const ranked = rankPodcastShows(shows, {});
  assert.equal(ranked[0].author, "Raj Shamani");
});

test("search query match beats generic Indian boost", () => {
  const signals = { queries: ["raj shamani"] };
  const rajScore = scorePodcastShow({ title: "Figuring Out", author: "Raj Shamani" }, signals);
  const otherScore = scorePodcastShow({ title: "Crime Junkie", author: "audiochuck" }, signals);
  assert.ok(rajScore > otherScore);
});

test("Made for you only includes personal matches, not bare Indian boost", () => {
  const shows = [
    { title: "Figuring Out", author: "Raj Shamani" },
    { title: "Crime Junkie", author: "audiochuck" },
  ];
  assert.deepEqual(buildMadeForYouShelf(shows, {}), []);
  const made = buildMadeForYouShelf(shows, { queries: ["raj shamani"] });
  assert.equal(made[0].author, "Raj Shamani");
});
