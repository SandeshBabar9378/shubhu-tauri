/**
 * Live InnerTube search used by the seed slots (1-5).
 *
 * The queue's first five slots must be about the *current* song, not the
 * listener's history: radio of the song, the artist's other tracks, and a
 * genre query. Results are cached for ten minutes so an auto-advance does not
 * hammer YouTube, and every failure degrades to an empty list.
 */

export interface SeedSearchTrack {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  thumbnail: string;
  duration: number;
  /** Set when the track came from a genre query, even if search omitted it. */
  genre?: string;
}

export interface SeedSearchResult {
  artistTracks: SeedSearchTrack[];
  genreTracks: SeedSearchTrack[];
}

const SEARCH_URL = "https://music.youtube.com/youtubei/v1/search";
const SONG_FILTER_PARAMS = "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D";
const CACHE_TTL_MS = 600_000;
const MAX_CACHE_ENTRIES = 100;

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

type JsonObject = Record<string, unknown>;

interface SearchRun {
  text?: string;
  navigationEndpoint?: {
    watchEndpoint?: { videoId?: string };
    browseEndpoint?: { browseId?: string };
  };
}

interface ResponsiveListItemRenderer {
  flexColumns?: {
    musicResponsiveListItemFlexColumnRenderer?: {
      text?: { runs?: SearchRun[] };
    };
  }[];
  playlistItemData?: { videoId?: string };
  navigationEndpoint?: { watchEndpoint?: { videoId?: string } };
  overlay?: {
    musicItemThumbnailOverlayRenderer?: {
      content?: {
        musicPlayButtonRenderer?: {
          playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
        };
      };
    };
  };
}

const cache = new Map<string, { at: number; tracks: SeedSearchTrack[] }>();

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
    /^[•·|&,;:]+$/.test(text) ||
    /views?$/i.test(text) ||
    /^(19|20)\d{2}$/.test(text) ||
    /monthly audience$/i.test(text)
  );
}

function parseDuration(text: string): number {
  if (!text) return 0;
  const parts = text.split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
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

function itemsOf(data: unknown): unknown[] {
  const items: unknown[] = [];
  for (const section of sectionsOf(data)) {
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

function parseSong(value: unknown): SeedSearchTrack | null {
  const renderer = asObject(value)?.musicResponsiveListItemRenderer;
  if (!renderer) return null;
  const item = renderer as ResponsiveListItemRenderer;

  const flexColumns = asArray(item.flexColumns);
  const titleRuns = asArray(
    asObject(asObject(asObject(flexColumns[0])?.musicResponsiveListItemFlexColumnRenderer)?.text)?.runs,
  ) as SearchRun[];
  const title = titleRuns.map((run) => asString(run?.text)).join("").trim();

  const videoId =
    asString(item.playlistItemData?.videoId) ||
    asString(item.navigationEndpoint?.watchEndpoint?.videoId) ||
    asString(
      item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
        ?.playNavigationEndpoint?.watchEndpoint?.videoId,
    ) ||
    asString(titleRuns[0]?.navigationEndpoint?.watchEndpoint?.videoId);

  if (!videoId || !title) return null;

  const subtitleRuns = asArray(
    asObject(asObject(asObject(flexColumns[1])?.musicResponsiveListItemFlexColumnRenderer)?.text)?.runs,
  ) as SearchRun[];
  const subtitle = subtitleRuns.map((run) => asString(run?.text)).join("").trim();

  const metadata = subtitle
    .split(/[•·|]/)
    .map((text) => text.trim())
    .filter((text) => text.length > 0)
    .filter((text) => !NON_SONG_LABELS.has(text.toLowerCase()))
    .filter((text) => !isDurationText(text))
    .filter((text) => !isNoiseText(text));

  const durationText =
    subtitleRuns
      .map((run) => asString(run?.text).trim())
      .find((text) => isDurationText(text)) || "";

  return {
    videoId,
    title,
    artist: metadata[0] || "",
    album: metadata[1] || "",
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    duration: parseDuration(durationText),
  };
}

function remember(key: string, tracks: SeedSearchTrack[]): void {
  if (cache.size >= MAX_CACHE_ENTRIES) cache.clear();
  cache.set(key, { at: Date.now(), tracks });
}

async function searchRaw(query: string, limit: number): Promise<SeedSearchTrack[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const key = `${trimmed.toLowerCase()}|${limit}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.tracks.slice(0, limit);

  try {
    const response = await fetch(SEARCH_URL, {
      method: "POST",
      headers: REQUEST_HEADERS,
      cache: "no-store",
      body: JSON.stringify({
        context: REQUEST_CONTEXT,
        query: trimmed,
        params: SONG_FILTER_PARAMS,
      }),
    });
    if (!response.ok) return [];

    const data = (await response.json()) as unknown;
    const seen = new Set<string>();
    const tracks: SeedSearchTrack[] = [];
    for (const item of itemsOf(data)) {
      const song = parseSong(item);
      if (!song || seen.has(song.videoId)) continue;
      seen.add(song.videoId);
      tracks.push(song);
      if (tracks.length >= limit) break;
    }

    remember(key, tracks);
    return tracks;
  } catch (err) {
    console.error("[recommender] seed search failed:", err);
    return [];
  }
}

/**
 * Two live queries for the current song: the artist's other tracks and a genre
 * query. Genre results are tagged with the queried genre so they can still
 * bridge even when search does not return genre metadata.
 */
export async function searchSeedTracks(
  seed: { artist?: string | null; genre?: string | null },
  limit = 12,
): Promise<SeedSearchResult> {
  const artist = (seed.artist ?? "").trim();
  const genre = (seed.genre ?? "").trim();

  const [artistTracks, genreTracks] = await Promise.all([
    artist ? searchRaw(artist, limit) : Promise.resolve([]),
    genre ? searchRaw(`${genre} songs`, limit) : Promise.resolve([]),
  ]);

  return {
    artistTracks,
    genreTracks: genreTracks.map((track) => ({ ...track, genre })),
  };
}
