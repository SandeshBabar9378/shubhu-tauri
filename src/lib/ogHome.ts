/**
 * Data helpers for the OG phone Home.
 *
 * Everything here uses the app's existing read-only endpoints (`/api/search`,
 * `/api/artist`) with small in-memory promise caches, so several OG shelves can
 * ask for the same artist or playlist query without firing duplicate requests.
 * Nothing is invented: when a request has no data the shelf simply renders
 * nothing (or falls back to the listener's own history / curated songs).
 */

import type { Track } from "@/lib/types";
import type { DataMode } from "@/lib/dataMode";
import { getDefaultArtworkFallbackUrl, normalizeArtworkUrl } from "@/lib/artwork";
import {
  DOWNLOAD_TEST_PLAYLIST_ID,
  isDownloadTestTrack,
} from "@/lib/testDownloadProvider";

export interface OgPlaylist {
  browseId: string;
  title: string;
  author: string;
  thumbnail: string;
  isCommunity?: boolean;
}

export interface OgAlbum {
  browseId: string;
  title: string;
  artist: string;
  year: string;
  thumbnail: string;
  kind: "album" | "single";
}

export interface OgArtistResult {
  name: string;
  browseId: string | null;
  thumbnail: string | null;
}

export interface OgArtistCatalog {
  browseId: string | null;
  albums: OgAlbum[];
  singles: OgAlbum[];
  all: OgAlbum[];
}

export interface OgMix {
  id: string;
  title: string;
  subtitle: string;
  tracks: Track[];
}

const promiseCache = new Map<string, Promise<unknown>>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const existing = promiseCache.get(key);
  if (existing) return existing as Promise<T>;
  const promise = load().catch((error) => {
    promiseCache.delete(key);
    throw error;
  });
  promiseCache.set(key, promise);
  return promise;
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

type RawArtist = { name?: string; browseId?: string; thumbnail?: string };
type RawPlaylist = {
  browseId?: string;
  title?: string;
  author?: string;
  thumbnail?: string;
  isCommunity?: boolean;
};
type RawRelease = { browseId?: string; title?: string; year?: string; thumbnail?: string };
type RawTrack = {
  videoId?: string;
  title?: string;
  artist?: string;
  album?: string;
  thumbnail?: string;
  duration?: number;
};

function searchKey(kind: string, mode: DataMode, query: string): string {
  return `og:${kind}:${mode}:${query.trim().toLowerCase()}`;
}

async function searchArtists(name: string, mode: DataMode): Promise<RawArtist[]> {
  const data = await cached(searchKey("artists", mode, name), () =>
    fetchJson<{ artists?: unknown }>(`/api/search?q=${encodeURIComponent(name)}&mode=${mode}`),
  );
  return Array.isArray(data?.artists) ? (data.artists as RawArtist[]) : [];
}

function pickArtist(matches: RawArtist[], name: string): RawArtist | null {
  if (matches.length === 0) return null;
  return (
    matches.find((artist) => artist.name?.trim().toLowerCase() === name.trim().toLowerCase()) ??
    matches[0]
  );
}

export function dedupeOgTracks(tracks: Track[]): Track[] {
  return Array.from(
    new Map(
      tracks
        .filter((track) => track?.id && !isDownloadTestTrack(track))
        .map((track) => [track.id, track]),
    ).values(),
  );
}

/** Playlists (official + community) for a free-text query. */
export async function fetchOgPlaylists(query: string, mode: DataMode): Promise<OgPlaylist[]> {
  const q = query.trim();
  if (!q) return [];
  const data = await cached(searchKey("playlists", mode, q), () =>
    fetchJson<{ playlists?: unknown }>(
      `/api/search?q=${encodeURIComponent(q)}&mode=${mode}`,
    ),
  ).catch(() => null);
  const raw = Array.isArray(data?.playlists) ? (data.playlists as RawPlaylist[]) : [];
  return raw
    .filter(
      (item): item is RawPlaylist & { browseId: string; title: string } =>
        Boolean(item?.browseId && item?.title) &&
        item.browseId !== DOWNLOAD_TEST_PLAYLIST_ID &&
        item.title !== "Download Test Playlist",
    )
    .map((item) => ({
      browseId: item.browseId,
      title: item.title,
      author: item.author || "YouTube Music",
      thumbnail: item.thumbnail || "",
      isCommunity: Boolean(item.isCommunity),
    }))
    .slice(0, 12);
}

/** Playlist cards for a shelf: community results first, then official ones. */
export async function fetchOgCommunityPlaylists(
  query: string,
  mode: DataMode,
): Promise<OgPlaylist[]> {
  const all = await fetchOgPlaylists(query, mode);
  const community = all.filter((item) => item.isCommunity);
  return (community.length >= 3 ? community : all).slice(0, 10);
}

/** Songs-only search (one cheap filtered request) mapped to real tracks. */
export async function fetchOgTracks(
  query: string,
  mode: DataMode,
  limit = 10,
): Promise<Track[]> {
  const q = query.trim();
  if (!q) return [];
  const data = await cached(searchKey(`tracks:${limit}`, mode, q), () =>
    fetchJson<{ tracks?: unknown }>(
      `/api/search?q=${encodeURIComponent(q)}&tracksOnly=1&limit=${limit}&mode=${mode}`,
    ),
  ).catch(() => null);
  const raw = Array.isArray(data?.tracks) ? (data.tracks as RawTrack[]) : [];
  return raw
    .filter((item) => Boolean(item?.videoId && item?.title))
    .slice(0, limit)
    .map((item) => ({
      id: item.videoId as string,
      title: item.title as string,
      artist: item.artist || "Unknown Artist",
      album: item.album || "",
      coverUrl: item.thumbnail ? normalizeArtworkUrl(item.thumbnail) : getDefaultArtworkFallbackUrl(),
      duration: item.duration || 180,
      youtubeId: item.videoId as string,
    }));
}

function normalizeRelease(
  item: RawRelease,
  artist: string,
  kind: "album" | "single",
): OgAlbum | null {
  if (!item?.browseId || !item?.title) return null;
  return {
    browseId: item.browseId,
    title: item.title,
    artist,
    year: typeof item.year === "string" && /^(19|20)\d{2}$/.test(item.year) ? item.year : "",
    thumbnail: item.thumbnail || "",
    kind,
  };
}

/** `/api/search` artist → `/api/artist` catalog (albums + singles), newest first. */
export async function fetchOgArtistCatalog(
  artistName: string,
  mode: DataMode,
): Promise<OgArtistCatalog> {
  const name = artistName.trim();
  if (!name) return { browseId: null, albums: [], singles: [], all: [] };
  const matches = await searchArtists(name, mode).catch(() => [] as RawArtist[]);
  const exact = pickArtist(matches, name);
  if (!exact?.browseId) return { browseId: null, albums: [], singles: [], all: [] };
  const browseId = exact.browseId;
  const data = await cached(`og:artist:${browseId}`, () =>
    fetchJson<{ albums?: RawRelease[]; singles?: RawRelease[] }>(
      `/api/artist?id=${encodeURIComponent(browseId)}`,
    ),
  ).catch(() => null);
  const albums = (data?.albums ?? [])
    .map((item) => normalizeRelease(item, name, "album"))
    .filter((item): item is OgAlbum => item !== null);
  const singles = (data?.singles ?? [])
    .map((item) => normalizeRelease(item, name, "single"))
    .filter((item): item is OgAlbum => item !== null);
  const byYear = (a: OgAlbum, b: OgAlbum) => b.year.localeCompare(a.year);
  const sortedAlbums = [...albums].sort(byYear);
  const sortedSingles = [...singles].sort(byYear);
  return {
    browseId,
    albums: sortedAlbums,
    singles: sortedSingles,
    all: [...sortedAlbums, ...sortedSingles].sort(byYear),
  };
}

/** Artist cards (browseId + photo) for the top-artists shelf. */
export async function fetchOgArtistCards(
  names: string[],
  mode: DataMode,
): Promise<OgArtistResult[]> {
  return Promise.all(
    names.map(async (name) => {
      const matches = await searchArtists(name, mode).catch(() => [] as RawArtist[]);
      const exact = pickArtist(matches, name);
      return {
        name,
        browseId: exact?.browseId || null,
        thumbnail: exact?.thumbnail || null,
      };
    }),
  );
}

/** Artist names ordered by how much they appear in the listening pool. */
export function ogTopArtists(pool: Track[], limit = 6): string[] {
  const scores = new Map<string, number>();
  pool.forEach((track, index) => {
    if (!track.artist) return;
    const weight = Math.max(1, pool.length - index);
    scores.set(track.artist, (scores.get(track.artist) ?? 0) + weight);
  });
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name]) => name);
}

const NOSTALGIA_RE =
  /(old|retro|classic|90s|'90s|00s|'00s|80s|throwback|nostalg|purana|purani|purane|yaad|evergreen|golden era|hits of the)/i;

/**
 * Search query for the "Being Nostalgic" shelf, shaped by the oldest songs in
 * the listener's own history (or a keyword match, if there is one).
 */
export function nostalgiaQuery(history: Track[], primaryArtist: string | null): string {
  const oldestFirst = [...history].reverse();
  const matched = oldestFirst.find((track) =>
    NOSTALGIA_RE.test(`${track.title} ${track.album} ${track.genre ?? ""}`),
  );
  const artist = matched?.artist || oldestFirst[0]?.artist || primaryArtist;
  return artist ? `${artist} old songs` : "old bollywood hits";
}

function topArtistsOfTracks(tracks: Track[], count = 3): string {
  const seen: string[] = [];
  for (const track of tracks) {
    if (!track.artist || seen.includes(track.artist)) continue;
    seen.push(track.artist);
    if (seen.length >= count) break;
  }
  return seen.join(", ");
}

/**
 * "Mixed for you": four personal mixes built from the listening pool.
 * Supermix is the overall pool; the three My Mix cards split the listener's
 * top artists and rotated discoveries so every mix has a different blend.
 */
export function buildOgMixes(pool: Track[]): OgMix[] {
  if (pool.length === 0) return [];
  const base = pool.slice(0, 48);
  const artistOrder = ogTopArtists(base, 4);
  const byArtist = (name: string | undefined) =>
    name ? base.filter((track) => track.artist === name) : [];
  const rotated = (offset: number, count: number) =>
    Array.from({ length: Math.min(count, base.length) }, (_, index) => base[(index + offset) % base.length]);

  const supermix = dedupeOgTracks(base).slice(0, 15);
  const mix1 = dedupeOgTracks([...byArtist(artistOrder[0]), ...rotated(2, 15)]).slice(0, 15);
  const mix2 = dedupeOgTracks([
    ...byArtist(artistOrder[1]),
    ...byArtist(artistOrder[2]),
    ...rotated(4, 15),
  ]).slice(0, 15);
  const mix3 = dedupeOgTracks(rotated(6, 24)).slice(0, 15);

  return [
    { id: "supermix", title: "My Supermix", tracks: supermix },
    { id: "mix-1", title: "My Mix 1", tracks: mix1 },
    { id: "mix-2", title: "My Mix 2", tracks: mix2 },
    { id: "mix-3", title: "My Mix 3", tracks: mix3 },
  ]
    .filter((mix) => mix.tracks.length > 0)
    .map((mix) => ({
      ...mix,
      subtitle: topArtistsOfTracks(mix.tracks, 3) || "Made for you",
    }));
}

/* ------------------------------------------------------------------ */
/* Listener language                                                   */
/* ------------------------------------------------------------------ */

export type OgLanguage =
  | "hindi"
  | "punjabi"
  | "english"
  | "marathi"
  | "tamil"
  | "telugu"
  | "bengali"
  | "kannada"
  | "malayalam"
  | "gujarati"
  | "bhojpuri";

const OG_LANGUAGE_TERM: Record<OgLanguage, string> = {
  hindi: "hindi",
  punjabi: "punjabi",
  english: "english",
  marathi: "marathi",
  tamil: "tamil",
  telugu: "telugu",
  bengali: "bengali",
  kannada: "kannada",
  malayalam: "malayalam",
  gujarati: "gujarati",
  bhojpuri: "bhojpuri",
};

/** Search keyword for a language ("hindi", "punjabi", ...). */
export function ogLanguageTerm(language: OgLanguage): string {
  return OG_LANGUAGE_TERM[language];
}

const OG_SCRIPT_LANGUAGES: { pattern: RegExp; language: OgLanguage }[] = [
  { pattern: /[\u0900-\u097F]/, language: "hindi" }, // Devanagari
  { pattern: /[\u0A00-\u0A7F]/, language: "punjabi" }, // Gurmukhi
  { pattern: /[\u0B80-\u0BFF]/, language: "tamil" },
  { pattern: /[\u0C00-\u0C7F]/, language: "telugu" },
  { pattern: /[\u0C80-\u0CFF]/, language: "kannada" },
  { pattern: /[\u0D00-\u0D7F]/, language: "malayalam" },
  { pattern: /[\u0980-\u09FF]/, language: "bengali" },
  { pattern: /[\u0A80-\u0AFF]/, language: "gujarati" },
];

// Romanised titles and artist names do not carry a script. These common
// names let the taste pool vote for its language without guesswork.
const OG_ARTIST_LANGUAGES: { keyword: string; language: OgLanguage }[] = [
  // Hindi / Bollywood
  ...["arijit singh", "shreya ghoshal", "pritam", "atif aslam", "jubin nautiyal", "sonu nigam", "neha kakkar", "armaan malik", "darshan raval", "tanishk bagchi", "vishal mishra", "himesh reshammiya", "udit narayan", "kumar sanu", "mohammed irfan", "palak muchhal", "shilpa rao", "mithoon", "amit trivedi", "shankar mahadevan", "sunidhi chauhan", "mohit chauhan", "rekha bhardwaj", "sachet", "parampara", "tochi raina", "badshah", "raftaar", "divine", "mc stan", "seedhe maut", "kr$na", "ikka", "dino james", "javed ali", "sonu kakkar", "sukhwinder", "kailash kher", "papon", "zubeen garg", "ankit tiwari", "payal dev", "tulsi kumar", "shashwat sachdev", "sachin-jigar", "amitabh bhattacharya", "irshad kamil", "madhurxo"].map(
    (keyword) => ({ keyword, language: "hindi" as const }),
  ),
  // Punjabi
  ...["diljit", "karan aujla", "ap dhillon", "shubh", "sidhu moose", "moosewala", "ammy virk", "b praak", "jaani", "guru randhawa", "hardeep gill", "jass manak", "navaan sandhu", "prem dhillon", "talwinder", "harnoor", "sharry maan", "babbu maan", "gurdas maan", "amrit maan", "jasmine sandlas", "ikky", "gurinder gill", "oye kunaal", "jatinder shah", "ranjit bawa", "nimrat khaira", "mankirt aulakh", "korala maan", "gurlez akhtar", "akanksha sharma", "bali aujla"].map(
    (keyword) => ({ keyword, language: "punjabi" as const }),
  ),
  // English
  ...["the weeknd", "drake", "taylor swift", "ed sheeran", "bruno mars", "lady gaga", "post malone", "kendrick", "daft punk", "coldplay", "billie eilish", "ariana grande", "justin bieber", "rihanna", "eminem", "kanye", "travis scott", "dua lipa", "harry styles", "selena gomez", "imagine dragons", "maroon 5", "one direction", "zayn", "sza", "doja cat", "olivia rodrigo", "sabrina carpenter", "charlie puth", "shawn mendes", "camila cabello", "katy perry", "swae lee", "tame impala", "don toliver", "playboi carti", "metro boomin", "lana del rey", "adele", "sam smith", "miley cyrus", "david guetta", "calvin harris", "marshmello", "alan walker", "avicii", "charlie xcx", "tyla", "future", "dababy", "lil"].map(
    (keyword) => ({ keyword, language: "english" as const }),
  ),
  // Other Indian languages
  ...["ajay-atul", "ajay atul", "vaishali samant", "amitraj", "swapnil bandodkar", "anandi joshi", "ketaki mategaonkar", "avadhoot gupte", "ajay gogavale", "vaishali made", "rohit raut"].map(
    (keyword) => ({ keyword, language: "marathi" as const }),
  ),
  ...["anirudh", "a.r. rahman", "a r rahman", "ar rahman", "sid sriram", "yuvan shankar", "harris jayaraj", "g v prakash", "santhosh narayanan", "vijay antony", "dhibu ninan", "pradeep kumar"].map(
    (keyword) => ({ keyword, language: "tamil" as const }),
  ),
  ...["devi sri prasad", "thaman", "hesham abdul wahab", "mithun"].map(
    (keyword) => ({ keyword, language: "telugu" as const }),
  ),
  ...["anupam roy", "jeet ganguli", "prithvijit"].map(
    (keyword) => ({ keyword, language: "bengali" as const }),
  ),
  ...["ravi basrur", "arjun janya", "ajaneesh loknath", "charan raj", "vasuki vaibhav"].map(
    (keyword) => ({ keyword, language: "kannada" as const }),
  ),
  ...["sushin shyam", "gopi sundar", "shaan rahman", "jakes bejoy", "dabzee"].map(
    (keyword) => ({ keyword, language: "malayalam" as const }),
  ),
  ...["jigardan gadhvi", "geeta rabari", "kinjal dave"].map(
    (keyword) => ({ keyword, language: "gujarati" as const }),
  ),
  ...["pawan singh", "khesari lal", "nirahua", "shilpi raj"].map(
    (keyword) => ({ keyword, language: "bhojpuri" as const }),
  ),
];

function normalizeOgLanguage(value: string | undefined): OgLanguage | null {
  const raw = (value ?? "").trim().toLowerCase();
  if (!raw) return null;
  if (raw === "bollywood" || raw === "hindi" || raw === "hindustani") return "hindi";
  return raw in OG_LANGUAGE_TERM ? (raw as OgLanguage) : null;
}

/** One track's language from its metadata, script or known artist names. */
export function ogTrackLanguage(track: Track): OgLanguage | null {
  const declared = normalizeOgLanguage(track.language);
  if (declared) return declared;
  const text = `${track.title ?? ""} ${track.artist ?? ""} ${track.album ?? ""}`;
  for (const { pattern, language } of OG_SCRIPT_LANGUAGES) {
    if (pattern.test(text)) return language;
  }
  const lower = text.toLowerCase();
  for (const { keyword, language } of OG_ARTIST_LANGUAGES) {
    if (lower.includes(keyword)) return language;
  }
  return null;
}

/**
 * The listener's main language, weighted by how early each track sits in the
 * listening pool (history and most-played first). New listeners with almost no
 * signals default to Hindi, the app's home audience.
 */
export function detectOgLanguage(tracks: Track[]): OgLanguage {
  const scores = new Map<OgLanguage, number>();
  tracks.forEach((track, index) => {
    const language = ogTrackLanguage(track);
    if (!language) return;
    const weight = Math.max(1, tracks.length - index);
    scores.set(language, (scores.get(language) ?? 0) + weight);
  });
  let best: OgLanguage | null = null;
  let bestScore = 0;
  for (const [language, score] of scores) {
    if (score > bestScore) {
      best = language;
      bestScore = score;
    }
  }
  return best ?? "hindi";
}

/* ------------------------------------------------------------------ */
/* Language-aware shelves                                             */
/* ------------------------------------------------------------------ */

const OG_ALL_LANGUAGES = Object.keys(OG_LANGUAGE_TERM) as OgLanguage[];

/**
 * "New releases": new songs searched in the listener's language (for example
 * "new hindi songs 2026"). Other-language tags in a title are dropped so a
 * Hindi shelf never shows a stray Telugu/Tamil result.
 */
export async function fetchOgNewReleaseSongs(
  language: OgLanguage,
  mode: DataMode,
  limit = 10,
): Promise<Track[]> {
  const year = new Date().getFullYear();
  const term = OG_LANGUAGE_TERM[language];
  const otherLanguages = OG_ALL_LANGUAGES.filter((item) => item !== language);
  const foreignTag = new RegExp(`\\((${otherLanguages.join("|")})\\)`, "i");
  const results = await fetchOgTracks(`new ${term} songs ${year}`, mode, limit + 4).catch(
    () => [] as Track[],
  );
  return results
    .filter((track) => {
      if (foreignTag.test(track.title)) return false;
      const detected = ogTrackLanguage(track);
      return detected === null || detected === language;
    })
    .slice(0, limit);
}

/**
 * "Music videos for you": one query per top artist plus a language query,
 * merged round-robin so every artist and the listener's language get screen
 * time. Duplicate videos are dropped.
 */
export async function fetchOgMusicVideos(
  queries: string[],
  mode: DataMode,
  limit = 10,
): Promise<Track[]> {
  const clean = [...new Set(queries.map((q) => q.trim()).filter(Boolean))].slice(0, 4);
  if (clean.length === 0) return [];
  const lists = await Promise.all(
    clean.map((q) => fetchOgTracks(q, mode, 8).catch(() => [] as Track[])),
  );
  const out: Track[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(0, ...lists.map((list) => list.length));
  for (let index = 0; index < maxLen && out.length < limit; index += 1) {
    for (const list of lists) {
      const track = list[index];
      if (!track || seen.has(track.id)) continue;
      seen.add(track.id);
      out.push(track);
      if (out.length >= limit) break;
    }
  }
  return out;
}
