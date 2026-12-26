/**
 * Shared vocabulary for the four owner-curated rows on a public artist page.
 *
 * The API writes these rows, the page renders them, and both read the same
 * limits and default titles from here. Nothing in this file touches the
 * library: an artist page shows only what its owner explicitly added.
 */

export type ArtistSectionKey = "picks" | "playlists" | "albums" | "artist";
export type ArtistItemType = "song" | "playlist" | "album" | "artist";

/** Default row order on the page. */
export const ARTIST_SECTION_KEYS: readonly ArtistSectionKey[] = [
  "picks",
  "playlists",
  "albums",
  "artist",
];

export const ARTIST_SECTION_ITEM_TYPE: Record<ArtistSectionKey, ArtistItemType> = {
  picks: "song",
  playlists: "playlist",
  albums: "album",
  artist: "artist",
};

/** Per-row caps. */
export const ARTIST_SECTION_LIMITS: Record<ArtistSectionKey, number> = {
  picks: 24,
  playlists: 12,
  albums: 12,
  artist: 5,
};

export const ARTIST_LIBRARY_LIMIT = 24;
export const ARTIST_PAGE_SEARCH_LIMIT = 12;
export const ARTIST_SEARCH_INLINE_LIMIT = 6;

export interface ArtistPageItem {
  id: string;
  type: ArtistItemType;
  itemId: string;
  title: string;
  subtitle: string | null;
  coverUrl: string | null;
  duration: number;
  youtubeId: string;
  browseId: string;
  trackCount: number;
}

export interface ArtistPageSection {
  key: ArtistSectionKey;
  title: string;
  items: ArtistPageItem[];
}

export function isArtistSectionKey(value: unknown): value is ArtistSectionKey {
  return typeof value === "string" && (ARTIST_SECTION_KEYS as readonly string[]).includes(value);
}

/** The exact row titles the owner asked for. */
export function defaultArtistSectionTitle(displayName: string, key: ArtistSectionKey): string {
  switch (key) {
    case "picks":
      return `${displayName}'s Favourite Picks`;
    case "playlists":
      return "Liked Playlists";
    case "albums":
      return "Loved Albums";
    case "artist":
      return "Top Artist Picks";
  }
}

export interface ArtistPageItemInput {
  itemId: string;
  title: string;
  subtitle: string | null;
  coverUrl: string | null;
  duration: number;
  youtubeId: string;
  browseId: string;
  trackCount: number;
}

export type ArtistPageItemResult =
  | { ok: true; value: ArtistPageItemInput }
  | { ok: false; error: string };

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function count(value: unknown, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(max, Math.round(parsed));
}

/**
 * Artist picks come from two places: the YouTube catalogue (a browseId like
 * `UC…` or `FEmusic…`) and another public artist page (a `/u/<slug>` with no
 * browseId). Only a catalogue id may link to `/artist/<id>`; a page slug has to
 * stay on `/u/<slug>` or the card lands on a dead artist route.
 */
export function catalogueArtistBrowseId(value: string): string {
  return /^(UC|FE)/.test(value) ? value : "";
}

/**
 * Accepts whatever a menu/card knows about the thing being added and returns
 * the snapshot the page stores. The section decides the item type, so a song
 * can never be filed as a playlist.
 */
export function parseArtistPageItem(section: ArtistSectionKey, raw: unknown): ArtistPageItemResult {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Missing item" };
  const body = raw as Record<string, unknown>;

  const title = text(body.title, 200);
  if (!title) return { ok: false, error: "This item has no title" };

  const youtubeId = text(body.youtubeId, 120);
  const browseId = text(body.browseId, 200);
  const itemId =
    text(body.id, 200) || text(body.itemId, 200) || youtubeId || browseId;
  if (!itemId) return { ok: false, error: "This item has no id" };

  // A cover is optional decoration: a relative or http URL is dropped rather
  // than failing the add, because the column only stores https.
  const rawCover = body.coverUrl;
  let coverUrl: string | null = null;
  if (typeof rawCover === "string") {
    const trimmed = rawCover.trim();
    if (trimmed.length > 0 && trimmed.length <= 1000 && /^https:\/\//i.test(trimmed)) {
      coverUrl = trimmed;
    }
  }

  const subtitle =
    text(body.artist, 200) || text(body.author, 200) || text(body.subtitle, 200) || null;

  return {
    ok: true,
    value: {
      itemId,
      title,
      subtitle,
      coverUrl,
      duration: section === "picks" ? count(body.duration, 86_400) : 0,
      youtubeId: section === "picks" ? youtubeId || itemId : "",
      browseId:
        section === "albums"
          ? browseId || itemId
          : section === "artist"
            ? catalogueArtistBrowseId(browseId || itemId)
            : "",
      trackCount: count(body.trackCount, 10_000),
    },
  };
}
