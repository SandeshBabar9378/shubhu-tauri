/**
 * NetEase Cloud Music lyrics provider.
 * Uses the unofficial public endpoints; no API key or env variables required.
 * Every failure is swallowed and reported as `null` so callers can fall through.
 */

export interface NetEaseLyricsResult {
  syncedLyrics: string | null;
  plainLyrics: string | null;
  instrumental: boolean;
}

interface NetEaseArtist {
  name?: string;
}

interface NetEaseSong {
  id?: number;
  name?: string;
  artists?: NetEaseArtist[];
  duration?: number; // milliseconds
}

interface NetEaseSearchResponse {
  code?: number;
  result?: {
    songs?: NetEaseSong[];
  };
}

interface NetEaseLyricResponse {
  code?: number;
  lrc?: {
    lyric?: string | null;
  };
}

const NETEASE_SEARCH_URL = "https://music.163.com/api/search/get";
const NETEASE_LYRIC_URL = "https://music.163.com/api/song/lyric";
const NETEASE_TIMEOUT_MS = 1800;

const NETEASE_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Referer: "https://music.163.com/",
};

async function fetchJson<T>(url: string, label: string): Promise<T | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), NETEASE_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      headers: NETEASE_HEADERS,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) {
      console.warn(`[lyrics] netease ${label} http ${response.status}`);
      return null;
    }
    return (await response.json()) as T;
  } catch {
    console.warn(`[lyrics] netease ${label} failed`);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s*(?:feat\.?|ft\.?|featuring)\s.*$/i, " ")
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function similarity(a: string, b: string): number {
  const left = normalizeText(a);
  const right = normalizeText(b);
  if (!left || !right) return 0;
  if (left === right) return 1;

  const leftWords = new Set(left.split(" "));
  const rightWords = new Set(right.split(" "));
  let shared = 0;
  for (const word of leftWords) {
    if (rightWords.has(word)) shared += 1;
  }
  const jaccard = shared / (leftWords.size + rightWords.size - shared);

  const leftCompact = left.replace(/\s/g, "");
  const rightCompact = right.replace(/\s/g, "");
  const contained =
    leftCompact.includes(rightCompact) || rightCompact.includes(leftCompact) ? 0.5 : 0;

  return Math.min(1, Math.max(jaccard, contained));
}

function rankSongs(
  songs: NetEaseSong[],
  title: string,
  artist: string,
  durationSec: number
): NetEaseSong[] {
  const scored: Array<{ song: NetEaseSong; score: number }> = [];

  for (const song of songs) {
    if (typeof song.id !== "number" || typeof song.name !== "string") continue;

    const titleScore = similarity(song.name, title);
    const artistNames = Array.isArray(song.artists)
      ? song.artists.map((entry) => entry?.name ?? "").filter(Boolean)
      : [];
    const artistScore = artist ? similarity(artistNames.join(" "), artist) : 0;

    let score = artist ? titleScore * 0.65 + artistScore * 0.35 : titleScore;

    // Duration is only a tiebreaker: a close match gets a small boost,
    // a clearly different recording gets a small penalty.
    if (
      durationSec > 0 &&
      Number.isFinite(durationSec) &&
      typeof song.duration === "number" &&
      song.duration > 0
    ) {
      const diff = Math.abs(song.duration / 1000 - durationSec);
      score += diff <= 3 ? 0.1 : -Math.min(0.25, diff / durationSec);
    }

    if (score >= 0.45) scored.push({ song, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 4).map((entry) => entry.song);
}

function normalizeLrc(rawLyric: string): NetEaseLyricsResult | null {
  if (!rawLyric || typeof rawLyric !== "string") return null;

  const syncedLines: string[] = [];
  const plainLines: string[] = [];

  for (const line of rawLyric.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (!/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(trimmed)) {
      // Skip plain metadata such as [ar:Artist] or [offset:0].
      continue;
    }

    const timeTags = /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g;
    const text = trimmed.replace(timeTags, "").trim();
    if (!text || /^(?:纯音乐|请欣赏|instrumental)/i.test(text)) continue;

    syncedLines.push(trimmed);
    plainLines.push(text);
  }

  if (syncedLines.length === 0) return null;

  return {
    syncedLyrics: syncedLines.join("\n"),
    plainLyrics: plainLines.join("\n"),
    instrumental: false,
  };
}

async function searchCandidates(
  query: string,
  title: string,
  artist: string,
  durationSec: number
): Promise<NetEaseSong[]> {
  const searchParams = new URLSearchParams({
    s: query,
    type: "1",
    offset: "0",
    total: "true",
    limit: "10",
  });
  const searchData = await fetchJson<NetEaseSearchResponse>(
    `${NETEASE_SEARCH_URL}?${searchParams.toString()}`,
    "search"
  );
  if (!searchData || (searchData.code !== undefined && searchData.code !== 200)) return [];
  const songs = searchData.result?.songs;
  if (!Array.isArray(songs)) return [];
  return rankSongs(songs, title, artist, durationSec);
}

async function lyricsForSongs(ranked: NetEaseSong[]): Promise<NetEaseLyricsResult | null> {
  // The top match sometimes has no lyrics while another version does, so
  // walk the ranked candidates until one returns synced lines.
  for (const best of ranked.slice(0, 2)) {
    if (typeof best.id !== "number") continue;
    const lyricParams = new URLSearchParams({
      id: String(best.id),
      lv: "1",
      kv: "1",
      tv: "-1",
    });
    const lyricData = await fetchJson<NetEaseLyricResponse>(
      `${NETEASE_LYRIC_URL}?${lyricParams.toString()}`,
      "lyric"
    );
    if (!lyricData || (lyricData.code !== undefined && lyricData.code !== 200)) continue;
    const normalized = normalizeLrc(lyricData.lrc?.lyric ?? "");
    if (normalized) return normalized;
  }
  return null;
}

/**
 * Looks up synced lyrics on NetEase Cloud Music.
 * Returns the same normalized shape as the LRCLIB provider, or null on any failure.
 */
export async function fetchNetEaseLyrics(
  title: string,
  artist: string,
  durationSec?: number
): Promise<NetEaseLyricsResult | null> {
  try {
    const cleanTitle = (title || "").trim();
    const cleanArtist = (artist || "").trim();
    if (!cleanTitle && !cleanArtist) return null;

    const targetDuration = Number.isFinite(durationSec) ? Number(durationSec) : 0;

    // Search with the full metadata first, then with a simplified query
    // (no brackets / "feat." / punctuation) when the first search finds nothing.
    const queries: string[] = [];
    const firstQuery = cleanArtist ? `${cleanTitle} ${cleanArtist}`.trim() : cleanTitle;
    if (firstQuery) queries.push(firstQuery);
    const simpleTitle = normalizeText(cleanTitle);
    const simpleArtist = normalizeText(cleanArtist);
    const secondQuery = simpleArtist ? `${simpleTitle} ${simpleArtist}`.trim() : simpleTitle;
    if (secondQuery && !queries.includes(secondQuery)) queries.push(secondQuery);

    for (const query of queries) {
      const ranked = await searchCandidates(query, cleanTitle, cleanArtist, targetDuration);
      if (ranked.length === 0) continue;
      const found = await lyricsForSongs(ranked);
      if (found) return found;
    }

    return null;
  } catch {
    console.warn("[lyrics] netease lookup failed");
    return null;
  }
}
