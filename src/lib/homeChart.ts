/**
 * Stable Home chart slate.
 *
 * YouTube Music search results are not deterministic: calling the same query
 * twice can return the same songs in a different order. The desktop coverflow
 * used to paint the curated fallback first and then replace every card as soon
 * as the search resolved, so the artwork loaded two or three times and the
 * order visibly shuffled. Keeping one slate per data mode for a few hours makes
 * every reload within a session identical and avoids the duplicate downloads.
 */

import type { DataMode } from "./dataMode";
import type { Track } from "./types";

const CHART_CACHE_KEY = "shubhu_home_chart_v1";
const CHART_TTL_MS = 6 * 60 * 60 * 1000;

interface CachedChart {
  mode: DataMode;
  savedAt: number;
  tracks: Track[];
}

function isPlayableTrack(track: Track | null | undefined): boolean {
  const id = track?.youtubeId || track?.id;
  return Boolean(id && typeof id === "string" && /^[A-Za-z0-9_-]{11}$/.test(id));
}

function dedupeTracks(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  return tracks.filter((track) => {
    const id = track.youtubeId || track.id;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Returns the saved slate only when it is complete, fresh and for this mode. */
export function readCachedHomeChart(mode: DataMode): Track[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(CHART_CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as CachedChart;
    if (cached?.mode !== mode || !Array.isArray(cached.tracks)) return null;
    if (!Number.isFinite(cached.savedAt) || Date.now() - cached.savedAt > CHART_TTL_MS) return null;
    const tracks = dedupeTracks(cached.tracks.filter(isPlayableTrack));
    return tracks.length > 0 ? tracks : null;
  } catch {
    return null;
  }
}

export function writeCachedHomeChart(tracks: Track[], mode: DataMode): void {
  if (typeof window === "undefined") return;
  const clean = dedupeTracks(tracks.filter(isPlayableTrack));
  if (clean.length === 0) return;
  try {
    const payload: CachedChart = { mode, savedAt: Date.now(), tracks: clean };
    window.localStorage.setItem(CHART_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Storage may be unavailable; the in-memory slate still works this session.
  }
}
