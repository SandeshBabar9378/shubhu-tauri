import type {
  LyricsProviderId,
  ProviderAttempt,
  ResolvedLyricsPayload,
} from "@/lib/lyrics/providers";

export type ResolveLyricsErrorCode =
  | "missing_metadata"
  | "lyrics_not_found"
  | "network_error"
  | "upstream_error";

export type ResolveLyricsResult =
  | { status: "ok"; payload: ResolvedLyricsPayload; fromCache: boolean }
  | {
      status: "error";
      code: ResolveLyricsErrorCode;
      message: string;
      attempts?: ProviderAttempt[];
    }
  | { status: "aborted" };

export interface ResolveLyricsOptions {
  signal?: AbortSignal;
  /** Per-song override: fetch only this provider. */
  provider?: LyricsProviderId;
  /** Enabled providers in priority order for automatic resolution. */
  order?: LyricsProviderId[];
  query: {
    title: string;
    artist: string;
    album?: string;
    durationSec?: number;
    videoId?: string | null;
  };
}

interface StoredEntry {
  expiresAt: number;
  payload: ResolvedLyricsPayload;
}

const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
const STORAGE_PREFIX = "shubhu-lyrics-resolve-v1:";

const memory = new Map<string, StoredEntry>();
const inFlight = new Map<string, Promise<ResolveLyricsResult>>();

function cacheKey(options: ResolveLyricsOptions): string {
  const { query, provider, order } = options;
  return [
    provider ?? "auto",
    (order ?? []).join(","),
    query.title,
    query.artist,
    query.album ?? "",
    String(Math.max(0, Math.round(query.durationSec ?? 0))),
    query.videoId ?? "",
  ]
    .map((value) => value.trim().toLowerCase().replace(/\s+/g, " "))
    .join("|");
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
    // Quota or private mode: the in-memory cache still avoids repeat fetches.
  }
}

function toQueryString(options: ResolveLyricsOptions): string {
  const { query, provider, order } = options;
  const params = new URLSearchParams();
  params.set("title", query.title);
  params.set("artist", query.artist);
  if (query.album) params.set("album", query.album);
  params.set("duration", String(Math.max(0, Math.round(query.durationSec ?? 0))));
  if (query.videoId) params.set("videoId", query.videoId);
  if (provider) params.set("provider", provider);
  else if (order && order.length > 0) params.set("order", order.join(","));
  return params.toString();
}

async function requestLyrics(key: string, options: ResolveLyricsOptions): Promise<ResolveLyricsResult> {
  if (!options.provider && (!options.order || options.order.length === 0)) {
    return {
      status: "error",
      code: "lyrics_not_found",
      message: "All lyrics sources are disabled. Enable at least one source.",
    };
  }

  let response: Response;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  const onOuterAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timeout);
      return { status: "aborted" };
    }
    options.signal.addEventListener("abort", onOuterAbort, { once: true });
  }
  try {
    response = await fetch(`/api/lyrics/resolve?${toQueryString(options)}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", onOuterAbort);
    if (options.signal?.aborted) return { status: "aborted" };
    return {
      status: "error",
      code: "network_error",
      message: "Could not reach the lyrics service.",
    };
  }
  clearTimeout(timeout);
  options.signal?.removeEventListener("abort", onOuterAbort);

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (response.ok) {
    const payload = body as ResolvedLyricsPayload | null;
    if (
      payload?.lyrics &&
      (Array.isArray(payload.lyrics.lines) || Array.isArray(payload.lyrics.untimedLines))
    ) {
      const entry: StoredEntry = { expiresAt: Date.now() + SUCCESS_TTL_MS, payload };
      memory.set(key, entry);
      writeStorage(key, entry);
      return { status: "ok", payload, fromCache: false };
    }
    return {
      status: "error",
      code: "upstream_error",
      message: "The lyrics response was incomplete.",
    };
  }

  const errorBody = body as {
    error?: string;
    message?: string;
    attempts?: ProviderAttempt[];
  } | null;

  if (response.status === 404) {
    return {
      status: "error",
      code: "lyrics_not_found",
      message: errorBody?.message || "No lyrics found for this track.",
      attempts: errorBody?.attempts,
    };
  }
  if (response.status === 400) {
    return {
      status: "error",
      code: "missing_metadata",
      message: errorBody?.message || "The track is missing lyrics metadata.",
    };
  }
  return {
    status: "error",
    code: "upstream_error",
    message: errorBody?.message || "The lyrics service could not return lyrics right now.",
    attempts: errorBody?.attempts,
  };
}

/**
 * Resolves lyrics through the multi-provider engine.
 * Concurrent callers for the same track and source share one request.
 */
/** Clears the in-memory and tab caches (manual retry / settings). */
export function clearResolveLyricsCache(): void {
  memory.clear();
  if (typeof window === "undefined") return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index);
      if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
    }
    for (const key of keys) window.sessionStorage.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
}

export function loadResolvedLyrics(options: ResolveLyricsOptions): Promise<ResolveLyricsResult> {
  const key = cacheKey(options);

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
    work = requestLyrics(key, options);
    inFlight.set(key, work);
    void work.finally(() => {
      inFlight.delete(key);
    });
  }
  const shared = work;

  const signal = options.signal;
  if (!signal) return shared;
  if (signal.aborted) return Promise.resolve({ status: "aborted" });

  return new Promise<ResolveLyricsResult>((resolve) => {
    const finish = (result: ResolveLyricsResult) => {
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => finish({ status: "aborted" });
    signal.addEventListener("abort", onAbort, { once: true });
    void shared.then(finish);
  });
}
