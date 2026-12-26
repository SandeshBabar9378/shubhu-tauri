import type { BetterLyricsQuery } from "@/lib/lyrics/betterLyricsApi";

const API_BASE = "https://api.betterlyrics.org";
const DEFAULT_TIMEOUT_MS = 10_000;

export type BetterLyricsUpstreamResult =
  | {
      kind: "ok";
      ttml: string;
      score: number | null;
      cacheStatus: string | null;
      authMode: string | null;
      rateLimitType: string | null;
    }
  | {
      kind:
        | "not_found"
        | "auth_required"
        | "rate_limited"
        | "bad_request"
        | "unavailable"
        | "server_error"
        | "network_error";
      status: number;
      message: string;
      retryAfterSec?: number;
      cacheStatus: string | null;
      rateLimitType: string | null;
    };

export type BetterLyricsEndpointResult =
  | {
      kind: "ok";
      text: string;
      score: number | null;
      provider: string | null;
      cacheStatus: string | null;
      authMode: string | null;
      rateLimitType: string | null;
    }
  | {
      kind:
        | "not_found"
        | "auth_required"
        | "rate_limited"
        | "bad_request"
        | "unavailable"
        | "server_error"
        | "network_error";
      status: number;
      message: string;
      retryAfterSec?: number;
      cacheStatus: string | null;
      rateLimitType: string | null;
    };

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number.parseInt(value, 10);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 300);

  const date = Date.parse(value);
  if (!Number.isNaN(date)) {
    return Math.min(Math.max(0, Math.round((date - Date.now()) / 1000)), 300);
  }
  return undefined;
}

/**
 * Calls Better Lyrics from the server only.
 *
 * The API key, when configured, never reaches the browser. The provider is
 * cache-first: cached songs work without a key, while an uncached song returns
 * 401. Both cases are reported as data, never thrown.
 */
export async function fetchBetterLyricsEndpoint(
  query: BetterLyricsQuery,
  endpoint: "/getLyrics" | "/qq/getLyrics" | "/kugou/getLyrics",
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<BetterLyricsEndpointResult> {
  const title = query.title.trim();
  const artist = query.artist.trim();
  const album = query.album.trim();

  if (!title && !artist) {
    return {
      kind: "bad_request",
      status: 400,
      message: "A song title or artist is required.",
      cacheStatus: null,
      rateLimitType: null,
    };
  }

  const params = new URLSearchParams();
  params.set("s", title);
  params.set("a", artist);
  params.set("al", album);
  if (query.durationSec > 0) params.set("d", String(Math.round(query.durationSec)));

  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "Shubhu Music Player/1.0 (+https://shubhu-version3.vercel.app)",
  };
  const apiKey = process.env.BETTER_LYRICS_API_KEY?.trim();
  if (apiKey) headers["X-API-Key"] = apiKey;

  const timeout = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const timer = new AbortController();
  const timerId = setTimeout(() => timer.abort(), timeout);

  const signals: AbortSignal[] = [timer.signal];
  if (options.signal) signals.push(options.signal);

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${endpoint}?${params.toString()}`, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals),
    });
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      kind: aborted && !timer.signal.aborted ? "network_error" : "network_error",
      status: 0,
      message: aborted ? "The lyrics request timed out." : "Could not reach Better Lyrics.",
      cacheStatus: null,
      rateLimitType: null,
    };
  } finally {
    clearTimeout(timerId);
  }

  const cacheStatus = response.headers.get("x-cache-status");
  const rateLimitType = response.headers.get("x-ratelimit-type");
  const authMode = response.headers.get("x-auth-mode");
  const retryAfterSec = parseRetryAfter(response.headers.get("retry-after"));

  if (response.ok) {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return {
        kind: "unavailable",
        status: 502,
        message: "Better Lyrics returned an unreadable response.",
        cacheStatus,
        rateLimitType,
      };
    }

    const record = payload as {
      ttml?: unknown;
      lyrics?: unknown;
      score?: unknown;
      provider?: unknown;
    } | null;
    const rawText =
      endpoint === "/getLyrics" ? record?.ttml : record?.lyrics ?? record?.ttml;
    const text = typeof rawText === "string" ? rawText : "";
    if (!text.trim()) {
      return {
        kind: "unavailable",
        status: 502,
        message: "Better Lyrics returned no lyrics for this track.",
        cacheStatus,
        rateLimitType,
      };
    }

    const score =
      record && typeof record.score === "number" && Number.isFinite(record.score)
        ? record.score
        : null;
    const provider =
      record && typeof record.provider === "string" && record.provider.trim()
        ? record.provider
        : null;

    return {
      kind: "ok",
      text,
      score,
      provider,
      cacheStatus,
      authMode,
      rateLimitType,
    };
  }

  const status = response.status;
  let message = "";
  try {
    const body = (await response.json()) as { error?: unknown; message?: unknown };
    if (typeof body?.message === "string" && body.message.trim()) message = body.message;
    else if (typeof body?.error === "string") message = body.error;
  } catch {
    // Some errors (422 / exhausted 429) are plain text.
    try {
      message = (await response.text()).trim();
    } catch {
      message = "";
    }
  }

  switch (status) {
    case 401:
      return {
        kind: "auth_required",
        status,
        message:
          message ||
          "This song is not in the shared lyrics cache yet. It needs a cached match before it can load.",
        retryAfterSec,
        cacheStatus,
        rateLimitType,
      };
    case 404:
      return {
        kind: "not_found",
        status,
        message: message || "Better Lyrics has no lyrics for this track.",
        retryAfterSec,
        cacheStatus,
        rateLimitType,
      };
    case 422:
      return {
        kind: "bad_request",
        status,
        message: message || "The song metadata was not enough to search.",
        retryAfterSec,
        cacheStatus,
        rateLimitType,
      };
    case 429:
      return {
        kind: "rate_limited",
        status,
        message: message || "Better Lyrics is rate limiting requests. Try again shortly.",
        retryAfterSec: retryAfterSec ?? 30,
        cacheStatus,
        rateLimitType,
      };
    case 503:
      return {
        kind: "unavailable",
        status,
        message: message || "Better Lyrics is temporarily unavailable.",
        retryAfterSec: retryAfterSec ?? 30,
        cacheStatus,
        rateLimitType,
      };
    default:
      return {
        kind: status >= 500 ? "server_error" : "unavailable",
        status,
        message: message || `Better Lyrics responded with HTTP ${status}.`,
        retryAfterSec,
        cacheStatus,
        rateLimitType,
      };
  }
}

/**
 * Calls the default Better Lyrics endpoint and flattens the result to the
 * original shape. Kept for existing callers and tests; new code uses
 * `fetchBetterLyricsEndpoint` for the QQ and KuGou provider endpoints.
 */
export async function fetchBetterLyrics(
  query: BetterLyricsQuery,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<BetterLyricsUpstreamResult> {
  const result = await fetchBetterLyricsEndpoint(query, "/getLyrics", options);
  if (result.kind === "ok") {
    return {
      kind: "ok",
      ttml: result.text,
      score: result.score,
      cacheStatus: result.cacheStatus,
      authMode: result.authMode,
      rateLimitType: result.rateLimitType,
    };
  }
  return result;
}
