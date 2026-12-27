import { NextRequest, NextResponse } from "next/server";
import { isCommunityPlaylist } from "@/lib/playlistUtils";
import { getYouTubeThumbnailUrl } from "@/lib/artwork";

type JsonObject = Record<string, unknown>;

const BROWSE_URL = "https://music.youtube.com/youtubei/v1/browse";
const SEARCH_URL = "https://music.youtube.com/youtubei/v1/search";
// YouTube Music search filters. Community playlists are fan-made playlists.
const COMMUNITY_PLAYLIST_FILTER_PARAMS = "EgeKAQQoAEABahIQBRADEAQQCRAKEBUQDhAQEBE%3D";
const ARTIST_FILTER_PARAMS = "EgWKAQIgAWoKEAkQChAFEAMQBA%3D%3D";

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

interface ArtistTrack {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  thumbnail: string;
  duration: number;
  explicit?: boolean;
}

export interface ArtistRelease {
  browseId: string;
  title: string;
  year: string;
  type: string;
  thumbnail: string;
  explicit?: boolean;
}

export interface FeaturedPlaylist {
  browseId: string;
  title: string;
  subtitle: string;
  author?: string;
  thumbnail: string;
  isCommunity?: boolean;
}

export interface SimilarArtist {
  browseId: string;
  name: string;
  thumbnail: string;
  subtitle?: string;
}

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null
    ? (value as JsonObject)
    : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function runsText(value: unknown): string {
  return asArray(asObject(value)?.runs)
    .map((run) => asString(asObject(run)?.text))
    .join("")
    .trim();
}

/** True when a YouTube Music list item carries the explicit badge. */
function hasExplicitBadge(badges: unknown): boolean {
  return asArray(badges).some((badge) => {
    const renderer = asObject(asObject(badge)?.musicInlineBadgeRenderer);
    const iconType = asString(asObject(renderer?.icon)?.iconType);
    if (iconType === "MUSIC_EXPLICIT_BADGE") return true;
    const label = asString(
      asObject(asObject(renderer?.accessibilityData)?.accessibilityData)?.label,
    );
    return /^explicit$/i.test(label);
  });
}

function parseDuration(text: string): number {
  if (!text) return 0;
  const parts = text.split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

function lastThumbnailUrl(value: unknown, videoId?: string): string {
  const renderer = asObject(value);
  const thumbnailRenderer = asObject(renderer?.musicThumbnailRenderer);
  const thumbnails = asArray(
    asObject(thumbnailRenderer?.thumbnail)?.thumbnails,
  ) as { url?: string }[];
  return getYouTubeThumbnailUrl(thumbnails, videoId);
}

function parseTrackItem(item: unknown): ArtistTrack | null {
  const renderer = asObject(asObject(item)?.musicResponsiveListItemRenderer);
  if (!renderer) return null;

  const flexColumns = asArray(renderer.flexColumns).map((col) =>
    runsText(
      asObject(asObject(col)?.musicResponsiveListItemFlexColumnRenderer)?.text,
    ),
  );
  const title = flexColumns[0] || "";
  if (!title) return null;

  const overlayContent = asObject(
    asObject(asObject(renderer.overlay)?.musicItemThumbnailOverlayRenderer)
      ?.content,
  );
  const overlayPlayButton = asObject(
    asObject(overlayContent)?.musicPlayButtonRenderer,
  );

  const videoId =
    asString(asObject(renderer.playlistItemData)?.videoId) ||
    asString(
      asObject(asObject(renderer.navigationEndpoint)?.watchEndpoint)?.videoId,
    ) ||
    asString(
      asObject(
        asObject(overlayPlayButton?.playNavigationEndpoint)?.watchEndpoint,
      )?.videoId,
    );

  if (!videoId) return null;

  const fixedTexts = asArray(renderer.fixedColumns).map((col) =>
    runsText(
      asObject(asObject(col)?.musicResponsiveListItemFixedColumnRenderer)?.text,
    ),
  );
  const durationText =
    fixedTexts.find((t) => /^\d{1,2}(:\d{2}){1,2}$/.test(t)) || "";

  return {
    videoId,
    title,
    artist: flexColumns[1] || "Unknown Artist",
    album: flexColumns[3] || flexColumns[2] || "",
    thumbnail: lastThumbnailUrl(renderer.thumbnail, videoId),
    duration: parseDuration(durationText),
    explicit: hasExplicitBadge(renderer.badges),
  };
}

function parseTwoRowItem(raw: unknown): {
  browseId: string;
  title: string;
  subtitle: string;
  thumbnail: string;
  runs: string[];
  explicit?: boolean;
} | null {
  const item = asObject(asObject(raw)?.musicTwoRowItemRenderer);
  if (!item) return null;

  const titleObj = asObject(item.title);
  const title = runsText(titleObj);
  if (!title) return null;

  const navEndpoint =
    asObject(item.navigationEndpoint) ||
    asObject(asArray(titleObj?.runs)[0] ? asObject(asArray(titleObj?.runs)[0])?.navigationEndpoint : undefined);

  const browseEndpoint = asObject(navEndpoint?.browseEndpoint);
  const browseId = asString(browseEndpoint?.browseId);
  if (!browseId) return null;

  const subtitleObj = asObject(item.subtitle);
  const subtitle = runsText(subtitleObj);
  const runs = asArray(subtitleObj?.runs).map((r) => asString(asObject(r)?.text).trim()).filter(Boolean);

  const thumbnail =
    lastThumbnailUrl(item.thumbnailRenderer) ||
    lastThumbnailUrl(item.thumbnail);

  return {
    browseId,
    title,
    subtitle,
    thumbnail,
    runs,
    explicit: hasExplicitBadge(item.subtitleBadges),
  };
}

async function browseYT(payload: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(BROWSE_URL, {
    method: "POST",
    headers: REQUEST_HEADERS,
    cache: "no-store",
    body: JSON.stringify({ context: REQUEST_CONTEXT, ...payload }),
  });
  if (!res.ok) return null;
  return res.json();
}

async function searchYT(payload: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(SEARCH_URL, {
    method: "POST",
    headers: REQUEST_HEADERS,
    cache: "no-store",
    body: JSON.stringify({ context: REQUEST_CONTEXT, ...payload }),
  });
  if (!res.ok) return null;
  return res.json();
}

/** YouTube Music uses this generic empty-state image for playlists without a cover. */
function isUsableThumbnail(url: string): boolean {
  if (!url) return false;
  if (/playlist-empty-state/i.test(url)) return false;
  if (/gstatic\.com\/youtube\/media\/ytm\/images\//i.test(url)) return false;
  return true;
}

/** "Playlist • Arijit Singh • 2.1M views" -> "Arijit Singh" (never the view count). */
function parsePlaylistAuthor(subtitle: string, runs: string[]): string {
  const parts = subtitle.split("•").map((part) => part.trim()).filter(Boolean);
  const fromParts = parts.find(
    (part) => !/^playlist$/i.test(part) && !/views?$/i.test(part) && !/songs?$/i.test(part),
  );
  if (fromParts) return fromParts;
  return (
    runs.find(
      (run) => !/^playlist$/i.test(run) && !/^[•·|]+$/.test(run) && !/views?$/i.test(run),
    ) || ""
  );
}

function normalizeKey(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function matchesArtistName(text: string, artistName: string): boolean {
  const value = normalizeKey(text);
  const artist = normalizeKey(artistName);
  if (!value || !artist) return false;
  if (value.includes(artist)) return true;
  const tokens = artist.split(" ").filter((token) => token.length >= 3);
  return tokens.length > 0 && tokens.every((token) => value.includes(token));
}

function searchSections(data: unknown): unknown[] {
  const root = asObject(data);
  const contents = asObject(root?.contents);
  const tabs = asArray(asObject(contents?.tabbedSearchResultsRenderer)?.tabs);
  const tabContent = asObject(asObject(asObject(tabs[0])?.tabRenderer)?.content);
  const sections = asArray(asObject(tabContent?.sectionListRenderer)?.contents);
  if (sections.length > 0) return sections;
  return asArray(asObject(contents?.sectionListRenderer)?.contents);
}

function parseSearchShelfItems(data: unknown): JsonObject[] {
  const items: JsonObject[] = [];
  for (const section of searchSections(data)) {
    const shelf = asObject(asObject(section)?.musicShelfRenderer);
    if (!shelf) continue;
    for (const raw of asArray(shelf.contents)) {
      const renderer = asObject(asObject(raw)?.musicResponsiveListItemRenderer);
      if (renderer) items.push(renderer);
    }
  }
  return items;
}

function responsiveColumns(renderer: JsonObject): string[] {
  return asArray(renderer.flexColumns).map((column) =>
    runsText(asObject(asObject(column)?.musicResponsiveListItemFlexColumnRenderer)?.text),
  );
}

function responsiveThumbnailUrl(renderer: JsonObject): string {
  const thumbs = asArray(
    asObject(asObject(asObject(renderer.thumbnail)?.musicThumbnailRenderer)?.thumbnail)?.thumbnails,
  ) as { url?: string; width?: number; height?: number }[];
  if (thumbs.length === 0) return "";
  const usable = thumbs.filter((thumb) => Boolean(thumb.url) && isUsableThumbnail(asString(thumb.url)));
  if (usable.length === 0) return "";
  const picked = usable[usable.length - 1];
  return getYouTubeThumbnailUrl([picked]);
}

/** Fan-made playlists about this artist from YouTube Music community search. */
function parseCommunityPlaylists(
  data: unknown,
  artistName: string,
  excludeIds: Set<string>,
): FeaturedPlaylist[] {
  const results: FeaturedPlaylist[] = [];
  const seen = new Set<string>();
  for (const renderer of parseSearchShelfItems(data)) {
    const columns = responsiveColumns(renderer);
    const title = columns[0] || "";
    const subtitle = columns[1] || "";
    const browseEndpoint = asObject(asObject(renderer.navigationEndpoint)?.browseEndpoint);
    const browseId = asString(browseEndpoint?.browseId);
    if (!title || !browseId || seen.has(browseId) || excludeIds.has(browseId)) continue;
    const author = parsePlaylistAuthor(subtitle, []);
    if (!isCommunityPlaylist(author, artistName)) continue;
    if (!matchesArtistName(`${title} ${author}`, artistName)) continue;
    const thumbnail = responsiveThumbnailUrl(renderer);
    if (!thumbnail) continue;
    seen.add(browseId);
    results.push({
      browseId,
      title,
      subtitle,
      author,
      thumbnail,
      isCommunity: true,
    });
    if (results.length >= 10) break;
  }
  return results;
}

/** Fallback for artists whose page has no "Fans might also like" carousel. */
function parseSimilarArtistSearch(
  data: unknown,
  artistId: string,
  artistName: string,
): SimilarArtist[] {
  const results: SimilarArtist[] = [];
  const seen = new Set<string>([artistId]);
  for (const renderer of parseSearchShelfItems(data)) {
    const columns = responsiveColumns(renderer);
    const name = columns[0] || "";
    const subtitle = columns[1] || "";
    const browseEndpoint = asObject(asObject(renderer.navigationEndpoint)?.browseEndpoint);
    const browseId = asString(browseEndpoint?.browseId);
    if (!name || !browseId || !browseId.startsWith("UC") || seen.has(browseId)) continue;
    if (normalizeKey(name) === normalizeKey(artistName)) continue;
    const thumbnail = responsiveThumbnailUrl(renderer);
    if (!thumbnail) continue;
    const audience = subtitle
      .split("•")
      .map((part) => part.trim())
      .find((part) => /(audience|subscribers?)$/i.test(part));
    seen.add(browseId);
    results.push({
      browseId,
      name,
      thumbnail,
      subtitle: audience || "Artist",
    });
    if (results.length >= 10) break;
  }
  return results;
}

/** First usable cover found in a playlist browse response (track art or header art). */
function findFirstPlaylistThumbnail(value: unknown, depth = 0): string {
  if (!value || typeof value !== "object" || depth > 12) return "";
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findFirstPlaylistThumbnail(item, depth + 1);
      if (found) return found;
    }
    return "";
  }
  const obj = value as JsonObject;
  const renderer = asObject(obj.musicResponsiveListItemRenderer);
  if (renderer) {
    const thumbnail = responsiveThumbnailUrl(renderer);
    if (thumbnail) return thumbnail;
  }
  for (const key of Object.keys(obj)) {
    if (key === "thumbnail") continue;
    const found = findFirstPlaylistThumbnail(obj[key], depth + 1);
    if (found) return found;
  }
  return "";
}

/** First real track cover of a playlist, for playlists without a cover image. */
async function fetchPlaylistCover(browseId: string): Promise<string> {
  const data = await browseYT({ browseId });
  return findFirstPlaylistThumbnail(data);
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id") || "";

  if (!id) {
    return NextResponse.json({ error: "Artist id is required" }, { status: 400 });
  }
  if (!/^[A-Za-z0-9_-]{10,120}$/.test(id)) {
    return NextResponse.json({ error: "Invalid artist id" }, { status: 400 });
  }

  try {
    const data = await browseYT({ browseId: id });
    const ytStatus = data ? 200 : 502;

    if (!data) {
      console.log(`[api/artist] id=${id} ytStatus=502 tracks=0`);
      return NextResponse.json({ error: "Failed to fetch artist" }, { status: 502 });
    }

    const root = asObject(data);

    // Parse header
    const header = asObject(root?.header);
    const immersiveHeader = asObject(header?.musicImmersiveHeaderRenderer);
    const visualHeader = asObject(header?.musicVisualHeaderRenderer);
    const headerRenderer = immersiveHeader || visualHeader;

    const title =
      runsText(headerRenderer?.title) ||
      runsText(asObject(asObject(root?.header)?.musicHeaderRenderer)?.title) ||
      "";
    const thumbnail =
      lastThumbnailUrl(headerRenderer?.thumbnail) ||
      lastThumbnailUrl(
        asObject(asObject(root?.header)?.musicHeaderRenderer)?.thumbnail,
      );

    // Optional real metadata from the same header (never synthesised).
    const description = runsText(headerRenderer?.description);
    const subscribeButton = asObject(
      asObject(headerRenderer?.subscriptionButton)?.subscribeButtonRenderer,
    );
    const subscriberCount =
      runsText(subscribeButton?.longSubscriberCountText) ||
      runsText(subscribeButton?.subscriberCountText);
    // "14.6M monthly audience" — only present when YouTube Music returns it.
    const monthlyAudience = runsText(headerRenderer?.monthlyListenerCount);
    // Large square artist portrait for the phone hero (yt3 sizes are rewritten
    // by the image-quality helper downstream, so keep this as the full source).
    const heroImage = thumbnail
      ? thumbnail
          .replace(/=w\d+-h\d+/, "=w1080-h1080")
          .replace(/=s\d+(-c)?(?=$|[&#])/, "=s1080")
      : "";

    // Parse sections from singleColumnBrowseResultsRenderer
    const contents = asObject(root?.contents);
    const singleCol = asObject(contents?.singleColumnBrowseResultsRenderer);
    const tabs = asArray(singleCol?.tabs);
    const tabContent = asObject(asObject(tabs[0])?.tabRenderer)?.content;
    const sections = asArray(
      asObject(tabContent)?.sectionListRenderer
        ? asObject(asObject(tabContent)?.sectionListRenderer)?.contents
        : [],
    );

    const tracks: ArtistTrack[] = [];
    const seen = new Set<string>();
    let vlPlaylistId = "";

    const albums: ArtistRelease[] = [];
    const singles: ArtistRelease[] = [];
    const featuredOn: FeaturedPlaylist[] = [];
    // The "Playlists by <artist>" shelf. Kept beside `featuredOn` (which still
    // includes these entries so the desktop artist page stays unchanged).
    const playlistsBy: FeaturedPlaylist[] = [];
    const fansAlsoLike: SimilarArtist[] = [];

    for (const section of sections) {
      // 1. MusicShelfRenderer (Songs / Top songs)
      const shelf = asObject(asObject(section)?.musicShelfRenderer);
      if (shelf) {
        const shelfItems = asArray(shelf.contents);
        for (const item of shelfItems) {
          const track = parseTrackItem(item);
          if (track && !seen.has(track.videoId)) {
            seen.add(track.videoId);
            tracks.push(track);
          }
        }

        if (!vlPlaylistId) {
          const bottomEndpoint = asObject(shelf.bottomEndpoint);
          const browseEndpoint = asObject(bottomEndpoint?.browseEndpoint);
          const candidateId = asString(browseEndpoint?.browseId);
          if (candidateId.startsWith("VL")) {
            vlPlaylistId = candidateId.slice(2);
          } else if (candidateId) {
            vlPlaylistId = candidateId;
          }
        }
        continue;
      }

      // 2. MusicCarouselShelfRenderer (Albums, Singles, Featured on, Fans might also like, etc.)
      const carousel = asObject(asObject(section)?.musicCarouselShelfRenderer);
      if (carousel) {
        const carouselHeader = asObject(carousel.header);
        const basicHeader = asObject(carouselHeader?.musicCarouselShelfBasicHeaderRenderer);
        const headerTitle = runsText(basicHeader?.title).toLowerCase();
        const carouselItems = asArray(carousel.contents);

        if (headerTitle.includes("album")) {
          for (const item of carouselItems) {
            const parsed = parseTwoRowItem(item);
            if (!parsed) continue;
            // Year extraction from subtitle
            const yearMatch = parsed.subtitle.match(/\b(19\d\d|20\d\d)\b/);
            const year = yearMatch ? yearMatch[1] : "";
            const isEP = parsed.subtitle.toLowerCase().includes("ep");
            albums.push({
              browseId: parsed.browseId,
              title: parsed.title,
              year,
              type: isEP ? "EP" : "Album",
              thumbnail: parsed.thumbnail,
              explicit: Boolean(parsed.explicit),
            });
          }
        } else if (headerTitle.includes("single") || headerTitle.includes("ep")) {
          for (const item of carouselItems) {
            const parsed = parseTwoRowItem(item);
            if (!parsed) continue;
            const yearMatch = parsed.subtitle.match(/\b(19\d\d|20\d\d)\b/);
            const year = yearMatch ? yearMatch[1] : "";
            const isEP = parsed.subtitle.toLowerCase().includes("ep");
            singles.push({
              browseId: parsed.browseId,
              title: parsed.title,
              year,
              type: isEP ? "EP" : "Single",
              thumbnail: parsed.thumbnail,
              explicit: Boolean(parsed.explicit),
            });
          }
        } else if (headerTitle.includes("featured on") || headerTitle.includes("playlist")) {
          for (const item of carouselItems) {
            const parsed = parseTwoRowItem(item);
            if (!parsed) continue;
            // Author is the channel name (never the view count).
            const author = parsePlaylistAuthor(parsed.subtitle, parsed.runs);
            const isCommunity = isCommunityPlaylist(author, title);
            const entry: FeaturedPlaylist = {
              browseId: parsed.browseId,
              title: parsed.title,
              subtitle: parsed.subtitle,
              author,
              thumbnail: parsed.thumbnail,
              isCommunity,
            };
            featuredOn.push(entry);
            if (headerTitle.includes("playlist") && !headerTitle.includes("featured")) {
              playlistsBy.push(entry);
            }
          }
        } else if (
          headerTitle.includes("fans") ||
          headerTitle.includes("similar") ||
          headerTitle.includes("like") ||
          headerTitle.includes("related")
        ) {
          for (const item of carouselItems) {
            const parsed = parseTwoRowItem(item);
            if (parsed) {
              fansAlsoLike.push({
                browseId: parsed.browseId,
                name: parsed.title,
                thumbnail: parsed.thumbnail,
                subtitle: parsed.subtitle,
              });
              continue;
            }
            // Some responses render similar artists as responsive rows.
            const responsive = asObject(asObject(item)?.musicResponsiveListItemRenderer);
            if (!responsive) continue;
            const columns = responsiveColumns(responsive);
            const browseId = asString(
              asObject(asObject(responsive.navigationEndpoint)?.browseEndpoint)?.browseId,
            );
            if (!columns[0] || !browseId) continue;
            fansAlsoLike.push({
              browseId,
              name: columns[0],
              thumbnail: responsiveThumbnailUrl(responsive) || thumbnail,
              subtitle: columns[1] || "Artist",
            });
          }
        }
      }
    }

    // Run the extra lookups together: full song list, community playlists,
    // missing playlist covers, and a fallback when fansAlsoLike is empty.
    const knownPlaylistIds = new Set<string>(
      [...featuredOn, ...playlistsBy].map((entry) => entry.browseId),
    );
    const missingCoverIds = Array.from(
      new Set(
        [...featuredOn, ...playlistsBy]
          .filter((entry) => !isUsableThumbnail(entry.thumbnail))
          .map((entry) => entry.browseId),
      ),
    );

    const [playlistData, communityData, similarData, coverEntries] = await Promise.all([
      vlPlaylistId
        ? browseYT({ browseId: `VL${vlPlaylistId}`, params: "ggMCCAI%3D" })
        : Promise.resolve(null),
      title
        ? searchYT({
            query: `${title} songs`,
            params: COMMUNITY_PLAYLIST_FILTER_PARAMS,
          })
        : Promise.resolve(null),
      title && fansAlsoLike.length === 0
        ? searchYT({ query: title, params: ARTIST_FILTER_PARAMS })
        : Promise.resolve(null),
      Promise.all(
        missingCoverIds.map(async (browseId) => ({
          browseId,
          cover: await fetchPlaylistCover(browseId),
        })),
      ),
    ]);

    const coverByPlaylist = new Map<string, string>();
    for (const entry of coverEntries) {
      if (entry.cover) coverByPlaylist.set(entry.browseId, entry.cover);
    }
    for (const entry of [...featuredOn, ...playlistsBy]) {
      if (isUsableThumbnail(entry.thumbnail)) continue;
      entry.thumbnail = coverByPlaylist.get(entry.browseId) || thumbnail;
    }

    const communityPlaylists = communityData
      ? parseCommunityPlaylists(communityData, title, knownPlaylistIds)
      : [];

    if (fansAlsoLike.length === 0 && similarData) {
      fansAlsoLike.push(...parseSimilarArtistSearch(similarData, id, title));
    }

    if (playlistData) {
        const pRoot = asObject(playlistData);
        const pContents = asObject(pRoot?.contents);
        const pSingleCol = asObject(pContents?.singleColumnBrowseResultsRenderer);
        const pTabs = asArray(pSingleCol?.tabs);
        const pTabContent = asObject(asObject(pTabs[0])?.tabRenderer)?.content;
        const pSections = asArray(
          asObject(pTabContent)?.sectionListRenderer
            ? asObject(asObject(pTabContent)?.sectionListRenderer)?.contents
            : [],
        );

        const byVideoId = new Map(tracks.map((track) => [track.videoId, track]));
        for (const section of pSections) {
          const shelf = asObject(asObject(section)?.musicPlaylistShelfRenderer);
          if (!shelf) continue;
          for (const item of asArray(shelf.contents)) {
            const track = parseTrackItem(item);
            if (!track) continue;
            const existing = byVideoId.get(track.videoId);
            if (existing) {
              // Top-songs shelf rows carry no duration; fill it from the playlist row.
              if (!existing.duration && track.duration) existing.duration = track.duration;
              if (!existing.album && track.album) existing.album = track.album;
              continue;
            }
            seen.add(track.videoId);
            tracks.push(track);
            byVideoId.set(track.videoId, track);
          }
        }
    }

    console.log(`[api/artist] id=${id} ytStatus=${ytStatus} tracks=${tracks.length}`);

    return NextResponse.json({
      title: title || "Artist",
      thumbnail,
      heroImage,
      description,
      subscriberCount,
      monthlyAudience,
      tracks,
      albums,
      singles,
      featuredOn,
      playlistsBy,
      communityPlaylists,
      fansAlsoLike,
    });
  } catch (error) {
    console.error("[api/artist] error:", error);
    return NextResponse.json({ error: "Failed to load artist" }, { status: 500 });
  }
}
