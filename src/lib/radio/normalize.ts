import type { RadioStation } from "./types";
import { canonicalizeState, normalizeLanguageKey, parseLanguages } from "./options";
import { streamKey } from "./catalog";

/** Raw station shape returned by the Radio Browser search endpoint. */
export interface RbStationRaw {
  stationuuid?: string;
  name?: string;
  url?: string;
  url_resolved?: string;
  homepage?: string;
  favicon?: string;
  tags?: string;
  country?: string;
  countrycode?: string;
  state?: string;
  language?: string;
  languagecodes?: string;
  votes?: number;
  codec?: string;
  bitrate?: number;
  lastcheckok?: number;
  hls?: number;
  clickcount?: number;
  lastchecktime?: string;
}

const CODEC_MAP: Record<string, RadioStation["codec"]> = {
  mp3: "mp3",
  aac: "aac",
  "aac+": "aac+",
  aacplus: "aac+",
  heaac: "aac+",
  "he-aac": "aac+",
  aacp: "aac+",
  ogg: "ogg",
  vorbis: "ogg",
  opus: "opus",
  hls: "hls",
};

const BLOCKED_TAGS = /(^|[\s,])(adult|erotic|xxx|porn|sex|nsfw)([\s,]|$)/i;
const STOP_NAME = /^(unknown|unnamed|no name|test|radio)$/i;

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").replace(/[\u0000-\u001f]/g, "").trim().slice(0, max);
}

function safeHttpsUrl(value: unknown, max = 1200): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || raw.length > max) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Returns a direct HTTPS image URL for a station favicon. Radio Browser
 * sometimes stores Zeno.fm artwork wrapped in an imgproxy link that rejects
 * server fetches with 403; the inner proxy.zeno.fm URL works directly.
 */
export function normalizeFaviconUrl(value: unknown): string | null {
  const safe = safeHttpsUrl(value, 1000);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    if (/(^|\.)imgproxy\.zenomedia\.com$/i.test(parsed.hostname)) {
      const match = parsed.pathname.match(/\/plain\/(.+)$/i);
      if (match) {
        let inner = match[1];
        try {
          inner = decodeURIComponent(inner);
        } catch {
          // Keep the raw inner path when it is not valid percent-encoding.
        }
        const innerUrl = new URL(inner);
        if (innerUrl.protocol === "https:") return innerUrl.toString();
      }
    }
  } catch {
    // Not an imgproxy URL or malformed inner URL: keep the original link.
  }
  return safe;
}

/** Only http(s) homepage links survive, and only over HTTPS. */
function cleanHomepage(value: unknown): string | null {
  const safe = safeHttpsUrl(value);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    if (parsed.pathname === "/" && !parsed.search) return `${parsed.origin}/`;
    return safe;
  } catch {
    return null;
  }
}

/**
 * Detects the normalised codec from Radio Browser's codec string, the `hls`
 * flag and the URL extension. Returns null for codecs browsers cannot play
 * reliably (FLAC-only, WMA, etc.).
 */
export function normalizeCodec(raw: Pick<RbStationRaw, "codec" | "hls">, url: string): RadioStation["codec"] | null {
  let pathname = "";
  try {
    pathname = new URL(url).pathname.toLowerCase();
  } catch {
    pathname = url.toLowerCase();
  }
  if (raw.hls === 1 || /\.m3u8(\?|$)/.test(pathname) || /\.m3u8(\?|$)/.test(url.toLowerCase())) return "hls";
  const codecStr = cleanText(raw.codec, 60).toLowerCase();
  if (codecStr) {
    for (const part of codecStr.split(/[,;/|]/)) {
      const key = part.trim().replace(/\s+/g, "");
      if (CODEC_MAP[key]) return CODEC_MAP[key];
    }
  }
  if (/\.mp3(\?|$)/.test(pathname)) return "mp3";
  if (/\.aac(\?|$)/.test(pathname)) return "aac";
  if (/\.ogg(\?|$)/.test(pathname)) return "ogg";
  if (/\.opus(\?|$)/.test(pathname)) return "opus";
  return null;
}

function cleanTags(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const tag = part.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 32);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= 14) break;
  }
  return out;
}

/**
 * Turns one Radio Browser row into our internal station shape. Returns null
 * unless the row is a live, HTTPS, browser-playable, non-adult station. This
 * same function is used for API results and for stored station snapshots.
 */
export function normalizeRbStation(raw: RbStationRaw | null | undefined): RadioStation | null {
  if (!raw || typeof raw !== "object") return null;
  const uuid = cleanText(raw.stationuuid, 64);
  if (!uuid) return null;
  // Radio Browser marks broken/unchecked stations with lastcheckok = 0.
  if (Number(raw.lastcheckok) !== 1) return null;

  const name = cleanText(raw.name, 80);
  if (name.length < 2 || STOP_NAME.test(name)) return null;

  const streamCandidate = safeHttpsUrl(raw.url_resolved) || safeHttpsUrl(raw.url);
  if (!streamCandidate) return null;
  let streamUrl: string;
  try {
    const parsed = new URL(streamCandidate);
    parsed.hash = "";
    streamUrl = parsed.toString();
  } catch {
    return null;
  }

  const codec = normalizeCodec(raw, streamUrl);
  if (!codec) return null;

  const tags = cleanTags(raw.tags);
  if (tags.length && BLOCKED_TAGS.test(` ${tags.join(",")} `)) return null;
  if (BLOCKED_TAGS.test(` ${name.toLowerCase()} `)) return null;

  const countryCode = cleanText(raw.countrycode, 2).toUpperCase();
  const language = parseLanguages(cleanText(raw.language, 120));
  const bitrateRaw = Number(raw.bitrate);
  const bitrate = Number.isFinite(bitrateRaw) && bitrateRaw > 0 ? Math.min(1024, Math.round(bitrateRaw)) : 0;
  const votesRaw = Number(raw.votes);
  const votes = Number.isFinite(votesRaw) && votesRaw > 0 ? Math.round(votesRaw) : 0;
  const clicksRaw = Number(raw.clickcount);
  const clickCount = Number.isFinite(clicksRaw) && clicksRaw > 0 ? Math.round(clicksRaw) : 0;

  return {
    id: `rb:${uuid}`,
    name,
    countryCode,
    state: canonicalizeState(cleanText(raw.state, 60) || null),
    languages: language,
    tags,
    streamUrl,
    codec,
    bitrate,
    favicon: normalizeFaviconUrl(raw.favicon),
    homepage: cleanHomepage(raw.homepage),
    source: "radio-browser",
    votes,
    clickCount,
  };
}

/** Folded "name + state" key for spotting the same station under two URLs. */
function nameKey(station: RadioStation): string {
  const folded = `${station.name} ${station.state || ""}`
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return folded;
}

/**
 * Deduplicates a station list by stream host/path first and name+state second,
 * keeping the earlier (higher-ranked) entry. Curated rows win over RB rows.
 */
export function dedupeStations(stations: RadioStation[]): RadioStation[] {
  const seenUrls = new Set<string>();
  const seenNames = new Set<string>();
  const out: RadioStation[] = [];
  for (const station of stations) {
    const urlKey = streamKey(station.streamUrl);
    const nKey = nameKey(station);
    if (seenUrls.has(urlKey)) continue;
    if (nKey && seenNames.has(nKey)) continue;
    seenUrls.add(urlKey);
    if (nKey) seenNames.add(nKey);
    out.push(station);
  }
  return out;
}

/** Canonical language key(s) used by ranking; exported for tests. */
export function stationLanguageKeys(station: Pick<RadioStation, "languages">): string[] {
  const out: string[] = [];
  for (const lang of station.languages || []) {
    const key = normalizeLanguageKey(lang);
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}
