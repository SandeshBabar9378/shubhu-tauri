import type { DataMode } from "@/lib/dataMode";
import {
  buildImageProxyUrl,
  fitArtworkUrlToQuality,
  getActiveImageQuality,
  getArtworkUrlForRole as fitArtworkUrlForRole,
  IMAGE_QUALITY_TARGET_WIDTH,
  type ArtworkRole,
} from "@/lib/imageQuality";

// Legacy stock fallback URLs that older builds saved into playlists/downloads.
const LEGACY_FALLBACK_MARKERS = [
  "photo-1514525253161-7a46d19cd819",
  "photo-1511671782779-c97d3d27a1d4",
];

/** True when a URL is empty or one of the old shared fallback images. */
export function isFallbackArtworkUrl(url: string | null | undefined): boolean {
  const value = (url || "").trim();
  if (!value) return true;
  if (value === "/placeholder.svg") return true;
  return LEGACY_FALLBACK_MARKERS.some((marker) => value.includes(marker));
}

/**
 * Header/detail views import this from the artwork module alongside the other
 * helpers; keep the public import path stable. Legacy stock fallback covers are
 * ignored so the UI shows the local music placeholder instead.
 */
export function getArtworkUrlForRole(
  url: string | null | undefined,
  role: ArtworkRole,
): string {
  if (isFallbackArtworkUrl(url)) return "";
  return fitArtworkUrlForRole(url, role);
}

const YOUTUBE_THUMBNAIL_BASE = "https://i.ytimg.com";

export type YouTubeArtworkQuality = "default" | "mq" | "hq" | "sd" | "max";

const YOUTUBE_THUMBNAIL_SUFFIXES: Record<YouTubeArtworkQuality, string> = {
  default: "default.jpg",
  mq: "mqdefault.jpg",
  hq: "hqdefault.jpg",
  sd: "sddefault.jpg",
  max: "maxresdefault.jpg",
};

/** Pick the largest real thumbnail (YouTube lists sizes in ascending order). */
function bestThumbnailUrl(
  candidates: { url: string; width: number; height: number }[],
): string {
  let best = candidates[0];
  let bestArea = best.width * best.height;

  for (let i = 1; i < candidates.length; i += 1) {
    const area = candidates[i].width * candidates[i].height;
    if (area >= bestArea) {
      best = candidates[i];
      bestArea = area;
    }
  }

  return best.url;
}

/** Low mode asks for the smallest real thumbnail the source advertised. */
function smallestThumbnailUrl(
  candidates: { url: string; width: number; height: number }[],
): string {
  let smallest = candidates[0];
  let smallestArea = smallest.width * smallest.height;

  for (let i = 1; i < candidates.length; i += 1) {
    const area = candidates[i].width * candidates[i].height;
    if (area < smallestArea) {
      smallest = candidates[i];
      smallestArea = area;
    }
  }

  return smallest.url;
}

/**
 * Downgrade an artwork URL that came back from an API. Only known YouTube
 * thumbnail URLs are rewritten; other providers keep their original URL.
 */
export function fitArtworkUrlToMode(url: string, mode: DataMode): string {
  // Server-side API routes only know the `mode` query parameter, so keep the
  // data-saver resize proxy here. On the client, the saved image quality is
  // the source of truth and `fitArtworkUrlToQuality` applies it.
  if (mode === "low" && /^https?:\/\//i.test(url)) {
    const source = url.includes("i.ytimg.com")
      ? url.replace(/\/(maxres|sd|hq|mq)?default\.jpg(?=[?#]|$)/, "/mqdefault.jpg")
      : url;
    return buildImageProxyUrl(source, IMAGE_QUALITY_TARGET_WIDTH["data-saver"].list, 70);
  }
  return fitArtworkUrlToQuality(url, "list");
}

// Local, always-available placeholder. The old remote Unsplash party photo
// made every missing cover look like the same party image.
const DEFAULT_ARTWORK_FALLBACK = "/placeholder.svg";

export function getYouTubeArtworkUrl(
  videoId: string | undefined,
  // hq is the reliable 480x360 thumbnail. maxres is often missing (it returns
  // a 120x90 placeholder), so UI callers use hq and low mode uses /api/image.
  quality: YouTubeArtworkQuality = "hq",
  mode: DataMode = "high",
  role: ArtworkRole = "list",
): string | null {
  if (!videoId) return null;
  if (mode === "low") {
    const targetWidth = IMAGE_QUALITY_TARGET_WIDTH["data-saver"][role];
    return buildImageProxyUrl(
      `${YOUTUBE_THUMBNAIL_BASE}/vi/${videoId}/mqdefault.jpg`,
      targetWidth,
      70,
    );
  }
  const baseUrl = `${YOUTUBE_THUMBNAIL_BASE}/vi/${videoId}/${YOUTUBE_THUMBNAIL_SUFFIXES[quality]}`;
  return fitArtworkUrlToQuality(baseUrl, role);
}

export function getDefaultArtworkFallbackUrl(): string {
  return DEFAULT_ARTWORK_FALLBACK;
}

/**
 * Artist/album/playlist artwork returned by YouTube Music legitimately lives on
 * yt3/lh3.googleusercontent.com. Rejecting that whole host replaced every one
 * of those per-entity covers with the same editorial still, which is why most
 * cards showed one fallback while a few i.ytimg.com covers loaded. Keep the
 * real URL; each <img> already has an onError fallback for URLs that truly die.
 */
export function normalizeArtworkUrl(url: string | null | undefined): string {
  const value = (url || "").trim();
  if (value.startsWith("blob:") || value.startsWith("data:image/")) return value;
  if (isFallbackArtworkUrl(value) || !/^(https?:\/\/|\/)/i.test(value)) {
    return getDefaultArtworkFallbackUrl();
  }
  // Apply the saved artwork size so collections/cards do not download a 480px
  // thumbnail for a 48px slot in data saver.
  return fitArtworkUrlToQuality(value, "list");
}

export function getTrackArtworkUrl(
  track: { youtubeId?: string; coverUrl?: string; localArtwork?: string } | null | undefined,
  quality: YouTubeArtworkQuality = "hq",
  mode: DataMode = "high",
  role: ArtworkRole = "list",
): string {
  if (track?.localArtwork) return track.localArtwork;
  const youtubeUrl = track?.youtubeId
    ? getYouTubeArtworkUrl(track.youtubeId, quality, mode, role)
    : null;
  // Covers supplied by curated data / APIs go through the same size rule, so
  // musicProvider's hqdefault URLs become mq in data-saver and maxres in high
  // large contexts without touching the stored source URLs.
  const cover =
    track?.coverUrl && !isFallbackArtworkUrl(track.coverUrl)
      ? fitArtworkUrlToQuality(track.coverUrl, role)
      : "";
  return youtubeUrl || cover || getDefaultArtworkFallbackUrl();
}

/**
 * A local, guaranteed-to-render second step after a remote artwork fails.
 * Callers keep the same signature; the track/quality arguments are accepted so
 * no call site has to guess a fallback quality that may also 404.
 */
export function getTrackArtworkFallbackUrl(
  _track: { youtubeId?: string; coverUrl?: string; localArtwork?: string } | null | undefined,
  _quality: YouTubeArtworkQuality = "hq",
  _mode: DataMode = "high",
): string {
  void _track;
  void _quality;
  void _mode;
  return "/placeholder.svg";
}

/**
 * Mobile artwork resolver.
 *
 * Unlike the desktop helper, this keeps the artwork URL that came with the
 * track (including downloaded/offline metadata) instead of recomputing a
 * YouTube thumbnail from `youtubeId` on every render. The same song therefore
 * keeps the same URL across online/offline playback, Next/Previous and seeks,
 * so the browser does not reload or blink the image.
 */
export function getStableTrackArtworkUrl(
  track: { youtubeId?: string; coverUrl?: string; localArtwork?: string } | null | undefined,
  quality: YouTubeArtworkQuality = "hq",
  mode: DataMode = "high",
  role: ArtworkRole = "list",
): string {
  // Ignore the old shared fallback image so a track that has a YouTube id
  // always shows its real thumbnail instead of the party placeholder.
  if (track?.localArtwork) return track.localArtwork;
  const rawCover = (track?.coverUrl || "").trim();
  const cover = isFallbackArtworkUrl(rawCover) ? "" : rawCover;
  // In data-saver, recompute the smallest YouTube thumbnail so artwork that
  // came back from an API as a maxres URL is not downloaded at full size.
  if (mode === "low" || getActiveImageQuality() === "data-saver") {
    const lowQualityUrl = track?.youtubeId
      ? getYouTubeArtworkUrl(track.youtubeId, "default", "low", role)
      : null;
    return lowQualityUrl || fitArtworkUrlToQuality(cover, role) || getDefaultArtworkFallbackUrl();
  }
  if (cover) return fitArtworkUrlToQuality(cover, role);
  return getTrackArtworkUrl({ youtubeId: track?.youtubeId, coverUrl: cover }, quality, mode, role);
}

/** One-shot fallback for mobile images; never swaps between qualities. */
export function getStableArtworkFallbackUrl(): string {
  // Local and guaranteed to exist; no extra network request in data-saver mode.
  return "/placeholder.svg";
}

/** Avoid reloading the fallback when the fallback itself fails to decode. */
export function applyStableArtworkFallback(image: HTMLImageElement): void {
  const fallback = getStableArtworkFallbackUrl();
  let absolute = fallback;
  try {
    absolute = new URL(fallback, typeof window === "undefined" ? undefined : window.location.href).href;
  } catch {
    // Fallback is already an absolute URL in practice.
  }
  if (image.src !== absolute) image.src = fallback;
}

export function getYouTubeThumbnailUrl(
  thumbnails: { url?: string; width?: number; height?: number }[] = [],
  videoId?: string,
  fallbackQuality: YouTubeArtworkQuality = "hq",
  mode: DataMode = "high",
  role: ArtworkRole = "list",
): string {
  const candidates = thumbnails
    .map((thumbnail) => ({
      url: thumbnail?.url,
      width: typeof thumbnail?.width === "number" ? thumbnail.width : 0,
      height: typeof thumbnail?.height === "number" ? thumbnail.height : 0,
    }))
    .filter(
      (thumbnail): thumbnail is { url: string; width: number; height: number } =>
        Boolean(thumbnail.url),
    );

  // Tracks always have a videoId. Use the caller's reliable quality (hq by
  // default) instead of maxres: maxresdefault is frequently a 120×90 blank
  // placeholder and would also break Low mode's bandwidth budget.
  if (videoId) {
    const resolved = getYouTubeArtworkUrl(videoId, fallbackQuality, mode, role);
    if (resolved) return resolved;
  }

  // Artists, albums and playlists (no videoId): use the real thumbnail that the
  // source returned for that specific entity instead of the shared default.
  if (candidates.length > 0) {
    const chosen = mode === "low" ? smallestThumbnailUrl(candidates) : bestThumbnailUrl(candidates);
    return normalizeArtworkUrl(fitArtworkUrlToQuality(chosen, role));
  }

  const fallback = videoId ? getYouTubeArtworkUrl(videoId, fallbackQuality, mode, role) : null;
  return fallback || getDefaultArtworkFallbackUrl();
}
