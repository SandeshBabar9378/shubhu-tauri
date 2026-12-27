// LOCKED: verified sizes. Do not change without updating tests.
// Use the same alias as every other consumer so the bundler shares one module
// instance (a relative specifier can resolve to a second copy of the store).
import { getActiveDataMode, markDataModeHydrated, setActiveDataMode } from "@/lib/dataMode";
import { REMOTE_API_ORIGIN, resolveAssetUrl } from "@/lib/offlineRuntime";

/**
 * Shared image-quality preference.
 *
 * Three settings:
 *   data-saver — smallest YouTube thumbnails (mqdefault) everywhere.
 *   balanced   — today's artwork (default), so existing URLs do not change.
 *   high       — the largest thumbnail on the fullscreen player and on large
 *                artist/album headers; lists keep their balanced size.
 *
 * Like `dataMode.ts`, this module has no React import so the artwork helpers
 * can read the active value. React components subscribe through
 * `useImageQuality`, which also listens for the custom event below.
 */

export type ImageQuality = "data-saver" | "balanced" | "high";
export type ArtworkRole = "list" | "large";
/** The thumbnail sizes i.ytimg.com actually serves, smallest first. */
export type ArtworkSize = "default" | "mq" | "hq" | "sd" | "max";
/** Rendered width of each size, used by the resize helper and the Settings copy. */
export const ARTWORK_SIZE_WIDTH: Record<ArtworkSize, number> = {
  default: 120,
  mq: 320,
  hq: 480,
  sd: 640,
  max: 1280,
};

/**
 * Target pixel width per ImageQuality and ArtworkRole:
 *   data-saver — thumbnail 120px, player cover 240px
 *   balanced   — thumbnail 320px, player cover 512px
 *   high       — thumbnail 640px, player cover 1280px (original)
 */
export const IMAGE_QUALITY_TARGET_WIDTH: Record<ImageQuality, Record<ArtworkRole, number>> = {
  "data-saver": { list: 120, large: 240 },
  balanced: { list: 320, large: 512 },
  high: { list: 640, large: 1280 },
};

export const IMAGE_QUALITY_STORAGE_KEY = "shubhu_image_quality";
export const IMAGE_QUALITY_EVENT = "shubhu:image-quality";
export const DEFAULT_IMAGE_QUALITY: ImageQuality = "balanced";

type Listener = (quality: ImageQuality) => void;

const listeners = new Set<Listener>();
let activeQuality: ImageQuality | null = null;
let eventsBound = false;
let hydrated = false;

export function normaliseImageQuality(value: string | null | undefined): ImageQuality {
  return value === "data-saver" || value === "high" ? value : DEFAULT_IMAGE_QUALITY;
}

export function markImageQualityHydrated(): void {
  if (hydrated) return;
  hydrated = true;
  markDataModeHydrated();
  syncFromStorage();
}

/**
 * Reads the saved quality. When the new key has never been written, an older
 * "low" data-mode preference is treated as data-saver so users who already
 * chose it keep the same artwork instead of silently jumping to balanced.
 */
function readStoredQuality(): ImageQuality {
  if (typeof window === "undefined" || !hydrated) return DEFAULT_IMAGE_QUALITY;
  try {
    const stored = window.localStorage.getItem(IMAGE_QUALITY_STORAGE_KEY);
    if (stored === "data-saver" || stored === "balanced" || stored === "high") return stored;
    return getActiveDataMode() === "low" ? "data-saver" : DEFAULT_IMAGE_QUALITY;
  } catch {
    return DEFAULT_IMAGE_QUALITY;
  }
}

function applyQuality(next: ImageQuality) {
  activeQuality = next;
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-image-quality", next);
  }
  listeners.forEach((listener) => listener(next));
}

function syncFromStorage() {
  applyQuality(readStoredQuality());
}

function onStorage(event: StorageEvent) {
  if (event.key !== IMAGE_QUALITY_STORAGE_KEY) return;
  syncFromStorage();
}

function onCustomEvent() {
  syncFromStorage();
}

function bindWindowEvents() {
  if (eventsBound || typeof window === "undefined") return;
  window.addEventListener("storage", onStorage);
  window.addEventListener(IMAGE_QUALITY_EVENT, onCustomEvent);
  eventsBound = true;
}

/** Current quality for non-React callers, available before the first render. */
export function getActiveImageQuality(): ImageQuality {
  // The <html> attribute is written by every applyQuality() call, so it is the
  // one value every bundle instance agrees on. Prefer it over per-instance
  // state, which can lag behind after a hot reload or a late mount.
  if (typeof window !== "undefined") {
    const attr = document.documentElement.getAttribute("data-image-quality");
    if (attr === "data-saver" || attr === "balanced" || attr === "high") {
      activeQuality = attr;
      hydrated = true;
      return attr;
    }
  }
  if (!hydrated) return DEFAULT_IMAGE_QUALITY;
  if (activeQuality === null) activeQuality = readStoredQuality();
  return activeQuality;
}

export function subscribeImageQuality(listener: Listener): () => void {
  listeners.add(listener);
  bindWindowEvents();
  // React re-reads the snapshot after subscribing, so the current value is
  // picked up without calling the listener during the subscription itself.
  return () => {
    listeners.delete(listener);
  };
}

export function setActiveImageQuality(next: ImageQuality): void {
  hydrated = true;
  const normalised = normaliseImageQuality(next);
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(IMAGE_QUALITY_STORAGE_KEY, normalised);
    }
  } catch {
    // Storage can be unavailable; the in-memory value still updates below.
  }

  // Keep the older data-mode store in step: data-saver is also the mode that
  // trims API payloads, while balanced/high need the full result set.
  setActiveDataMode(normalised === "data-saver" ? "low" : "high");

  if (typeof window !== "undefined") {
    // Apply synchronously so the <html> attribute (which artwork helpers read
    // directly) is up to date before any re-render, then notify subscribers.
    applyQuality(normalised);
    window.dispatchEvent(new CustomEvent(IMAGE_QUALITY_EVENT, { detail: normalised }));
  } else {
    applyQuality(normalised);
  }
}

/**
 * The <html> attribute is the one value every bundle instance and every
 * pre-hydration render agrees on (the layout writes it before React starts),
 * so URL helpers read it first instead of per-module state.
 */
function currentQuality(): ImageQuality {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.getAttribute("data-image-quality");
    if (attr === "data-saver" || attr === "balanced" || attr === "high") return attr;
  }
  return getActiveImageQuality();
}

/**
 * Target size per role and quality:
 *   data-saver → 120px thumbnails, 240px player cover (via /api/image resize proxy).
 *   balanced   → 320px (mqdefault) on lists, 512px on covers.
 *   high       → 640px on lists, original (maxresdefault) on covers.
 */
const QUALITY_SIZE: Record<ImageQuality, Record<ArtworkRole, ArtworkSize>> = {
  "data-saver": { list: "default", large: "mq" },
  balanced: { list: "mq", large: "sd" },
  high: { list: "sd", large: "max" },
};

const YOUTUBE_SIZE_SUFFIX: Record<ArtworkSize, string> = {
  default: "default",
  mq: "mqdefault",
  hq: "hqdefault",
  sd: "sddefault",
  max: "maxresdefault",
};

export function resolveArtworkSize(
  _requested: ArtworkSize,
  role: ArtworkRole = "list",
): ArtworkSize {
  return QUALITY_SIZE[currentQuality()][role];
}

export function getTargetArtworkWidth(
  role: ArtworkRole = "list",
  quality: ImageQuality = currentQuality(),
): number {
  return IMAGE_QUALITY_TARGET_WIDTH[quality][role];
}

export function buildImageProxyUrl(
  sourceUrl: string,
  size: number,
  quality: number = 75,
): string {
  if (isArtworkProxyUrl(sourceUrl)) return resolveAssetUrl(sourceUrl);
  return resolveAssetUrl(`/api/image?url=${encodeURIComponent(sourceUrl)}&size=${size}&q=${quality}`);
}

export function isArtworkProxyUrl(url: string): boolean {
  return url.startsWith("/api/image?") || url.startsWith(`${REMOTE_API_ORIGIN}/api/image?`);
}

export function artworkCrossOrigin(url: string | null | undefined): "anonymous" | undefined {
  // The current production proxy predates the CORS header. Images can still
  // be displayed without CORS. Colour sampling gets its normal fallback.
  return url?.startsWith(`${REMOTE_API_ORIGIN}/api/image?`) ? undefined : "anonymous";
}

/**
 * YouTube's `/vi_webp/` thumbnails do NOT send `Access-Control-Allow-Origin`,
 * and the app samples artwork colours from a canvas. A WebP request would fail
 * CORS for every `<img crossOrigin="anonymous">`, so artwork stays JPEG — the
 * data saving comes from the 120px size instead of the format.
 */
export function shouldUseWebpArtwork(): boolean {
  return false;
}

/** Builds the i.ytimg.com URL for one thumbnail size (optionally WebP). */
export function buildYouTubeArtworkUrl(
  videoId: string,
  size: ArtworkSize,
  webp: boolean = false,
): string {
  const suffix = YOUTUBE_SIZE_SUFFIX[size];
  return webp
    ? `https://i.ytimg.com/vi_webp/${videoId}/${suffix}.webp`
    : `https://i.ytimg.com/vi/${videoId}/${suffix}.jpg`;
}

const YOUTUBE_THUMB_PATH = /\/(vi|vi_webp)\/([A-Za-z0-9_-]{6,})\/(?:default|mqdefault|hqdefault|sddefault|maxresdefault)\.(?:jpg|webp)(?=[?#]|$)/;

/**
 * Resizes hosts that take width/quality parameters in the URL. Anything else
 * is returned untouched, so an unknown CDN still works at its own size.
 */
export function fitRemoteArtworkUrl(
  url: string,
  width: number,
  quality: number,
  webp: boolean,
): string {
  if (!/^https?:\/\//i.test(url)) return url;

  // Unsplash: ?w=…&q=…&fm=webp
  if (url.includes("images.unsplash.com")) {
    try {
      const parsed = new URL(url);
      parsed.searchParams.set("w", String(width));
      parsed.searchParams.set("q", String(quality));
      if (webp) parsed.searchParams.set("fm", "webp");
      return parsed.toString();
    } catch {
      return url;
    }
  }

  // Google user content: =s512 / =w512-h512 suffix.
  if (url.includes("googleusercontent.com")) {
    if (/=s\d+(-c)?(?=$|[&#])/.test(url)) return url.replace(/=s\d+(-c)?(?=$|[&#])/, `=s${width}`);
    if (/=w\d+-h\d+/.test(url)) return url.replace(/=w\d+-h\d+/, `=w${width}-h${width}`);
    if (!url.includes("=")) {
      return `${url}${url.includes("?") ? "&" : "="}w${width}-h${width}`;
    }
  }

  return url;
}

/**
 * Rewrites an artwork URL to the active size and format.
 *   - data-saver: routes remote images through /api/image?size=120 (list) or 240 (large)
 *     so sharp resizes and caches lightweight WebP thumbnails.
 *   - balanced: uses 320px (mqdefault) for lists and 512px for large covers.
 *   - high: uses 640px for lists and original (maxresdefault) for large covers.
 */
export function fitArtworkUrlToQuality(
  url: string | null | undefined,
  role: ArtworkRole = "list",
): string {
  const value = url || "";
  if (!value) return value;
  if (isArtworkProxyUrl(value) || !/^https?:\/\//i.test(value)) return resolveAssetUrl(value);

  const active = currentQuality();
  const targetWidth = IMAGE_QUALITY_TARGET_WIDTH[active][role];
  const webp = shouldUseWebpArtwork();

  if (active === "data-saver") {
    // Use 16:9 mqdefault as the YouTube source so sharp crops/scales without 4:3 black bars.
    const source = value.includes("i.ytimg.com")
      ? value.replace(YOUTUBE_THUMB_PATH, (_match, _kind, videoId) => `/vi/${videoId}/mqdefault.jpg`)
      : fitRemoteArtworkUrl(value, targetWidth, 70, true);
    return buildImageProxyUrl(source, targetWidth, 70);
  }

  if (value.includes("i.ytimg.com")) {
    if (active === "balanced") {
      if (role === "list") {
        const replaced = value.replace(YOUTUBE_THUMB_PATH, (_match, _kind, videoId) => `/vi/${videoId}/mqdefault.jpg`);
        return replaced !== value ? replaced : fitRemoteArtworkUrl(value, targetWidth, 80, webp);
      }
      // Balanced large cover: 512px via proxy (using maxresdefault, with server fallback to hqdefault).
      const source = value.replace(YOUTUBE_THUMB_PATH, (_match, _kind, videoId) => `/vi/${videoId}/maxresdefault.jpg`);
      return buildImageProxyUrl(source, targetWidth, 80);
    }

    // High quality: 640px for list thumbnails, original maxresdefault for large covers.
    if (role === "list") {
      const source = value.replace(YOUTUBE_THUMB_PATH, (_match, _kind, videoId) => `/vi/${videoId}/maxresdefault.jpg`);
      return buildImageProxyUrl(source, targetWidth, 85);
    }
    const replaced = value.replace(YOUTUBE_THUMB_PATH, (_match, _kind, videoId) => `/vi/${videoId}/maxresdefault.jpg`);
    return replaced !== value ? replaced : value;
  }

  if (active === "high" && role === "large") {
    return value;
  }

  return fitRemoteArtworkUrl(value, targetWidth, active === "high" ? 85 : 80, webp);
}

/** Convenience for headers that receive an already-built artwork URL. */
export function getArtworkUrlForRole(
  url: string | null | undefined,
  role: ArtworkRole,
): string {
  return fitArtworkUrlToQuality(url, role);
}
