import type { Playlist, Track } from "@/lib/types";

/**
 * The identity of a song inside a playlist. Prefer the stable YouTube id when a
 * track carries one, because the same song can arrive from different surfaces
 * with a differently-shaped `id` (search, album, podcast, import). Falling back
 * to `id` keeps locally-created tracks working.
 */
export function trackKey(track: Pick<Track, "id" | "youtubeId">): string {
  const youtubeId = typeof track.youtubeId === "string" ? track.youtubeId.trim() : "";
  const id = typeof track.id === "string" ? track.id.trim() : "";
  return (youtubeId || id).toLowerCase();
}

/** Removes duplicate songs, keeping the first occurrence (order is preserved). */
export function dedupeTracks(tracks: Track[] | undefined | null): Track[] {
  if (!Array.isArray(tracks) || tracks.length === 0) return [];
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const track of tracks) {
    if (!track) continue;
    const key = trackKey(track);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(track);
  }
  return out;
}

/**
 * Collapses duplicate playlists (same id) and duplicate songs inside each one.
 * Used whenever playlists arrive from storage or the API so an old duplicate
 * that was saved before this fix disappears instead of staying on screen.
 */
export function sanitizePlaylists(playlists: Playlist[] | undefined | null): Playlist[] {
  if (!Array.isArray(playlists) || playlists.length === 0) return [];
  const seen = new Set<string>();
  const out: Playlist[] = [];
  for (const playlist of playlists) {
    if (!playlist?.id || seen.has(playlist.id)) continue;
    seen.add(playlist.id);
    const tracks = dedupeTracks(playlist.tracks);
    out.push({ ...playlist, tracks, trackCount: tracks.length });
  }
  return out;
}
