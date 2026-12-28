/**
 * Multi-provider lyrics resolver (server only).
 *
 * Providers are tried one by one in the caller's priority order, converting
 * each response into the shared `ParsedTtmlLyrics` structure. Any failure or
 * missing lyrics falls through to the next provider. No provider is faked:
 * when one needs an API key for an uncached track it simply returns nothing.
 */

import { fetchBetterLyricsEndpoint } from "@/lib/lyrics/betterLyricsServer";
import { fetchNetEaseLyrics } from "@/lib/lyrics/netease";
import {
  parseLyricsContent,
  sniffLyricsFormat,
  type LyricsTextFormat,
} from "@/lib/lyrics/parsers";
import {
  DEFAULT_PROVIDER_ORDER,
  LYRICS_PROVIDERS,
  type LyricsAttribution,
  type LyricsProviderId,
  type LyricsQuery,
  type LyricsSyncType,
  type ProviderAttempt,
  type ResolvedLyricsPayload,
} from "@/lib/lyrics/providers";

const DEFAULT_TIMEOUT_MS = 8000;
const UNISON_TIMEOUT_MS = 7000;
const USER_AGENT = "Shubhu Music Player/1.0 (+https://shubhu-version3.vercel.app)";

/** Providers that can return word/syllable-level timing. */
const WORD_CAPABLE_PROVIDERS = new Set<LyricsProviderId>([
  "better-lyrics",
  "unison",
  "binilyrics",
  "better-lyrics-qq",
]);

/** Removes brackets and common video words so search fallbacks still match. */
function cleanSearchText(value: string): string {
  return value
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(
      /\b(?:official\s+(?:music\s+)?(?:video|audio)|lyric(?:al|s)?\s+video|lyrics|full\s+video|audio)\b/gi,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** Search phrases to try in order: full metadata, then the cleaned version. */
function buildSearchQueries(title: string, artist: string): string[] {
  const queries: string[] = [];
  const first = [title, artist].filter(Boolean).join(" ").trim();
  if (first) queries.push(first);
  const simple = [cleanSearchText(title), cleanSearchText(artist)]
    .filter(Boolean)
    .join(" ")
    .trim();
  if (simple && !queries.includes(simple)) queries.push(simple);
  return queries;
}

interface ProviderCandidate {
  text: string;
  format: LyricsTextFormat;
  language?: string;
  attribution?: LyricsAttribution;
}

interface TextResponse {
  status: number;
  text: string;
}

function combineSignals(
  timeoutMs: number,
  outer?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
  );
  const onAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onAbort);
    },
  };
}

async function fetchTextSafe(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  outer?: AbortSignal,
): Promise<TextResponse | null> {
  const { signal, cleanup } = combineSignals(timeoutMs, outer);
  try {
    const response = await fetch(url, { ...init, cache: "no-store", signal });
    const text = await response.text();
    return { status: response.status, text };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

async function fetchJsonSafe<T>(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  outer?: AbortSignal,
): Promise<T | null> {
  const response = await fetchTextSafe(
    url,
    { method: "GET", headers: { Accept: "application/json", ...headers } },
    timeoutMs,
    outer,
  );
  if (!response || response.status < 200 || response.status >= 300) return null;
  try {
    return JSON.parse(response.text) as T;
  } catch {
    return null;
  }
}

// ─── Better Lyrics endpoints ────────────────────────────────────────────────

async function betterLyricsCandidate(
  endpoint: "/getLyrics" | "/qq/getLyrics" | "/kugou/getLyrics",
  format: LyricsTextFormat,
  query: LyricsQuery,
  signal?: AbortSignal,
): Promise<ProviderCandidate | null> {
  const result = await fetchBetterLyricsEndpoint(
    {
      title: query.title,
      artist: query.artist,
      album: query.album ?? "",
      durationSec: query.durationSec ?? 0,
    },
    endpoint,
    { signal },
  );
  if (result.kind !== "ok" || !result.text.trim()) return null;
  return { text: result.text, format };
}

// ─── Unison ─────────────────────────────────────────────────────────────────

interface UnisonResponse {
  success?: boolean;
  data?: {
    lyrics?: unknown;
    format?: unknown;
    language?: unknown;
    videoId?: unknown;
    keyId?: unknown;
    displayName?: unknown;
    submitter?: { keyId?: unknown; displayName?: unknown };
  };
}

async function unisonCandidate(
  query: LyricsQuery,
  signal?: AbortSignal,
): Promise<ProviderCandidate | null> {
  const title = query.title.trim();
  const artist = query.artist.trim();
  const videoId = query.videoId?.trim() || "";
  if (!videoId && !title && !artist) return null;

  const params = new URLSearchParams();
  if (videoId) params.set("v", videoId);
  if (title) params.set("song", title);
  if (artist) params.set("artist", artist);
  if (query.album?.trim()) params.set("album", query.album.trim());
  if (query.durationSec && query.durationSec > 0) {
    params.set("duration", String(Math.round(query.durationSec)));
  }

  const body = await fetchJsonSafe<UnisonResponse>(
    `https://unison.betterlyrics.org/lyrics?${params.toString()}`,
    { "User-Agent": USER_AGENT },
    UNISON_TIMEOUT_MS,
    signal,
  );
  if (!body?.success || typeof body.data?.lyrics !== "string" || !body.data.lyrics.trim()) {
    return null;
  }

  const rawFormat = typeof body.data.format === "string" ? body.data.format.toLowerCase() : "";
  let format: LyricsTextFormat;
  if (rawFormat === "ttml") format = "ttml";
  else if (rawFormat === "lrc" || rawFormat === "elrc") format = "lrc";
  else if (rawFormat === "plain") format = "plain";
  else format = sniffLyricsFormat(body.data.lyrics);

  const resolvedVideoId =
    typeof body.data.videoId === "string" ? body.data.videoId : videoId || null;
  const submitterSource =
    body.data.submitter && typeof body.data.submitter === "object"
      ? body.data.submitter
      : body.data;
  const keyId = typeof submitterSource.keyId === "string" ? submitterSource.keyId : null;
  const displayName =
    typeof submitterSource.displayName === "string" ? submitterSource.displayName : null;

  const attribution: LyricsAttribution = {
    text: "Lyrics from Unison",
    url: resolvedVideoId
      ? `https://unison.betterlyrics.org/song/${encodeURIComponent(resolvedVideoId)}`
      : "https://unison.betterlyrics.org",
    submitter: displayName ?? undefined,
    submitterUrl: keyId
      ? `https://unison.betterlyrics.org/curator/${encodeURIComponent(keyId)}`
      : undefined,
  };

  return {
    text: body.data.lyrics,
    format,
    language:
      typeof body.data.language === "string" && body.data.language.trim()
        ? body.data.language.trim()
        : undefined,
    attribution,
  };
}

// ─── BiniLyrics ─────────────────────────────────────────────────────────────

interface BiniResult {
  track_name?: string;
  artist_name?: string;
  album_name?: string;
  duration?: number;
  isrc?: string;
  timing_type?: string;
  lyricsUrl?: string;
}

interface BiniResponse {
  total?: number;
  results?: BiniResult[];
}

const BINI_ALLOWED_HOSTS = new Set(["lrc.red", "lyrics-storage.binimum.org"]);

function normalizeMeta(value: string | undefined | null): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\b(?:official|video|audio|lyrics?|lyric|full|song|music|hd|4k)\b/g, " ")
    .replace(/[^a-z0-9\u0900-\u097f\u0a00-\u0a7f\u0600-\u06ff ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const VERSION_WORDS = ["remix", "cover", "live", "karaoke", "instrumental", "acoustic", "lofi", "reprise", "mashup", "sped", "slowed", "reverb", "version", "edit"];

/**
 * Rejects wrong covers, remixes and different recordings. A version word is
 * only allowed when the request itself asks for that version.
 */
export function candidateMatchesQuery(
  query: LyricsQuery,
  candidateTitle: string | undefined | null,
  candidateArtist?: string | undefined | null,
  candidateDurationSec?: number | undefined | null,
): boolean {
  const wantTitle = normalizeMeta(query.title);
  const gotTitle = normalizeMeta(candidateTitle);
  if (wantTitle && gotTitle) {
    if (!gotTitle.includes(wantTitle) && !wantTitle.includes(gotTitle)) {
      const wantTokens = wantTitle.split(" ").filter((token) => token.length > 1);
      const gotTokens = new Set(gotTitle.split(" ").filter((token) => token.length > 1));
      if (wantTokens.length > 0) {
        const overlap = wantTokens.filter((token) => gotTokens.has(token)).length / wantTokens.length;
        if (overlap < 0.6) return false;
      }
    }
    const wantLower = query.title.toLowerCase();
    const gotLower = (candidateTitle ?? "").toLowerCase();
    for (const word of VERSION_WORDS) {
      if (new RegExp(`\\b${word}\\b`).test(gotLower) && !new RegExp(`\\b${word}\\b`).test(wantLower)) {
        return false;
      }
    }
  }
  const wantArtist = normalizeMeta(query.artist);
  const gotArtist = normalizeMeta(candidateArtist);
  if (wantArtist && gotArtist && !gotArtist.includes(wantArtist) && !wantArtist.includes(gotArtist)) {
    const wantTokens = wantArtist.split(" ").filter((token) => token.length > 1);
    const gotTokens = new Set(gotArtist.split(" ").filter((token) => token.length > 1));
    if (wantTokens.length > 0) {
      const overlap = wantTokens.filter((token) => gotTokens.has(token)).length / wantTokens.length;
      if (overlap < 0.5) return false;
    }
  }
  const target = query.durationSec && query.durationSec > 0 ? query.durationSec : 0;
  if (target > 0 && typeof candidateDurationSec === "number" && candidateDurationSec > 0) {
    if (Math.abs(candidateDurationSec - target) > 10) return false;
  }
  return true;
}

function pickBiniResult(
  results: BiniResult[],
  query: LyricsQuery,
): BiniResult | null {
  const target = query.durationSec && query.durationSec > 0 ? query.durationSec : 0;
  let best: BiniResult | null = null;
  let bestScore = -Infinity;

  for (const result of results) {
    if (typeof result.lyricsUrl !== "string" || !result.lyricsUrl.trim()) continue;
    if (!candidateMatchesQuery(query, result.track_name, result.artist_name, result.duration)) continue;
    let score = 0;
    const timing = (result.timing_type || "").toLowerCase();
    if (timing.includes("word") || timing.includes("syllable")) score += 4;
    if (timing.includes("line")) score += 2;
    if (target > 0 && typeof result.duration === "number" && result.duration > 0) {
      const diff = Math.abs(result.duration - target);
      if (diff <= 3) score += 4;
      else if (diff <= 8) score += 2;
      else if (diff > 30) score -= 3;
    }
    if (
      query.album?.trim() &&
      typeof result.album_name === "string" &&
      result.album_name.trim().toLowerCase() === query.album.trim().toLowerCase()
    ) {
      score += 2;
    }
    if (score > bestScore) {
      best = result;
      bestScore = score;
    }
  }
  return best;
}

async function biniLyricsCandidate(
  query: LyricsQuery,
  signal?: AbortSignal,
): Promise<ProviderCandidate | null> {
  const title = query.title.trim();
  const artist = query.artist.trim();
  if (!title || !artist) return null;

  const params = new URLSearchParams({ track: title, artist });
  if (query.album?.trim()) params.set("album", query.album.trim());
  if (query.durationSec && query.durationSec > 0) {
    params.set("duration", String(Math.round(query.durationSec)));
  }

  const body = await fetchJsonSafe<BiniResponse>(
    `https://lyrics-api.binimum.org/?${params.toString()}`,
    { "User-Agent": USER_AGENT },
    DEFAULT_TIMEOUT_MS,
    signal,
  );
  if (!body || !Array.isArray(body.results) || body.results.length === 0) return null;

  const best = pickBiniResult(body.results, query);
  if (!best?.lyricsUrl) return null;

  let fileUrl: URL;
  try {
    fileUrl = new URL(best.lyricsUrl);
  } catch {
    return null;
  }
  if (fileUrl.protocol !== "https:" || !BINI_ALLOWED_HOSTS.has(fileUrl.hostname)) return null;

  const file = await fetchTextSafe(
    fileUrl.toString(),
    { method: "GET", headers: { "User-Agent": USER_AGENT, Accept: "*/*" } },
    DEFAULT_TIMEOUT_MS,
    signal,
  );
  if (!file || file.status < 200 || file.status >= 300 || !file.text.trim()) return null;

  return {
    text: file.text,
    format: sniffLyricsFormat(file.text),
    attribution: {
      text: "Lyrics from BiniLyrics",
      url: "https://lyrics.binimum.org",
    },
  };
}

// ─── LRCLIB ─────────────────────────────────────────────────────────────────

interface LrclibRecord {
  trackName?: string;
  artistName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental?: boolean;
  hasWordSync?: boolean;
}

function lrclibCandidateFromRecord(record: LrclibRecord): ProviderCandidate | null {
  const attribution: LyricsAttribution = { text: "Lyrics from LRCLIB", url: "https://lrclib.net" };
  if (record.instrumental && !record.syncedLyrics && !record.plainLyrics) {
    return { text: "♪ Instrumental", format: "plain", attribution };
  }
  if (typeof record.syncedLyrics === "string" && record.syncedLyrics.trim()) {
    return { text: record.syncedLyrics, format: "lrc", attribution };
  }
  if (typeof record.plainLyrics === "string" && record.plainLyrics.trim()) {
    return { text: record.plainLyrics, format: "plain", attribution };
  }
  return null;
}

async function lrclibCandidate(
  query: LyricsQuery,
  signal?: AbortSignal,
): Promise<ProviderCandidate | null> {
  const title = query.title.trim();
  const artist = query.artist.trim();
  if (!title && !artist) return null;
  const duration = query.durationSec && query.durationSec > 0 ? Math.round(query.durationSec) : 0;
  const headers: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "application/json",
  };

  if (title && artist) {
    const params = new URLSearchParams({ track_name: title, artist_name: artist });
    if (query.album?.trim()) params.set("album_name", query.album.trim());
    if (duration > 0) params.set("duration", String(duration));
    const exact = await fetchJsonSafe<LrclibRecord>(
      `https://lrclib.net/api/get?${params.toString()}`,
      headers,
      DEFAULT_TIMEOUT_MS,
      signal,
    );
    if (exact) {
      const candidate = lrclibCandidateFromRecord(exact);
      if (candidate) return candidate;
    }
  }

  let results: LrclibRecord[] = [];
  for (const searchQuery of buildSearchQueries(title, artist)) {
    const found = await fetchJsonSafe<LrclibRecord[]>(
      `https://lrclib.net/api/search?q=${encodeURIComponent(searchQuery)}`,
      headers,
      DEFAULT_TIMEOUT_MS,
      signal,
    );
    if (Array.isArray(found) && found.length > 0) {
      results = found;
      break;
    }
  }
  if (results.length === 0) return null;

  const withinDuration = (record: LrclibRecord): boolean => {
    if (duration <= 0) return true;
    if (typeof record.duration !== "number" || record.duration <= 0) return false;
    return Math.abs(record.duration - duration) <= 6;
  };

  results = results.filter((record) =>
    candidateMatchesQuery(query, record.trackName, record.artistName, record.duration),
  );
  if (results.length === 0) return null;

  const synced = results.filter(
    (record) => typeof record.syncedLyrics === "string" && record.syncedLyrics.trim().length > 0,
  );
  const chosenSynced = synced.find(withinDuration) || (duration > 0 ? null : synced[0]);
  if (chosenSynced) {
    const candidate = lrclibCandidateFromRecord(chosenSynced);
    if (candidate) return candidate;
  }

  const plain = results.filter(
    (record) => typeof record.plainLyrics === "string" && record.plainLyrics.trim().length > 0,
  );
  const chosenPlain = plain.find(withinDuration) || (duration > 0 ? null : plain[0]);
  if (chosenPlain) return lrclibCandidateFromRecord(chosenPlain);
  if (duration <= 0 && results[0]) return lrclibCandidateFromRecord(results[0]);
  return null;
}

// ─── NetEase ────────────────────────────────────────────────────────────────

async function neteaseCandidate(
  query: LyricsQuery,
  signal?: AbortSignal,
): Promise<ProviderCandidate | null> {
  if (signal?.aborted) return null;
  const result = await fetchNetEaseLyrics(
    query.title,
    query.artist,
    query.durationSec && query.durationSec > 0 ? Math.round(query.durationSec) : undefined,
  );
  if (!result) return null;
  const attribution: LyricsAttribution = {
    text: "Lyrics from NetEase Cloud Music",
    url: "https://music.163.com",
  };
  if (result.syncedLyrics?.trim()) {
    return { text: result.syncedLyrics, format: "lrc", attribution };
  }
  if (result.plainLyrics?.trim()) {
    return { text: result.plainLyrics, format: "plain", attribution };
  }
  return null;
}

// ─── KuGou (direct public endpoint) ─────────────────────────────────────────

interface KugouCandidate {
  id?: string;
  accesskey?: string;
  duration?: number;
}

interface KugouSearchResponse {
  status?: number;
  candidates?: KugouCandidate[];
}

interface KugouDownloadResponse {
  status?: number;
  content?: string;
}

const KUGOU_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
};

async function kugouCandidate(
  query: LyricsQuery,
  signal?: AbortSignal,
): Promise<ProviderCandidate | null> {
  const searchQueries = buildSearchQueries(query.title.trim(), query.artist.trim());
  if (searchQueries.length === 0) return null;
  const duration = query.durationSec && query.durationSec > 0 ? query.durationSec : 0;

  let candidates: KugouCandidate[] = [];
  for (const searchQuery of searchQueries) {
    const search = await fetchJsonSafe<KugouSearchResponse>(
      `https://lyrics.kugou.com/search?ver=1&man=yes&client=mobi&keyword=${encodeURIComponent(searchQuery)}`,
      KUGOU_HEADERS,
      DEFAULT_TIMEOUT_MS,
      signal,
    );
    if (Array.isArray(search?.candidates) && search.candidates.length > 0) {
      candidates = search.candidates;
      break;
    }
  }
  if (candidates.length === 0) return null;

  let candidate = candidates[0];
  if (duration > 0) {
    const match = candidates.find((entry) => {
      if (typeof entry.duration !== "number" || entry.duration <= 0) return false;
      return Math.abs(entry.duration / 1000 - duration) <= 4;
    });
    if (match) candidate = match;
  }
  if (!candidate?.id || !candidate.accesskey) return null;

  const download = await fetchJsonSafe<KugouDownloadResponse>(
    `https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(candidate.id)}&accesskey=${encodeURIComponent(candidate.accesskey)}&fmt=lrc&charset=utf8`,
    KUGOU_HEADERS,
    DEFAULT_TIMEOUT_MS,
    signal,
  );
  if (!download?.content) return null;

  let decoded = "";
  try {
    decoded = Buffer.from(download.content, "base64").toString("utf8");
  } catch {
    return null;
  }
  if (!decoded.trim()) return null;

  return {
    text: decoded,
    format: sniffLyricsFormat(decoded),
    attribution: { text: "Lyrics from KuGou Music", url: "https://www.kugou.com" },
  };
}

// ─── Resolver ───────────────────────────────────────────────────────────────

async function fetchProviderCandidate(
  provider: LyricsProviderId,
  query: LyricsQuery,
  signal?: AbortSignal,
): Promise<ProviderCandidate | null> {
  switch (provider) {
    case "better-lyrics":
      return betterLyricsCandidate("/getLyrics", "ttml", query, signal);
    case "better-lyrics-qq":
      return betterLyricsCandidate("/qq/getLyrics", "qrc", query, signal);
    case "better-lyrics-kugou":
      return betterLyricsCandidate("/kugou/getLyrics", "lrc", query, signal);
    case "unison":
      return unisonCandidate(query, signal);
    case "binilyrics":
      return biniLyricsCandidate(query, signal);
    case "lrclib":
      return lrclibCandidate(query, signal);
    case "netease":
      return neteaseCandidate(query, signal);
    case "kugou":
      return kugouCandidate(query, signal);
    default:
      return null;
  }
}

export type ResolveLyricsServerResult =
  | { ok: true; payload: ResolvedLyricsPayload }
  | { ok: false; attempts: ProviderAttempt[] };

const STAGGER_MS = 160;
const MAX_CONCURRENT_PROVIDERS = 3;
const LINE_GRACE_MS = 1400;
const OVERALL_DEADLINE_MS = 9000;

export async function resolveLyrics(
  query: LyricsQuery,
  options: {
    provider?: LyricsProviderId;
    order?: LyricsProviderId[];
    signal?: AbortSignal;
    deadlineMs?: number;
  } = {},
): Promise<ResolveLyricsServerResult> {
  const order = (
    options.provider && LYRICS_PROVIDERS[options.provider]
      ? [options.provider]
      : options.order && options.order.length > 0
        ? options.order
        : DEFAULT_PROVIDER_ORDER
  ).filter((provider) => Boolean(LYRICS_PROVIDERS[provider]));

  if (order.length === 0) return { ok: false, attempts: [] };
  if (options.signal?.aborted) return { ok: false, attempts: [] };

  const attempts: ProviderAttempt[] = [];
  const durationMs =
    query.durationSec && query.durationSec > 0 ? Math.round(query.durationSec * 1000) : undefined;
  const deadlineMs = Math.max(1000, options.deadlineMs ?? OVERALL_DEADLINE_MS);

  return new Promise<ResolveLyricsServerResult>((resolve) => {
    let settled = false;
    let nextIndex = 0;
    let pending = 0;
    let lineFallback: ResolvedLyricsPayload | null = null;
    let plainFallback: ResolvedLyricsPayload | null = null;
    const active = new Map<LyricsProviderId, AbortController>();
    const timers: ReturnType<typeof setTimeout>[] = [];

    const clearTimers = () => {
      for (const timer of timers.splice(0)) clearTimeout(timer);
    };

    const later = (fn: () => void, ms: number): void => {
      const timer = setTimeout(() => {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
        if (!settled) fn();
      }, ms);
      timers.push(timer);
    };

    const finish = (result: ResolveLyricsServerResult) => {
      if (settled) return;
      settled = true;
      clearTimers();
      for (const controller of active.values()) controller.abort();
      active.clear();
      options.signal?.removeEventListener("abort", onOuterAbort);
      resolve(result);
    };

    const onOuterAbort = () => finish({ ok: false, attempts });
    options.signal?.addEventListener("abort", onOuterAbort, { once: true });

    const hasWordProviderPending = (): boolean => {
      for (const provider of active.keys()) {
        if (WORD_CAPABLE_PROVIDERS.has(provider)) return true;
      }
      for (let index = nextIndex; index < order.length; index += 1) {
        if (WORD_CAPABLE_PROVIDERS.has(order[index])) return true;
      }
      return false;
    };

    const maybeFinish = () => {
      if (settled) return;
      const exhausted = pending === 0 && nextIndex >= order.length;
      if (exhausted) {
        if (lineFallback) finish({ ok: true, payload: lineFallback });
        else if (plainFallback) finish({ ok: true, payload: plainFallback });
        else finish({ ok: false, attempts });
      }
    };

    const handleResult = (
      provider: LyricsProviderId,
      candidate: ProviderCandidate | null,
      error?: unknown,
    ) => {
      if (settled) return;
      if (error !== undefined) {
        attempts.push({
          provider,
          reason: error instanceof Error ? error.message : "Provider failed",
          kind: "error",
        });
        return;
      }
      if (!candidate) {
        attempts.push({ provider, reason: "No lyrics found", kind: "miss" });
        return;
      }
      try {
        const lyrics = parseLyricsContent(candidate.text, candidate.format, {
          durationMs,
          language: candidate.language,
        });
        if (lyrics.lines.length === 0 && lyrics.untimedLines.length === 0) {
          attempts.push({ provider, reason: "Empty lyrics", kind: "miss" });
          return;
        }
        const syncType: LyricsSyncType = lyrics.isWordSynced
          ? "word"
          : lyrics.lines.length > 0
            ? "line"
            : "plain";
        const payload: ResolvedLyricsPayload = {
          provider,
          providerLabel: LYRICS_PROVIDERS[provider].label,
          lyrics,
          syncType,
          attribution: candidate.attribution,
          fetchedAt: Date.now(),
        };
        if (syncType === "word") {
          finish({ ok: true, payload });
          return;
        }
        if (syncType === "line") {
          if (!lineFallback) lineFallback = payload;
          attempts.push({ provider, reason: "Line-synced (looking for word timing)", kind: "miss" });
          // The first line-synced result is returned after a short grace window
          // so word-synced providers still in flight can win the response.
          if (!hasWordProviderPending()) {
            finish({ ok: true, payload: lineFallback });
            return;
          }
          const graceTimer = setTimeout(() => {
            if (!settled && lineFallback) finish({ ok: true, payload: lineFallback });
          }, LINE_GRACE_MS);
          timers.push(graceTimer);
          return;
        }
        if (!plainFallback) plainFallback = payload;
        attempts.push({ provider, reason: "No timed lyrics", kind: "miss" });
      } catch (parseError) {
        attempts.push({
          provider,
          reason: parseError instanceof Error ? parseError.message : "Provider parse failed",
          kind: "error",
        });
      }
    };

    const launchNext = () => {
      if (settled) return;
      if (options.signal?.aborted) {
        finish({ ok: false, attempts });
        return;
      }
      if (nextIndex >= order.length) {
        maybeFinish();
        return;
      }
      if (pending >= MAX_CONCURRENT_PROVIDERS) return;

      const provider = order[nextIndex];
      nextIndex += 1;
      pending += 1;
      const controller = new AbortController();
      active.set(provider, controller);
      const onOuterAbortChild = () => controller.abort();
      options.signal?.addEventListener("abort", onOuterAbortChild, { once: true });

      void (async () => {
        try {
          const candidate = await fetchProviderCandidate(provider, query, controller.signal);
          if (!settled) handleResult(provider, candidate);
        } catch (error) {
          if (!settled) handleResult(provider, null, error);
        } finally {
          options.signal?.removeEventListener("abort", onOuterAbortChild);
          active.delete(provider);
          pending -= 1;
          if (!settled) {
            later(launchNext, 0);
            maybeFinish();
          }
        }
      })();

      if (pending < MAX_CONCURRENT_PROVIDERS && nextIndex < order.length) {
        later(launchNext, STAGGER_MS);
      }
    };

    later(() => {
      if (lineFallback) finish({ ok: true, payload: lineFallback });
      else if (plainFallback) finish({ ok: true, payload: plainFallback });
      else finish({ ok: false, attempts });
    }, deadlineMs);

    launchNext();
  });
}
