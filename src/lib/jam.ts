/**
 * Listening Parties (Jam) — shared, pure definitions.
 *
 * Nothing in this module touches the database, React or Node-only APIs, so it
 * can be imported by the browser, by route handlers and by the plain-Node
 * tests alike. Randomness comes from Web Crypto (`crypto.getRandomValues`),
 * which is available in Node 18+ and in every supported browser — never from
 * `Math.random()`.
 */

import type { Track } from "./types";
import { isValidVideoId } from "./videoId";

// ─── Room codes ──────────────────────────────────────────────────────────────
// Six digits, 000000–999999, so a code is easy to read out loud or type on a
// phone keypad. One million combinations; the server rotates the code and the
// party lock stops strangers from using it.

export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_ALPHABET = "0123456789";

/** A room code is exactly six digits. */
export const ROOM_CODE_PATTERN = /^[0-9]{6}$/;

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

/**
 * Generates a cryptographically secure six-digit room code. Bytes of 250 and
 * above are discarded so `byte % 10` stays uniform (no modulo bias).
 */
export function generateRoomCode(): string {
  const digits: string[] = [];
  while (digits.length < ROOM_CODE_LENGTH) {
    const bytes = randomBytes(ROOM_CODE_LENGTH);
    for (const byte of bytes) {
      if (byte >= 250) continue;
      digits.push(String(byte % 10));
      if (digits.length === ROOM_CODE_LENGTH) break;
    }
  }
  return digits.join("");
}

/**
 * Normalizes user input: trims, ignores spaces and dashes, and validates that
 * what is left is six digits. Returns the code, or null when it cannot be one.
 */
export function normaliseRoomCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\s-]/g, "");
  return ROOM_CODE_PATTERN.test(cleaned) ? cleaned : null;
}

export function isValidRoomCode(raw: unknown): boolean {
  return normaliseRoomCode(raw) !== null;
}

// ─── Rotation clock ──────────────────────────────────────────────────────────

export const ROOM_CODE_SLOT_SECONDS = (() => {
  const raw = typeof process !== "undefined" ? Number(process.env.JAM_ROOM_CODE_SLOT_SECONDS) : NaN;
  return Number.isFinite(raw) && raw >= 60 && raw <= 3600 ? Math.floor(raw) : 600;
})();

/** The current rotation window. Changes every ROOM_CODE_SLOT_SECONDS. */
export function roomCodeSlot(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / ROOM_CODE_SLOT_SECONDS);
}

/** Epoch-ms instant at which the given slot's code stops being valid. */
export function roomCodeExpiresAt(slot: number): number {
  return (slot + 1) * ROOM_CODE_SLOT_SECONDS * 1000;
}

// ─── Limits & shared shapes ──────────────────────────────────────────────────

export const JAM_MAX_MEMBERS = 25;
export const JAM_MAX_QUEUE = 100;
export const JAM_MAX_NAME_LENGTH = 24;
export const JAM_MAX_MESSAGE_LENGTH = 500;
export const JAM_MAX_TRACK_TITLE = 300;
export const JAM_MESSAGES_PAGE = 60;

export type JamStatus = "active" | "ended";
export type JamRole = "host" | "guest";
export type JamMemberStatus = "active" | "kicked" | "left";

export interface JamSettings {
  /**
   * When true the party is closed: nobody new can join with the code. People
   * who are already in keep their place, and playback stays open to everyone.
   */
  locked: boolean;
}

export interface JamPlayback {
  trackId: string | null;
  positionSeconds: number;
  isPlaying: boolean;
  /** Epoch-ms of the last committed change, used for drift correction. */
  updatedAt: number;
}

export interface JamMember {
  userId: string;
  displayName: string;
  avatar: string | null;
  role: JamRole;
  status: JamMemberStatus;
  joinedAt: number;
  lastSeenAt: number;
  /** Filled from Ably presence on the client. */
  online?: boolean;
}

/** Quick reactions a member can send while the party is live. */
export const JAM_REACTIONS = ["❤️", "🔥", "😂", "👏", "🎉", "😮"] as const;
export type JamReactionEmoji = (typeof JAM_REACTIONS)[number];

/** One reaction, published to every member and shown as a short animation. */
export interface JamReaction {
  id: string;
  emoji: string;
  userId: string;
  /** The name shown under the emoji. */
  name: string;
  at: number;
}

export function isJamReaction(raw: unknown): raw is JamReactionEmoji {
  return typeof raw === "string" && (JAM_REACTIONS as readonly string[]).includes(raw);
}

export interface JamMessage {
  id: number;
  userId: string;
  displayName: string;
  body: string;
  createdAt: number;
}

export interface JamSnapshot {
  id: string;
  name: string | null;
  hostUserId: string;
  status: JamStatus;
  settings: JamSettings;
  playback: JamPlayback;
  queue: Track[];
  version: number;
  members: JamMember[];
  messages: JamMessage[];
  /** The current join code and its deadline. Every member can share it. */
  roomCode?: string;
  roomCodeExpiresAt?: number;
}

/**
 * The part of a snapshot that a committed mutation changes. This is what the
 * server broadcasts over Ably and what a client applies when it receives it.
 */
export interface JamStatePatch {
  version: number;
  playback: JamPlayback;
  queue: Track[];
  settings: JamSettings;
}

export interface JamSummary {
  id: string;
  name: string | null;
  hostUserId: string;
  status: JamStatus;
  version: number;
  memberCount: number;
  createdAt: number;
}

// ─── Text sanitising ─────────────────────────────────────────────────────────

function collapse(value: string): string {
  // Strip control characters, then collapse runs of whitespace.
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

/** A display name is 2..24 visible characters after whitespace collapsing. */
export function normaliseDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = collapse(raw).slice(0, JAM_MAX_NAME_LENGTH);
  return name.length >= 2 ? name : null;
}

export function normaliseJamMessage(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const body = collapse(raw).slice(0, JAM_MAX_MESSAGE_LENGTH);
  return body.length >= 1 ? body : null;
}

export function normaliseJamName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = collapse(raw).slice(0, 60);
  return name.length >= 2 ? name : null;
}

// ─── Tracks ──────────────────────────────────────────────────────────────────

const str = (value: unknown, max: number): string => (typeof value === "string" ? value.slice(0, max) : "");

/**
 * Accepts an untrusted track from a member; returns null when it cannot be
 * played. Every queued track keeps a YouTube id so each participant's own
 * iframe can load it.
 */
export function cleanJamTrack(raw: unknown): Track | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = str(o.id, 200);
  const title = str(o.title, JAM_MAX_TRACK_TITLE);
  const artist = str(o.artist, 200);
  if (!id || !title || !artist) return null;

  const idIsVideo = isValidVideoId(id);
  const youtubeId = typeof o.youtubeId === "string" && isValidVideoId(o.youtubeId) ? o.youtubeId : undefined;
  if (!youtubeId && !idIsVideo) return null;

  const duration = Number(o.duration);
  return {
    id,
    title,
    artist,
    album: str(o.album, 200),
    coverUrl: str(o.coverUrl, 1000),
    duration: Number.isFinite(duration) ? Math.max(0, Math.round(duration)) : 0,
    youtubeId: youtubeId ?? (idIsVideo ? id : undefined),
    queueSource: "manual",
  };
}

/** Cleans a whole queue, dropping anything unusable and de-duplicating ids. */
export function cleanJamQueue(raw: unknown, limit: number = JAM_MAX_QUEUE): Track[] {
  if (!Array.isArray(raw)) return [];
  const out: Track[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const track = cleanJamTrack(item);
    if (!track || seen.has(track.id)) continue;
    seen.add(track.id);
    out.push(track);
    if (out.length >= limit) break;
  }
  return out;
}

// ─── Drift correction ────────────────────────────────────────────────────────

/**
 * Where a participant should be right now, given the committed playhead and
 * when it was committed. While paused the committed position is exact.
 */
export function playbackTargetSeconds(
  remotePosition: number,
  remoteUpdatedAt: number,
  isPlaying: boolean,
  now: number,
): number {
  if (!isPlaying) return remotePosition;
  const elapsed = Math.max(0, now - remoteUpdatedAt) / 1000;
  return remotePosition + elapsed;
}

/**
 * Whether a committed state that has no track should stop this device. A party
 * with no committed track must never pause a song it did not control; only a
 * track the party owned and then cleared may be stopped.
 */
export function shouldStopForEmptyParty(input: {
  ownedTrackId: string | null;
  localTrackId: string | null | undefined;
  localIsPlaying: boolean;
}): boolean {
  return (
    input.localIsPlaying &&
    Boolean(input.ownedTrackId) &&
    input.localTrackId === input.ownedTrackId
  );
}

/** Only correct audible drift, never chase sub-second jitter. */
export function shouldSeek(localPosition: number, targetPosition: number, thresholdMs = 1500): boolean {
  return Math.abs(localPosition - targetPosition) * 1000 > thresholdMs;
}

// ─── Actions ─────────────────────────────────────────────────────────────────

export type JamAction =
  | { type: "play"; expectedVersion: number }
  | { type: "pause"; expectedVersion: number }
  | { type: "seek"; position: number; expectedVersion: number }
  | { type: "next" | "prev"; expectedVersion: number; expectedTrackId?: string }
  | { type: "trackEnded"; expectedTrackId: string }
  | { type: "playTrack"; trackId: string; expectedVersion: number }
  | { type: "playNow"; track: Track; expectedVersion: number }
  | { type: "enqueue"; track: Track; position?: number; expectedVersion: number }
  | { type: "removeFromQueue"; index: number; expectedVersion: number }
  | { type: "moveQueueItem"; from: number; to: number; expectedVersion: number }
  | { type: "setLocked"; locked: boolean; expectedVersion: number };

export type JamActionParse = { action: JamAction } | { error: string };

function toVersion(raw: unknown): number | null {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function toIndex(raw: unknown): number | null {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function toTrackId(raw: unknown): string | null {
  const value = typeof raw === "string" ? raw.slice(0, 200) : "";
  return value.length > 0 ? value : null;
}

/**
 * Validates an action body from the wire. Returns either a normalized action
 * or a human-readable error. Queue indexes are bounds-checked later, against
 * the locked row.
 */
export function normaliseJamAction(raw: unknown): JamActionParse {
  if (!raw || typeof raw !== "object") return { error: "Invalid action" };
  const o = raw as Record<string, unknown>;
  const type = typeof o.type === "string" ? o.type : "";

  if (type === "trackEnded") {
    const expectedTrackId = toTrackId(o.expectedTrackId);
    if (!expectedTrackId) return { error: "expectedTrackId is required" };
    return { action: { type, expectedTrackId } };
  }

  const expectedVersion = toVersion(o.expectedVersion);
  if (expectedVersion === null) return { error: "expectedVersion is required" };

  switch (type) {
    case "play":
      return { action: { type, expectedVersion } };
    case "pause":
      return { action: { type, expectedVersion } };
    case "seek": {
      const position = Number(o.position);
      if (!Number.isFinite(position) || position < 0) return { error: "Invalid position" };
      return { action: { type, position: Math.round(position), expectedVersion } };
    }
    case "next":
    case "prev": {
      const expectedTrackId = toTrackId(o.expectedTrackId) ?? undefined;
      return { action: { type, expectedVersion, expectedTrackId } };
    }
    case "playTrack": {
      const trackId = toTrackId(o.trackId);
      if (!trackId) return { error: "trackId is required" };
      return { action: { type, trackId, expectedVersion } };
    }
    case "enqueue": {
      const track = cleanJamTrack(o.track);
      if (!track) return { error: "Track is not playable" };
      const position = o.position === undefined || o.position === null ? undefined : toIndex(o.position);
      if (o.position !== undefined && o.position !== null && position === null) {
        return { error: "Invalid queue position" };
      }
      return { action: { type, track, position: position ?? undefined, expectedVersion } };
    }
    case "playNow": {
      const track = cleanJamTrack(o.track);
      if (!track) return { error: "Track is not playable" };
      return { action: { type, track, expectedVersion } };
    }
    case "removeFromQueue": {
      const index = toIndex(o.index);
      if (index === null) return { error: "Invalid queue index" };
      return { action: { type, index, expectedVersion } };
    }
    case "moveQueueItem": {
      const from = toIndex(o.from);
      const to = toIndex(o.to);
      if (from === null || to === null) return { error: "Invalid queue indexes" };
      return { action: { type, from, to, expectedVersion } };
    }
    case "setLocked": {
      if (typeof o.locked !== "boolean") return { error: "locked must be a boolean" };
      return { action: { type, locked: o.locked, expectedVersion } };
    }
    default:
      return { error: "Unknown action" };
  }
}

// ─── Realtime channels & capabilities ───────────────────────────────────────

export type JamChannelKind = "playback" | "control" | "chat" | "presence";

export function jamChannelName(jamId: string, kind: JamChannelKind): string {
  return `jam:${jamId}:${kind}`;
}

/**
 * Every member, host included, receives subscribe-only capabilities. Mutations
 * always go through the server, which publishes the committed result with the
 * server-side API key. Presence is a separate capability from publish, so
 * online status still works without granting message publishing.
 */
export function buildAblyCapabilities(jamId: string): Record<string, string[]> {
  return {
    [jamChannelName(jamId, "playback")]: ["subscribe"],
    [jamChannelName(jamId, "control")]: ["subscribe"],
    [jamChannelName(jamId, "chat")]: ["subscribe"],
    [jamChannelName(jamId, "presence")]: ["subscribe", "presence"],
  };
}

// ─── Guards ──────────────────────────────────────────────────────────────────

export const JAM_ID_PATTERN = /^jam_[a-f0-9]{16}$/;

export function isValidJamId(raw: unknown): raw is string {
  return typeof raw === "string" && JAM_ID_PATTERN.test(raw);
}
