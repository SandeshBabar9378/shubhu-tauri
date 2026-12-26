import type { Track } from "./types";

/**
 * Framework-free helpers for the phone Home featured carousel.
 *
 * The carousel is a native scroll-snap strip with three copies of the same
 * cards (previous / current / next set). These functions own the parts that
 * must stay correct independent of React: which tracks become cards, how a
 * card starts its queue, and how a scroll position in an outer copy is mapped
 * back into the middle copy so the strip loops forever without a visible cut.
 */

export interface FeaturedCard {
  id: string;
  title: string;
  by: string;
  cover: string;
  /** Index of the track this card plays, inside the same featured track list. */
  trackIndex: number;
}

/** Keep the first occurrence of every playable track. */
export function dedupeFeaturedTracks(tracks: Track[]): Track[] {
  if (!Array.isArray(tracks)) return [];
  return Array.from(
    new Map(
      tracks
        .filter(
          (track) =>
            Boolean(track) &&
            typeof track.id === "string" &&
            track.id.length > 0 &&
            typeof track.title === "string" &&
            typeof track.artist === "string",
        )
        .map((track) => [track.id, track] as const),
    ).values(),
  );
}

/**
 * Turn the user's real tracks into carousel cards. `coverFor` is injected so
 * artwork rules (data mode, stable YouTube thumbnails) stay in the component.
 */
export function buildFeaturedCards(
  tracks: Track[],
  coverFor: (track: Track) => string,
  limit = 5,
): FeaturedCard[] {
  const max = Math.max(0, Math.floor(limit));
  return dedupeFeaturedTracks(tracks)
    .slice(0, max)
    .map((track, trackIndex) => ({
      id: track.id,
      title: track.title,
      by: track.artist,
      cover: coverFor(track),
      trackIndex,
    }));
}

/** Rotate the featured list so a card always starts playback on its own song. */
export function queueFromFeaturedTracks(tracks: Track[], start: number, size = 14): Track[] {
  const list = dedupeFeaturedTracks(tracks);
  if (list.length === 0) return [];
  const offset = wrapFeaturedIndex(start, list.length);
  return [...list.slice(offset), ...list.slice(0, offset)].slice(0, Math.max(0, Math.floor(size)));
}

/** Positive modulo, so both `next` past the end and `prev` before zero wrap. */
export function wrapFeaturedIndex(index: number, length: number): number {
  if (!Number.isFinite(index) || length <= 0) return 0;
  return ((Math.floor(index) % length) + length) % length;
}

/**
 * With cards rendered as [set, set, set], a slide in the first set must be
 * shifted forward one whole set and a slide in the last set shifted back.
 * The returned value is a number of cards, not pixels.
 */
export function loopCorrection(nearestIndex: number, length: number): number {
  if (length <= 0 || !Number.isFinite(nearestIndex)) return 0;
  if (nearestIndex < length) return length;
  if (nearestIndex >= length * 2) return -length;
  return 0;
}

/** Index of the card whose centre is closest to the viewport centre. */
export function nearestCentredIndex(centres: number[], viewportCentre: number): number {
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  centres.forEach((centre, index) => {
    if (!Number.isFinite(centre)) return;
    const distance = Math.abs(centre - viewportCentre);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  });
  return bestIndex;
}
