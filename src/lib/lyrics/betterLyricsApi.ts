import type { ParsedTtmlLyrics } from "@/lib/lyrics/ttml";

/** The exact query Better Lyrics expects, with all four matching parameters. */
export interface BetterLyricsQuery {
  title: string;
  artist: string;
  album: string;
  /** Whole seconds, matching the provider's `d` parameter. */
  durationSec: number;
}

/** Successful payload returned by `/api/lyrics/better`. */
export interface BetterLyricsPayload {
  provider: "better-lyrics";
  fetchedAt: number;
  /** True when Shubhu served this from its own server cache. */
  cached: boolean;
  /** The upstream `X-Cache-Status` (HIT / MISS / NEGATIVE_HIT / STALE). */
  upstreamCacheStatus: string | null;
  score: number | null;
  lyrics: ParsedTtmlLyrics;
}

export type BetterLyricsErrorCode =
  | "missing_metadata"
  | "lyrics_not_found"
  | "lyrics_auth_required"
  | "lyrics_rate_limited"
  | "invalid_ttml"
  | "upstream_unavailable"
  | "upstream_error"
  | "network_error";

export interface BetterLyricsErrorBody {
  error: BetterLyricsErrorCode;
  message: string;
  retryAfterSec?: number;
}
