import type { Track } from "@/lib/types";

/** Continue Listening + podcast-only history entry. */
export interface PodcastProgressEntry {
  episode: Track;
  position: number;
  playedAt: number;
}

export const PODCAST_LAST_STORAGE_KEY = "shubhu_podcast_last";
export const PODCAST_HISTORY_STORAGE_KEY = "shubhu_podcast_history";
export const PODCAST_HISTORY_LIMIT = 40;

function isPodcastEpisode(value: unknown): value is Track {
  if (!value || typeof value !== "object") return false;
  const track = value as Partial<Track>;
  return typeof track.id === "string" && track.id.length > 0 && typeof track.title === "string";
}

function cleanEntry(value: unknown): PodcastProgressEntry | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<PodcastProgressEntry>;
  if (!isPodcastEpisode(raw.episode)) return null;
  const position = Number(raw.position);
  const playedAt = Number(raw.playedAt);
  return {
    episode: { ...raw.episode, isPodcast: true },
    position: Number.isFinite(position) ? Math.max(0, Math.round(position)) : 0,
    playedAt: Number.isFinite(playedAt) ? playedAt : 0,
  };
}

function readJSON(key: string): unknown {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJSON(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be unavailable; the in-memory state still works.
  }
}

export function readLocalPodcastLast(): PodcastProgressEntry | null {
  return cleanEntry(readJSON(PODCAST_LAST_STORAGE_KEY));
}

export function readLocalPodcastHistory(): PodcastProgressEntry[] {
  const raw = readJSON(PODCAST_HISTORY_STORAGE_KEY);
  return Array.isArray(raw)
    ? raw.map(cleanEntry).filter((entry): entry is PodcastProgressEntry => entry !== null)
    : [];
}

export function writeLocalPodcastLast(entry: PodcastProgressEntry | null): void {
  writeJSON(PODCAST_LAST_STORAGE_KEY, entry);
}

export function writeLocalPodcastHistory(entries: PodcastProgressEntry[]): void {
  writeJSON(PODCAST_HISTORY_STORAGE_KEY, entries.slice(0, PODCAST_HISTORY_LIMIT));
}

/** Merge two podcast histories by episode id, keeping the newer play. */
export function mergePodcastHistory(
  a: PodcastProgressEntry[],
  b: PodcastProgressEntry[],
): PodcastProgressEntry[] {
  const byId = new Map<string, PodcastProgressEntry>();
  for (const entry of [...a, ...b]) {
    const current = byId.get(entry.episode.id);
    if (!current || entry.playedAt > current.playedAt) byId.set(entry.episode.id, entry);
  }
  return [...byId.values()].sort((x, y) => y.playedAt - x.playedAt).slice(0, PODCAST_HISTORY_LIMIT);
}

/** Merge Continue Listening and history; the newest play wins the top card. */
export function mergePodcastState(
  localLast: PodcastProgressEntry | null,
  localHistory: PodcastProgressEntry[],
  serverLast: PodcastProgressEntry | null,
  serverHistory: PodcastProgressEntry[],
): { last: PodcastProgressEntry | null; history: PodcastProgressEntry[] } {
  const history = mergePodcastHistory(localHistory, serverHistory);
  const candidates = [localLast, serverLast, history[0] ?? null].filter(
    (entry): entry is PodcastProgressEntry => entry !== null,
  );
  const last = candidates.reduce<PodcastProgressEntry | null>(
    (best, entry) => (!best || entry.playedAt > best.playedAt ? entry : best),
    null,
  );
  if (last) {
    const idx = history.findIndex((entry) => entry.episode.id === last.episode.id);
    if (idx === -1) history.unshift(last);
    else history[idx] = { ...history[idx], position: Math.max(history[idx].position, last.position) };
    history.sort((x, y) => y.playedAt - x.playedAt);
  }
  return { last, history: history.slice(0, PODCAST_HISTORY_LIMIT) };
}
