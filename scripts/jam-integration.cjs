/**
 * Integration check for the Jam server module against the configured Postgres.
 * Creates throwaway parties and identities, exercises every path, then deletes
 * everything it made. Run with: node --env-file=.env scripts/jam-integration.cjs
 *
 * Not part of `npm test` (it needs a live database).
 */
"use strict";

const path = require("node:path");
const Module = require("node:module");

const OUT = path.join(__dirname, "..", ".tmp-jamsrv");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (typeof request === "string" && request.startsWith("@/")) {
    request = path.join(OUT, request.slice(2));
  }
  return originalResolve.call(this, request, ...rest);
};

const assert = require("node:assert/strict");
const jam = require("../.tmp-jamsrv/lib/jam.js");
const db = require("../.tmp-jamsrv/lib/db.js");
const server = require("../.tmp-jamsrv/lib/jamServer.js");

const stamp = Date.now().toString(36);
const HOST = `device_jamhost${stamp}`;
const GUEST = `device_jamguest${stamp}`;
const GUEST2 = `device_jamother${stamp}`;
const created = [];
const profiles = [];

const TRACK = {
  id: "dQw4w9WgXcQ",
  title: "Integration Song",
  artist: "Test Artist",
  album: "Test Album",
  coverUrl: "https://example.com/a.jpg",
  duration: 213,
  youtubeId: "dQw4w9WgXcQ",
};
const TRACK2 = {
  id: "9bZkp7q19f0",
  title: "Second Song",
  artist: "Test Artist",
  album: "Test Album",
  coverUrl: "https://example.com/b.jpg",
  duration: 252,
  youtubeId: "9bZkp7q19f0",
};

let step = 0;
function ok(label) {
  step += 1;
  console.log(`  ✓ ${step}. ${label}`);
}

(async () => {
  console.log("Jam integration check\n");
  await db.query("SELECT 1");

  const hostProfile = await server.ensureProfile(HOST);
  profiles.push(HOST);
  const guestProfile = await server.ensureProfile(GUEST);
  profiles.push(GUEST);
  await server.ensureProfile(GUEST2);
  profiles.push(GUEST2);
  assert.ok(hostProfile.displayName.length >= 2);
  ok("guest profiles are created without sign-up");

  const createdJam = await server.createJam(
    { userId: HOST, displayName: hostProfile.displayName, avatar: hostProfile.avatar },
    "Integration Party",
  );
  created.push(createdJam.jamId);
  assert.match(createdJam.code.code, jam.ROOM_CODE_PATTERN);
  ok(`createJam issued party code ${createdJam.code.code}`);

  // Unique per active room.
  const second = await server.createJam({ userId: GUEST2, displayName: guestProfile.displayName, avatar: null }, null);
  created.push(second.jamId);
  assert.notEqual(second.code.code, createdJam.code.code);
  ok("two active rooms never share a code");

  const hostSnap = await server.getSnapshot(createdJam.jamId, HOST);
  assert.equal(hostSnap.members.length, 1);
  assert.equal(jam.normaliseRoomCode(hostSnap.roomCode), createdJam.code.code);
  assert.equal(hostSnap.version, 0);
  assert.equal(hostSnap.queue.length, 0);
  ok("host snapshot carries the code, membership and version");

  const guestSnapPre = await server.getSnapshot(createdJam.jamId, GUEST);
  assert.equal(guestSnapPre.roomCode, createdJam.code.code, "every member shares the code");
  ok("guests see the same party code");

  // Join accepts stray spaces and dashes.
  const normalized = jam.normaliseRoomCode(` ${createdJam.code.code.slice(0, 3)}-${createdJam.code.code.slice(3)} `);
  const joined = await server.joinJam({
    code: normalized,
    userId: GUEST,
    displayName: "Guest One",
    avatar: guestProfile.avatar,
  });
  assert.equal(joined.ok, true);
  ok("guest joins with a padded, dashed code");

  const afterJoin = await server.getSnapshot(createdJam.jamId, HOST);
  assert.equal(afterJoin.members.length, 2);
  assert.equal(afterJoin.members[1].displayName, "Guest One");
  ok("member list reflects the join with the chosen party name");

  // Wrong code is a 404, never a hint.
  const wrong = await server.joinJam({ code: "999999", userId: GUEST2, displayName: "Nope", avatar: null });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.status, 404);
  ok("an unknown code is rejected");

  // Host is re-joining their own party as host, not guest.
  const rejoin = await server.joinJam({
    code: createdJam.code.code,
    userId: HOST,
    displayName: "Host Again",
    avatar: null,
  });
  assert.equal(rejoin.ok, true);
  assert.equal(rejoin.member.role, "host");
  ok("host stays host when rejoining");

  // ── Actions ────────────────────────────────────────────────────────────────
  const enqueue = await server.applyJamAction(createdJam.jamId, HOST, {
    type: "enqueue",
    track: TRACK,
    expectedVersion: 0,
  });
  assert.equal(enqueue.ok, true);
  assert.equal(enqueue.patch.version, 1);
  assert.equal(enqueue.patch.queue.length, 1);
  assert.equal(enqueue.patch.playback.trackId, TRACK.id);
  assert.equal(enqueue.patch.playback.isPlaying, true);
  ok("enqueue commits under the row lock and starts playback");

  const stale = await server.applyJamAction(createdJam.jamId, GUEST, {
    type: "enqueue",
    track: TRACK2,
    expectedVersion: 0,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "conflict");
  assert.equal(stale.patch.version, 1);
  ok("a stale expectedVersion returns the current state instead of applying");

  const guestEnqueue = await server.applyJamAction(createdJam.jamId, GUEST, {
    type: "enqueue",
    track: TRACK2,
    expectedVersion: 1,
  });
  assert.equal(guestEnqueue.ok, true);
  assert.equal(guestEnqueue.patch.queue.length, 2);
  ok("a guest can add to the shared queue");

  const dupe = await server.applyJamAction(createdJam.jamId, GUEST, {
    type: "enqueue",
    track: TRACK,
    expectedVersion: 2,
  });
  assert.equal(dupe.ok, false);
  assert.equal(dupe.code, "invalid");
  ok("duplicate tracks are refused");

  const seek = await server.applyJamAction(createdJam.jamId, GUEST, {
    type: "seek",
    position: 42.7,
    expectedVersion: 2,
  });
  assert.equal(seek.ok, true);
  assert.equal(seek.patch.playback.positionSeconds, 43);
  ok("seek clamps and rounds the position");

  const paused = await server.applyJamAction(createdJam.jamId, GUEST, {
    type: "pause",
    expectedVersion: 3,
  });
  assert.equal(paused.ok, true);
  assert.equal(paused.patch.playback.isPlaying, false);
  ok("pause freezes the committed playhead");

  const doubleAdvance = await server.applyJamAction(createdJam.jamId, GUEST, {
    type: "trackEnded",
    expectedTrackId: TRACK.id,
  });
  assert.equal(doubleAdvance.ok, true);
  assert.equal(doubleAdvance.patch.playback.trackId, TRACK2.id);
  ok("trackEnded advances to the next queued song");

  const secondEnd = await server.applyJamAction(createdJam.jamId, GUEST, {
    type: "trackEnded",
    expectedTrackId: TRACK.id,
  });
  assert.equal(secondEnd.ok, false);
  assert.equal(secondEnd.code, "conflict");
  ok("a second tracker of the same ending cannot double-skip");

  const move = await server.applyJamAction(createdJam.jamId, HOST, {
    type: "moveQueueItem",
    from: 1,
    to: 0,
    expectedVersion: 5,
  });
  assert.equal(move.ok, true);
  assert.equal(move.patch.queue[0].id, TRACK2.id);
  ok("queue reorder is index-safe under version control");

  // ── Party lock ────────────────────────────────────────────────────────────
  const guestLock = await server.applyJamAction(createdJam.jamId, GUEST, {
    type: "setLocked",
    locked: true,
    expectedVersion: 6,
  });
  assert.equal(guestLock.ok, false);
  assert.equal(guestLock.code, "forbidden");
  ok("only the host can lock the party");

  const lock = await server.applyJamAction(createdJam.jamId, HOST, {
    type: "setLocked",
    locked: true,
    expectedVersion: 6,
  });
  assert.equal(lock.ok, true);
  assert.equal(lock.patch.settings.locked, true);

  const lockedCode = await server.ensureRoomCode(createdJam.jamId);
  const lockedJoin = await server.joinJam({
    code: lockedCode.code,
    userId: GUEST2,
    displayName: "Too Late",
    avatar: null,
  });
  assert.equal(lockedJoin.ok, false);
  assert.equal(lockedJoin.status, 403);
  ok("a locked party refuses a newcomer even with the right code");

  const guestStillActs = await server.applyJamAction(createdJam.jamId, GUEST, {
    type: "next",
    expectedVersion: 7,
    expectedTrackId: TRACK2.id,
  });
  assert.equal(guestStillActs.ok, true);
  ok("a guest can still change the music in a locked party");

  const unlock = await server.applyJamAction(createdJam.jamId, HOST, {
    type: "setLocked",
    locked: false,
    expectedVersion: 8,
  });
  assert.equal(unlock.ok, true);
  ok("the host can open the party again");

  // ── Chat ───────────────────────────────────────────────────────────────────
  const message = await server.addMessage(createdJam.jamId, GUEST, "hello from the integration test");
  assert.equal(message.displayName, "Guest One");
  const chatSnap = await server.getSnapshot(createdJam.jamId, HOST);
  assert.equal(chatSnap.messages.at(-1).body, "hello from the integration test");
  ok("chat is persisted before it is broadcast");

  // ── Rotation ───────────────────────────────────────────────────────────────
  const beforeRotate = await server.ensureRoomCode(createdJam.jamId);
  // Pretend the 5-minute window has passed.
  await db.query("UPDATE jam_codes SET slot = slot - 2 WHERE jam_id = $1", [createdJam.jamId]);
  const afterRotate = await server.ensureRoomCode(createdJam.jamId);
  assert.notEqual(afterRotate.code, beforeRotate.code);
  assert.match(afterRotate.code, jam.ROOM_CODE_PATTERN);
  assert.match(afterRotate.code, /^[0-9]{6}$/);
  ok("a new slot issues a new code");

  const oldCode = await server.joinJam({
    code: beforeRotate.code,
    userId: GUEST2,
    displayName: "Late Guest",
    avatar: null,
  });
  assert.equal(oldCode.ok, false, "the previous code must stop working immediately");
  assert.equal(oldCode.status, 404);
  ok("the previous code is dead the moment the new one is issued");

  const newCode = await server.joinJam({
    code: afterRotate.code,
    userId: GUEST2,
    displayName: "Late Guest",
    avatar: null,
  });
  assert.equal(newCode.ok, true);
  ok("existing and new members join with the current code");

  const stillIn = await server.getSnapshot(createdJam.jamId, GUEST);
  assert.ok(stillIn.members.some((m) => m.userId === GUEST), "rotation must not drop members");
  ok("rotation keeps every existing member connected");

  // ── Kick ───────────────────────────────────────────────────────────────────
  const codeBeforeKick = await server.ensureRoomCode(createdJam.jamId);
  const kicked = await server.kickMember(createdJam.jamId, HOST, GUEST);
  assert.equal(kicked.ok, true);
  const codeAfterKick = await server.ensureRoomCode(createdJam.jamId);
  assert.notEqual(codeAfterKick.code, codeBeforeKick.code);
  ok("kicking rotates the code so the removed guest cannot rejoin");

  const rejoinKicked = await server.joinJam({
    code: codeAfterKick.code,
    userId: GUEST,
    displayName: "Sneaky",
    avatar: null,
  });
  assert.equal(rejoinKicked.ok, false);
  assert.equal(rejoinKicked.status, 403);
  ok("a kicked identity is refused even with a valid code");

  const kickedAction = await server.applyJamAction(createdJam.jamId, GUEST, {
    type: "play",
    expectedVersion: 9,
  });
  assert.equal(kickedAction.ok, false);
  assert.equal(kickedAction.code, "forbidden");
  ok("a kicked identity cannot act");

  // ── End ────────────────────────────────────────────────────────────────────
  const wrongEnd = await server.endJam(createdJam.jamId, GUEST2);
  assert.equal(wrongEnd.ok, false);
  ok("only the host can end the party");

  const ended = await server.endJam(createdJam.jamId, HOST);
  assert.equal(ended.ok, true);
  const afterEnd = await server.applyJamAction(createdJam.jamId, HOST, {
    type: "play",
    expectedVersion: 9,
  });
  assert.equal(afterEnd.ok, false);
  assert.equal(afterEnd.code, "ended");
  ok("an ended party refuses every action");

  const activeForHost = await server.getActiveJamForUser(HOST);
  assert.equal(activeForHost, null);
  ok("an ended party no longer shows as active");

  console.log(`\nAll ${step} integration checks passed.`);
})().catch((err) => {
  console.error("\n✖ Integration check failed:", err);
  process.exitCode = 1;
}).finally(async () => {
  try {
    for (const id of created) {
      await db.query("DELETE FROM jams WHERE id = $1", [id]);
    }
    for (const userId of profiles) {
      await db.query("DELETE FROM users WHERE id = $1", [userId]);
    }
    await db.closePool?.();
  } catch (err) {
    console.error("cleanup warning:", err.message);
  }
});
