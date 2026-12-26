/**
 * Listening Parties (Jam) — server-only authority.
 *
 * Every mutation is serialised on the jam row (`SELECT … FOR UPDATE`), written
 * to Postgres, then published over Ably with the server-side API key. Clients
 * hold subscribe-only Ably tokens, so they can never forge transport events.
 */

import crypto from "node:crypto";
import {
  createHttpClient,
  type PubSubHttpClient,
  type TokenRequest,
} from "@ably/pubsub-server";
import { query, queryOne, withTransaction, type Queryable } from "@/lib/db";
import {
  JAM_MAX_MEMBERS,
  JAM_MAX_QUEUE,
  ROOM_CODE_PATTERN,
  isJamReaction,
  buildAblyCapabilities,
  cleanJamQueue,
  jamChannelName,
  playbackTargetSeconds,
  roomCodeExpiresAt,
  roomCodeSlot,
  generateRoomCode,
  type JamAction,
  type JamMember,
  type JamMessage,
  type JamPlayback,
  type JamReaction,
  type JamSettings,
  type JamSnapshot,
  type JamStatePatch,
  type JamStatus,
} from "@/lib/jam";
import type { Track } from "@/lib/types";
import { defaultAvatarUrl } from "@/lib/avatars";

// ─── Rows ────────────────────────────────────────────────────────────────────

interface JamRow {
  id: string;
  host_user_id: string;
  name: string | null;
  status: JamStatus;
  settings: unknown;
  playback: unknown;
  queue: unknown;
  version: number;
  created_at: Date;
  ended_at: Date | null;
}

interface CodeRow {
  jam_id: string;
  code: string;
  display_code: string;
  slot: number;
  expires_at: number;
}

interface MemberRow {
  jam_id: string;
  user_id: string;
  display_name: string;
  avatar: string | null;
  role: "host" | "guest";
  status: "active" | "kicked" | "left";
  joined_at: Date;
  last_seen_at: number;
}

interface MessageRow {
  id: number;
  user_id: string;
  display_name: string;
  body: string;
  created_at: Date;
}

// ─── Normalisers ─────────────────────────────────────────────────────────────

function toPlayback(raw: unknown): JamPlayback {
  const o = (raw ?? {}) as Partial<JamPlayback>;
  const position = Number(o.positionSeconds);
  const updatedAt = Number(o.updatedAt);
  return {
    trackId: typeof o.trackId === "string" && o.trackId ? o.trackId : null,
    positionSeconds: Number.isFinite(position) ? Math.max(0, position) : 0,
    isPlaying: o.isPlaying === true,
    updatedAt: Number.isFinite(updatedAt) ? Math.max(0, updatedAt) : 0,
  };
}

function toSettings(raw: unknown): JamSettings {
  return { locked: Boolean((raw as { locked?: unknown } | null)?.locked) };
}

function toMember(row: MemberRow): JamMember {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    avatar: row.avatar,
    role: row.role,
    status: row.status,
    joinedAt: row.joined_at instanceof Date ? row.joined_at.getTime() : Number(row.joined_at) || 0,
    lastSeenAt: Number(row.last_seen_at) || 0,
  };
}

function toMessage(row: MessageRow): JamMessage {
  return {
    id: Number(row.id),
    userId: row.user_id,
    displayName: row.display_name,
    body: row.body,
    createdAt: row.created_at instanceof Date ? row.created_at.getTime() : Number(row.created_at) || 0,
  };
}

function patchOf(row: JamRow): JamStatePatch {
  return {
    version: Number(row.version),
    playback: toPlayback(row.playback),
    queue: cleanJamQueue(row.queue),
    settings: toSettings(row.settings),
  };
}

// ─── Ably ────────────────────────────────────────────────────────────────────

let restClient: PubSubHttpClient | null = null;
let restKey: string | null = null;

/** True when the server has a key; the UI can still browse a jam read-only. */
export function isRealtimeConfigured(): boolean {
  return Boolean(process.env.ABLY_API_KEY);
}

function ablyRest(): PubSubHttpClient | null {
  const key = process.env.ABLY_API_KEY;
  if (!key) return null;
  if (!restClient || restKey !== key) {
    // `createHttpClient` declares this caller as a server, which is required
    // for accounts billed by monthly active users (MAU).
    restClient = createHttpClient({ key, queryTime: false });
    restKey = key;
  }
  return restClient;
}

async function publish(
  jamId: string,
  kind: "playback" | "control" | "chat",
  event: string,
  data: Record<string, unknown>,
): Promise<void> {
  const rest = ablyRest();
  if (!rest) return;
  try {
    await rest.channels.get(jamChannelName(jamId, kind)).publish(event, data);
  } catch (err) {
    // The mutation is already committed; fan-out failure must never fail it.
    // Clients recover by fetching the snapshot on the next reconcile.
    console.error(`[jam] Ably publish failed (${kind}/${event}):`, err);
  }
}

/**
 * Publishes a committed state patch. The queue is only included when it fits
 * comfortably in an Ably message (16 KB default); otherwise clients fetch the
 * snapshot and reconcile on `version`.
 */
async function publishState(jamId: string, patch: JamStatePatch): Promise<void> {
  const data: Record<string, unknown> = {
    version: patch.version,
    playback: patch.playback,
    settings: patch.settings,
  };
  if (JSON.stringify(patch.queue).length <= 12_000) data.queue = patch.queue;
  else data.queueOmitted = true;

  await publish(jamId, "playback", "state", data);
}

// ─── Room codes ──────────────────────────────────────────────────────────────

export interface RoomCode {
  code: string;
  expiresAt: number;
}

/**
 * Returns the current code, rotating in place when the 5-minute slot has
 * changed. The old code is overwritten, so it stops matching immediately.
 * `FOR UPDATE` makes concurrent rotations safe.
 */
async function rotateCodeInTransaction(tx: Queryable, jamId: string, now: number): Promise<RoomCode> {
  const slot = roomCodeSlot(now);
  const existing = await tx.queryOne<CodeRow>(
    "SELECT jam_id, code, display_code, slot, expires_at FROM jam_codes WHERE jam_id = $1 FOR UPDATE",
    [jamId],
  );

  // A code stored before the switch to digits is replaced at once, not 
  // carried into the next window.
  const reusable =
    existing &&
    Number(existing.slot) === slot &&
    Number(existing.expires_at) > now &&
    ROOM_CODE_PATTERN.test(existing.code);
  if (reusable) {
    return {
      code: existing.code,
      expiresAt: Number(existing.expires_at),
    };
  }

  const expiresAt = roomCodeExpiresAt(slot);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const generated = generateRoomCode();
    try {
      await tx.query(
        `INSERT INTO jam_codes (jam_id, code, display_code, slot, expires_at)
         VALUES ($1, $2, $2, $3, $4)
         ON CONFLICT (jam_id) DO UPDATE SET
           code = EXCLUDED.code,
           display_code = EXCLUDED.display_code,
           slot = EXCLUDED.slot,
           expires_at = EXCLUDED.expires_at,
           created_at = now()`,
        [jamId, generated, slot, expiresAt],
      );
      return { code: generated, expiresAt };
    } catch (err) {
      // Another active party already owns this code: draw again.
      if ((err as { code?: string }).code === "23505") continue;
      throw err;
    }
  }
  throw new Error("Could not allocate a unique room code");
}

/** Fast path: avoid a write transaction when the current slot is still valid. */
export async function ensureRoomCode(jamId: string, now: number = Date.now()): Promise<RoomCode> {
  const slot = roomCodeSlot(now);
  const existing = await queryOne<CodeRow>(
    "SELECT jam_id, code, display_code, slot, expires_at FROM jam_codes WHERE jam_id = $1",
    [jamId],
  );
  if (
    existing &&
    Number(existing.slot) === slot &&
    Number(existing.expires_at) > now &&
    ROOM_CODE_PATTERN.test(existing.code)
  ) {
    return {
      code: existing.code,
      expiresAt: Number(existing.expires_at),
    };
  }
  return withTransaction((tx) => rotateCodeInTransaction(tx, jamId, now));
}

/**
 * Lazy sweep: rotates any active party whose code window has passed. Called
 * before a join so a guest never needs the host to be awake for rotation.
 */
export async function rotateDueRoomCodes(now: number = Date.now()): Promise<void> {
  const slot = roomCodeSlot(now);
  const due = await query<{ jam_id: string }>(
    `SELECT jc.jam_id
       FROM jam_codes jc
       JOIN jams j ON j.id = jc.jam_id
      WHERE j.status = 'active' AND jc.slot < $1
      ORDER BY jc.slot ASC
      LIMIT 50`,
    [slot],
  );
  for (const row of due) {
    try {
      await ensureRoomCode(row.jam_id, now);
    } catch (err) {
      console.error("[jam] Could not rotate a room code:", err);
    }
  }
}

/** Host-initiated "rotate now"; the previous code is invalid at once. */
export async function rotateRoomCodeNow(jamId: string, hostUserId: string): Promise<RoomCode | null> {
  const jam = await queryOne<{ host_user_id: string; status: JamStatus }>(
    "SELECT host_user_id, status FROM jams WHERE id = $1",
    [jamId],
  );
  if (!jam || jam.host_user_id !== hostUserId || jam.status !== "active") return null;
  return withTransaction(async (tx) => {
    const slot = roomCodeSlot();
    // Force a refresh by clearing the slot first.
    await tx.query("UPDATE jam_codes SET slot = -1 WHERE jam_id = $1", [jamId]);
    return rotateCodeInTransaction(tx, jamId, Date.now());
  });
}

// ─── Create / read ───────────────────────────────────────────────────────────

export interface JamCreator {
  userId: string;
  displayName: string;
  avatar: string | null;
}

export async function createJam(
  creator: JamCreator,
  name: string | null,
): Promise<{ jamId: string; code: RoomCode }> {
  const jamId = `jam_${crypto.randomBytes(8).toString("hex")}`;
  const now = Date.now();
  const slot = roomCodeSlot(now);
  const expiresAt = roomCodeExpiresAt(slot);

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const generated = generateRoomCode();
    try {
      await withTransaction(async (tx) => {
        await tx.query(
          `INSERT INTO jams (id, host_user_id, name, status, settings, playback, queue, version)
           VALUES ($1, $2, $3, 'active', $4, $5, $6, 0)`,
          [
            jamId,
            creator.userId,
            name,
            JSON.stringify({ locked: false }),
            JSON.stringify({ trackId: null, positionSeconds: 0, isPlaying: false, updatedAt: now }),
            JSON.stringify([]),
          ],
        );
        await tx.query(
          `INSERT INTO jam_codes (jam_id, code, display_code, slot, expires_at)
           VALUES ($1, $2, $2, $3, $4)`,
          [jamId, generated, slot, expiresAt],
        );
        await tx.query(
          `INSERT INTO jam_members (jam_id, user_id, display_name, avatar, role, status, last_seen_at)
           VALUES ($1, $2, $3, $4, 'host', 'active', $5)`,
          [jamId, creator.userId, creator.displayName, creator.avatar, now],
        );
      });
      return {
        jamId,
        code: { code: generated, expiresAt },
      };
    } catch (err) {
      if ((err as { code?: string }).code === "23505") continue;
      throw err;
    }
  }
  throw new Error("Could not create a party room code");
}

export async function getJamRow(jamId: string): Promise<JamRow | undefined> {
  return queryOne<JamRow>("SELECT * FROM jams WHERE id = $1", [jamId]);
}

/** The party this identity is currently in (hosting or joined), if any. */
export async function getActiveJamForUser(userId: string): Promise<{
  jamId: string;
  role: "host" | "guest";
  snapshot: JamSnapshot;
} | null> {
  const row = await queryOne<{ id: string; host_user_id: string }>(
    `SELECT j.id, j.host_user_id
       FROM jams j
      WHERE j.status = 'active'
        AND (
          j.host_user_id = $1
          OR EXISTS (
            SELECT 1 FROM jam_members m
             WHERE m.jam_id = j.id AND m.user_id = $1 AND m.status = 'active'
          )
        )
      ORDER BY j.created_at DESC
      LIMIT 1`,
    [userId],
  );
  if (!row) return null;
  const snapshot = await getSnapshot(row.id, userId);
  if (!snapshot) return null;
  return {
    jamId: row.id,
    role: row.host_user_id === userId ? "host" : "guest",
    snapshot,
  };
}

export async function getSnapshot(jamId: string, viewerId: string): Promise<JamSnapshot | null> {
  const row = await getJamRow(jamId);
  if (!row) return null;

  const code = await ensureRoomCode(jamId);

  const [memberRows, messageRows] = await Promise.all([
    query<MemberRow>(
      `SELECT * FROM jam_members
        WHERE jam_id = $1 AND status = 'active'
        ORDER BY CASE role WHEN 'host' THEN 0 ELSE 1 END, joined_at ASC`,
      [jamId],
    ),
    query<MessageRow>(
      `SELECT id, user_id, display_name, body, created_at
         FROM jam_messages
        WHERE jam_id = $1
        ORDER BY id DESC
        LIMIT 60`,
      [jamId],
    ),
  ]);

  // Touch presence so the host can see who has actually been around.
  void query("UPDATE jam_members SET last_seen_at = $3 WHERE jam_id = $1 AND user_id = $2", [
    jamId,
    viewerId,
    Date.now(),
  ]).catch(() => {});

  const snapshot: JamSnapshot = {
    id: row.id,
    name: row.name,
    hostUserId: row.host_user_id,
    status: row.status,
    settings: toSettings(row.settings),
    playback: toPlayback(row.playback),
    queue: cleanJamQueue(row.queue),
    version: Number(row.version),
    members: memberRows.map(toMember),
    messages: messageRows.reverse().map(toMessage),
  };
  // Every member sees the code: anyone in the party can invite a friend.
  snapshot.roomCode = code.code;
  snapshot.roomCodeExpiresAt = code.expiresAt;
  return snapshot;
}

// ─── Join ────────────────────────────────────────────────────────────────────

export type JoinOutcome =
  | { ok: true; jamId: string; member: JamMember }
  | { ok: false; status: number; error: string };

export async function joinJam(input: {
  code: string;
  userId: string;
  displayName: string;
  avatar: string | null;
}): Promise<JoinOutcome> {
  await rotateDueRoomCodes();

  const located = await queryOne<{ jam_id: string }>(
    `SELECT jc.jam_id
       FROM jam_codes jc
       JOIN jams j ON j.id = jc.jam_id
      WHERE jc.code = $1 AND jc.expires_at > $2 AND j.status = 'active'
      LIMIT 1`,
    [input.code, Date.now()],
  );
  if (!located) {
    return { ok: false, status: 404, error: "That room code is wrong or has expired." };
  }

  return withTransaction(async (tx) => {
    // Serialise joins so the member cap cannot be raced.
    const jam = await tx.queryOne<{ id: string; status: JamStatus; host_user_id: string; settings: unknown }>(
      "SELECT id, status, host_user_id, settings FROM jams WHERE id = $1 FOR UPDATE",
      [located.jam_id],
    );
    if (!jam) return { ok: false, status: 404, error: "This party no longer exists." };
    if (jam.status !== "active") return { ok: false, status: 410, error: "This party has ended." };

    // Re-check the code inside the transaction: a rotation invalidates it at once.
    const validCode = await tx.queryOne<{ jam_id: string }>(
      "SELECT jam_id FROM jam_codes WHERE jam_id = $1 AND code = $2 AND expires_at > $3",
      [jam.id, input.code, Date.now()],
    );
    if (!validCode) return { ok: false, status: 404, error: "That room code is wrong or has expired." };

    // A locked party takes no new people. The host always gets back in, and a
    // member who is already inside keeps their place.
    const isHost = jam.host_user_id === input.userId;
    if (toSettings(jam.settings).locked && !isHost) {
      const existing = await tx.queryOne<{ status: string }>(
        "SELECT status FROM jam_members WHERE jam_id = $1 AND user_id = $2",
        [jam.id, input.userId],
      );
      if (existing?.status !== "active") {
        return {
          ok: false,
          status: 403,
          error: "This party is locked. The host is not letting anyone new in.",
        };
      }
    }

    const count = await tx.queryOne<{ n: number }>(
      `SELECT count(*)::int AS n FROM jam_members
        WHERE jam_id = $1 AND status = 'active' AND user_id <> $2`,
      [jam.id, input.userId],
    );
    if ((count?.n ?? 0) >= JAM_MAX_MEMBERS) {
      return { ok: false, status: 429, error: "This party is full." };
    }

    const role = isHost ? "host" : "guest";
    // A kick marks the row 'kicked' and rotates the code, so the removed guest
    // cannot walk back in with the code they were holding. Re-admission is
    // possible only with the fresh code the host shares afterwards.
    const rows = await tx.query<MemberRow>(
      `INSERT INTO jam_members (jam_id, user_id, display_name, avatar, role, status, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, 'active', $6)
       ON CONFLICT (jam_id, user_id) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         avatar = EXCLUDED.avatar,
         status = 'active',
         last_seen_at = EXCLUDED.last_seen_at
       RETURNING *`,
      [jam.id, input.userId, input.displayName, input.avatar, role, Date.now()],
    );
    const member = rows[0];
    if (!member) {
      return { ok: false, status: 403, error: "You were removed from this party." };
    }
    return { ok: true, jamId: jam.id, member: toMember(member) };
  });
}

// ─── Actions ─────────────────────────────────────────────────────────────────

export type ActionOutcome =
  | { ok: true; patch: JamStatePatch }
  | { ok: false; code: "conflict"; patch: JamStatePatch }
  | { ok: false; code: "not_found" | "ended" | "forbidden" | "invalid"; error: string };

function advancePlayback(playback: JamPlayback, queue: Track[], direction: 1 | -1, now: number): JamPlayback {
  if (queue.length === 0) {
    return { trackId: null, positionSeconds: 0, isPlaying: false, updatedAt: now };
  }
  const current = playback.trackId ? queue.findIndex((t) => t.id === playback.trackId) : -1;
  let nextIndex: number;
  if (current < 0) nextIndex = 0;
  else nextIndex = (current + direction + queue.length) % queue.length;
  return { trackId: queue[nextIndex].id, positionSeconds: 0, isPlaying: true, updatedAt: now };
}

export async function applyJamAction(
  jamId: string,
  userId: string,
  action: JamAction,
): Promise<ActionOutcome> {
  const outcome = await withTransaction<ActionOutcome>(async (tx) => {
    const row = await tx.queryOne<JamRow>("SELECT * FROM jams WHERE id = $1 FOR UPDATE", [jamId]);
    if (!row) return { ok: false, code: "not_found", error: "This party no longer exists." };
    if (row.status !== "active") return { ok: false, code: "ended", error: "This party has ended." };

    const member = await tx.queryOne<{ role: "host" | "guest" }>(
      "SELECT role FROM jam_members WHERE jam_id = $1 AND user_id = $2 AND status = 'active'",
      [jamId, userId],
    );
    if (!member) return { ok: false, code: "forbidden", error: "You are not in this party." };

    const isHost = row.host_user_id === userId || member.role === "host";
    const settings = toSettings(row.settings);
    if (action.type === "setLocked" && !isHost) {
      return { ok: false, code: "forbidden", error: "Only the host can lock the party." };
    }

    let playback = toPlayback(row.playback);
    let queue = cleanJamQueue(row.queue);
    const now = Date.now();
    const currentVersion = Number(row.version);

    if ("expectedVersion" in action && action.expectedVersion !== currentVersion) {
      return {
        ok: false,
        code: "conflict",
        patch: { version: currentVersion, playback, queue, settings },
      };
    }

    if (action.type === "trackEnded" && playback.trackId !== action.expectedTrackId) {
      // Someone already advanced past the track this client finished.
      return {
        ok: false,
        code: "conflict",
        patch: { version: currentVersion, playback, queue, settings },
      };
    }

    switch (action.type) {
      case "play": {
        const target = playbackTargetSeconds(
          playback.positionSeconds,
          playback.updatedAt,
          playback.isPlaying,
          now,
        );
        playback = { ...playback, positionSeconds: Math.round(target), isPlaying: true, updatedAt: now };
        break;
      }
      case "pause": {
        const target = playbackTargetSeconds(
          playback.positionSeconds,
          playback.updatedAt,
          playback.isPlaying,
          now,
        );
        playback = { ...playback, positionSeconds: Math.round(target), isPlaying: false, updatedAt: now };
        break;
      }
      case "seek": {
        playback = {
          ...playback,
          positionSeconds: Math.max(0, Math.round(action.position)),
          updatedAt: now,
        };
        break;
      }
      case "next":
      case "prev": {
        if (action.expectedTrackId && playback.trackId !== action.expectedTrackId) {
          return {
            ok: false,
            code: "conflict",
            patch: { version: currentVersion, playback, queue, settings },
          };
        }
        playback = advancePlayback(playback, queue, action.type === "next" ? 1 : -1, now);
        break;
      }
      case "trackEnded": {
        playback = advancePlayback(playback, queue, 1, now);
        break;
      }
      case "playTrack": {
        const track = queue.find((item) => item.id === action.trackId);
        if (!track) return { ok: false, code: "invalid", error: "That song is not in the queue." };
        playback = { trackId: track.id, positionSeconds: 0, isPlaying: true, updatedAt: now };
        break;
      }
      case "playNow": {
        // Deliberately picking a song adds it to the shared queue and plays it
        // in one commit, so a guest's tap cannot leave a half-applied state.
        if (!queue.some((item) => item.id === action.track.id)) {
          if (queue.length >= JAM_MAX_QUEUE) {
            return { ok: false, code: "invalid", error: "The queue is full." };
          }
          queue = [action.track, ...queue];
        }
        playback = { trackId: action.track.id, positionSeconds: 0, isPlaying: true, updatedAt: now };
        break;
      }
      case "enqueue": {
        if (queue.length >= JAM_MAX_QUEUE) {
          return { ok: false, code: "invalid", error: "The queue is full." };
        }
        if (queue.some((item) => item.id === action.track.id)) {
          return { ok: false, code: "invalid", error: "That song is already in the queue." };
        }
        const at = Math.min(Math.max(0, action.position ?? queue.length), queue.length);
        queue = [...queue.slice(0, at), action.track, ...queue.slice(at)];
        if (!playback.trackId) {
          playback = { trackId: action.track.id, positionSeconds: 0, isPlaying: true, updatedAt: now };
        }
        break;
      }
      case "removeFromQueue": {
        if (action.index >= queue.length) {
          return { ok: false, code: "invalid", error: "That queue slot no longer exists." };
        }
        const removed = queue[action.index];
        queue = queue.filter((_, index) => index !== action.index);
        if (removed.id === playback.trackId) {
          if (queue.length === 0) {
            playback = { trackId: null, positionSeconds: 0, isPlaying: false, updatedAt: now };
          } else {
            const nextIndex = Math.min(action.index, queue.length - 1);
            playback = { trackId: queue[nextIndex].id, positionSeconds: 0, isPlaying: true, updatedAt: now };
          }
        }
        break;
      }
      case "moveQueueItem": {
        if (action.from >= queue.length || action.to >= queue.length) {
          return { ok: false, code: "invalid", error: "That queue slot no longer exists." };
        }
        if (action.from !== action.to) {
          const next = [...queue];
          const [moved] = next.splice(action.from, 1);
          next.splice(action.to, 0, moved);
          queue = next;
        }
        break;
      }
      case "setLocked": {
        settings.locked = action.locked;
        break;
      }
      default:
        return { ok: false, code: "invalid", error: "Unknown action." };
    }

    const version = currentVersion + 1;
    await tx.query(
      "UPDATE jams SET playback = $2, queue = $3, settings = $4, version = $5 WHERE id = $1",
      [jamId, JSON.stringify(playback), JSON.stringify(queue), JSON.stringify(settings), version],
    );

    return { ok: true, patch: { version, playback, queue, settings } };
  });

  if (outcome.ok) await publishState(jamId, outcome.patch);
  return outcome;
}

// ─── Membership control ──────────────────────────────────────────────────────

async function listMembers(jamId: string): Promise<JamMember[]> {
  const rows = await query<MemberRow>(
    `SELECT * FROM jam_members
      WHERE jam_id = $1 AND status = 'active'
      ORDER BY CASE role WHEN 'host' THEN 0 ELSE 1 END, joined_at ASC`,
    [jamId],
  );
  return rows.map(toMember);
}

export async function kickMember(
  jamId: string,
  hostUserId: string,
  targetUserId: string,
): Promise<{ ok: boolean; error?: string }> {
  const jam = await queryOne<{ host_user_id: string; status: JamStatus }>(
    "SELECT host_user_id, status FROM jams WHERE id = $1",
    [jamId],
  );
  if (!jam || jam.status !== "active") return { ok: false, error: "This party has ended." };
  if (jam.host_user_id !== hostUserId) return { ok: false, error: "Only the host can remove members." };
  if (targetUserId === hostUserId) return { ok: false, error: "The host cannot be removed." };

  const updated = await query(
    "UPDATE jam_members SET status = 'kicked' WHERE jam_id = $1 AND user_id = $2 AND status = 'active' RETURNING user_id",
    [jamId, targetUserId],
  );
  if (updated.length === 0) return { ok: false, error: "That member is not in the party." };

  // New code so the removed guest cannot walk back in with the old one.
  await rotateRoomCodeNow(jamId, hostUserId).catch(() => {});

  await publish(jamId, "control", "kick", { type: "kick", userId: targetUserId });
  await publish(jamId, "control", "members", { type: "members", members: await listMembers(jamId) });
  return { ok: true };
}

export async function endJam(jamId: string, hostUserId: string): Promise<{ ok: boolean; error?: string }> {
  const jam = await queryOne<{ host_user_id: string; status: JamStatus }>(
    "SELECT host_user_id, status FROM jams WHERE id = $1",
    [jamId],
  );
  if (!jam) return { ok: false, error: "This party no longer exists." };
  if (jam.host_user_id !== hostUserId) return { ok: false, error: "Only the host can end the party." };
  if (jam.status === "ended") return { ok: true };

  await query("UPDATE jams SET status = 'ended', ended_at = now() WHERE id = $1", [jamId]);
  // The code dies with the party: no lookup can revive it.
  await query("DELETE FROM jam_codes WHERE jam_id = $1", [jamId]).catch(() => {});
  await publish(jamId, "control", "ended", { type: "ended" });
  return { ok: true };
}

export async function leaveJam(jamId: string, userId: string): Promise<void> {
  await query(
    "UPDATE jam_members SET status = 'left' WHERE jam_id = $1 AND user_id = $2 AND role <> 'host'",
    [jamId, userId],
  );
  await publish(jamId, "control", "members", { type: "members", members: await listMembers(jamId) });
}

// ─── Reactions ───────────────────────────────────────────────────────────────

/**
 * Publishes one reaction to every member. Nothing is stored: a reaction lives
 * for the few seconds its animation takes. The server checks membership, so a
 * removed member cannot make the party react.
 */
export async function sendReaction(
  jamId: string,
  userId: string,
  emoji: unknown,
): Promise<{ ok: true; reaction: JamReaction } | { ok: false; status: number; error: string }> {
  if (!isJamReaction(emoji)) return { ok: false, status: 400, error: "Unknown reaction." };

  const jam = await queryOne<{ status: JamStatus }>("SELECT status FROM jams WHERE id = $1", [jamId]);
  if (!jam) return { ok: false, status: 404, error: "This party no longer exists." };
  if (jam.status !== "active") return { ok: false, status: 410, error: "This party has ended." };

  const member = await queryOne<{ display_name: string; status: string }>(
    "SELECT display_name, status FROM jam_members WHERE jam_id = $1 AND user_id = $2",
    [jamId, userId],
  );
  if (!member || member.status !== "active") {
    return { ok: false, status: 403, error: "You are not in this party." };
  }

  const reaction: JamReaction = {
    id: `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`,
    emoji,
    userId,
    name: member.display_name,
    at: Date.now(),
  };
  await publish(jamId, "control", "reaction", { reaction });
  return { ok: true, reaction };
}

// ─── Chat ────────────────────────────────────────────────────────────────────

export async function addMessage(
  jamId: string,
  userId: string,
  body: string,
): Promise<JamMessage | null> {
  const member = await queryOne<{ display_name: string }>(
    "SELECT display_name FROM jam_members WHERE jam_id = $1 AND user_id = $2 AND status = 'active'",
    [jamId, userId],
  );
  const jam = await queryOne<{ status: JamStatus }>("SELECT status FROM jams WHERE id = $1", [jamId]);
  if (!member || !jam || jam.status !== "active") return null;

  const rows = await query<MessageRow>(
    `INSERT INTO jam_messages (jam_id, user_id, display_name, body)
     VALUES ($1, $2, $3, $4)
     RETURNING id, user_id, display_name, body, created_at`,
    [jamId, userId, member.display_name, body],
  );
  const message = toMessage(rows[0]);
  await publish(jamId, "chat", "message", { type: "message", message });
  return message;
}

// ─── Realtime token ──────────────────────────────────────────────────────────

export async function createJamToken(
  jamId: string,
  userId: string,
): Promise<TokenRequest | null> {
  const member = await queryOne<{ role: "host" | "guest" }>(
    `SELECT m.role
       FROM jam_members m
       JOIN jams j ON j.id = m.jam_id
      WHERE m.jam_id = $1 AND m.user_id = $2 AND m.status = 'active' AND j.status = 'active'`,
    [jamId, userId],
  );
  if (!member) return null;

  const rest = ablyRest();
  if (!rest) return null;

  return rest.auth.createTokenRequest({
    clientId: userId,
    capability: JSON.stringify(buildAblyCapabilities(jamId)),
    ttl: 60 * 60 * 1000,
  });
}

/**
 * The name and avatar a member is shown under. Guests get the same generated
 * profile `/api/user` would create, so a party never needs a separate signup.
 */
export async function ensureProfile(userId: string): Promise<{
  displayName: string;
  avatar: string | null;
}> {
  const row = await queryOne<{ username: string; avatar: string | null }>(
    "SELECT username, avatar FROM users WHERE id = $1",
    [userId],
  );
  if (row && typeof row.username === "string" && row.username.length >= 2) {
    return { displayName: row.username, avatar: row.avatar };
  }

  const username = `Listener #${userId.slice(-4).toUpperCase()}`;
  const avatar = row?.avatar || defaultAvatarUrl(userId);
  await query(
    "INSERT INTO users (id, username, avatar) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING",
    [userId, username, avatar],
  );
  return { displayName: row?.username ?? username, avatar };
}

/** Membership check used by every read route; returns null when not a member. */
export async function getMembership(
  jamId: string,
  userId: string,
): Promise<{ role: "host" | "guest"; status: "active" | "kicked" | "left" } | null> {
  const row = await queryOne<{ role: "host" | "guest"; status: "active" | "kicked" | "left" }>(
    "SELECT role, status FROM jam_members WHERE jam_id = $1 AND user_id = $2",
    [jamId, userId],
  );
  if (row) return row;
  const hosted = await queryOne<{ id: string }>(
    "SELECT id FROM jams WHERE id = $1 AND host_user_id = $2",
    [jamId, userId],
  );
  return hosted ? { role: "host", status: "active" } : null;
}

export { listMembers };
