/**
 * Full-screen Now Playing / lyrics backdrop colour source.
 *
 * "album" (default) samples the artwork thumbnail, which is the existing look.
 * "theme" uses the active theme accent instead, so the backdrop stays in the
 * theme's colour family. Follows the tiny external-store pattern used by
 * `homeMode.ts` / `podcastSettings.ts`.
 */

export type NowPlayingColorSource = "album" | "theme";

export const NOW_PLAYING_COLOR_STORAGE_KEY = "shubhu_np_color_source";
export const DEFAULT_NOW_PLAYING_COLOR: NowPlayingColorSource = "album";

type Listener = (source: NowPlayingColorSource) => void;

const listeners = new Set<Listener>();
let activeSource: NowPlayingColorSource | null = null;
let storageBound = false;

export function normaliseNowPlayingColor(
  value: string | null | undefined,
): NowPlayingColorSource {
  return value === "theme" || value === "album" ? value : DEFAULT_NOW_PLAYING_COLOR;
}

function readStoredSource(): NowPlayingColorSource {
  if (typeof window === "undefined") return DEFAULT_NOW_PLAYING_COLOR;
  try {
    return normaliseNowPlayingColor(window.localStorage.getItem(NOW_PLAYING_COLOR_STORAGE_KEY));
  } catch {
    return DEFAULT_NOW_PLAYING_COLOR;
  }
}

function emit(next: NowPlayingColorSource) {
  activeSource = next;
  listeners.forEach((listener) => listener(next));
}

function onStorage(event: StorageEvent) {
  if (event.key !== NOW_PLAYING_COLOR_STORAGE_KEY) return;
  emit(normaliseNowPlayingColor(event.newValue));
}

/** Current source for non-React callers, including before the first render. */
export function getActiveNowPlayingColor(): NowPlayingColorSource {
  if (activeSource === null) activeSource = readStoredSource();
  return activeSource;
}

/** React subscription. The server snapshot stays at the default (album). */
export function subscribeNowPlayingColor(listener: Listener): () => void {
  listeners.add(listener);

  if (!storageBound && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
    storageBound = true;
  }

  listener(getActiveNowPlayingColor());

  return () => {
    listeners.delete(listener);
  };
}

export function setActiveNowPlayingColor(next: NowPlayingColorSource): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(NOW_PLAYING_COLOR_STORAGE_KEY, next);
    }
  } catch {
    // Storage can be unavailable; keep the in-memory value for this session.
  }
  emit(next);
}
