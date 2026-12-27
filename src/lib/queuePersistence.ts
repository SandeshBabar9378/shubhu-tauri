import type { QueueSource, Track } from "@/lib/types";

/**
 * The player's queue, index and playhead survive a reload here. Tracks are cut
 * down to the fields playback needs, so the stored blob stays a few KB instead
 * of carrying full catalog objects (and never carries base64 artwork).
 */
export const QUEUE_STORAGE_KEY = "player:queue:v1";
export const QUEUE_STORAGE_VERSION = 1;
/** Large queues keep only a window around the current song. */
export const MAX_SAVED_TRACKS = 50;
/** While playing, write at most once per this many ms. */
export const QUEUE_SAVE_INTERVAL_MS = 5000;

export interface SavedQueueTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  duration: number;
  /** Stream source; a fresh URL is always fetched at play time. */
  youtubeId?: string;
  contentUri?: string;
  /** Why this slot exists; legacy queues had no provenance. */
  queueSource?: QueueSource;
}

export interface SavedQueueState {
  queue: SavedQueueTrack[];
  currentIndex: number;
  currentTime: number;
  savedAt: number;
  version: number;
}

export interface QueueSnapshotInput {
  queue: Track[];
  currentIndex: number;
  currentTime: number;
}

/** Thumbnails are URLs only: a data: URL would bloat the JSON. */
function toThumbnail(url: unknown): string {
  if (typeof url !== "string") return "";
  if (url.startsWith("data:") || url.length > 600) return "";
  return url;
}

function toSavedTrack(track: Track): SavedQueueTrack {
  return {
    id: track.id,
    title: track.title || "",
    artist: track.artist || "",
    album: track.album || "",
    coverUrl: toThumbnail(track.coverUrl),
    duration: Number.isFinite(track.duration) ? track.duration : 0,
    youtubeId: track.youtubeId || undefined,
    contentUri: track.contentUri?.startsWith("content://media/") ? track.contentUri : undefined,
    queueSource: track.queueSource,
  };
}

const QUEUE_SOURCES: ReadonlySet<string> = new Set<QueueSource>([
  "seed",
  "bridge",
  "profile",
  "fallback",
  "manual",
  "legacy",
]);

function toQueueSource(value: unknown): QueueSource {
  // Queues persisted before provenance existed are "legacy", never "manual":
  // we must not claim the user added them by hand.
  return typeof value === "string" && QUEUE_SOURCES.has(value)
    ? (value as QueueSource)
    : "legacy";
}

function toTrack(saved: SavedQueueTrack): Track | null {
  if (!saved || typeof saved.id !== "string" || saved.id === "") return null;
  const contentUri = typeof saved.contentUri === "string" && saved.contentUri.startsWith("content://media/")
    ? saved.contentUri
    : undefined;
  return {
    id: saved.id,
    title: typeof saved.title === "string" ? saved.title : "",
    artist: typeof saved.artist === "string" ? saved.artist : "",
    album: typeof saved.album === "string" ? saved.album : "",
    coverUrl: typeof saved.coverUrl === "string" ? saved.coverUrl : "",
    duration: Number.isFinite(saved.duration) ? saved.duration : 0,
    youtubeId: typeof saved.youtubeId === "string" ? saved.youtubeId : undefined,
    ...(contentUri ? { contentUri, source: "mediastore" as const } : {}),
    queueSource: toQueueSource(saved.queueSource),
  };
}

/**
 * Writes the queue now. A queue longer than MAX_SAVED_TRACKS is trimmed to a
 * window around the current index, and the index is re-based onto that window.
 * Never throws: a full/blocked storage just logs a warning.
 */
export function saveQueueState(input: QueueSnapshotInput): boolean {
  if (typeof window === "undefined") return false;

  const all = Array.isArray(input.queue) ? input.queue.filter(Boolean).map(toSavedTrack) : [];
  if (all.length === 0) return false;

  let currentIndex = Number.isFinite(input.currentIndex) ? Math.floor(input.currentIndex) : 0;
  currentIndex = Math.min(Math.max(currentIndex, 0), all.length - 1);

  let queue = all;
  if (all.length > MAX_SAVED_TRACKS) {
    const half = Math.floor(MAX_SAVED_TRACKS / 2);
    const start = Math.min(Math.max(0, currentIndex - half), all.length - MAX_SAVED_TRACKS);
    queue = all.slice(start, start + MAX_SAVED_TRACKS);
    currentIndex -= start;
  }

  const payload: SavedQueueState = {
    queue,
    currentIndex,
    currentTime: Number.isFinite(input.currentTime) ? Math.max(0, input.currentTime) : 0,
    savedAt: Date.now(),
    version: QUEUE_STORAGE_VERSION,
  };

  try {
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch (err) {
    console.warn("[queue] Could not save the playback queue:", err);
    return false;
  }
}

export function clearQueueState(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(QUEUE_STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Reads the saved queue. Anything unreadable or from another version is
 * removed and reported as "nothing saved" so a bad write can never crash
 * startup.
 */
export function loadQueueState(): SavedQueueState | null {
  if (typeof window === "undefined") return null;

  let raw: string | null = null;
  try {
    raw = localStorage.getItem(QUEUE_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<SavedQueueState> | null;
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    if (parsed.version !== QUEUE_STORAGE_VERSION) throw new Error("version mismatch");
    if (!Array.isArray(parsed.queue)) throw new Error("queue is not an array");

    const queue = parsed.queue
      .map((item) => toTrack(item as SavedQueueTrack))
      .filter((item): item is Track => item !== null);
    if (queue.length === 0) throw new Error("empty queue");

    const rawIndex = Number.isInteger(parsed.currentIndex) ? (parsed.currentIndex as number) : 0;
    const currentIndex = Math.min(Math.max(rawIndex, 0), queue.length - 1);
    const currentTime =
      typeof parsed.currentTime === "number" && Number.isFinite(parsed.currentTime)
        ? Math.max(0, parsed.currentTime)
        : 0;

    return {
      queue,
      currentIndex,
      currentTime,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
      version: QUEUE_STORAGE_VERSION,
    };
  } catch {
    clearQueueState();
    return null;
  }
}

// ─── Throttled writer (shared by every playhead tick) ─────────────────────────
let lastWriteAt = 0;
let pendingInput: QueueSnapshotInput | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Leading + trailing throttle: the first call writes immediately, then calls
 * inside the window are merged and written once when it closes. Repeating it
 * on every playback tick therefore writes once per ~5 s, not 4×/s.
 */
export function saveQueueStateThrottled(
  input: QueueSnapshotInput,
  minGapMs: number = QUEUE_SAVE_INTERVAL_MS,
): void {
  if (typeof window === "undefined") return;

  const elapsed = Date.now() - lastWriteAt;
  if (elapsed >= minGapMs) {
    lastWriteAt = Date.now();
    saveQueueState(input);
    return;
  }

  pendingInput = input;
  if (pendingTimer) return;

  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const next = pendingInput;
    pendingInput = null;
    if (!next) return;
    lastWriteAt = Date.now();
    saveQueueState(next);
  }, minGapMs - elapsed);
}
