import { NextRequest, NextResponse } from "next/server";
import type {
  BetterLyricsErrorBody,
  BetterLyricsErrorCode,
  BetterLyricsPayload,
} from "@/lib/lyrics/betterLyricsApi";
import { fetchBetterLyrics } from "@/lib/lyrics/betterLyricsServer";
import { parseTtml, TtmlParseError } from "@/lib/lyrics/ttml";

interface CacheEntry {
  expiresAt: number;
  status: number;
  body: BetterLyricsPayload | BetterLyricsErrorBody;
}

interface RouteResult {
  status: number;
  body: BetterLyricsPayload | BetterLyricsErrorBody;
  ttlMs: number;
  retryAfterSec?: number;
}

const MAX_CACHE_ENTRIES = 300;
const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
const NOT_FOUND_TTL_MS = 30 * 60 * 1000;
const AUTH_TTL_MS = 5 * 60 * 1000;
const INVALID_TTL_MS = 2 * 60 * 1000;
const TRANSIENT_TTL_MS = 15 * 1000;

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<RouteResult>>();

function pruneCache() {
  if (cache.size <= MAX_CACHE_ENTRIES) return;
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(key);
  }
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cache.delete(oldest);
  }
}

function cacheKey(title: string, artist: string, album: string, durationSec: number): string {
  return [title, artist, album, String(durationSec)]
    .map((value) => value.trim().toLowerCase().replace(/\s+/g, " "))
    .join("|");
}

function errorResult(
  error: BetterLyricsErrorCode,
  status: number,
  message: string,
  ttlMs: number,
  retryAfterSec?: number,
): RouteResult {
  return {
    status,
    body: { error, message, ...(retryAfterSec !== undefined ? { retryAfterSec } : {}) },
    ttlMs,
    retryAfterSec,
  };
}

function respond(result: RouteResult, cacheState: "HIT" | "MISS"): NextResponse {
  const headers: Record<string, string> = {
    "Cache-Control": "private, max-age=0, must-revalidate",
    "X-Shubhu-Lyrics-Cache": cacheState,
    "X-Content-Type-Options": "nosniff",
  };
  if (result.retryAfterSec !== undefined) {
    headers["Retry-After"] = String(result.retryAfterSec);
  }
  return NextResponse.json(result.body, { status: result.status, headers });
}

async function resolveLyrics(
  title: string,
  artist: string,
  album: string,
  durationSec: number,
): Promise<RouteResult> {
  const upstream = await fetchBetterLyrics({ title, artist, album, durationSec });

  if (upstream.kind !== "ok") {
    switch (upstream.kind) {
      case "not_found":
        return errorResult(
          "lyrics_not_found",
          404,
          "Better Lyrics has no lyrics for this track.",
          NOT_FOUND_TTL_MS,
        );
      case "auth_required":
        return errorResult(
          "lyrics_auth_required",
          401,
          "This track is not in the shared Better Lyrics cache yet.",
          AUTH_TTL_MS,
          upstream.retryAfterSec,
        );
      case "rate_limited":
        return errorResult(
          "lyrics_rate_limited",
          429,
          "Better Lyrics is rate limiting requests. Please try again shortly.",
          Math.min(Math.max((upstream.retryAfterSec ?? 30) * 1000, 10_000), 5 * 60 * 1000),
          upstream.retryAfterSec ?? 30,
        );
      case "bad_request":
        return errorResult(
          "missing_metadata",
          400,
          "A song title or artist is required to look up lyrics.",
          0,
        );
      case "network_error":
        return errorResult(
          "network_error",
          502,
          "Could not reach Better Lyrics. Check the connection and try again.",
          TRANSIENT_TTL_MS,
        );
      case "unavailable":
        return errorResult(
          "upstream_unavailable",
          503,
          "Better Lyrics is temporarily unavailable.",
          TRANSIENT_TTL_MS,
          upstream.retryAfterSec,
        );
      default:
        return errorResult(
          "upstream_error",
          502,
          "Better Lyrics could not return lyrics right now.",
          TRANSIENT_TTL_MS,
        );
    }
  }

  let lyrics;
  try {
    lyrics = parseTtml(upstream.ttml);
  } catch (error) {
    const reason = error instanceof TtmlParseError ? error.message : "Invalid TTML";
    if (process.env.NODE_ENV !== "production") {
      console.warn(`[better-lyrics] invalid TTML: ${reason}`);
    }
    return errorResult(
      "invalid_ttml",
      502,
      "The lyrics were received but could not be read.",
      INVALID_TTL_MS,
    );
  }

  if (lyrics.lines.length === 0 && lyrics.untimedLines.length === 0) {
    return errorResult(
      "lyrics_not_found",
      404,
      "Better Lyrics returned an empty lyric document for this track.",
      NOT_FOUND_TTL_MS,
    );
  }

  return {
    status: 200,
    ttlMs: SUCCESS_TTL_MS,
    body: {
      provider: "better-lyrics",
      fetchedAt: Date.now(),
      cached: false,
      upstreamCacheStatus: upstream.cacheStatus,
      score: upstream.score,
      lyrics,
    } satisfies BetterLyricsPayload,
  };
}

export async function GET(req: NextRequest) {
  let title = "";
  let artist = "";
  let album = "";
  let duration = "";

  try {
    const { searchParams } = new URL(req.url);
    title = (searchParams.get("title") || "").trim();
    artist = (searchParams.get("artist") || "").trim();
    album = (searchParams.get("album") || "").trim();
    duration = (searchParams.get("duration") || "").trim();
  } catch {
    return respond(
      errorResult("missing_metadata", 400, "The lyrics request could not be read.", 0),
      "MISS",
    );
  }

  if (!title && !artist) {
    return respond(
      errorResult(
        "missing_metadata",
        400,
        "A song title or artist is required to look up lyrics.",
        0,
      ),
      "MISS",
    );
  }

  const parsedDuration = Number(duration);
  const durationSec =
    Number.isFinite(parsedDuration) && parsedDuration > 0 ? Math.round(parsedDuration) : 0;

  const key = cacheKey(title, artist, album, durationSec);
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) {
    if (
      cached.status === 200 &&
      cached.body &&
      "provider" in cached.body
    ) {
      return respond(
        {
          status: 200,
          ttlMs: 0,
          body: { ...cached.body, cached: true },
        },
        "HIT",
      );
    }
    return respond({ status: cached.status, body: cached.body, ttlMs: 0 }, "HIT");
  }
  if (cached) cache.delete(key);

  const pending = inFlight.get(key);
  if (pending) {
    const result = await pending;
    return respond(
      result.status === 200
        ? { ...result, body: { ...(result.body as BetterLyricsPayload), cached: false } }
        : result,
      "MISS",
    );
  }

  const work = resolveLyrics(title, artist, album, durationSec);
  inFlight.set(key, work);

  let result: RouteResult;
  try {
    result = await work;
  } catch {
    result = errorResult(
      "upstream_error",
      502,
      "Better Lyrics could not return lyrics right now.",
      TRANSIENT_TTL_MS,
    );
  } finally {
    inFlight.delete(key);
  }

  if (result.ttlMs > 0) {
    cache.set(key, {
      status: result.status,
      body: result.body,
      expiresAt: Date.now() + result.ttlMs,
    });
    pruneCache();
  }

  return respond(result, "MISS");
}
