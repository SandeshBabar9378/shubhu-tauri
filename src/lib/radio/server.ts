import { query, queryOne } from "@/lib/db";
import type { RadioStation } from "./types";
import { normalizeRbStation, dedupeStations, type RbStationRaw } from "./normalize";

/**
 * Server-only helpers for live radio: Radio Browser discovery behind a cached,
 * rate-limited, multi-mirror client, plus real stream reachability validation.
 *
 * Nothing here ever invents stations or popularity numbers. Radio Browser
 * community votes are passed through only when the API supplied them; the
 * curated catalog's own streams were probed by hand and are labelled curated.
 */

const RB_MIRRORS = [
  "https://de1.api.radio-browser.info",
  "https://nl1.api.radio-browser.info",
  "https://at1.api.radio-browser.info",
];

interface RadioServerGlobals {
  __shubhuRadioMemCache?: Map<string, { expiresAt: number; value: unknown }>;
  __shubhuRadioProbeInflight?: Map<string, Promise<ProbeResult>>;
  __shubhuRadioRbMirror?: string;
  __shubhuRadioRbDownUntil?: number;
}
const g = globalThis as unknown as RadioServerGlobals;
const memCache = (g.__shubhuRadioMemCache ??= new Map());
const probeInflight = (g.__shubhuRadioProbeInflight ??= new Map());

/** In-memory + Postgres cache so several dev workers and restarts share work. */
async function cacheGet<T>(key: string): Promise<{ value: T } | null> {
  const now = Date.now();
  const local = memCache.get(key);
  if (local) {
    if (local.expiresAt > now) return { value: local.value as T };
    memCache.delete(key);
  }
  try {
    const row = await queryOne<{ payload: unknown; expires_at: number }>(
      "SELECT payload, expires_at FROM radio_cache WHERE cache_key = $1 AND expires_at > $2",
      [key, now],
    );
    if (!row) return null;
    let payload: unknown = row.payload;
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload);
      } catch {
        return null;
      }
    }
    memCache.set(key, { expiresAt: Number(row.expires_at), value: payload });
    return { value: payload as T };
  } catch {
    return null;
  }
}

async function cacheSet(key: string, value: unknown, ttlMs: number): Promise<void> {
  const expiresAt = Date.now() + ttlMs;
  memCache.set(key, { expiresAt, value });
  try {
    await query(
      `INSERT INTO radio_cache (cache_key, payload, expires_at, updated_at)
       VALUES ($1, $2::jsonb, $3, $4)
       ON CONFLICT (cache_key) DO UPDATE SET
         payload = EXCLUDED.payload,
         expires_at = EXCLUDED.expires_at,
         updated_at = EXCLUDED.updated_at`,
      [key, JSON.stringify(value), expiresAt, Date.now()],
    );
  } catch {
    /* cache is best-effort */
  }
}

// ─── Radio Browser discovery ─────────────────────────────────────────────────

export interface RbFetchOptions {
  /** A country code, or "ALL" (or empty) for every country. */
  countryCode: string;
  limit?: number;
  ttlMs?: number;
}

/**
 * Fetches top stations for a country from Radio Browser, trying mirrors in
 * turn with a short timeout. Returns normalised HTTPS/playable-codec stations
 * ordered by real community votes, or null when every mirror failed.
 */
export async function fetchRadioBrowserStations(opts: RbFetchOptions): Promise<RadioStation[] | null> {
  const rawCountry = (opts.countryCode || "").toUpperCase();
  const global = rawCountry === "ALL" || rawCountry === "";
  const country = global ? "ALL" : rawCountry;
  const limit = Math.min(200, Math.max(10, opts.limit ?? 120));
  const ttlMs = opts.ttlMs ?? 6 * 60 * 60_000;
  const key = `rb:stations:${country}:votes:${limit}`;

  const cached = await cacheGet<RadioStation[]>(key);
  if (cached) return cached.value;

  // Circuit breaker: if all mirrors just failed, skip the 3x timeout wait.
  if ((g.__shubhuRadioRbDownUntil ?? 0) > Date.now()) return null;

  const mirrors = [...RB_MIRRORS];
  const preferred = g.__shubhuRadioRbMirror;
  if (preferred && mirrors.includes(preferred)) {
    mirrors.splice(mirrors.indexOf(preferred), 1);
    mirrors.unshift(preferred);
  }

  const params = new URLSearchParams({
    hidebroken: "true",
    lastcheckok: "1",
    order: "votes",
    reverse: "true",
    limit: String(limit),
  });
  if (!global) params.set("countrycode", country);

  for (const mirror of mirrors) {
    try {
      const res = await fetch(`${mirror}/json/stations/search?${params.toString()}`, {
        headers: {
          "User-Agent": "ShubhuRadio/1.0 (live radio discovery)",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(5500),
        cache: "no-store",
      });
      if (!res.ok) continue;
      const raw = (await res.json()) as RbStationRaw[];
      if (!Array.isArray(raw)) continue;
      const stations = dedupeStations(
        raw
          .map((row) => normalizeRbStation(row))
          .filter((s): s is RadioStation => Boolean(s))
          .filter((s) => global || !s.countryCode || s.countryCode === country),
      );
      g.__shubhuRadioRbMirror = mirror;
      g.__shubhuRadioRbDownUntil = 0;
      await cacheSet(key, stations, ttlMs);
      return stations;
    } catch {
      // try the next mirror
    }
  }

  g.__shubhuRadioRbDownUntil = Date.now() + 45_000;
  return null;
}

/**
 * Searches Radio Browser by station name across every country (no user
 * filters involved). Returns normalised, playable-codec stations ordered by
 * real community votes, or null when every mirror failed.
 */
export async function searchRadioBrowserStations(
  term: string,
  limit = 60,
): Promise<RadioStation[] | null> {
  const q = term.trim().slice(0, 80);
  if (q.length < 2) return [];
  const key = `rb:search:${q.toLowerCase()}:${limit}`;
  const cached = await cacheGet<RadioStation[]>(key);
  if (cached) return cached.value;
  if ((g.__shubhuRadioRbDownUntil ?? 0) > Date.now()) return null;

  const mirrors = [...RB_MIRRORS];
  const preferred = g.__shubhuRadioRbMirror;
  if (preferred && mirrors.includes(preferred)) {
    mirrors.splice(mirrors.indexOf(preferred), 1);
    mirrors.unshift(preferred);
  }
  const params = new URLSearchParams({
    name: q,
    hidebroken: "true",
    lastcheckok: "1",
    order: "votes",
    reverse: "true",
    limit: String(Math.min(150, Math.max(10, limit))),
  });
  for (const mirror of mirrors) {
    try {
      const res = await fetch(`${mirror}/json/stations/search?${params.toString()}`, {
        headers: {
          "User-Agent": "ShubhuRadio/1.0 (live radio search)",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(5500),
        cache: "no-store",
      });
      if (!res.ok) continue;
      const raw = (await res.json()) as RbStationRaw[];
      if (!Array.isArray(raw)) continue;
      const stations = dedupeStations(
        raw.map((row) => normalizeRbStation(row)).filter((s): s is RadioStation => Boolean(s)),
      );
      g.__shubhuRadioRbMirror = mirror;
      g.__shubhuRadioRbDownUntil = 0;
      await cacheSet(key, stations, 15 * 60_000);
      return stations;
    } catch {
      // try the next mirror
    }
  }
  g.__shubhuRadioRbDownUntil = Date.now() + 45_000;
  return null;
}

// ─── Stream validation ───────────────────────────────────────────────────────

export interface ProbeResult {
  ok: boolean;
  status: number;
  contentType: string;
  at: number;
}

const PROBE_OK_TTL = 6 * 60 * 60_000;
const PROBE_FAIL_TTL = 10 * 60_000;

/**
 * Really checks that a stream URL answers over HTTPS with an audio or HLS
 * content type (or an `#EXTM3U` manifest body). Reads at most one small chunk
 * and cancels the body so live streams are never downloaded. Results are
 * cached for hours when OK and minutes when failed.
 */
export async function probeStream(url: string, timeoutMs = 3200): Promise<ProbeResult> {
  if (!url.startsWith("https://")) {
    return { ok: false, status: 0, contentType: "", at: Date.now() };
  }
  const key = `probe:${url}`;
  const cached = await cacheGet<ProbeResult>(key);
  if (cached && typeof cached.value?.ok === "boolean") return cached.value;

  const existing = probeInflight.get(url);
  if (existing) return existing;

  const job = (async (): Promise<ProbeResult> => {
    const at = Date.now();
    let result: ProbeResult = { ok: false, status: 0, contentType: "", at };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "GET",
        redirect: "follow",
        headers: {
          Range: "bytes=0-2047",
          "User-Agent": "ShubhuRadio/1.0 (stream validation)",
          Accept: "audio/*, application/vnd.apple.mpegurl, application/x-mpegURL, */*;q=0.5",
        },
        signal: controller.signal,
        cache: "no-store",
      });
      const status = res.status;
      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      let head = "";
      if (res.body) {
        try {
          const reader = res.body.getReader();
          const chunk = await reader.read();
          if (chunk.value) {
            head = new TextDecoder().decode(chunk.value.slice(0, 512));
          }
          await reader.cancel().catch(() => {});
        } catch {
          /* body read failure leaves head empty */
        }
      }

      const statusOk = status === 200 || status === 206;
      const isAudioCt = contentType.startsWith("audio/") || contentType.startsWith("application/ogg");
      const isHlsCt = /mpegurl|m3u8/.test(contentType);
      const isHlsBody = head.trimStart().startsWith("#EXTM3U");
      let pathIsHls = false;
      try {
        pathIsHls = /\.m3u8$/i.test(new URL(url).pathname);
      } catch {
        pathIsHls = false;
      }
      let ok = statusOk && (isAudioCt || isHlsCt || isHlsBody);
      // An .m3u8 URL that answered with HTML or audio bytes is not HLS.
      if (pathIsHls && !isHlsBody && !isHlsCt) ok = false;
      // Plain audio URL that answered with an HTML error page is not audio.
      if (!pathIsHls && !isHlsBody && contentType && !isAudioCt && !isHlsCt) ok = false;
      result = { ok, status, contentType, at };
    } catch {
      result = { ok: false, status: 0, contentType: "", at };
    } finally {
      clearTimeout(timer);
      probeInflight.delete(url);
    }
    await cacheSet(key, result, result.ok ? PROBE_OK_TTL : PROBE_FAIL_TTL);
    return result;
  })();

  probeInflight.set(url, job);
  return job;
}

/**
 * Walks a ranked candidate list in small concurrent batches, keeping only
 * stations whose streams really answer, preserving order, stopping as soon as
 * `limit` playable stations are found. Curated catalog entries are already
 * verified and pass without a probe.
 */
export async function pickPlayableStations(
  candidates: RadioStation[],
  limit: number,
  opts: { concurrency?: number; timeoutMs?: number } = {},
): Promise<RadioStation[]> {
  const concurrency = Math.max(1, opts.concurrency ?? 8);
  const timeoutMs = opts.timeoutMs ?? 3200;
  const out: RadioStation[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < candidates.length && out.length < limit; i += concurrency) {
    const batch = candidates.slice(i, i + concurrency);
    const checks = await Promise.all(
      batch.map(async (station) => {
        if (!station.streamUrl.startsWith("https://")) return false;
        if (station.curated) return true;
        const probe = await probeStream(station.streamUrl, timeoutMs);
        return probe.ok;
      }),
    );
    for (let j = 0; j < batch.length && out.length < limit; j++) {
      if (!checks[j]) continue;
      const station = batch[j];
      if (seen.has(station.id)) continue;
      seen.add(station.id);
      out.push(station);
    }
  }
  return out;
}
