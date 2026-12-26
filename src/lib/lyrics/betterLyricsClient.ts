import type {
  BetterLyricsErrorBody,
  BetterLyricsErrorCode,
  BetterLyricsPayload,
  BetterLyricsQuery,
} from "@/lib/lyrics/betterLyricsApi";

export type BetterLyricsClientResult =
  | { status: "ok"; payload: BetterLyricsPayload; fromCache: boolean }
  | {
      status: "error";
      code: BetterLyricsErrorCode;
      message: string;
      retryAfterSec?: number;
    }
  | { status: "aborted" };

interface StoredEntry {
  expiresAt: number;
  payload: BetterLyricsPayload;
}

const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
const NOT_FOUND_TTL_MS = 30 * 60 * 1000;
const STORAGE_PREFIX = "shubhu-better-lyrics-v1:";

const memory = new Map<string, StoredEntry>();
const inFlight = new Map<string, Promise<BetterLyricsClientResult>>();

function cacheKey(query: BetterLyricsQuery): string {
  return [
    query.title.trim().toLowerCase().replace(/\s+/g, " "),
    query.artist.trim().toLowerCase().replace(/\s+/g, " "),
    query.album.trim().toLowerCase().replace(/\s+/g, " "),
    String(Math.max(0, Math.round(query.durationSec))),
  ].join("|");
}

function readStorage(key: string): StoredEntry | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredEntry;
    if (!parsed || typeof parsed.expiresAt !== "number" || !parsed.payload?.lyrics) {
      window.sessionStorage.removeItem(STORAGE_PREFIX + key);
      return null;
    }
    if (parsed.expiresAt <= Date.now()) {
      window.sessionStorage.removeItem(STORAGE_PREFIX + key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeStorage(key: string, entry: StoredEntry): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(entry));
  } catch {
    // Quota or private mode: the in-memory cache still prevents repeat fetches
    // for this tab.
  }
}

function toQueryString(query: BetterLyricsQuery): string {
  const params = new URLSearchParams({
    title: query.title,
    artist: query.artist,
    album: query.album,
    duration: String(Math.max(0, Math.round(query.durationSec))),
  });
  return params.toString();
}

async function requestLyrics(
  key: string,
  query: BetterLyricsQuery,
): Promise<BetterLyricsClientResult> {
  let response: Response;
  try {
    response = await fetch(`/api/lyrics/better?${toQueryString(query)}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
  } catch {
    return {
      status: "error",
      code: "network_error",
      message: "Could not reach the lyrics service.",
    };
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (response.ok) {
    const payload = body as BetterLyricsPayload | null;
    if (payload?.lyrics && Array.isArray(payload.lyrics.lines)) {
      const entry: StoredEntry = {
        expiresAt: Date.now() + SUCCESS_TTL_MS,
        payload,
      };
      memory.set(key, entry);
      writeStorage(key, entry);
      return { status: "ok", payload, fromCache: Boolean(payload.cached) };
    }
    return {
      status: "error",
      code: "upstream_error",
      message: "The lyrics response was incomplete.",
    };
  }

  const errorBody = body as BetterLyricsErrorBody | null;
  const retryAfterHeader = response.headers.get("retry-after");
  const retryAfterSec = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : undefined;

  if (errorBody?.error) {
    return {
      status: "error",
      code: errorBody.error,
      message: errorBody.message || "Lyrics are unavailable for this track.",
      retryAfterSec: errorBody.retryAfterSec ?? (Number.isFinite(retryAfterSec) ? retryAfterSec : undefined),
    };
  }

  if (response.status === 404) {
    // Cache a miss briefly so repeated attempts on the same track stay cheap.
    return {
      status: "error",
      code: "lyrics_not_found",
      message: "No synced lyrics found for this track.",
    };
  }

  return {
    status: "error",
    code: "upstream_error",
    message: "The lyrics service could not return lyrics right now.",
    retryAfterSec: Number.isFinite(retryAfterSec) ? retryAfterSec : undefined,
  };
}

/**
 * Loads Better Lyrics for a track.
 *
 * Concurrent callers for the same track share one request. A caller can abort
 * its own interest without cancelling the shared fetch, so a track change does
 * not poison the cache for the next visit.
 */
export function loadBetterLyrics(
  query: BetterLyricsQuery,
  options: { signal?: AbortSignal } = {},
): Promise<BetterLyricsClientResult> {
  const key = cacheKey(query);

  const cached = memory.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return Promise.resolve({ status: "ok", payload: cached.payload, fromCache: true });
  }
  if (cached) memory.delete(key);

  const stored = readStorage(key);
  if (stored) {
    memory.set(key, stored);
    return Promise.resolve({ status: "ok", payload: stored.payload, fromCache: true });
  }

  let work = inFlight.get(key);
  if (!work) {
    work = requestLyrics(key, query);
    inFlight.set(key, work);
    void work.finally(() => {
      inFlight.delete(key);
    });
  }
  const shared = work;

  const signal = options.signal;
  if (!signal) return shared;
  if (signal.aborted) return Promise.resolve({ status: "aborted" });

  return new Promise<BetterLyricsClientResult>((resolve) => {
    const finish = (result: BetterLyricsClientResult) => {
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => finish({ status: "aborted" });
    signal.addEventListener("abort", onAbort, { once: true });
    void shared.then(finish);
  });
}

/** Exported for tests and for a manual retry button. */
export function clearBetterLyricsCache(): void {
  memory.clear();
  if (typeof window === "undefined") return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index);
      if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
    }
    keys.forEach((key) => window.sessionStorage.removeItem(key));
  } catch {
    // Ignore storage errors.
  }
}

export const BETTER_LYRICS_TTL = { success: SUCCESS_TTL_MS, notFound: NOT_FOUND_TTL_MS };
