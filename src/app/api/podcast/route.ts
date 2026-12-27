import { NextRequest, NextResponse } from "next/server";
import { getYouTubeThumbnailUrl } from "@/lib/artwork";
import {
  rankPodcastShows,
  orderPodcastShelves,
  buildMadeForYouShelf,
  isIndianPodcastShow,
  type PodcastRankSignals,
} from "@/lib/podcastRecommend";
import {
  episodeNumberFrom,
  getPodcastCategory,
  type PodcastEpisodeItem,
  type PodcasterSummary,
} from "@/lib/podcasts";

type JsonObject = Record<string, unknown>;

const BROWSE_URL = "https://music.youtube.com/youtubei/v1/browse";
const SEARCH_URL = "https://music.youtube.com/youtubei/v1/search";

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

// Metrolist SearchFilter params (innertube). Podcasts are browsable like
// albums/playlists on YouTube Music; episodes are regular videos.
const PODCAST_FILTER_PARAMS = "EgcKAQIIAw%3D%3D";

/** YouTube Music search can take ~7s to answer 403, so fail over quickly. */
const INNERTUBE_SEARCH_TIMEOUT_MS = 1800;
const INNERTUBE_BROWSE_TIMEOUT_MS = 3500;
const INNERTUBE_COOLDOWN_MS = 5 * 60_000;
let podcastSearchBlockedUntil = 0;
let podcastBrowseBlockedUntil = 0;

interface PodcastShow {
  browseId: string;
  title: string;
  author: string;
  thumbnail: string;
}

interface PodcastEpisode {
  videoId: string;
  title: string;
  show: string;
  thumbnail: string;
  duration: number;
  meta?: string;
  description?: string;
}

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null ? (value as JsonObject) : undefined;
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

function parseDuration(text: string): number {
  if (!text) return 0;
  const parts = text.split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

function isDurationText(text: string): boolean {
  return /^\d{1,2}(:\d{2}){1,2}$/.test(text);
}

function isMetadataSeparator(text: string): boolean {
  return /^[•&,;:|/]+$/.test(text);
}

function lastThumbnailUrl(value: unknown, videoId?: string): string {
  const renderer = asObject(value);
  const thumbnailRenderer = asObject(renderer?.musicThumbnailRenderer);
  const thumbnails = asArray(
    asObject(thumbnailRenderer?.thumbnail)?.thumbnails,
  ) as { url?: string }[];
  return getYouTubeThumbnailUrl(thumbnails, videoId);
}

/**
 * Podcast/show artwork mostly lives on yt3.googleusercontent.com (429-prone)
 * and i.ytimg.com/pl_c signed covers. The pl_c ones only load from
 * music.youtube.com itself — browsers hit CORS (ACAO is that origin only)
 * and bare server fetches 404 — so every show cover goes through the
 * same-origin /api/image proxy (which now sends the YouTube headers).
 * Episode videos keep their i.ytimg.com mqdefault cover instead.
 */
function podcastCoverUrl(rawUrl: string | undefined, size = 320): string {
  const value = (rawUrl || "").trim();
  if (!value) return "";
  if (value.includes("i.ytimg.com/vi/")) {
    return value.replace(/\/(maxres|sd|hq|default)\.jpg(?=[?#]|$)/, "/mqdefault.jpg");
  }
  if (/^https?:\/\//i.test(value)) {
    return `/api/image?url=${encodeURIComponent(value)}&size=${size}&q=80`;
  }
  return value;
}

/** Subtitle fields after dropping the "Podcast"/"Episode" type label. */
function subtitleFields(runs: unknown): string[] {
  const texts = asArray(asObject(runs)?.runs)
    .map((r) => asString(asObject(r)?.text))
    .join("")
    .split("•")
    .map((t) => t.trim())
    .filter(Boolean)
    .filter((t) => !isMetadataSeparator(t))
    .filter((t) => {
      const lower = t.toLowerCase();
      return lower !== "podcast" && lower !== "episode";
    });
  return texts;
}

const NON_PODCAST_TYPES = new Set([
  "song",
  "video",
  "single",
  "ep",
  "album",
  "playlist",
  "artist",
  "profile",
]);

function subtitleTypeOf(runs: unknown): string {
  const first = asArray(asObject(runs)?.runs)
    .map((r) => asString(asObject(r)?.text))
    .join("")
    .split("•")[0]
    ?.trim()
    .toLowerCase();
  return first || "";
}

/** Podcast shows are browse rows whose subtitle type is literally "Podcast".
 *  Anything else (song/artist/album/playlist browse, community playlist
 *  cards, radio stations) is rejected — that mix is what put Shreya Ghoshal
 *  (Artist) and MC Stan albums into the hub as fake "podcasts". */
function isPodcastShowRow(renderer: JsonObject): boolean {
  const flexColumns = asArray(renderer.flexColumns);
  const subtitleRuns = asObject(asObject(flexColumns[1])?.musicResponsiveListItemFlexColumnRenderer)?.text;
  const type = subtitleTypeOf({ runs: asArray(asObject(subtitleRuns)?.runs) });
  if (type === "podcast") return true;
  if (NON_PODCAST_TYPES.has(type)) return false;
  // Unlabelled rows: only accept a browse target (never a plain video row).
  const browseEndpoint = asObject(asObject(renderer.navigationEndpoint)?.browseEndpoint);
  return Boolean(asString(browseEndpoint?.browseId));
}

/** A single episode row from a podcast show browse response. */
function parseEpisodeItem(value: unknown, showTitle: string): PodcastEpisode | null {
  const renderer = asObject(asObject(value)?.musicResponsiveListItemRenderer);
  if (!renderer) return null;

  const flexColumns = asArray(renderer.flexColumns);
  const title = runsText(asObject(asObject(flexColumns[0])?.musicResponsiveListItemFlexColumnRenderer)?.text);
  if (!title) return null;

  const navEndpoint = asObject(renderer.navigationEndpoint);
  const watchEndpoint = asObject(navEndpoint?.watchEndpoint);
  const overlayContent = asObject(
    asObject(asObject(renderer.overlay)?.musicItemThumbnailOverlayRenderer)?.content,
  );
  const overlayPlayButton = asObject(
    asObject(overlayContent)?.musicPlayButtonRenderer,
  );
  const videoId =
    asString(watchEndpoint?.videoId) ||
    asString(asObject(asObject(overlayPlayButton?.playNavigationEndpoint)?.watchEndpoint)?.videoId) ||
    asString(asObject(renderer.playlistItemData)?.videoId);
  if (!videoId) return null;

  const subtitleRuns = asObject(asObject(flexColumns[1])?.musicResponsiveListItemFlexColumnRenderer)?.text;
  const fields = subtitleFields(subtitleRuns);
  const durationField = fields.find(isDurationText) || "";
  const metaFields = fields.filter((f) => !isDurationText(f));

  const fixedTexts = asArray(renderer.fixedColumns).map((col) =>
    runsText(asObject(asObject(col)?.musicResponsiveListItemFixedColumnRenderer)?.text),
  );
  const fixedDuration = fixedTexts.find(isDurationText) || "";

  return {
    videoId,
    title,
    show: metaFields[0] || showTitle,
    thumbnail: lastThumbnailUrl(renderer.thumbnail, videoId),
    duration: parseDuration(fixedDuration || durationField),
    meta: metaFields.slice(1).join(" • ") || undefined,
  };
}

function parseHumanDuration(text: string): number {
  const value = text.toLowerCase();
  const hours = /(\d[\d,]*)\s*(?:hr|h)\b/.exec(value)?.[1];
  const minutes = /(\d[\d,]*)\s*(?:min|m)\b/.exec(value)?.[1];
  const seconds = /(\d[\d,]*)\s*(?:sec|s)\b/.exec(value)?.[1];
  const total =
    (hours ? parseInt(hours.replace(/,/g, ""), 10) * 3600 : 0) +
    (minutes ? parseInt(minutes.replace(/,/g, ""), 10) * 60 : 0) +
    (seconds ? parseInt(seconds.replace(/,/g, ""), 10) : 0);
  return total > 0 ? total : 0;
}

/**
 * Real podcast episodes come back as musicMultiRowListItemRenderer (the
 * big episode cards). The old responsive-row parser matched nothing here,
 * which is why show pages opened with 0 episodes. Duration lives in
 * playbackProgress (" • 2 hr 19 min"), meta in subtitle ("176K views • 4h ago").
 */
function parseMultiRowEpisode(value: unknown, showTitle: string): PodcastEpisode | null {
  const renderer = asObject(asObject(value)?.musicMultiRowListItemRenderer);
  if (!renderer) return null;

  const title = runsText(renderer.title);
  const onTapWatch = asObject(asObject(renderer.onTap)?.watchEndpoint);
  const overlayPlay = asObject(
    asObject(
      asObject(asObject(renderer.overlay)?.musicItemThumbnailOverlayRenderer)?.content,
    )?.musicPlayButtonRenderer,
  );
  const overlayWatch = asObject(asObject(overlayPlay?.playNavigationEndpoint)?.watchEndpoint);
  const videoId = asString(onTapWatch?.videoId) || asString(overlayWatch?.videoId);
  if (!title || !videoId) return null;

  const subtitle = runsText(renderer.subtitle);
  const progressText = runsText(
    asObject(asObject(renderer.playbackProgress)?.musicPlaybackProgressRenderer)?.playbackProgressText,
  );
  const duration = parseHumanDuration(progressText) || parseDuration(progressText.replace(/^•\s*/, ""));
  const description = runsText(renderer.description) || undefined;

  return {
    videoId,
    title,
    show: showTitle,
    thumbnail: lastThumbnailUrl(renderer.thumbnail, videoId),
    duration,
    meta: subtitle || undefined,
    description: description?.slice(0, 600),
  };
}

/** A podcast show card from a search/browse shelf. */
function parseShowItem(value: unknown): PodcastShow | null {
  const renderer = asObject(asObject(value)?.musicResponsiveListItemRenderer);
  if (renderer) {
    if (!isPodcastShowRow(renderer)) return null;
    const flexColumns = asArray(renderer.flexColumns);
    const title = runsText(asObject(asObject(flexColumns[0])?.musicResponsiveListItemFlexColumnRenderer)?.text);
    const browseEndpoint = asObject(asObject(renderer.navigationEndpoint)?.browseEndpoint);
    const browseId = asString(browseEndpoint?.browseId);
    if (!browseId || !title) return null;
    const subtitle = runsText(asObject(asObject(flexColumns[1])?.musicResponsiveListItemFlexColumnRenderer)?.text);
    const author = subtitleFields({ runs: [{ text: subtitle }] })[0] || "";
    return {
      browseId,
      title,
      author: author || "Podcast",
      thumbnail: podcastCoverUrl(lastThumbnailUrl(renderer.thumbnail)),
    };
  }

  const card = asObject(asObject(value)?.musicCardShelfRenderer);
  if (card) {
    // Card shelves in podcast search are mostly Radio stations and mixes.
    // Only accept them when the subtitle actually says Podcast.
    const subtitleText = runsText(card.subtitle).toLowerCase();
    if (!subtitleText.includes("podcast")) return null;
    const title = runsText(card.title);
    const onTapBrowse = asObject(asObject(card.onTap)?.browseEndpoint);
    const navBrowse = asObject(asObject(card.navigationEndpoint)?.browseEndpoint);
    const browseId = asString(onTapBrowse?.browseId) || asString(navBrowse?.browseId);
    if (!browseId || !title) return null;
    const subtitle = runsText(card.subtitle);
    const author = subtitleFields({ runs: [{ text: subtitle }] })[0] || "";
    return {
      browseId,
      title,
      author: author || "Podcast",
      thumbnail: podcastCoverUrl(lastThumbnailUrl(card.thumbnail)),
    };
  }

  return null;
}

async function browseYT(payload: Record<string, unknown>): Promise<unknown> {
  if (Date.now() < podcastBrowseBlockedUntil) return null;
  try {
    const res = await fetch(BROWSE_URL, {
      method: "POST",
      headers: REQUEST_HEADERS,
      cache: "no-store",
      signal: AbortSignal.timeout(INNERTUBE_BROWSE_TIMEOUT_MS),
      body: JSON.stringify({ context: REQUEST_CONTEXT, ...payload }),
    });
    if (!res.ok) {
      if (res.status === 403 || res.status === 429) {
        podcastBrowseBlockedUntil = Date.now() + INNERTUBE_COOLDOWN_MS;
      }
      return null;
    }
    podcastBrowseBlockedUntil = 0;
    return await res.json();
  } catch {
    podcastBrowseBlockedUntil = Date.now() + INNERTUBE_COOLDOWN_MS;
    return null;
  }
}

async function searchYT(payload: Record<string, unknown>): Promise<unknown> {
  if (Date.now() < podcastSearchBlockedUntil) return null;
  try {
    const res = await fetch(SEARCH_URL, {
      method: "POST",
      headers: REQUEST_HEADERS,
      cache: "no-store",
      signal: AbortSignal.timeout(INNERTUBE_SEARCH_TIMEOUT_MS),
      body: JSON.stringify({ context: REQUEST_CONTEXT, ...payload }),
    });
    if (!res.ok) {
      if (res.status === 403 || res.status === 429) {
        podcastSearchBlockedUntil = Date.now() + INNERTUBE_COOLDOWN_MS;
      }
      return null;
    }
    podcastSearchBlockedUntil = 0;
    return await res.json();
  } catch {
    podcastSearchBlockedUntil = Date.now() + INNERTUBE_COOLDOWN_MS;
    return null;
  }
}

/* ─── YouTube HTML fallbacks ───────────────────────────────────────────────
 * When YouTube Music's InnerTube search is blocked, use normal YouTube search
 * and channel pages. Channel results become podcast shows; channel videos
 * become episodes. */

const YOUTUBE_HTML_HEADERS: Record<string, string> = {
  "User-Agent": REQUEST_HEADERS["User-Agent"],
  "Accept-Language": "en-US,en;q=0.9",
};
const HTML_CHANNEL_FILTER_SP = "EgIQAg==";

function htmlText(value: unknown): string {
  if (typeof value === "string") return value;
  const obj = asObject(value);
  if (!obj) return "";
  if (typeof obj.simpleText === "string") return obj.simpleText;
  if (obj.content !== undefined) return htmlText(obj.content);
  if (Array.isArray(obj.runs)) {
    return obj.runs.map((run) => asString(asObject(run)?.text)).join("");
  }
  return "";
}

function htmlCollect(node: unknown, key: string, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const item of node) htmlCollect(item, key, out);
    return out;
  }
  const obj = asObject(node);
  if (!obj) return out;
  if (obj[key] !== undefined) out.push(obj[key]);
  for (const value of Object.values(obj)) htmlCollect(value, key, out);
  return out;
}

async function fetchYoutubeHtml(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      headers: YOUTUBE_HTML_HEADERS,
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const match =
      html.match(/var ytInitialData = (\{[\s\S]*?\});/) ||
      html.match(/ytInitialData"?\s*[:=]\s*(\{[\s\S]*?\});\s*<\/script>/);
    if (!match) return null;
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

/** Plain YouTube channel search ignores podcast filters, so generic shelf
 *  queries are narrowed to Indian podcast channels. */
const HTML_PODCAST_QUERY_MAP: Record<string, string> = {
  "trending podcasts": "indian podcast 2026",
  "popular podcasts 2026": "indian hindi podcast",
  "top podcast shows": "best indian podcast",
  "best podcast shows": "indian podcast",
  "comedy podcast": "indian comedy podcast",
  "business motivation podcast": "indian business podcast",
  "true crime podcast": "indian true crime podcast",
};

async function loadHtmlPodcastShows(query: string): Promise<PodcastShow[]> {
  try {
    const searchQuery = HTML_PODCAST_QUERY_MAP[normName(query)] || query;
    const url = new URL("https://www.youtube.com/results");
    url.searchParams.set("search_query", searchQuery);
    url.searchParams.set("hl", "en");
    url.searchParams.set("gl", "US");
    url.searchParams.set("sp", HTML_CHANNEL_FILTER_SP);
    const data = await fetchYoutubeHtml(url.toString());
    if (!data) return [];

    const shows: PodcastShow[] = [];
    const seen = new Set<string>();
    for (const entry of htmlCollect(data, "channelRenderer")) {
      const renderer = asObject(entry);
      if (!renderer) continue;
      const browseId = asString(renderer.channelId);
      const title = htmlText(renderer.title).trim();
      if (!browseId || !title || seen.has(browseId)) continue;
      seen.add(browseId);
      const thumbs = asArray(asObject(renderer.thumbnail)?.thumbnails) as { url?: string }[];
      let thumb = asString(thumbs[thumbs.length - 1]?.url) || asString(thumbs[0]?.url);
      if (thumb.startsWith("//")) thumb = `https:${thumb}`;
      shows.push({
        browseId,
        title,
        author: title,
        thumbnail: podcastCoverUrl(thumb, 320),
      });
      if (shows.length >= 12) break;
    }
    return shows;
  } catch {
    return [];
  }
}

async function loadHtmlChannelEpisodes(id: string): Promise<{
  title: string;
  author: string;
  thumbnail: string;
  description?: string;
  episodes: PodcastEpisode[];
} | null> {
  try {
    const url = `https://www.youtube.com/channel/${encodeURIComponent(id)}/videos?hl=en&gl=US`;
    const data = await fetchYoutubeHtml(url);
    if (!data) return null;
    const root = asObject(data);
    const channelMeta = asObject(asObject(root?.metadata)?.channelMetadataRenderer);
    const title = asString(channelMeta?.title).trim();
    const episodes: PodcastEpisode[] = [];
    const seen = new Set<string>();

    for (const entry of htmlCollect(data, "lockupViewModel")) {
      const renderer = asObject(entry);
      if (!renderer) continue;
      if (asString(renderer.contentType) !== "LOCKUP_CONTENT_TYPE_VIDEO") continue;
      const videoId = asString(renderer.contentId);
      const meta = asObject(asObject(renderer.metadata)?.lockupMetadataViewModel);
      const episodeTitle = htmlText(meta?.title).trim();
      if (!videoId || !episodeTitle || seen.has(videoId)) continue;
      seen.add(videoId);
      episodes.push({
        videoId,
        title: episodeTitle,
        show: title || "Podcast",
        thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
        duration: 0,
      });
      if (episodes.length >= 30) break;
    }

    if (episodes.length === 0) return null;
    return { title: title || "Podcast", author: title || "Podcast", thumbnail: "", episodes };
  } catch {
    return null;
  }
}

function sectionContents(data: unknown): unknown[] {
  const root = asObject(data);
  const contents = asObject(root?.contents);
  const tabs = asArray(asObject(contents?.tabbedSearchResultsRenderer)?.tabs);
  const tabContent = asObject(asObject(asObject(tabs[0])?.tabRenderer)?.content);
  const sections = asArray(asObject(tabContent?.sectionListRenderer)?.contents);
  if (sections.length > 0) return sections;
  return asArray(asObject(contents?.sectionListRenderer)?.contents);
}

function shelfItems(sections: unknown[]): unknown[] {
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

/** Podcast shows matching a query (podcast filter, then unfiltered fallback). */
async function loadShows(q: string): Promise<PodcastShow[]> {
  const trimmed = q.trim();
  const seen = new Set<string>();
  const shows: PodcastShow[] = [];

  const addFrom = (data: unknown) => {
    for (const item of shelfItems(sectionContents(data))) {
      const show = parseShowItem(item);
      if (!show || seen.has(show.browseId)) continue;
      seen.add(show.browseId);
      shows.push(show);
      if (shows.length >= 30) break;
    }
  };

  addFrom(await searchYT({ query: trimmed, params: PODCAST_FILTER_PARAMS }));
  // No unfiltered fallback: it mixes songs/artists/albums into podcast shelves
  // (the Shreya Ghoshal/MC Stan bug). Empty is better than wrong-type.
  if (shows.length === 0) {
    for (const show of await loadHtmlPodcastShows(trimmed)) {
      if (seen.has(show.browseId)) continue;
      seen.add(show.browseId);
      shows.push(show);
      if (shows.length >= 30) break;
    }
  }
  return shows;
}

interface PodcastHubShelf {
  key: string;
  title: string;
  shows: PodcastShow[];
}

/** Curated shelves for the Podcasts hub page. Each shelf is one live search.
 *  Indian shelves come first — the audience is Indian, so Indian podcasters
 *  get promoted ahead of global ones by default. */
const HUB_QUERIES: { key: string; title: string; query: string }[] = [
  { key: "indian", title: "Indian podcasters", query: "indian podcasters hindi" },
  { key: "famous-india", title: "Famous in India", query: "best indian podcast shows" },
  { key: "hindi", title: "Hindi podcasts", query: "hindi podcast" },
  { key: "community", title: "Community podcast picks", query: "popular podcast episodes india" },
  { key: "famous", title: "Famous podcasts", query: "best podcast shows" },
  { key: "comedy", title: "Comedy podcasts", query: "comedy podcast" },
  { key: "business", title: "Business & motivation", query: "business motivation podcast" },
  { key: "truecrime", title: "True crime & stories", query: "true crime podcast" },
];

async function loadHubShelves(signals: PodcastRankSignals = {}): Promise<PodcastHubShelf[]> {
  const results = await Promise.all(
    HUB_QUERIES.map(async (shelf) => ({
      key: shelf.key,
      title: shelf.title,
      shows: await loadShows(shelf.query),
    })),
  );
  const filled = results.filter((shelf) => shelf.shows.length > 0);
  // Personalise: Indian shows first inside every shelf, shelves with more
  // Indian shows float up, and a "Made for you" shelf from device signals
  // leads the page. No signals = Indian-first defaults, still correct.
  const ordered = orderPodcastShelves(
    filled.map((shelf) => ({ ...shelf, shows: rankPodcastShows(shelf.shows, signals) })),
    signals,
  );
  const allShows = ordered.flatMap((shelf) => shelf.shows);
  const madeForYou = buildMadeForYouShelf(allShows, signals);
  const seen = new Set<string>();
  const dedupedMadeForYou = madeForYou.filter((show) => {
    if (seen.has(show.browseId)) return false;
    seen.add(show.browseId);
    return true;
  });
  if (dedupedMadeForYou.length > 0) {
    return [{ key: "made-for-you", title: "Made for you", shows: dedupedMadeForYou }, ...ordered];
  }
  return ordered;
}

function uniquePodcasters(shelves: PodcastHubShelf[]): PodcastShow[] {
  const seen = new Set<string>();
  const podcasters: PodcastShow[] = [];
  // Indian podcasters first, then everyone else in shelf order. This is
  // the "ek line mein podcaster" rail on the hub page.
  const pools = [
    shelves.flatMap((shelf) => shelf.shows.filter((show) => isIndianPodcastShow(show))),
    shelves.flatMap((shelf) => shelf.shows),
  ];
  for (const pool of pools) {
    for (const show of pool) {
      const key = show.author.toLowerCase().trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      podcasters.push(show);
      if (podcasters.length >= 16) return podcasters;
    }
  }
  return podcasters;
}

/** Full episode list for one podcast show. */
async function loadEpisodes(id: string): Promise<{
  title: string;
  author: string;
  thumbnail: string;
  description?: string;
  episodes: PodcastEpisode[];
} | null> {
  const data = await browseYT({ browseId: id });
  if (!data) return loadHtmlChannelEpisodes(id);

  const root = asObject(data);
  const contents = asObject(root?.contents);
  const twoCol = asObject(contents?.twoColumnBrowseResultsRenderer);
  const tabs = asArray(twoCol?.tabs);
  const tabContent = asObject(asObject(asObject(tabs[0])?.tabRenderer)?.content);
  const primarySections = asArray(asObject(tabContent?.sectionListRenderer)?.contents);
  const headerSection = asObject(primarySections[0]);
  const responsiveHeader = asObject(headerSection?.musicResponsiveHeaderRenderer);

  const title = runsText(responsiveHeader?.title) || "Podcast";
  const author = runsText(responsiveHeader?.straplineTextOne) || "Podcast";
  const thumbnail = podcastCoverUrl(lastThumbnailUrl(responsiveHeader?.thumbnail), 512) || "";
  const description = runsText(responsiveHeader?.description) || undefined;

  const secondary = asObject(twoCol?.secondaryContents);
  const secondarySections = asArray(asObject(secondary?.sectionListRenderer)?.contents);
  const episodes: PodcastEpisode[] = [];
  const seen = new Set<string>();

  for (const section of secondarySections) {
    const entry = asObject(section);
    const shelf = asObject(entry?.musicShelfRenderer);
    const items = shelf ? asArray(shelf.contents) : [];
    for (const item of items) {
      const ep = parseMultiRowEpisode(item, title) || parseEpisodeItem(item, title);
      if (ep && !seen.has(ep.videoId)) {
        seen.add(ep.videoId);
        episodes.push(ep);
      }
    }
  }

  if (episodes.length === 0) {
    const htmlEpisodes = await loadHtmlChannelEpisodes(id);
    if (htmlEpisodes) return htmlEpisodes;
  }

  return { title, author, thumbnail, description, episodes };
}

// ─── Podcast discovery, episode catalogue and creator/category helpers ───────

const DISCOVER_TRENDING_QUERIES = [
  "indian podcast 2026",
  "popular indian podcast shows",
  "best hindi podcast",
];

const DISCOVER_INDIA_QUERIES = [
  "popular indian podcasts",
  "hindi podcast",
  "indian news podcast",
  "indian business podcast",
  "hindi spiritual podcast",
];

const EPISODE_CATALOGUE_QUERIES = [
  "osho hindi podcast",
  "roz ki khabar podcast",
  "dinbhar podcast",
  "bhagavad gita hindi podcast",
  "kabir amritwani podcast",
  "global news podcast",
  "om mantra podcast",
  "sadhguru podcast",
  "hanuman chalisa podcast",
  "indian history podcast",
  "hindi kahani podcast",
];

const SHOW_CACHE_TTL_MS = 10 * 60_000;
const EPISODE_CACHE_TTL_MS = 10 * 60_000;
const showSearchCache = new Map<string, { expiresAt: number; shows: PodcastShow[] }>();
let episodeCatalogueCache: { expiresAt: number; items: PodcastEpisodeItem[] } | null = null;

function normName(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
}

async function loadShowsCached(query: string): Promise<PodcastShow[]> {
  const key = normName(query);
  const hit = showSearchCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.shows;
  const shows = await loadShows(query);
  if (shows.length > 0) {
    showSearchCache.set(key, { expiresAt: Date.now() + SHOW_CACHE_TTL_MS, shows });
  }
  return shows;
}

function uniqueShows(lists: PodcastShow[][]): PodcastShow[] {
  const seen = new Set<string>();
  const out: PodcastShow[] = [];
  for (const show of lists.flat()) {
    if (!show.browseId || seen.has(show.browseId)) continue;
    seen.add(show.browseId);
    out.push(show);
  }
  return out;
}

function parseSignalShows(value: string | null): { author: string; title: string; thumbnail?: string }[] {
  return (value || "")
    .split("|")
    .map((entry) => {
      const [author, title, thumbnail] = entry.split("::").map((part) => (part || "").trim());
      return { author: author || "", title: title || "", thumbnail: thumbnail || "" };
    })
    .filter((entry) => entry.author || entry.title)
    .slice(0, 10);
}

function buildPodcasters(
  pool: PodcastShow[],
  preferred: { author: string; title: string }[],
): PodcasterSummary[] {
  const byAuthor = new Map<string, PodcastShow[]>();
  for (const show of pool) {
    const key = normName(show.author);
    if (!key) continue;
    const list = byAuthor.get(key) ?? [];
    list.push(show);
    byAuthor.set(key, list);
  }
  const preferredKeys = preferred
    .map((entry) => normName(entry.author))
    .filter(Boolean)
    .reverse();

  const creators = [...byAuthor.entries()].map(([key, shows]) => {
    const first = shows[0];
    const priority = preferredKeys.includes(key) ? preferredKeys.length - preferredKeys.indexOf(key) : 0;
    return {
      key,
      priority,
      summary: {
        name: first.author || "Podcaster",
        thumbnail: first.thumbnail,
        note: shows.length > 1 ? `${shows.length} podcasts` : `Host of ${first.title}`,
        showTitle: first.title,
        showCount: shows.length,
        shows: shows.slice(0, 8),
      },
    };
  });
  creators.sort((a, b) => b.priority - a.priority);
  return creators.slice(0, 12).map((entry) => entry.summary);
}

async function loadDiscovery(signals: {
  savedShows: { author: string; title: string; thumbnail?: string }[];
  recentShows: { author: string; title: string; thumbnail?: string }[];
  queries: string[];
  language?: string;
  followedArtists: string[];
  tasteHints: string[];
}) {
  const [trendingGroups, indiaGroups] = await Promise.all([
    Promise.all(DISCOVER_TRENDING_QUERIES.map((query) => loadShowsCached(query))),
    Promise.all(DISCOVER_INDIA_QUERIES.map((query) => loadShowsCached(query))),
  ]);

  const trendingPool = uniqueShows(trendingGroups);
  const indiaPool = uniqueShows(indiaGroups);
  const pool = uniqueShows([...indiaGroups, ...trendingGroups]);
  // Language alone is only a light ranking hint; the "personal" label needs
  // real saved / listened / searched podcast signals.
  const hasPersonalSignals = Boolean(
    signals.savedShows.length > 0 ||
      signals.recentShows.length > 0 ||
      signals.queries.length > 0 ||
      signals.followedArtists.length > 0 ||
      signals.tasteHints.length > 0,
  );
  const rankSignals: PodcastRankSignals = {
    queries: signals.queries,
    savedShows: [...signals.savedShows, ...signals.recentShows],
    followedArtists: signals.followedArtists,
    tasteHints: signals.tasteHints,
    language: signals.language,
  };
  const recommended = hasPersonalSignals ? rankPodcastShows(pool, rankSignals) : pool;
  const preferred = [...signals.savedShows, ...signals.recentShows];
  const poolAuthors = new Set(pool.map((show) => normName(show.author)));
  const savedAsShows: PodcastShow[] = preferred
    .map((entry) => {
      const authorKey = normName(entry.author);
      const titleKey = normName(entry.title);
      const matched = pool.find(
        (show) =>
          (authorKey && normName(show.author) === authorKey) ||
          (titleKey && normName(show.title) === titleKey),
      );
      return {
        browseId: `saved:${normName(entry.title)}`,
        title: entry.title,
        author: entry.author,
        thumbnail: entry.thumbnail || matched?.thumbnail || "",
      };
    })
    .filter((show) => show.title && !poolAuthors.has(normName(show.author)));

  return {
    trending: trendingPool.slice(0, 12),
    popularIndia: indiaPool.slice(0, 12),
    recommended: recommended.slice(0, 12),
    recommendedBasis: hasPersonalSignals ? ("personal" as const) : ("popular" as const),
    podcasters: buildPodcasters(uniqueShows([pool, savedAsShows]), preferred),
    generatedAt: Date.now(),
  };
}

async function loadEpisodeCatalogue(): Promise<PodcastEpisodeItem[]> {
  if (episodeCatalogueCache && episodeCatalogueCache.expiresAt > Date.now()) {
    return episodeCatalogueCache.items;
  }
  const groups = await Promise.all(EPISODE_CATALOGUE_QUERIES.map((query) => loadShowsCached(query)));
  const shows = uniqueShows(groups).slice(0, 10);
  const loaded = await Promise.all(
    shows.map(async (show) => {
      const data = await loadEpisodes(show.browseId).catch(() => null);
      return { show, data };
    }),
  );

  const perShow = loaded.map(({ show, data }) => {
    if (!data || data.episodes.length === 0) return [] as PodcastEpisodeItem[];
    const showThumbnail = data.thumbnail || show.thumbnail;
    const showTitle = data.title || show.title;
    const author = data.author || show.author;
    return data.episodes.map<PodcastEpisodeItem>((episode) => ({
      videoId: episode.videoId,
      title: episode.title,
      show: showTitle,
      // Video thumbnails (i.ytimg.com/vi/...) are stable; signed show covers can expire.
      thumbnail: episode.thumbnail || showThumbnail,
      duration: episode.duration || 0,
      meta: episode.meta,
      description: episode.description,
      showId: show.browseId,
      showTitle,
      author,
      showThumbnail,
      episodeNumber: episodeNumberFrom(episode.title),
    }));
  });

  // Round-robin so the first catalogue pages mix several real shows.
  const seen = new Set<string>();
  const items: PodcastEpisodeItem[] = [];
  const maxLen = Math.max(0, ...perShow.map((list) => list.length));
  for (let index = 0; index < maxLen; index += 1) {
    for (const list of perShow) {
      const item = list[index];
      if (!item || seen.has(item.videoId)) continue;
      seen.add(item.videoId);
      items.push(item);
    }
  }
  episodeCatalogueCache = { expiresAt: Date.now() + EPISODE_CACHE_TTL_MS, items };
  return items;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id") || "";
  const q = searchParams.get("q") || "";
  const isHub = searchParams.get("hub") === "1";
  const isDiscover = searchParams.get("discover") === "1";
  const isEpisodes = searchParams.get("episodes") === "1";
  const podcasterName = (searchParams.get("podcaster") || "").trim();
  const categorySlug = (searchParams.get("category") || "").trim();

  try {
    if (isDiscover) {
      const data = await loadDiscovery({
        savedShows: parseSignalShows(searchParams.get("saved")),
        recentShows: parseSignalShows(searchParams.get("recent")),
        queries: (searchParams.get("queries") || searchParams.get("q") || "")
          .split("|")
          .map((value) => value.trim())
          .filter(Boolean)
          .slice(0, 6),
        language: searchParams.get("lang") || undefined,
        followedArtists: (searchParams.get("follow") || "").split("|").map((value) => value.trim()).filter(Boolean).slice(0, 8),
        tasteHints: (searchParams.get("hints") || "").split("|").map((value) => value.trim()).filter(Boolean).slice(0, 8),
      });
      return NextResponse.json(data);
    }

    if (isEpisodes) {
      const all = searchParams.get("all") === "1";
      const limitRaw = Number(searchParams.get("limit"));
      const limit = all
        ? Math.max(1, limitRaw || 24)
        : Number.isFinite(limitRaw)
          ? Math.min(24, Math.max(4, Math.round(limitRaw)))
          : 8;
      const requestedPage = Math.max(1, Math.round(Number(searchParams.get("page")) || 1));
      const catalogue = await loadEpisodeCatalogue();
      const total = catalogue.length;
      const totalPages = total > 0 ? Math.ceil(total / limit) : 0;
      const page = totalPages > 0 ? Math.min(requestedPage, totalPages) : 1;
      return NextResponse.json({
        items: all ? catalogue : catalogue.slice((page - 1) * limit, page * limit),
        page,
        limit,
        total,
        totalPages,
      });
    }

    if (podcasterName) {
      const queries = [...new Set([`${podcasterName} podcast`, podcasterName])];
      const results = await Promise.all(
        queries.map((query) => loadShowsCached(query).catch(() => [] as PodcastShow[])),
      );
      const all = uniqueShows(results);
      const nameKey = normName(podcasterName);
      const byAuthor = all.filter((show) => {
        const authorKey = normName(show.author);
        return Boolean(authorKey) && (authorKey.includes(nameKey) || nameKey.includes(authorKey));
      });
      const byTitle = all.filter((show) => normName(show.title).includes(nameKey));
      const matched = uniqueShows([byAuthor, byTitle]);
      const podcasts = matched.length > 0 ? matched : all.slice(0, 20);
      const matchedAuthor =
        podcasts
          .map((show) => show.author)
          .find((author) => {
            const key = normName(author);
            return Boolean(key) && (key.includes(nameKey) || nameKey.includes(key));
          }) || "";
      const loaded = await Promise.all(
        podcasts.slice(0, 4).map(async (show) => ({ show, data: await loadEpisodes(show.browseId).catch(() => null) })),
      );
      const episodes: PodcastEpisodeItem[] = [];
      const seen = new Set<string>();
      for (const { show, data } of loaded) {
        if (!data) continue;
        for (const episode of data.episodes.slice(0, 8)) {
          if (seen.has(episode.videoId)) continue;
          seen.add(episode.videoId);
          episodes.push({
            videoId: episode.videoId,
            title: episode.title,
            show: data.title || show.title,
            thumbnail: episode.thumbnail || data.thumbnail || show.thumbnail,
            duration: episode.duration || 0,
            meta: episode.meta,
            description: episode.description,
            showId: show.browseId,
            showTitle: data.title || show.title,
            author: data.author || show.author,
            showThumbnail: data.thumbnail || show.thumbnail,
            episodeNumber: episodeNumberFrom(episode.title),
          });
        }
      }
      return NextResponse.json({
        // Keep the clicked podcaster's own name at the top of their page.
        name: matchedAuthor || podcasterName || podcasts[0]?.author || "Podcaster",
        thumbnail: podcasts[0]?.thumbnail || "",
        description: loaded.find((entry) => entry.data?.description)?.data?.description,
        podcasts,
        episodes: episodes.slice(0, 36),
      });
    }

    if (categorySlug) {
      const category = getPodcastCategory(categorySlug);
      if (!category) return NextResponse.json({ error: "Unknown category" }, { status: 404 });
      const shows = await loadShowsCached(category.query);
      const ranked = rankPodcastShows(shows, {
        savedShows: parseSignalShows(searchParams.get("saved")),
        queries: [category.title, category.query],
        language: searchParams.get("lang") || undefined,
      });
      return NextResponse.json({ category, shows: ranked.slice(0, 24) });
    }

    if (id) {
      if (!/^[A-Za-z0-9_-]{10,120}$/.test(id)) {
        return NextResponse.json({ error: "Invalid podcast id" }, { status: 400 });
      }
      const show = await loadEpisodes(id);
      if (!show) {
        return NextResponse.json({ error: "Failed to fetch podcast" }, { status: 502 });
      }
      return NextResponse.json({
        id,
        title: show.title,
        author: show.author,
        thumbnail: show.thumbnail,
        description: show.description,
        episodeCount: show.episodes.length,
        episodes: show.episodes,
      });
    }

    if (isHub) {
        const signals: PodcastRankSignals = {
          queries: (searchParams.get("q") || "").split("|").map((v) => v.trim()).filter(Boolean).slice(0, 6),
          savedShows: (searchParams.get("saved") || "")
            .split("|")
            .map((entry) => {
              const [author, title] = entry.split("::").map((v) => (v || "").trim());
              return { author: author || "", title: title || "" };
            })
            .filter((entry) => entry.author || entry.title)
            .slice(0, 8),
          followedArtists: (searchParams.get("follow") || "").split("|").map((v) => v.trim()).filter(Boolean).slice(0, 8),
          tasteHints: (searchParams.get("hints") || "").split("|").map((v) => v.trim()).filter(Boolean).slice(0, 6),
          language: searchParams.get("lang") || undefined,
        };
        const shelves = await loadHubShelves(signals);
        return NextResponse.json({ podcasters: uniquePodcasters(shelves), shelves });
      }
    if (!q.trim()) {
      return NextResponse.json({ shows: [] });
    }
    const shows = await loadShows(q);
    return NextResponse.json({ shows });
  } catch (error) {
    console.error("[api/podcast] error:", error);
    return NextResponse.json({ error: "Failed to load podcasts" }, { status: 500 });
  }
}
