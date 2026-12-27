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
const bundledBuild = process.env.NEXT_PUBLIC_SHUBHU_BUNDLED === "1";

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
  if (typeof window === "undefined") return false;
  return isTauriShell() && (
    window.location.hostname === "tauri.localhost" ||
    window.location.protocol === "tauri:" ||
    window.location.protocol === "asset:"
  );
}

function shellReportsOffline(): boolean {
  // The health check itself must be able to recover an API outage.
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/** Convert an app-relative API path to an absolute URL when bundled. */
export function resolveApiUrl(path: string): string {
  if (!bundledBuild && !isBundledShell()) return path;
  if (!path.startsWith("/api/")) return path;
  return `${REMOTE_API_ORIGIN}${path}`;
}

/** Rewrite `/api/image?...` URLs for the bundled shell; web keeps them. */
export function resolveAssetUrl(url: string): string {
  return resolveApiUrl(url);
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
export class ApiResponseError extends Error {
  readonly status: number;

  constructor(status: number, path: string) {
    super(`Unexpected response from ${path} (HTTP ${status}).`);
    this.name = "ApiResponseError";
    this.status = status;
  }
}

function validateApiResponse(response: Response, path: string, method: string): Response {
  if (method === "HEAD" || [204, 205, 304].includes(response.status)) return response;
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "";
  const json = type === "application/json" || type.endsWith("+json");
  const valid = json || (response.ok && (
    ((path === "/api/image" || path === "/api/radio/favicon") && type.startsWith("image/")) ||
    (path === "/api/download" && (type.startsWith("audio/") || type === "application/octet-stream" || type === "video/webm")) ||
    (path === "/api/radio/stream" && (
      /^(audio|video)\//.test(type) || type.includes("mpegurl") || type === "application/octet-stream"
    ))
  ));
  if (valid) return response;
  void response.body?.cancel().catch(() => {});
  throw new ApiResponseError(response.status, path);
}

function installFetchInterceptor() {
  if (fetchInstalled || typeof window === "undefined" || typeof window.fetch !== "function") return;
  if (!isBundledShell()) return;
  fetchInstalled = true;
  const originalFetch = window.fetch.bind(window);

  window.fetch = async (input, init) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    let url: URL;
    try {
      url = new URL(rawUrl, window.location.href);
    } catch {
      return originalFetch(input, init);
    }
    const local = url.protocol === window.location.protocol && url.host === window.location.host;
    if (!url.pathname.startsWith("/api/") || (!local && url.origin !== REMOTE_API_ORIGIN)) {
      return originalFetch(input, init);
    }
    if (shellReportsOffline()) throw new OfflineRequestError();
    const tauriFetch = await loadTauriFetch();
    if (!tauriFetch) throw new Error("The bundled HTTP transport is unavailable.");
    const absolute = `${REMOTE_API_ORIGIN}${url.pathname}${url.search}`;
    // Keep bodies, headers and cancellation for callers using a Request.
    // The native client's origin-scoped cookie jar manages the session.
    const request = input instanceof Request
      ? new Request(absolute, new Request(input, init))
      : new Request(absolute, init);
    const response = await tauriFetch(request);
    return validateApiResponse(response, url.pathname, request.method);
  };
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
      const shouldFallback = src.includes("/api/image") || /^https?:\/\//i.test(src);
      if (!shouldFallback) return;
      if (src.endsWith("/placeholder.svg")) return;
      img.dataset.shubhuFallbackApplied = "1";
      img.removeAttribute("srcset");
      img.src = "/placeholder.svg";
    },
    true,
  );
}

/** Idempotent bootstrap; safe to call from any client entry. */
export function installOfflineRuntime(): void {
  if (!isBundledShell()) return;
  installFetchInterceptor();
  installImageFallback();
}

installOfflineRuntime();
