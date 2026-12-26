/**
 * Shared video-quality preference (used only while the player is in video mode).
 *
 * Four settings:
 *   auto   — let YouTube pick the best level for the connection (default)
 *   low    — 240p/144p, saves the most data
 *   medium — 360p/480p
 *   hd     — 720p/1080p when available
 *
 * Like `audioQuality.ts`, this module has no React import so non-React callers
 * can read the current value. React components subscribe through
 * `useVideoQuality`.
 */

export type VideoQuality = "auto" | "low" | "medium" | "hd";

export const VIDEO_QUALITY_STORAGE_KEY = "shubhu_video_quality";
export const VIDEO_QUALITY_EVENT = "shubhu:video-quality";
export const DEFAULT_VIDEO_QUALITY: VideoQuality = "auto";

type Listener = (quality: VideoQuality) => void;

const listeners = new Set<Listener>();
let activeQuality: VideoQuality | null = null;
let eventsBound = false;
let hydrated = false;

export function normaliseVideoQuality(value: string | null | undefined): VideoQuality {
  return value === "auto" || value === "low" || value === "medium" || value === "hd"
    ? value
    : DEFAULT_VIDEO_QUALITY;
}

export function markVideoQualityHydrated(): void {
  if (hydrated) return;
  hydrated = true;
  syncFromStorage();
}

function readStoredQuality(): VideoQuality {
  if (typeof window === "undefined" || !hydrated) return DEFAULT_VIDEO_QUALITY;
  try {
    const stored = window.localStorage.getItem(VIDEO_QUALITY_STORAGE_KEY);
    if (stored === "auto" || stored === "low" || stored === "medium" || stored === "hd") return stored;
  } catch {
    // Fall through to the default below.
  }
  return DEFAULT_VIDEO_QUALITY;
}

function applyQuality(next: VideoQuality) {
  activeQuality = next;
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-video-quality", next);
  }
  listeners.forEach((listener) => listener(next));
}

function syncFromStorage() {
  applyQuality(readStoredQuality());
}

function onStorage(event: StorageEvent) {
  if (event.key !== VIDEO_QUALITY_STORAGE_KEY) return;
  syncFromStorage();
}

function onCustomEvent() {
  syncFromStorage();
}

function bindWindowEvents() {
  if (eventsBound || typeof window === "undefined") return;
  window.addEventListener("storage", onStorage);
  window.addEventListener(VIDEO_QUALITY_EVENT, onCustomEvent);
  eventsBound = true;
}

/** Current quality for non-React callers, available before the first render. */
export function getActiveVideoQuality(): VideoQuality {
  if (!hydrated) return DEFAULT_VIDEO_QUALITY;
  if (activeQuality === null) activeQuality = readStoredQuality();
  return activeQuality;
}

export function subscribeVideoQuality(listener: Listener): () => void {
  listeners.add(listener);
  bindWindowEvents();
  return () => {
    listeners.delete(listener);
  };
}

export function setActiveVideoQuality(next: VideoQuality): void {
  hydrated = true;
  const normalised = normaliseVideoQuality(next);
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(VIDEO_QUALITY_STORAGE_KEY, normalised);
    }
  } catch {
    // Storage can be unavailable; the in-memory value still updates below.
  }

  if (typeof window !== "undefined") {
    applyQuality(normalised);
    window.dispatchEvent(new CustomEvent(VIDEO_QUALITY_EVENT, { detail: normalised }));
  } else {
    applyQuality(normalised);
  }
}

/** Ordered YouTube playback levels per setting, best first. */
const YOUTUBE_VIDEO_LEVEL_PREFERENCE: Record<VideoQuality, string[]> = {
  auto: ["hd2160", "hd1440", "hd1080", "hd720", "large", "medium", "small", "tiny"],
  low: ["small", "tiny", "medium"],
  medium: ["medium", "large", "small"],
  hd: ["hd1080", "hd720", "large", "medium", "small"],
};

/** Picks the best supported video level for the current preference. */
export function resolveYouTubeVideoQuality(
  quality: VideoQuality,
  available: string[] = [],
): string {
  const preference = YOUTUBE_VIDEO_LEVEL_PREFERENCE[quality];
  if (available.length > 0) {
    for (const level of preference) {
      if (available.includes(level)) return level;
    }
    return "default";
  }
  // Auto with no level list: let YouTube choose.
  return quality === "auto" ? "default" : preference[0];
}
