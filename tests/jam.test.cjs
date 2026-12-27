"use strict";

/**
 * Listening Party (Jam) pure helpers: room code generation, rotation clock,
 * action validation, capability scoping and drift maths.
 *
 * Run with `npm run test:jam`.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const jam = require("../.tmp-jam/jam.js");

test("party codes are exactly six digits", () => {
  const seen = new Set();
  for (let i = 0; i < 5000; i += 1) {
    const code = jam.generateRoomCode();

    assert.match(code, jam.ROOM_CODE_PATTERN, `bad code: ${code}`);
    assert.equal(code.length, 6);
    assert.match(code, /^[0-9]{6}$/, `not a number: ${code}`);
    assert.equal(jam.normaliseRoomCode(code), code);

    seen.add(code);
  }
  // 5000 draws from one million: a few repeats are normal, thousands are not.
  assert.ok(seen.size > 4980, `unexpected collisions: ${5000 - seen.size}`);
});

test("a party code contains no letters", () => {
  assert.equal(jam.ROOM_CODE_ALPHABET, "0123456789");
  for (let i = 0; i < 500; i += 1) {
    assert.ok(!/[A-Za-z]/.test(jam.generateRoomCode()));
  }
});

test("code input ignores spaces and dashes", () => {
  assert.equal(jam.normaliseRoomCode("123456"), "123456");
  assert.equal(jam.normaliseRoomCode(" 123-456 "), "123456");
  assert.equal(jam.normaliseRoomCode("12 34 56"), "123456");
  assert.equal(jam.normaliseRoomCode("000000"), "000000");
});

test("malformed party codes are rejected", () => {
  const rejects = [
    "",
    "12345",        // too short
    "1234567",      // too long
    "12345A",       // letter
    "ABC123",       // letters
    "12#456",
    "12 34!",
    null,
    undefined,
    123456,
    {},
  ];
  for (const value of rejects) {
    assert.equal(jam.normaliseRoomCode(value), null, `accepted ${String(value)}`);
    assert.equal(jam.isValidRoomCode(value), false);
  }
});

test("rotation clock uses fixed 10-minute slots by default", () => {
  assert.equal(jam.ROOM_CODE_SLOT_SECONDS, 600);
  const slotLength = jam.ROOM_CODE_SLOT_SECONDS * 1000;
  const base = 1_800_000_000_000;
  const first = jam.roomCodeSlot(base);
  assert.equal(jam.roomCodeSlot(base + slotLength - 1), first, "same slot just before the boundary");
  assert.equal(jam.roomCodeSlot(base + slotLength), first + 1, "new slot at the boundary");
  assert.equal(jam.roomCodeExpiresAt(first), (first + 1) * slotLength);
  assert.equal(jam.roomCodeExpiresAt(first) - base, slotLength);
});

test("playback target advances while playing and freezes while paused", () => {
  const now = 1_000_000;
  assert.equal(jam.playbackTargetSeconds(30, now - 5000, true, now), 35);
  assert.equal(jam.playbackTargetSeconds(30, now - 5000, false, now), 30);
  // A clock that runs backwards never yields negative elapsed time.
  assert.equal(jam.playbackTargetSeconds(30, now + 5000, true, now), 30);
});

test("an empty party never pauses a song it does not own", () => {
  // Pressing Play in a party with no committed track used to call togglePlay
  // and pause the listener's own music. This is the decision that prevented it.
  assert.equal(
    jam.shouldStopForEmptyParty({ ownedTrackId: null, localTrackId: "mine", localIsPlaying: true }),
    false,
  );
  // Clearing the queue while the party's own track plays does stop it.
  assert.equal(
    jam.shouldStopForEmptyParty({ ownedTrackId: "party", localTrackId: "party", localIsPlaying: true }),
    true,
  );
  assert.equal(
    jam.shouldStopForEmptyParty({ ownedTrackId: "party", localTrackId: "party", localIsPlaying: false }),
    false,
  );
  // A different local song is never stopped by the party.
  assert.equal(
    jam.shouldStopForEmptyParty({ ownedTrackId: "party", localTrackId: "other", localIsPlaying: true }),
    false,
  );
});

test("drift correction only fires beyond the audible threshold", () => {
  assert.equal(jam.shouldSeek(10, 10.2), false);   // 200 ms
  assert.equal(jam.shouldSeek(10, 11.4), false);   // 1400 ms
  assert.equal(jam.shouldSeek(10, 11.6), true);    // 1600 ms
  assert.equal(jam.shouldSeek(12, 10), true);      // behind
});

test("display names are trimmed, collapsed and length-checked", () => {
  assert.equal(jam.normaliseDisplayName("  Ayaan  "), "Ayaan");
  assert.equal(jam.normaliseDisplayName("Ayaan\n\t Khan"), "Ayaan Khan");
  assert.equal(jam.normaliseDisplayName("A"), null);
  assert.equal(jam.normaliseDisplayName("   "), null);
  assert.equal(jam.normaliseDisplayName(null), null);
  const long = "x".repeat(100);
  assert.equal(jam.normaliseDisplayName(long).length, jam.JAM_MAX_NAME_LENGTH);
  assert.equal(jam.normaliseDisplayName("\u0000Ayaan\u0007"), "Ayaan");
});

test("chat bodies are sanitised and bounded", () => {
  assert.equal(jam.normaliseJamMessage("  hey  "), "hey");
  assert.equal(jam.normaliseJamMessage(""), null);
  assert.equal(jam.normaliseJamMessage("x".repeat(900)).length, jam.JAM_MAX_MESSAGE_LENGTH);
  assert.equal(jam.normaliseJamMessage("a\u0000b"), "a b");
});

test("tracks must be playable and queues de-duplicate", () => {
  const good = {
    id: "dQw4w9WgXcQ",
    title: "Song",
    artist: "Artist",
    album: "Album",
    coverUrl: "https://example.com/art.jpg",
    duration: 213.6,
  };
  const track = jam.cleanJamTrack(good);
  assert.equal(track.id, "dQw4w9WgXcQ");
  assert.equal(track.youtubeId, "dQw4w9WgXcQ");
  assert.equal(track.duration, 214);
  assert.equal(track.queueSource, "manual");

  assert.equal(jam.cleanJamTrack({ ...good, id: "", title: "x" }), null);
  assert.equal(jam.cleanJamTrack({ ...good, id: "too-long-to-be-a-video-id", youtubeId: undefined }), null);
  assert.equal(jam.cleanJamTrack({ id: "abc", title: "", artist: "A" }), null);

  const queue = jam.cleanJamQueue([
    good,
    { ...good, id: "aaaaaaaaaaa" },
    { ...good, id: "dQw4w9WgXcQ" }, // duplicate
    { nonsense: true },
  ]);
  assert.deepEqual(queue.map((t) => t.id), ["dQw4w9WgXcQ", "aaaaaaaaaaa"]);

  const capped = jam.cleanJamQueue(
    Array.from({ length: 120 }, (_, i) => ({ ...good, id: `v${String(i).padStart(10, "0")}` })),
    5,
  );
  assert.equal(capped.length, 5);
});

test("jam actions validate the wire format", () => {
  const ok = (raw) => {
    const parsed = jam.normaliseJamAction(raw);
    assert.ok(parsed.action, `expected a valid action, got ${JSON.stringify(parsed)}`);
    return parsed.action;
  };
  const bad = (raw) => {
    const parsed = jam.normaliseJamAction(raw);
    assert.ok(parsed.error, `expected an error, got ${JSON.stringify(parsed)}`);
    return parsed.error;
  };

  assert.deepEqual(ok({ type: "play", expectedVersion: 3 }), { type: "play", expectedVersion: 3 });
  assert.deepEqual(ok({ type: "pause", expectedVersion: 0 }), { type: "pause", expectedVersion: 0 });
  assert.deepEqual(ok({ type: "seek", position: 42.6, expectedVersion: 1 }), {
    type: "seek",
    position: 43,
    expectedVersion: 1,
  });
  assert.deepEqual(ok({ type: "next", expectedVersion: 2, expectedTrackId: "abc" }), {
    type: "next",
    expectedVersion: 2,
    expectedTrackId: "abc",
  });
  assert.deepEqual(ok({ type: "trackEnded", expectedTrackId: "abc" }), {
    type: "trackEnded",
    expectedTrackId: "abc",
  });

  bad({ type: "play" });
  bad({ type: "play", expectedVersion: -1 });
  bad({ type: "play", expectedVersion: 1.5 });
  bad({ type: "seek", position: -3, expectedVersion: 1 });
  bad({ type: "seek", expectedVersion: 1 });
  bad({ type: "trackEnded" });
  bad({ type: "playTrack", expectedVersion: 1 });
  bad({ type: "enqueue", expectedVersion: 1, track: { id: "x" } });
  bad({ type: "removeFromQueue", expectedVersion: 1, index: -1 });
  bad({ type: "moveQueueItem", expectedVersion: 1, from: 0 });
  bad({ type: "setLocked", expectedVersion: 1, locked: "yes" });
  bad({ type: "teleport", expectedVersion: 1 });
  bad(null);
  bad("play");
});

test("enqueue keeps an optional insertion point", () => {
  const parsed = jam.normaliseJamAction({
    type: "enqueue",
    expectedVersion: 4,
    position: 0,
    track: {
      id: "aaaaaaaaaaa",
      title: "T",
      artist: "A",
      album: "",
      coverUrl: "",
      duration: 1,
    },
  });
  assert.ok(parsed.action);
  assert.equal(parsed.action.position, 0);
  assert.equal(parsed.action.track.youtubeId, "aaaaaaaaaaa");
});

test("every member token is subscribe-only, host included", () => {
  const capabilities = jam.buildAblyCapabilities("jam_0123456789abcdef");
  for (const [channel, caps] of Object.entries(capabilities)) {
    assert.ok(!caps.includes("publish"), `${channel} must not be publishable by clients`);
  }
  assert.deepEqual(capabilities["jam:jam_0123456789abcdef:presence"], ["subscribe", "presence"]);
  assert.deepEqual(capabilities["jam:jam_0123456789abcdef:playback"], ["subscribe"]);
  assert.equal(Object.keys(capabilities).length, 4);
});

test("jam ids are validated", () => {
  assert.equal(jam.isValidJamId("jam_0123456789abcdef"), true);
  assert.equal(jam.isValidJamId("jam_0123"), false);
  assert.equal(jam.isValidJamId("0123456789abcdef"), false);
  assert.equal(jam.isValidJamId(null), false);
});
