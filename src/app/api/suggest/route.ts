import { NextRequest, NextResponse } from "next/server";
import { getYouTubeArtworkUrl, getDefaultArtworkFallbackUrl } from "@/lib/artwork";
import { rethrowPrerenderSignal } from "@/lib/auth";

/**
 * Realtime search suggestions.
 *
 * This route deliberately mirrors the YouTube Music search request shape used
 * by /api/search (same WEB_REMIX client, headers and SearchFilter params) but
 * keeps its own parser so the existing /api/search contract is untouched.
 * Every cover is forced to the small mqdefault size.
 */

type SuggestionType = "song" | "artist" | "playlist" | "podcast" | "podcaster" | "radio";

interface SuggestionItem {
  type: SuggestionType;
  id: string;
  title: string;
  subtitle: string;
  cover: string;
}

interface SearchRun {
  text?: string;
  navigationEndpoint?: {
    watchEndpoint?: { videoId?: string };
    browseEndpoint?: { browseId?: string };
  };
}

interface FlexColumn {
  musicResponsiveListItemFlexColumnRenderer?: {
    text?: { runs?: SearchRun[] };
  };
}

interface ResponsiveItem {
  flexColumns?: FlexColumn[];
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
  thumbnail?: {
    musicThumbnailRenderer?: { thumbnail?: { thumbnails?: { url?: string }[] } };
  };
}

type JsonObject = Record<string, unknown>;

const SEARCH_URL = "https://music.youtube.com/youtubei/v1/search";

const SONG_FILTER_PARAMS = "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D";
const PLAYLIST_FILTER_PARAMS = "EgeKAQQoADgBagwQDhAKEAMQBRAJEAQ%3D";
const COMMUNITY_PLAYLIST_FILTER_PARAMS =
  "EgeKAQQoAEABahIQBRADEAQQCRAKEBUQDhAQEBE%3D";
const ARTIST_FILTER_PARAMS = "EgWKAQIgAWoKEAkQChAFEAMQBA%3D%3D";
const PODCAST_FILTER_PARAMS = "EgcKAQIIAw%3D%3D";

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

/** Avoid waiting on YouTube Music's slow 403 so typing suggestions stay quick. */
const INNERTUBE_TIMEOUT_MS = 1500;
const INNERTUBE_COOLDOWN_MS = 5 * 60_000;
let innertubeBlockedUntil = 0;

const NON_ENTITY_LABELS = new Set([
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

function isNoiseText(text: string): boolean {
  return (
    !text ||
    NON_ENTITY_LABELS.has(text.toLowerCase()) ||
    isDurationText(text) ||
    /views?$/i.test(text) ||
    /^(19|20)\d{2}$/.test(text) ||
    /^[•&,;:|/]+$/.test(text)
  );
}

function runsText(runs: SearchRun[]): string {
  return runs.map((run) => asString(run?.text)).join("").trim();
}

/** Pull the runs out of a responsive list row's flex column. */
function columnRuns(flexColumns: unknown[], index: number): SearchRun[] {
  const column = asObject(flexColumns[index]);
  const renderer = asObject(column?.musicResponsiveListItemFlexColumnRenderer);
  const text = asObject(renderer?.text);
  return asArray(text?.runs) as SearchRun[];
}

function metadataOf(runs: SearchRun[]): string[] {
  return runsText(runs)
    .split("•")
    .map((text) => text.trim())
    .filter((text) => !isNoiseText(text));
}

async function requestSearch(payload: Record<string, unknown>): Promise<unknown> {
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

/** Query suggestions from Google when YouTube Music's search endpoint is blocked. */
async function fallbackSuggestions(q: string): Promise<SuggestionItem[]> {
  try {
    const url = new URL("https://suggestqueries.google.com/complete/search");
    url.searchParams.set("client", "firefox");
    url.searchParams.set("ds", "yt");
    url.searchParams.set("hl", "en");
    url.searchParams.set("q", q);
    const response = await fetch(url.toString(), {
      headers: { "User-Agent": REQUEST_HEADERS["User-Agent"] },
      cache: "no-store",
    });
    if (!response.ok) return [];
    const data = (await response.json()) as unknown;
    const list = Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
    return list
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .slice(0, 6)
      .map((text, index) => ({
        type: "song" as const,
        id: `suggest-${index}-${text}`,
        title: text,
        subtitle: "Search suggestion",
        cover: getDefaultArtworkFallbackUrl(),
      }));
  } catch {
    return [];
  }
}

function sectionsOf(data: unknown): unknown[] {
  const root = asObject(data);
  const contents = asObject(root?.contents);
  const tabs = asArray(asObject(contents?.tabbedSearchResultsRenderer)?.tabs);
  const tabContent = asObject(asObject(asObject(tabs[0])?.tabRenderer)?.content);
  const sections = asArray(asObject(tabContent?.sectionListRenderer)?.contents);
  if (sections.length > 0) return sections;
  return asArray(asObject(contents?.sectionListRenderer)?.contents);
}

function shelfItemsOf(sections: unknown[]): unknown[] {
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

/** Small, suggestion-only cover. Songs always resolve to mqdefault. */
function coverForSong(videoId: string): string {
  return getYouTubeArtworkUrl(videoId, "mq", "high", "list") || getDefaultArtworkFallbackUrl();
}

/**
 * Entity covers come from googleusercontent/ytimg. Never upscale them: only a
 * known i.ytimg.com thumbnail is rewritten down to mqdefault, everything else
 * is kept exactly as the source returned it.
 *
 * googleusercontent rate-limits (429) under browser bursts, which blanks
 * artist/podcaster rows. Proxying through same-origin /api/image (cached,
 * resized) keeps the thumbnail alive — same fix as podcast covers.
 */
function coverForEntity(thumbnail: string | undefined): string {
  const value = (thumbnail || "").trim();
  if (!value) return getDefaultArtworkFallbackUrl();
  if (value.includes("i.ytimg.com")) {
    return value.replace(/\/(maxres|sd|hq|default)\.jpg(?=[?#]|$)/, "/mqdefault.jpg");
  }
  if (/^https?:\/\//i.test(value)) {
    return `/api/image?url=${encodeURIComponent(value)}&size=80&q=80`;
  }
  return value;
}

function thumbnailOf(item: ResponsiveItem): string | undefined {
  const thumbs = asArray(
    item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
  ) as { url?: string }[];
  // YouTube lists thumbnails in ascending size; the first is the lightest fit
  // for the 40px suggestion row.
  return thumbs[0]?.url || thumbs[thumbs.length - 1]?.url;
}

function parseSong(value: unknown): SuggestionItem | null {
  const renderer = asObject(value)?.musicResponsiveListItemRenderer;
  if (!renderer) return null;
  const item = renderer as ResponsiveItem;
  const flexColumns = asArray(item.flexColumns);
  const titleRuns = columnRuns(flexColumns, 0);
  const title = runsText(titleRuns);
  const videoId =
    asString(item.playlistItemData?.videoId) ||
    asString(titleRuns[0]?.navigationEndpoint?.watchEndpoint?.videoId) ||
    asString(item.navigationEndpoint?.watchEndpoint?.videoId) ||
    asString(
      item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
        ?.playNavigationEndpoint?.watchEndpoint?.videoId,
    );
  if (!title || !videoId) return null;

  const metadata = metadataOf(columnRuns(flexColumns, 1));

  return {
    type: "song",
    id: videoId,
    title,
    subtitle: metadata.slice(0, 2).join(" • ") || "Song",
    cover: coverForSong(videoId),
  };
}

interface BrowseFields {
  browseId: string;
  title: string;
  metadata: string[];
  thumbnail?: string;
}

function parseBrowseFields(value: unknown): BrowseFields | null {
  const renderer = asObject(value)?.musicResponsiveListItemRenderer;
  if (!renderer) return null;
  const item = renderer as ResponsiveItem;
  const flexColumns = asArray(item.flexColumns);
  const title = runsText(columnRuns(flexColumns, 0));
  const subtitleRuns = columnRuns(flexColumns, 1);
  const browseId = asString(asObject(item.navigationEndpoint?.browseEndpoint)?.browseId);
  if (!title || !browseId) return null;

  return {
    browseId,
    title,
    metadata: metadataOf(subtitleRuns),
    thumbnail: thumbnailOf(item),
  };
}

function parseArtist(value: unknown): SuggestionItem | null {
  const fields = parseBrowseFields(value);
  if (!fields) return null;
  return {
    type: "artist",
    id: fields.browseId,
    title: fields.title,
    subtitle: "Artist",
    cover: coverForEntity(fields.thumbnail),
  };
}

function parsePlaylist(value: unknown): SuggestionItem | null {
  const fields = parseBrowseFields(value);
  if (!fields) return null;
  return {
    type: "playlist",
    id: fields.browseId,
    title: fields.title,
    subtitle: fields.metadata[0] || "Playlist",
    cover: coverForEntity(fields.thumbnail),
  };
}

/**
 * Podcast show + its author. Shows come from the podcast-filtered search.
 * The show row is labelled Podcast; the author becomes a separate Podcaster
 * row (a person, opened at /podcast/podcaster/<name>) so both can sit in
 * their own sections.
 *
 * Guard: the row's subtitle type must literally be "Podcast". The podcast
 * filter still mixes artist/album/playlist rows in, and labelling those
 * "Podcast" would be wrong.
 */
function parsePodcast(value: unknown): { show: SuggestionItem; author?: string } | null {
  const renderer = asObject(value)?.musicResponsiveListItemRenderer;
  if (!renderer) return null;
  const item = renderer as ResponsiveItem;
  const subtitleRuns = columnRuns(asArray(item.flexColumns), 1);
  const typeText = runsText(subtitleRuns).split("•")[0]?.trim().toLowerCase() || "";
  if (typeText !== "podcast") return null;
  const fields = parseBrowseFields(value);
  if (!fields) return null;
  const author = fields.metadata[0]?.trim() || undefined;
  return {
    show: {
      type: "podcast",
      id: fields.browseId,
      title: fields.title,
      subtitle: author ? `Podcast • ${author}` : "Podcast",
      cover: coverForEntity(fields.thumbnail),
    },
    author,
  };
}

function parseList<T extends { id: string }>(
  data: unknown,
  parse: (value: unknown) => T | null,
  limit: number,
): T[] {
  const results: T[] = [];
  const seen = new Set<string>();
  for (const item of shelfItemsOf(sectionsOf(data))) {
    const parsed = parse(item);
    if (!parsed || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    results.push(parsed);
    if (results.length >= limit) break;
  }
  return results;
}

/* ─── 60s cache, keyed by the normalised query ─────────────────────────── */

interface CacheEntry {
  items: SuggestionItem[];
  expires: number;
}

const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 50;
const suggestCache = new Map<string, CacheEntry>();

function readCache(key: string): SuggestionItem[] | null {
  const entry = suggestCache.get(key);
  if (!entry) return null;
  if (entry.expires < Date.now()) {
    suggestCache.delete(key);
    return null;
  }
  // Refresh recency so the oldest query is evicted first.
  suggestCache.delete(key);
  suggestCache.set(key, entry);
  return entry.items;
}

function writeCache(key: string, items: SuggestionItem[]): void {
  suggestCache.set(key, { items, expires: Date.now() + CACHE_TTL_MS });
  while (suggestCache.size > CACHE_MAX) {
    const oldest = suggestCache.keys().next().value;
    if (oldest === undefined) break;
    suggestCache.delete(oldest);
  }
}

/** Round-robin the pools so the first screen always reads as a mix. */
function mixSongsArtistsPlaylists(
  songs: SuggestionItem[],
  artists: SuggestionItem[],
  playlists: SuggestionItem[],
  max: number,
  podcasters: SuggestionItem[] = [],
): SuggestionItem[] {
  const pools: Record<SuggestionType, SuggestionItem[]> = {
    song: [...songs],
    artist: [...artists],
    playlist: [...playlists],
    podcast: [...podcasters.filter((item) => item.type === "podcast")],
    podcaster: [...podcasters.filter((item) => item.type === "podcaster")],
    radio: [],
  };
  const order: SuggestionType[] = ["song", "podcast", "podcaster", "artist", "playlist"];
  const seen = new Set<string>();
  const mixed: SuggestionItem[] = [];
  let progressed = true;

  while (mixed.length < max && progressed) {
    progressed = false;
    for (const type of order) {
      if (mixed.length >= max) break;
      const next = pools[type].shift();
      if (!next) continue;
      const key = `${next.type}:${next.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      mixed.push(next);
      progressed = true;
    }
  }

  return mixed;
}

export async function GET(req: NextRequest) {
  // Read request data before the try block so the prerender bail-out signal
  // is not swallowed and logged as a route error.
  const { searchParams } = new URL(req.url);
  try {
    const q = (searchParams.get("q") || "").trim();
    if (!q) return NextResponse.json({ items: [] });

    const cacheKey = q.toLowerCase();
    const cached = readCache(cacheKey);
    if (cached) return NextResponse.json({ items: cached });

    const [songData, artistData, playlistData, communityData, podcastData] = await Promise.all([
      requestSearch({ query: q, params: SONG_FILTER_PARAMS }),
      requestSearch({ query: q, params: ARTIST_FILTER_PARAMS }),
      requestSearch({ query: q, params: PLAYLIST_FILTER_PARAMS }),
      requestSearch({ query: q, params: COMMUNITY_PLAYLIST_FILTER_PARAMS }),
      requestSearch({ query: q, params: PODCAST_FILTER_PARAMS }),
    ]);

    const songs = songData ? parseList(songData, parseSong, 6) : [];
    const artists = artistData ? parseList(artistData, parseArtist, 3) : [];
    const podcastItems: SuggestionItem[] = [];
    if (podcastData) {
      const seenShow = new Set<string>();
      const seenAuthor = new Set<string>();
      let showCount = 0;
      let authorCount = 0;
      for (const entry of shelfItemsOf(sectionsOf(podcastData))) {
        const parsed = parsePodcast(entry);
        if (!parsed) continue;
        if (showCount < 3 && !seenShow.has(parsed.show.id)) {
          seenShow.add(parsed.show.id);
          podcastItems.push(parsed.show);
          showCount++;
        }
        if (parsed.author && authorCount < 3) {
          const key = parsed.author.toLowerCase();
          if (!seenAuthor.has(key)) {
            seenAuthor.add(key);
            podcastItems.push({
              type: "podcaster",
              id: parsed.author,
              title: parsed.author,
              subtitle: "Podcaster",
              cover: parsed.show.cover,
            });
            authorCount++;
          }
        }
        if (showCount >= 3 && authorCount >= 3) break;
      }
    }

    // Combine official + community playlists, keeping unique browseIds.
    const playlists: SuggestionItem[] = [];
    const playlistSeen = new Set<string>();
    for (const data of [playlistData, communityData]) {
      if (!data) continue;
      for (const playlist of parseList(data, parsePlaylist, 3)) {
        if (playlistSeen.has(playlist.id)) continue;
        playlistSeen.add(playlist.id);
        playlists.push(playlist);
      }
    }

    let items = mixSongsArtistsPlaylists(songs, artists, playlists, 6, podcastItems);
    if (items.length === 0) {
      items = await fallbackSuggestions(q);
    }
    if (items.length > 0) writeCache(cacheKey, items);
    return NextResponse.json({ items });
  } catch (error) {
    rethrowPrerenderSignal(error);
    console.error("API /suggest error:", error);
    return NextResponse.json({ items: [] });
  }
}
