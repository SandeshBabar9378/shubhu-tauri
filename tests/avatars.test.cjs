const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MAX_AVATAR_COLLECTION,
  buildAvatarUrl,
  createRandomAvatar,
  defaultAvatarUrl,
  normalizeAvatarCollection,
  sanitizeAvatar,
} = require("../.tmp-avatars/avatars.js");

test("buildAvatarUrl is deterministic and uses the Lorelei HTTP API", () => {
  const a = buildAvatarUrl({ style: "lorelei", seed: "abc 123", options: {} });
  const b = buildAvatarUrl({ style: "lorelei", seed: "abc 123", options: {} });
  assert.equal(a, b);
  assert.match(a, /^https:\/\/api\.dicebear\.com\/10\.x\/lorelei\/svg\?/);
  assert.match(a, /seed=abc%20123/);
});

test("buildAvatarUrl keeps supported options and drops unknown ones", () => {
  const url = buildAvatarUrl({
    style: "lorelei",
    seed: "s1",
    options: { flip: "horizontal", madeUpOption: "x" },
  });
  assert.match(url, /flip=horizontal/);
  assert.doesNotMatch(url, /madeUpOption/);
});

test("defaultAvatarUrl always returns a Lorelei URL", () => {
  assert.match(defaultAvatarUrl("device_1"), /\/lorelei\/svg\?seed=device_1$/);
});

test("sanitizeAvatar rejects an empty seed and normalises the style", () => {
  assert.equal(sanitizeAvatar({ seed: "   " }), null);
  assert.equal(sanitizeAvatar(null), null);
  const avatar = sanitizeAvatar({ id: "av_1", style: "bottts", seed: "seed-1" });
  assert.equal(avatar.style, "lorelei");
  assert.equal(avatar.seed, "seed-1");
});

test("normalizeAvatarCollection caps at six and removes duplicate seeds", () => {
  const input = Array.from({ length: 9 }, (_, i) => ({ seed: `seed-${i % 7}` }));
  const collection = normalizeAvatarCollection(input);
  assert.equal(collection.length, MAX_AVATAR_COLLECTION);
  const seeds = new Set(collection.map((item) => item.seed));
  assert.equal(seeds.size, collection.length);
});

test("normalizeAvatarCollection accepts stored JSON text and bad data", () => {
  assert.deepEqual(normalizeAvatarCollection("not json"), []);
  assert.deepEqual(normalizeAvatarCollection(null), []);
  const parsed = normalizeAvatarCollection(JSON.stringify([{ seed: "a" }, { seed: "a" }]));
  assert.equal(parsed.length, 1);
});

test("createRandomAvatar gives a new seed on every call", () => {
  const seeds = new Set(Array.from({ length: 20 }, () => createRandomAvatar().seed));
  assert.equal(seeds.size, 20);
});
