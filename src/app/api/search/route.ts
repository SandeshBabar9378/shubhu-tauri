import { NextRequest, NextResponse } from "next/server";
import { isCommunityPlaylist } from "@/lib/playlistUtils";
import {
  fitArtworkUrlToMode,
  getYouTubeThumbnailUrl,
  getDefaultArtworkFallbackUrl,
} from "@/lib/artwork";
import type { DataMode } from "@/lib/dataMode";
import { query } from "@/lib/db";
import { ARTIST_SEARCH_INLINE_LIMIT } from "@/lib/artistPageContent";

interface FormattedSearchResult {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  thumbnail: string;
  duration: number;
  artistId?: string;
}

interface FormattedPlaylist {
  browseId: string;
  title: string;
  author: string;
  thumbnail: string;
  isCommunity?: boolean;
}

interface FormattedArtist {
  browseId: string;
  name: string;
  thumbnail: string;
}

interface FormattedAlbum {
  browseId: string;
  title: string;
  artist: string;
  thumbnail: string;
}

interface SearchRun {
  text?: string;
  navigationEndpoint?: {
    watchEndpoint?: { videoId?: string };
    browseEndpoint?: { browseId?: string };
  };
}

interface SearchText {
  runs?: SearchRun[];
}

interface ThumbnailRenderer {
  musicThumbnailRenderer?: {
    thumbnail?: { thumbnails?: { url?: string }[] };
  };
}

interface ResponsiveListItemRenderer {
  flexColumns?: {
    musicResponsiveListItemFlexColumnRenderer?: { text?: SearchText };
  }[];
  playlistItemData?: { videoId?: string };
  navigationEndpoint?: {
    watchEndpoint?: { videoId?: string };
    browseEndpoint?: { browseId?: string };
  };
  overlay?: {
    musicItemThumbnailOverlayRenderer?: {
      content?: {
        musicPlayButtonRenderer?: {
          playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
        };
      };
    };
  };
  thumbnail?: ThumbnailRenderer;
}

interface CardShelfRenderer {
  title?: SearchText;
  subtitle?: SearchText;
  contents?: unknown[];
  onTap?: { watchEndpoint?: { videoId?: string } };
  thumbnail?: ThumbnailRenderer;
}

interface MusicShelfRenderer {
  contents?: unknown[];
  continuations?: {
    nextContinuationData?: { continuation?: string };
    nextRadioContinuationData?: { continuation?: string };
  }[];
}

type JsonObject = Record<string, unknown>;

const SEARCH_URL = "https://music.youtube.com/youtubei/v1/search";

/** Search results are reused for ten minutes per query/mode/limit. */
const SEARCH_CACHE_TTL_MS = 600_000;
const SEARCH_CACHE_MAX = 100;
const searchCache = new Map<string, { at: number; payload: Record<string, unknown> }>();

/**
 * Public artist pages that match the query. These are our own rows, so a page
 * stays discoverable even when the catalogue has never heard of it.
 */
async function loadArtistPages(q: string): Promise<{ slug: string; displayName: string; coverUrl: string | null }[]> {
  const trimmed = q.trim();
  if (trimmed.length < 2) return [];
  try {
    const rows = await query<{ slug: string; display_name: string; cover_url: string | null }>(
      `SELECT slug, display_name, cover_url
         FROM user_artist_pages
        WHERE strpos(lower(display_name), lower($1)) > 0
           OR strpos(lower(slug), lower($1)) > 0
        ORDER BY (lower(slug) = lower($1)) DESC,
                 (left(lower(display_name), length($1)) = lower($1)) DESC,
                 updated_at DESC
        LIMIT $2`,
      [trimmed, ARTIST_SEARCH_INLINE_LIMIT],
    );
    return rows.map((row) => ({ slug: row.slug, displayName: row.display_name, coverUrl: row.cover_url }));
  } catch (err) {
    console.error("API /search artist pages error:", err);
    return [];
  }
}
const MAX_RESULTS = 50;

function fitResultThumbnails<T extends { thumbnail: string }>(
  items: T[],
  mode: DataMode,
): T[] {
  if (mode === "high") return items;
  return items.map((item) => ({
    ...item,
    thumbnail: fitArtworkUrlToMode(item.thumbnail, mode),
  }));
}

// Metrolist (innertube/src/main/kotlin/com/metrolist/innertube/YouTube.kt)
// SearchFilter constants.
const SONG_FILTER_PARAMS = "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D";
const PLAYLIST_FILTER_PARAMS = "EgeKAQQoADgBagwQDhAKEAMQBRAJEAQ%3D"; // featured playlists
const COMMUNITY_PLAYLIST_FILTER_PARAMS = "EgeKAQQoAEABahIQBRADEAQQCRAKEBUQDhAQEBE%3D"; // community playlists
const ARTIST_FILTER_PARAMS = "EgWKAQIgAWoKEAkQChAFEAMQBA%3D%3D";
const ALBUM_FILTER_PARAMS = "EgWKAQIYAWoKEAkQChAFEAMQBA%3D%3D";

const REQUEST_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Referer: "https://music.youtube.com/",
  Origin: "https://music.youtube.com",
};

const REQUEST_CONTEXT = {
  client: {
    clientName: "WEB_REMIX",
    clientVersion: "1.20240101.01.00",
    hl: "en",
    gl: "US",
  },
};

/** YouTube Music can take several seconds to answer 403 when it blocks us. */
const INNERTUBE_TIMEOUT_MS = 2200;
const INNERTUBE_COOLDOWN_MS = 5 * 60_000;
let innertubeBlockedUntil = 0;

const NON_SONG_LABELS = new Set([
  "song",
  "video",
  "single",
  "ep",
  "album",
  "playlist",
  "artist",
  "profile",
  "podcast",
  "episode",
]);

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null ? (value as JsonObject) : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isDurationText(text: string): boolean {
  return /^\d{1,2}(:\d{2}){1,2}$/.test(text);
}

function isViewCountText(text: string): boolean {
  return /views?$/i.test(text);
}

function isYearText(text: string): boolean {
  return /^(19|20)\d{2}$/.test(text);
}

function isMonthlyAudienceText(text: string): boolean {
  return /monthly audience$/i.test(text);
}

function isMetadataSeparator(text: string): boolean {
  return /^[•&,;:|/]+$/.test(text);
}

function parseDuration(text: string): number {
  if (!text) return 0;
  const parts = text.split(":").map(Number);
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  } else if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return 0;
}

async function requestSearch(payload: Record<string, unknown>): Promise<unknown> {
  // After a 403/timeout, skip InnerTube for a few minutes. The HTML fallback
  // below still answers, and skipping avoids paying the slow 403 wait on every
  // Home/search request.
  if (Date.now() < innertubeBlockedUntil) return null;
  try {
    const response = await fetch(SEARCH_URL, {
      method: "POST",
      headers: REQUEST_HEADERS,
      cache: "no-store",
      signal: AbortSignal.timeout(INNERTUBE_TIMEOUT_MS),
      body: JSON.stringify({ context: REQUEST_CONTEXT, ...payload }),
    });

    if (!response.ok) {
      if (response.status === 403 || response.status === 429) {
        innertubeBlockedUntil = Date.now() + INNERTUBE_COOLDOWN_MS;
      }
      return null;
    }
    innertubeBlockedUntil = 0;
    return await response.json();
  } catch {
    innertubeBlockedUntil = Date.now() + INNERTUBE_COOLDOWN_MS;
    return null;
  }
}

function sectionsOf(data: unknown): unknown[] {
  const root = asObject(data);
  const contents = asObject(root?.contents);
  const tabs = asArray(asObject(contents?.tabbedSearchResultsRenderer)?.tabs);
  const tabContent = asObject(asObject(asObject(tabs[0])?.tabRenderer)?.content);
  const sections = asArray(asObject(tabContent?.sectionListRenderer)?.contents);

  if (sections.length > 0) return sections;

  // Some responses return the section list directly (no tab wrapper).
  return asArray(asObject(contents?.sectionListRenderer)?.contents);
}

function continuationItemsOf(data: unknown): unknown[] {
  const root = asObject(data);
  const shelfContinuation = asObject(
    asObject(root?.continuationContents)?.musicShelfContinuation,
  );
  const shelfItems = asArray(shelfContinuation?.contents);
  if (shelfItems.length > 0) return shelfItems;

  for (const action of asArray(root?.onResponseReceivedActions)) {
    const append = asObject(asObject(action)?.appendContinuationItemsAction);
    const items = asArray(append?.continuationItems);
    if (items.length > 0) return items;
  }

  return [];
}

function parseResponsiveItem(value: unknown): FormattedSearchResult | null {
  const renderer = asObject(value)?.musicResponsiveListItemRenderer;
  if (!renderer) return null;

  const item = renderer as ResponsiveListItemRenderer;
  const flexColumns = asArray(item.flexColumns);
  const titleColumn = asObject(flexColumns[0]);
  const titleRenderer = asObject(titleColumn?.musicResponsiveListItemFlexColumnRenderer);
  const titleText = asObject(titleRenderer?.text);
  const titleRuns = asArray(titleText?.runs) as SearchRun[];

  const title = asString(titleRuns[0]?.text);
  const videoId =
    asString(item.playlistItemData?.videoId) ||
    asString(titleRuns[0]?.navigationEndpoint?.watchEndpoint?.videoId) ||
    asString(item.navigationEndpoint?.watchEndpoint?.videoId) ||
    asString(
      item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
        ?.playNavigationEndpoint?.watchEndpoint?.videoId,
    );

  if (!videoId || !title) return null;

  const subtitleColumn = asObject(flexColumns[1]);
  const subtitleRenderer = asObject(
    subtitleColumn?.musicResponsiveListItemFlexColumnRenderer,
  );
  const subtitleText = asObject(subtitleRenderer?.text);
  const subtitleRuns = asArray(subtitleText?.runs) as SearchRun[];

  // Subtitle runs are joined then split on bullet separators, e.g.
  // "Arijit Singh & Harshdeep Kaur • Raees • 5:00".
  // Artist names may themselves contain " & " or ", ", so only "•" separates fields.
  const subtitle = subtitleRuns
    .map((run) => asString(run?.text))
    .join("")
    .trim();
  const metadata = subtitle
    .split("•")
    .map((text) => text.trim())
    .filter((text) => text.length > 0)
    .filter((text) => !NON_SONG_LABELS.has(text.toLowerCase()))
    .filter((text) => !isDurationText(text))
    .filter((text) => !isViewCountText(text))
    .filter((text) => !isMetadataSeparator(text));

  const durationText = subtitleRuns
    .map((run) => asString(run?.text).trim())
    .find((text) => isDurationText(text)) || "";
  const artist = metadata[0] || "";
  const album = metadata[1] || "";

  // Extract the artist's channel browseId from subtitle runs (UC… or FEmusic…)
  const artistId = subtitleRuns.find((run) => {
    const bId = asString(run?.navigationEndpoint?.browseEndpoint?.browseId);
    return bId.startsWith("UC") || bId.startsWith("FEmusic");
  })?.navigationEndpoint?.browseEndpoint?.browseId;

  const thumbnails = asArray(
    item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
  ) as { url?: string }[];
  const thumbnail = getYouTubeThumbnailUrl(thumbnails, videoId);

  return {
    videoId,
    title,
    artist: artist || "Unknown Artist",
    album,
    thumbnail: thumbnail || getDefaultArtworkFallbackUrl(),
    duration: parseDuration(durationText),
    artistId,
  };
}

function parseCardShelf(value: unknown): FormattedSearchResult | null {
  const renderer = asObject(value)?.musicCardShelfRenderer;
  if (!renderer) return null;

  const card = renderer as CardShelfRenderer;
  const titleRuns = asArray(card.title?.runs) as SearchRun[];
  const title = asString(titleRuns[0]?.text);
  const videoId =
    asString(titleRuns[0]?.navigationEndpoint?.watchEndpoint?.videoId) ||
    asString(card.onTap?.watchEndpoint?.videoId);

  if (!videoId || !title) return null;

  const subtitleRuns = asArray(card.subtitle?.runs) as SearchRun[];
  const subtitle = subtitleRuns.map((run) => asString(run?.text)).join("").trim();
  const metadata = subtitle
    .split("•")
    .map((text) => text.trim())
    .filter((text) => text.length > 0)
    .filter((text) => !NON_SONG_LABELS.has(text.toLowerCase()))
    .filter((text) => !isDurationText(text))
    .filter((text) => !isViewCountText(text))
    .filter((text) => !isYearText(text))
    .filter((text) => !isMetadataSeparator(text));
  const artist = metadata[0] || "";
  const durationText = subtitleRuns
    .map((run) => asString(run?.text).trim())
    .find((text) => isDurationText(text)) || "";

  const thumbnails = asArray(
    card.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
  ) as { url?: string }[];
  const thumbnail = getYouTubeThumbnailUrl(thumbnails, videoId);

  return {
    videoId,
    title,
    artist: artist || "Unknown Artist",
    album: metadata[1] || "",
    thumbnail,
    duration: parseDuration(durationText),
  };
}

function addResponsiveItems(items: unknown[], results: FormattedSearchResult[]): void {
  for (const item of items) {
    const song = parseResponsiveItem(item);
    if (song) results.push(song);
  }
}

interface BrowseFields {
  browseId: string;
  title: string;
  subtitle: string;
  metadata: string[];
  thumbnail: string;
}

function parseBrowseFields(value: unknown): BrowseFields | null {
  const renderer = asObject(value)?.musicResponsiveListItemRenderer;
  if (!renderer) return null;

  const item = renderer as ResponsiveListItemRenderer;
  const flexColumns = asArray(item.flexColumns);

  const titleRuns = asArray(
    asObject(
      asObject(asObject(flexColumns[0])?.musicResponsiveListItemFlexColumnRenderer)?.text,
    )?.runs,
  ) as SearchRun[];
  const title = titleRuns.map((run) => asString(run?.text)).join("").trim();

  const subtitleRuns = asArray(
    asObject(
      asObject(asObject(flexColumns[1])?.musicResponsiveListItemFlexColumnRenderer)?.text,
    )?.runs,
  ) as SearchRun[];
  const subtitle = subtitleRuns.map((run) => asString(run?.text)).join("").trim();

  const metadata = subtitle
    .split("•")
    .map((text) => text.trim())
    .filter((text) => text.length > 0)
    .filter((text) => !NON_SONG_LABELS.has(text.toLowerCase()))
    .filter((text) => !isDurationText(text))
    .filter((text) => !isViewCountText(text))
    .filter((text) => !isYearText(text))
    .filter((text) => !isMonthlyAudienceText(text))
    .filter((text) => !isMetadataSeparator(text));

  const browseId = asString(
    asObject(item.navigationEndpoint?.browseEndpoint)?.browseId,
  );

  const thumbnails = asArray(
    item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
  ) as { url?: string }[];
  const thumbnail = getYouTubeThumbnailUrl(thumbnails);

  if (!browseId || !title) return null;

  return { browseId, title, subtitle, metadata, thumbnail };
}

function parsePlaylistItem(value: unknown): FormattedPlaylist | null {
  const fields = parseBrowseFields(value);
  if (!fields) return null;
  const author = fields.metadata[0] || "";
  return {
    browseId: fields.browseId,
    title: fields.title,
    author,
    thumbnail: fields.thumbnail,
    isCommunity: isCommunityPlaylist(author),
  };
}

interface RankedArtist extends FormattedArtist {
  audience: number;
}

/** "Artist • 581M monthly audience" / "Artist • 53K subscribers" -> number. */
function parseAudienceCount(text: string): number {
  const match = /([\d.,]+)\s*([KMB])?\s*(?:monthly audience|monthly listeners?|subscribers?)/i.exec(text);
  if (!match) return 0;
  const base = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return 0;
  const unit = (match[2] || "").toUpperCase();
  const multiplier = unit === "B" ? 1_000_000_000 : unit === "M" ? 1_000_000 : unit === "K" ? 1_000 : 1;
  return base * multiplier;
}

function parseArtistItem(value: unknown): RankedArtist | null {
  const fields = parseBrowseFields(value);
  if (!fields) return null;
  return {
    browseId: fields.browseId,
    name: fields.title,
    thumbnail: fields.thumbnail,
    audience: parseAudienceCount(fields.subtitle),
  };
}

/**
 * YouTube Music sometimes returns several channels with the same name (for
 * example "Pritam": the real music director with 581M monthly audience plus
 * tiny unrelated channels with one subscriber). Rank by exact name match,
 * then real audience, so the right artist is always the first card and the
 * random same-name channels cannot replace it.
 */
function rankArtists(raw: RankedArtist[], query: string): FormattedArtist[] {
  const q = normalizeText(query);
  const score = (artist: RankedArtist): number => {
    const name = normalizeText(artist.name);
    let value = 0;
    if (name === q) value += 1000;
    else if (q && name.startsWith(q)) value += 300;
    else if (q && name.includes(q)) value += 150;
    if (artist.audience > 0) value += 50;
    return value;
  };

  const sorted = raw
    .map((artist) => ({ artist, score: score(artist) }))
    .sort((a, b) => b.score - a.score || b.artist.audience - a.artist.audience);

  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  const result: FormattedArtist[] = [];
  for (const { artist } of sorted) {
    const nameKey = normalizeText(artist.name);
    if (!artist.browseId || seenIds.has(artist.browseId) || seenNames.has(nameKey)) continue;
    seenIds.add(artist.browseId);
    seenNames.add(nameKey);
    result.push({ browseId: artist.browseId, name: artist.name, thumbnail: artist.thumbnail });
  }
  return result;
}

function parseAlbumItem(value: unknown): FormattedAlbum | null {
  const fields = parseBrowseFields(value);
  if (!fields) return null;
  return {
    browseId: fields.browseId,
    title: fields.title,
    artist: fields.metadata[0] || "",
    thumbnail: fields.thumbnail,
  };
}

/** Lower-case, punctuation-free text, so "Insaan?" and "insaan" compare equal. */
function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Album relevance: an exact title beats a title prefix, which beats a word
 * match, which beats a loose substring. Albums by an artist that also sang in
 * the song results get a boost, so "tadipaar" puts MC Stan's album first.
 */
function albumScore(query: string, album: FormattedAlbum, songArtists: Set<string>): number {
  const q = normalizeText(query);
  if (!q) return 0;
  const title = normalizeText(album.title);
  const artist = normalizeText(album.artist);
  let score = 0;

  if (title === q) score += 100;
  else if (title.startsWith(q)) score += 60;
  else if (new RegExp(`(^| )${escapeRegExp(q)}($| )`).test(title)) score += 45;
  else if (title.includes(q)) score += 20;

  if (artist === q) score += 40;
  else if (artist.includes(q)) score += 15;
  if (artist && songArtists.has(artist)) score += 30;

  return score;
}

/** Best match first; equal scores keep YouTube's own order. */
function rankAlbums(
  albums: FormattedAlbum[],
  query: string,
  songArtists: Set<string>,
): FormattedAlbum[] {
  return albums
    .map((album, index) => ({ album, index, score: albumScore(query, album, songArtists) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.album);
}

function browseItemsOf(sections: unknown[]): unknown[] {
  const items: unknown[] = [];

  for (const section of sections) {
    const entry = asObject(section);
    if (!entry) continue;

    const shelf = asObject(entry.musicShelfRenderer);
    if (shelf) items.push(...asArray(shelf.contents));

    const card = asObject(entry.musicCardShelfRenderer);
    if (card) items.push(...asArray(card.contents));

    const itemSection = asObject(entry.itemSectionRenderer);
    if (itemSection) items.push(...asArray(itemSection.contents));
  }

  return items;
}

function parseBrowseList<T extends { browseId: string }>(
  data: unknown,
  parse: (value: unknown) => T | null,
  limit: number,
): T[] {
  const results: T[] = [];
  const seen = new Set<string>();

  for (const item of browseItemsOf(sectionsOf(data))) {
    const parsed = parse(item);
    if (!parsed || seen.has(parsed.browseId)) continue;
    seen.add(parsed.browseId);
    results.push(parsed);
    if (results.length >= limit) break;
  }

  return results;
}

function collectSections(
  sections: unknown[],
  results: FormattedSearchResult[],
): { shelves: number; continuation: string | null } {
  let shelves = 0;
  let continuation: string | null = null;

  for (const section of sections) {
    const entry = asObject(section);
    if (!entry) continue;

    // Top result card
    if (entry.musicCardShelfRenderer) {
      shelves += 1;
      const topResult = parseCardShelf(section);
      if (topResult) results.push(topResult);
      const card = entry.musicCardShelfRenderer as CardShelfRenderer;
      addResponsiveItems(asArray(card.contents), results);
    }

    // Song shelf (Songs / Videos / mixed results)
    if (entry.musicShelfRenderer) {
      shelves += 1;
      const shelf = entry.musicShelfRenderer as MusicShelfRenderer;
      addResponsiveItems(asArray(shelf.contents), results);

      if (!continuation) {
        for (const continuationItem of shelf.continuations ?? []) {
          const token =
            asString(continuationItem?.nextContinuationData?.continuation) ||
            asString(continuationItem?.nextRadioContinuationData?.continuation);
          if (token) {
            continuation = token;
            break;
          }
        }
      }
    }

    // Song items rendered as an item section (unfiltered search)
    if (entry.itemSectionRenderer) {
      shelves += 1;
      const itemSection = asObject(entry.itemSectionRenderer);
      addResponsiveItems(asArray(itemSection?.contents), results);
    }
  }

  return { shelves, continuation };
}

function topResultOf(data: unknown): FormattedSearchResult | null {
  for (const section of sectionsOf(data)) {
    const entry = asObject(section);
    if (entry?.musicCardShelfRenderer) {
      const topResult = parseCardShelf(section);
      if (topResult) return topResult;
    }
  }
  return null;
}

/* ─── YouTube HTML search fallback ────────────────────────────────────────
 * YouTube Music's InnerTube endpoint can answer 403 from some networks.
 * The normal YouTube search page still works, so parse its initial data and
 * map the rows to the same payload shape. */

const YOUTUBE_HTML_SEARCH_URL = "https://www.youtube.com/results";
const YOUTUBE_HTML_HEADERS: Record<string, string> = {
  "User-Agent": REQUEST_HEADERS["User-Agent"],
  "Accept-Language": "en-US,en;q=0.9",
};
const HTML_CHANNEL_FILTER_SP = "EgIQAg==";
const HTML_PLAYLIST_FILTER_SP = "EgIQAw==";

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  const obj = asObject(value);
  if (!obj) return "";
  if (typeof obj.simpleText === "string") return obj.simpleText;
  if (obj.content !== undefined) return textOf(obj.content);
  if (Array.isArray(obj.runs)) {
    return obj.runs.map((run) => asString(asObject(run)?.text)).join("");
  }
  return "";
}

function collectRendererValues(node: unknown, key: string, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const item of node) collectRendererValues(item, key, out);
    return out;
  }
  const obj = asObject(node);
  if (!obj) return out;
  if (obj[key] !== undefined) out.push(obj[key]);
  for (const value of Object.values(obj)) collectRendererValues(value, key, out);
  return out;
}

function extractInitialData(html: string): unknown | null {
  const match =
    html.match(/var ytInitialData = (\{[\s\S]*?\});/) ||
    html.match(/ytInitialData"?\s*[:=]\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

async function fetchYouTubeHtmlData(q: string, sp?: string): Promise<unknown | null> {
  try {
    const url = new URL(YOUTUBE_HTML_SEARCH_URL);
    url.searchParams.set("search_query", q);
    url.searchParams.set("hl", "en");
    url.searchParams.set("gl", "US");
    if (sp) url.searchParams.set("sp", sp);
    const response = await fetch(url.toString(), {
      headers: YOUTUBE_HTML_HEADERS,
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    return extractInitialData(await response.text());
  } catch {
    return null;
  }
}

function parseHtmlVideo(value: unknown): FormattedSearchResult | null {
  const renderer = asObject(value);
  if (!renderer) return null;
  const videoId = asString(renderer.videoId);
  const title = textOf(renderer.title).trim();
  if (!videoId || !title) return null;

  const artist =
    textOf(renderer.longBylineText).trim() ||
    textOf(renderer.ownerText).trim() ||
    "YouTube";
  const durationText =
    asString(asObject(renderer.lengthText)?.simpleText) || textOf(renderer.lengthText);
  const thumbs = asArray(asObject(renderer.thumbnail)?.thumbnails) as { url?: string }[];
  const thumbnail =
    getYouTubeThumbnailUrl(thumbs, videoId) || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  return {
    videoId,
    title,
    artist,
    album: "",
    thumbnail,
    duration: parseDuration(durationText),
  };
}

function collectHtmlVideos(data: unknown, results: FormattedSearchResult[]): void {
  for (const entry of collectRendererValues(data, "videoRenderer")) {
    const song = parseHtmlVideo(entry);
    if (song) results.push(song);
  }
}

function htmlImageUrl(image: unknown): string {
  const obj = asObject(image);
  if (!obj) return "";
  const sources = asArray(obj.sources) as { url?: string }[];
  const url = asString(sources[sources.length - 1]?.url) || asString(sources[0]?.url);
  return url.startsWith("//") ? `https:${url}` : url;
}

function lockupImageUrl(renderer: JsonObject): string {
  const contentImage = asObject(renderer.contentImage);
  const collection = asObject(contentImage?.collectionThumbnailViewModel);
  const primary = asObject(collection?.primaryThumbnail);
  const thumbnail = asObject(primary?.thumbnailViewModel);
  return htmlImageUrl(thumbnail?.image);
}

function lockupMetadata(renderer: JsonObject): { title: string; parts: string[] } {
  const metadata = asObject(renderer.metadata);
  const lockupMetadata = asObject(metadata?.lockupMetadataViewModel);
  const title = textOf(lockupMetadata?.title).trim();
  const contentMetadata = asObject(lockupMetadata?.metadata);
  const contentViewModel = asObject(contentMetadata?.contentMetadataViewModel);
  const rawRows = asArray(contentViewModel?.metadataRows);
  const parts: string[] = [];
  for (const row of rawRows) {
    for (const part of asArray(asObject(row)?.metadataParts)) {
      const text = textOf(asObject(part)?.text).trim();
      if (text) parts.push(text);
    }
  }
  return { title, parts };
}

function collectHtmlPlaylists(data: unknown, limit: number): FormattedPlaylist[] {
  const results: FormattedPlaylist[] = [];
  const seen = new Set<string>();
  for (const entry of collectRendererValues(data, "lockupViewModel")) {
    const renderer = asObject(entry);
    if (!renderer) continue;
    if (asString(renderer.contentType) !== "LOCKUP_CONTENT_TYPE_PLAYLIST") continue;
    const contentId = asString(renderer.contentId);
    const { title, parts } = lockupMetadata(renderer);
    if (!contentId || !title) continue;
    const browseId = contentId.startsWith("VL") ? contentId : `VL${contentId}`;
    if (seen.has(browseId)) continue;
    seen.add(browseId);
    const author = parts.find((part) => part.toLowerCase() !== "playlist") || "";
    results.push({
      browseId,
      title,
      author,
      thumbnail: lockupImageUrl(renderer),
      isCommunity: isCommunityPlaylist(author),
    });
    if (results.length >= limit) break;
  }
  return results;
}

function collectHtmlArtists(data: unknown, limit: number): FormattedArtist[] {
  const results: FormattedArtist[] = [];
  const seen = new Set<string>();
  for (const entry of collectRendererValues(data, "channelRenderer")) {
    const renderer = asObject(entry);
    if (!renderer) continue;
    const browseId = asString(renderer.channelId);
    const name = textOf(renderer.title).trim();
    if (!browseId || !name) continue;
    const thumbs = asArray(asObject(renderer.thumbnail)?.thumbnails) as { url?: string }[];
    let thumbnail = asString(thumbs[thumbs.length - 1]?.url) || asString(thumbs[0]?.url);
    if (thumbnail.startsWith("//")) thumbnail = `https:${thumbnail}`;
    if (seen.has(browseId)) continue;
    seen.add(browseId);
    results.push({ browseId, name, thumbnail });
    if (results.length >= limit) break;
  }
  return results;
}

async function fallbackHtmlTracks(q: string): Promise<FormattedSearchResult[]> {
  const data = await fetchYouTubeHtmlData(q);
  if (!data) return [];
  const results: FormattedSearchResult[] = [];
  collectHtmlVideos(data, results);
  return results;
}

export async function GET(req: NextRequest) {
  let q = "";
  let mode: DataMode = "high";
  let songLimit = MAX_RESULTS;
  let tracksOnly = false;
  try {
    const { searchParams } = new URL(req.url);
    q = searchParams.get("q") || "";
    mode = searchParams.get("mode") === "low" ? "low" : "high";
    const rawLimit = Number(searchParams.get("limit"));
    const requested = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : MAX_RESULTS;
    songLimit = Math.min(mode === "low" ? 25 : MAX_RESULTS, Math.max(1, requested));
    tracksOnly = searchParams.get("tracksOnly") === "1";
  } catch (e: unknown) {
    if (
      typeof e === "object" &&
      e !== null &&
      "digest" in e &&
      (e as { digest: string }).digest === "NEXT_PRERENDER_INTERRUPTED"
    ) {
      throw e;
    }
  }

  try {
    if (!q.trim()) {
      return NextResponse.json({ tracks: [], playlists: [], artists: [], albums: [], artistPages: [], topResult: null });
    }

    const cacheKey = `${q.trim().toLowerCase()}|${mode}|${songLimit}|${tracksOnly ? "tracks" : "all"}`;
    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL_MS) {
      return NextResponse.json(cached.payload);
    }

    // Home's chart carousel only needs songs. Fetching just the Songs filter
    // (instead of all six search filters plus artist pages) keeps the top of
    // Home from waiting on unrelated playlist/artist/album work.
    if (tracksOnly) {
      const songResults: FormattedSearchResult[] = [];
      const [filtered, unfiltered] = await Promise.all([
        requestSearch({ query: q, params: SONG_FILTER_PARAMS }),
        requestSearch({ query: q }),
      ]);
      let continuation: string | null = null;
      if (filtered) {
        const parsed = collectSections(sectionsOf(filtered), songResults);
        continuation = parsed.continuation;
      }
      if (songResults.length === 0 && unfiltered) {
        const parsed = collectSections(sectionsOf(unfiltered), songResults);
        continuation = parsed.continuation;
      }
      // The first page already returns enough songs for Home; only ask for
      // the next page when the first one came back very small.
      if (continuation && songResults.length < 10) {
        const nextPage = await requestSearch({ continuation });
        addResponsiveItems(continuationItemsOf(nextPage), songResults);
      }
      // If YouTube Music returned nothing (for example a 403), use the
      // regular YouTube search page as a fallback.
      if (songResults.length === 0) {
        songResults.push(...(await fallbackHtmlTracks(q)));
      }
      const seen = new Set<string>();
      const deduplicated = songResults
        .filter((item) => {
          if (!item.videoId || seen.has(item.videoId)) return false;
          seen.add(item.videoId);
          return true;
        })
        .slice(0, songLimit);
      const payload = { tracks: fitResultThumbnails(deduplicated, mode) };
      // Never cache an empty upstream response: YouTube search can return a
      // blank 200 for a moment, and caching it hid results for ten minutes.
      if (deduplicated.length > 0) {
        if (searchCache.size >= SEARCH_CACHE_MAX) {
          const oldest = searchCache.keys().next().value;
          if (oldest !== undefined) searchCache.delete(oldest);
        }
        searchCache.set(cacheKey, { at: Date.now(), payload });
      }
      return NextResponse.json(payload);
    }

    const results: FormattedSearchResult[] = [];
    const entityLimit = mode === "low" ? 10 : 20;
    let shelves = 0;
    let continuation: string | null = null;

    // Use the Songs filter so the response is a full songs list, not a mixed short list.
    // Playlist/artist/album filters are the exact SearchFilter params from Metrolist's
    // innertube/src/main/kotlin/com/metrolist/innertube/YouTube.kt.
    const runAllSearchRequests = () =>
      Promise.all([
        requestSearch({ query: q, params: SONG_FILTER_PARAMS }),
        requestSearch({ query: q, params: PLAYLIST_FILTER_PARAMS }),
        requestSearch({ query: q, params: COMMUNITY_PLAYLIST_FILTER_PARAMS }),
        requestSearch({ query: q, params: ARTIST_FILTER_PARAMS }),
        requestSearch({ query: q, params: ALBUM_FILTER_PARAMS }),
        requestSearch({ query: q }),
      ]);

    let [filtered, playlistData, communityPlaylistData, artistData, albumData, unfilteredData] =
      await runAllSearchRequests();

    // YouTube search sometimes answers with a blank 200 (no shelves) for a
    // moment. Retry once, but skip the retry when every call failed (403/timeout).
    const everyNull = [filtered, playlistData, communityPlaylistData, artistData, albumData, unfilteredData].every(
      (entry) => entry === null,
    );
    if (!everyNull && sectionsOf(filtered).length === 0 && sectionsOf(unfilteredData).length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      [filtered, playlistData, communityPlaylistData, artistData, albumData, unfilteredData] =
        await runAllSearchRequests();
    }

    if (filtered) {
      const parsed = collectSections(sectionsOf(filtered), results);
      shelves += parsed.shelves;
      continuation = parsed.continuation;
    }

    // Fallback: if the filtered request gave nothing, parse every shelf/section
    // of the unfiltered response.
    if (results.length === 0 && unfilteredData) {
      const parsed = collectSections(sectionsOf(unfilteredData), results);
      shelves += parsed.shelves;
      continuation = parsed.continuation;
    }

    // Follow the continuation token once to get the next page of songs.
    if (continuation) {
      const nextPage = await requestSearch({ continuation });
      const nextItems = continuationItemsOf(nextPage);
      if (nextItems.length > 0) {
        shelves += 1;
        addResponsiveItems(nextItems, results);
      }
    }

    // Fallback: when the YouTube Music API is blocked, get songs (and the
    // entities the HTML page offers) from the normal YouTube search page.
    // The three HTML pages load together so one slow page cannot hold Home up.
    let htmlData: unknown | null = null;
    let htmlPlaylistData: unknown | null = null;
    let htmlChannelData: unknown | null = null;
    if (results.length === 0) {
      [htmlData, htmlPlaylistData, htmlChannelData] = await Promise.all([
        fetchYouTubeHtmlData(q),
        fetchYouTubeHtmlData(q, HTML_PLAYLIST_FILTER_SP),
        fetchYouTubeHtmlData(q, HTML_CHANNEL_FILTER_SP),
      ]);
      if (htmlData) collectHtmlVideos(htmlData, results);
    }

    // Deduplicate by videoId and cap the total at 50 songs.
    const seen = new Set<string>();
    const deduplicated = results
      .filter((item) => {
        if (!item.videoId || seen.has(item.videoId)) return false;
        seen.add(item.videoId);
        return true;
      })
      .slice(0, songLimit);

    const officialPlaylists = playlistData
      ? parseBrowseList(playlistData, parsePlaylistItem, entityLimit)
      : [];
    const communityPlaylists = communityPlaylistData
      ? parseBrowseList(communityPlaylistData, parsePlaylistItem, entityLimit)
      : [];

    // Combine official and community playlists without duplicate browseIds
    const playlistSeen = new Set<string>();
    const playlists: FormattedPlaylist[] = [];
    for (const p of [...officialPlaylists, ...communityPlaylists]) {
      if (!p.browseId || playlistSeen.has(p.browseId)) continue;
      playlistSeen.add(p.browseId);
      playlists.push(p);
    }
    if (playlists.length === 0) {
      let source = htmlData;
      if (!source) source = await fetchYouTubeHtmlData(q);
      for (const p of collectHtmlPlaylists(source, entityLimit)) {
        if (playlistSeen.has(p.browseId)) continue;
        playlistSeen.add(p.browseId);
        playlists.push(p);
      }
      if (playlists.length === 0) {
        const playlistHtml = htmlPlaylistData ?? (await fetchYouTubeHtmlData(q, HTML_PLAYLIST_FILTER_SP));
        for (const p of collectHtmlPlaylists(playlistHtml, entityLimit)) {
          if (playlistSeen.has(p.browseId)) continue;
          playlistSeen.add(p.browseId);
          playlists.push(p);
        }
      }
    }

    let artists = artistData
      ? rankArtists(parseBrowseList(artistData, parseArtistItem, entityLimit), q)
      : [];
    if (artists.length === 0) {
      const channelHtml = htmlChannelData ?? (await fetchYouTubeHtmlData(q, HTML_CHANNEL_FILTER_SP));
      artists = collectHtmlArtists(channelHtml, entityLimit);
    }
    // The song results tell us who the query is really about; those artists'
    // albums must come first, not whichever album YouTube happened to list.
    const songArtists = new Set(
      deduplicated.slice(0, 10).map((track) => normalizeText(track.artist)).filter(Boolean),
    );
    const albums = rankAlbums(
      albumData ? parseBrowseList(albumData, parseAlbumItem, entityLimit) : [],
      q,
      songArtists,
    );
    const topResult = unfilteredData ? topResultOf(unfilteredData) : null;
    const artistPages = await loadArtistPages(q);

    console.log(
      `[api/search] query="${q}" shelves=${shelves} songsParsed=${results.length} songsReturned=${deduplicated.length} playlists=${playlists.length} artists=${artists.length} albums=${albums.length}`,
    );

    const payload = {
      tracks: fitResultThumbnails(deduplicated, mode),
      playlists: fitResultThumbnails(playlists, mode),
      artists: fitResultThumbnails(artists, mode),
      albums: fitResultThumbnails(albums, mode),
      artistPages,
      topResult: topResult
        ? { ...topResult, thumbnail: fitArtworkUrlToMode(topResult.thumbnail, mode) }
        : null,
    };

    const hasAnyResult =
      deduplicated.length > 0 ||
      playlists.length > 0 ||
      artists.length > 0 ||
      albums.length > 0 ||
      artistPages.length > 0 ||
      Boolean(topResult);
    // Only cache real results; an empty response should retry on the next ask.
    if (hasAnyResult) {
      if (searchCache.size >= SEARCH_CACHE_MAX) {
        const oldest = searchCache.keys().next().value;
        if (oldest !== undefined) searchCache.delete(oldest);
      }
      searchCache.set(cacheKey, { at: Date.now(), payload });
    }

    return NextResponse.json(payload);
  } catch (error) {
    console.error("API /search error:", error);
    return NextResponse.json(
      { tracks: [], playlists: [], artists: [], albums: [], artistPages: [], topResult: null },
      { status: 500 },
    );
  }
}
