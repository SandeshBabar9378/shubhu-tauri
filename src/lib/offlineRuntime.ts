/**
 * Offline runtime bootstrap for the bundled Tauri Android shell.
 *
 * In Tauri the frontend is served from the local asset protocol
 * (http://tauri.localhost or asset://localhost), so relative `/api/...`
 * requests would hit the bundled static files instead of the Vercel backend.
 * This module:
 *  - detects the Tauri shell,
 *  - rewrites relative `/api/...` fetches to the remote backend using the
 *    Tauri HTTP plugin (bypasses CORS, works from the asset origin),
 *  - rejects API requests immediately with a typed error when offline,
 *  - rewrites `/api/image?...` artwork URLs to the remote backend when bundled,
 *  - swaps failed remote images to the bundled `/placeholder.svg` offline.
 *
 * On the web (Vercel / localhost) nothing is rewritten; same-origin APIs stay
 * exactly as they are today.
 */

export const REMOTE_API_ORIGIN = "https://s-rust-rho.vercel.app";

type TauriFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

let tauriFetchPromise: Promise<TauriFetch | null> | null = null;

function loadTauriFetch(): Promise<TauriFetch | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (!tauriFetchPromise) {
    tauriFetchPromise = import("@tauri-apps/plugin-http")
      .then((mod) => {
        const fn = (mod as { fetch?: TauriFetch }).fetch;
        return typeof fn === "function" ? fn : null;
      })
      .catch(() => null);
  }
  return tauriFetchPromise;
}

export function isTauriShell(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
    ShubhuNative?: unknown;
  };
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__ || w.ShubhuNative);
}

/** True when the app is running from the bundled shell (not a remote URL). */
export function isBundledShell(): boolean {
  return isTauriShell();
}

function shellReportsOffline(): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (typeof document !== "undefined" && document.documentElement.dataset.shubhuOffline === "1") {
    return true;
  }
  return false;
}

/** Convert an app-relative API path to an absolute URL when bundled. */
export function resolveApiUrl(path: string): string {
  if (!isTauriShell()) return path;
  if (!path.startsWith("/api/")) return path;
  return `${REMOTE_API_ORIGIN}${path}`;
}

/** Rewrite `/api/image?...` URLs for the bundled shell; web keeps them. */
export function resolveAssetUrl(url: string): string {
  if (!url || !isTauriShell()) return url;
  if (url.startsWith("/api/")) return `${REMOTE_API_ORIGIN}${url}`;
  return url;
}

export class OfflineRequestError extends Error {
  code: "OFFLINE";
  constructor(message = "You're offline") {
    super(message);
    this.name = "OfflineRequestError";
    this.code = "OFFLINE";
  }
}

export function isOfflineRequestError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof OfflineRequestError) return true;
  if (typeof error === "object" && (error as { code?: string }).code === "OFFLINE") return true;
  if (error instanceof Error) {
    return /offline|failed to fetch|network request failed|load failed/i.test(error.message);
  }
  return false;
}

let fetchInstalled = false;
let imageFallbackInstalled = false;
let bootstrapped = false;

function installFetchInterceptor() {
  if (fetchInstalled || typeof window === "undefined" || typeof window.fetch !== "function") return;
  if (!isTauriShell()) return;
  fetchInstalled = true;
  const originalFetch = window.fetch.bind(window);

  window.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let rawUrl = "";
    if (typeof input === "string") rawUrl = input;
    else if (input instanceof URL) rawUrl = input.href;
    else if (input && typeof input === "object" && "url" in input) rawUrl = String(input.url);

    if (rawUrl.startsWith("/api/")) {
      if (shellReportsOffline()) {
        return Promise.reject(new OfflineRequestError());
      }
      const absolute = `${REMOTE_API_ORIGIN}${rawUrl}`;
      return loadTauriFetch().then((tauriFetch) => {
        const nextInit: RequestInit = { ...(init || {}) };
        if (tauriFetch) {
          // Strip any credentials mode / signal quirks the plugin may reject.
          try {
            return tauriFetch(absolute, nextInit) as unknown as Promise<Response>;
          } catch {
            return Promise.reject(new OfflineRequestError());
          }
        }
        return originalFetch(absolute, nextInit);
      });
    }

    return originalFetch(input as RequestInfo, init);
  }) as typeof window.fetch;
}

function installImageFallback() {
  if (imageFallbackInstalled || typeof document === "undefined") return;
  imageFallbackInstalled = true;
  // Capture phase catches <img> load errors because they do not bubble.
  document.addEventListener(
    "error",
    (event) => {
      const target = event.target as HTMLElement | null;
      if (!target || !(target instanceof HTMLImageElement)) return;
      const img = target;
      if (img.dataset.shubhuFallbackApplied === "1") return;
      const src = img.currentSrc || img.getAttribute("src") || "";
      const shouldFallback =
        src.includes("/api/image") ||
        (!shellReportsOffline() ? false : /^https?:\/\//i.test(src));
      if (!shouldFallback) return;
      img.dataset.shubhuFallbackApplied = "1";
      img.src = "/placeholder.svg";
    },
    true,
  );
}

/** Idempotent bootstrap; safe to call from any client entry. */
export function installOfflineRuntime(): void {
  if (bootstrapped || typeof window === "undefined") return;
  bootstrapped = true;
  installFetchInterceptor();
  installImageFallback();
}
