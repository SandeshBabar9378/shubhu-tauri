import { NextRequest, NextResponse } from "next/server";
import { resolveLyrics } from "@/lib/lyrics/lyricsServer";
import {
  DEFAULT_PROVIDER_ORDER,
  isLyricsProviderId,
  type LyricsProviderId,
  type ProviderAttempt,
  type ResolvedLyricsPayload,
} from "@/lib/lyrics/providers";

interface CacheEntry {
  expiresAt: number;
  status: number;
  body: unknown;
}

const MAX_CACHE_ENTRIES = 250;
const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
const NOT_FOUND_TTL_MS = 30 * 60 * 1000;
const BAD_REQUEST_TTL_MS = 0;

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<{ status: number; body: unknown; ttlMs: number }>>();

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

function cacheKey(
  title: string,
  artist: string,
  album: string,
  durationSec: number,
  videoId: string,
  provider: LyricsProviderId | null,
  order: LyricsProviderId[],
): string {
  return [
    provider ?? "auto",
    order.join(","),
    title,
    artist,
    album,
    String(durationSec),
    videoId,
  ]
    .map((value) => value.trim().toLowerCase().replace(/\s+/g, " "))
    .join("|");
}

function respond(
  status: number,
  body: unknown,
  cacheState: "HIT" | "MISS",
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, max-age=0, must-revalidate",
      "X-Shubhu-Lyrics-Cache": cacheState,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(req: NextRequest) {
  let title = "";
  let artist = "";
  let album = "";
  let duration = "";
  let videoId = "";
  let providerParam = "";
  let orderParam = "";

  try {
    const { searchParams } = new URL(req.url);
    title = (searchParams.get("title") || "").trim();
    artist = (searchParams.get("artist") || "").trim();
    album = (searchParams.get("album") || "").trim();
    duration = (searchParams.get("duration") || "").trim();
    videoId = (searchParams.get("videoId") || "").trim();
    providerParam = (searchParams.get("provider") || "").trim();
    orderParam = (searchParams.get("order") || "").trim();
  } catch {
    return respond(400, { error: "missing_metadata", message: "The lyrics request could not be read." }, "MISS");
  }

  if (!title && !artist && !videoId) {
    return respond(
      400,
      { error: "missing_metadata", message: "A song title, artist or video ID is required." },
      "MISS",
    );
  }

  let provider: LyricsProviderId | null = null;
  if (providerParam) {
    if (!isLyricsProviderId(providerParam)) {
      return respond(400, { error: "missing_metadata", message: "Unknown lyrics provider." }, "MISS");
    }
    provider = providerParam;
  }

  let order: LyricsProviderId[] = DEFAULT_PROVIDER_ORDER;
  if (!provider && orderParam) {
    const requested = orderParam
      .split(",")
      .map((value) => value.trim())
      .filter((value): value is LyricsProviderId => isLyricsProviderId(value));
    if (requested.length === 0) {
      return respond(
        400,
        { error: "missing_metadata", message: "No enabled lyrics providers were requested." },
        "MISS",
      );
    }
    order = DEFAULT_PROVIDER_ORDER.filter((id) => requested.includes(id));
  }

  const parsedDuration = Number(duration);
  const durationSec =
    Number.isFinite(parsedDuration) && parsedDuration > 0 ? Math.round(parsedDuration) : 0;

  const key = cacheKey(title, artist, album, durationSec, videoId, provider, order);
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) {
    return respond(cached.status, cached.body, "HIT");
  }
  if (cached) cache.delete(key);

  const pending = inFlight.get(key);
  if (pending) {
    const result = await pending;
    return respond(result.status, result.body, "MISS");
  }

  const work = (async (): Promise<{ status: number; body: unknown; ttlMs: number }> => {
    try {
      const resolved = await resolveLyrics(
        { title, artist, album, durationSec, videoId: videoId || null },
        { provider: provider ?? undefined, order },
      );

      if (resolved.ok) {
        const body: ResolvedLyricsPayload = resolved.payload;
        return { status: 200, body, ttlMs: SUCCESS_TTL_MS };
      }

      const attempts: ProviderAttempt[] = resolved.attempts;
      const allFailed = attempts.length > 0 && attempts.every((attempt) => attempt.kind === "error");
      if (allFailed) {
        // A network/timeout failure is not a real "no lyrics" answer, so it
        // is not cached; the next request retries the providers.
        return {
          status: 502,
          body: {
            error: "upstream_error",
            message: "Lyrics sources could not be reached right now. Try again.",
            attempts,
          },
          ttlMs: 0,
        };
      }
      const needsKey = attempts.some((attempt) => attempt.provider.startsWith("better-lyrics"));
      const message =
        attempts.length === 0
          ? "No lyrics found for this track."
          : needsKey
            ? "No lyrics found. Some sources need an API key for uncached tracks."
            : "No lyrics found for this track.";
      return {
        status: 404,
        body: { error: "lyrics_not_found", message, attempts },
        ttlMs: NOT_FOUND_TTL_MS,
      };
    } catch {
      return {
        status: 502,
        body: { error: "upstream_error", message: "The lyrics service could not return lyrics right now." },
        ttlMs: 0,
      };
    }
  })();

  inFlight.set(key, work);
  let result: { status: number; body: unknown; ttlMs: number };
  try {
    result = await work;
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

  void BAD_REQUEST_TTL_MS;
  return respond(result.status, result.body, "MISS");
}
