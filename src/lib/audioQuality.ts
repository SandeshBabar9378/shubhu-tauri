// LOCKED: verified sizes. Do not change without updating tests.
/**
 * Shared audio-quality preference.
 *
 * Three settings:
 *   high   — peak: keep the source's best audio (256–320 kbps), no extra
 *            compression.
 *   medium — about 128 kbps, the sweet spot for everyday phone listening.
 *            This is the default.
 *   low    — about 48–64 kbps Opus, roughly 1.5–2 MB per song.
 *
 * Like `dataMode.ts` and `imageQuality.ts`, this module has no React import so
 * non-React callers (the download manager, the API helpers) can read the
 * current value. React components subscribe through `useAudioQuality`.
 */

export type AudioQuality = "high" | "medium" | "low";

export const AUDIO_QUALITY_STORAGE_KEY = "shubhu_audio_quality";
export const AUDIO_QUALITY_EVENT = "shubhu:audio-quality";
export const DEFAULT_AUDIO_QUALITY: AudioQuality = "medium";

type Listener = (quality: AudioQuality) => void;

const listeners = new Set<Listener>();
let activeQuality: AudioQuality | null = null;
let eventsBound = false;
let hydrated = false;

export function normaliseAudioQuality(value: string | null | undefined): AudioQuality {
  return value === "medium" || value === "low" || value === "high"
    ? value
    : DEFAULT_AUDIO_QUALITY;
}

export function markAudioQualityHydrated(): void {
  if (hydrated) return;
  hydrated = true;
  syncFromStorage();
}

function readStoredQuality(): AudioQuality {
  if (typeof window === "undefined" || !hydrated) return DEFAULT_AUDIO_QUALITY;
  try {
    const stored = window.localStorage.getItem(AUDIO_QUALITY_STORAGE_KEY);
    if (stored === "high" || stored === "medium" || stored === "low") return stored;
  } catch {
    // Fall through to the pre-paint value below.
  }
  // The pre-paint script in layout.tsx writes this before React hydrates, so
  // non-React callers still agree with the saved value in locked-down storage.
  const bootstrap = window.document.documentElement.getAttribute("data-audio-quality");
  if (bootstrap === "high" || bootstrap === "medium" || bootstrap === "low") return bootstrap;
  return DEFAULT_AUDIO_QUALITY;
}

function applyQuality(next: AudioQuality) {
  activeQuality = next;
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-audio-quality", next);
  }
  listeners.forEach((listener) => listener(next));
}

function syncFromStorage() {
  applyQuality(readStoredQuality());
}

function onStorage(event: StorageEvent) {
  if (event.key !== AUDIO_QUALITY_STORAGE_KEY) return;
  syncFromStorage();
}

function onCustomEvent() {
  syncFromStorage();
}

function bindWindowEvents() {
  if (eventsBound || typeof window === "undefined") return;
  window.addEventListener("storage", onStorage);
  window.addEventListener(AUDIO_QUALITY_EVENT, onCustomEvent);
  eventsBound = true;
}

/** Current quality for non-React callers, available before the first render. */
export function getActiveAudioQuality(): AudioQuality {
  if (!hydrated) return DEFAULT_AUDIO_QUALITY;
  if (activeQuality === null) activeQuality = readStoredQuality();
  return activeQuality;
}

export function subscribeAudioQuality(listener: Listener): () => void {
  listeners.add(listener);
  bindWindowEvents();
  return () => {
    listeners.delete(listener);
  };
}

export function setActiveAudioQuality(next: AudioQuality): void {
  hydrated = true;
  const normalised = normaliseAudioQuality(next);
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(AUDIO_QUALITY_STORAGE_KEY, normalised);
    }
  } catch {
    // Storage can be unavailable; the in-memory value still updates below.
  }

  if (typeof window !== "undefined") {
    // The subscription handler applies the change synchronously so the player
    // re-applies the requested level without a reload.
    window.dispatchEvent(new CustomEvent(AUDIO_QUALITY_EVENT, { detail: normalised }));
  } else {
    applyQuality(normalised);
  }
}

/**
 * Ordered YouTube playback levels this setting maps to, best first. The player
 * picks the highest level it actually supports from the list.
 *
 * High stops at 720p on purpose: it carries the best practical audio bitrate
 * without dragging a 1080p/4K video stream into an audio-only session.
 */
const YOUTUBE_LEVEL_PREFERENCE: Record<AudioQuality, string[]> = {
  high: ["hd720", "large", "medium", "small"],
  medium: ["medium", "large", "hd720", "small"],
  low: ["small", "tiny", "medium"],
};

/** The preferred YouTube level for a quality, used when no level list exists. */
export function preferredYouTubeQuality(quality: AudioQuality): string {
  return YOUTUBE_LEVEL_PREFERENCE[quality][0];
}

/** Picks the best supported level for the current preference. */
export function resolveYouTubeQuality(
  quality: AudioQuality,
  available: string[] = [],
): string {
  const preference = YOUTUBE_LEVEL_PREFERENCE[quality];
  if (available.length > 0) {
    for (const level of preference) {
      if (available.includes(level)) return level;
    }
    // Nothing on the list matched; keep YouTube's own best level rather than
    // forcing an unsupported one.
    return "default";
  }
  return preference[0];
}
