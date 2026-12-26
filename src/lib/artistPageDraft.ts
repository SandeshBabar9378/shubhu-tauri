/**
 * Rules for the four "add" blocks inside the artist page editor.
 *
 * A draft holds only what the owner picked in this form and has not saved yet.
 * Items already on the page are never loaded into it: one save only adds the
 * new picks, and removing a chip drops it from the draft, not from the page.
 *
 * The per-save limits below are smaller than the page's own row caps; they keep
 * one form from getting huge. The server still enforces the row caps.
 */

import type { ArtistSectionKey } from "@/lib/artistPageContent";
import type { ArtistPageAddItem } from "@/lib/artistPageClient";

/** Most items one form save can add per block. */
export const ARTIST_EDITOR_LIMITS: Record<ArtistSectionKey, number> = {
  picks: 10,
  playlists: 5,
  albums: 5,
  artist: 5,
};

export interface ArtistEditorBlock {
  section: ArtistSectionKey;
  /** Plural noun shown next to the count ("Songs 3/10"). */
  label: string;
  title: string;
  placeholder: string;
}

export const ARTIST_EDITOR_BLOCKS: readonly ArtistEditorBlock[] = [
  { section: "picks", label: "Songs", title: "Add song", placeholder: "Search songs" },
  { section: "playlists", label: "Playlists", title: "Add playlist", placeholder: "Search playlists" },
  { section: "albums", label: "Albums", title: "Add album", placeholder: "Search albums" },
  { section: "artist", label: "Artists", title: "Add artist", placeholder: "Search artists" },
];

/** One item as the form knows it; `id` is the stable key inside a block. */
export interface ArtistDraftItem {
  itemId: string;
  title: string;
  subtitle: string | null;
  coverUrl: string | null;
  duration: number;
  youtubeId: string;
  browseId: string;
  trackCount: number;
}

export type ArtistDraft = Record<ArtistSectionKey, ArtistDraftItem[]>;

export function emptyArtistDraft(): ArtistDraft {
  return { picks: [], playlists: [], albums: [], artist: [] };
}

export function draftCount(draft: ArtistDraft, section: ArtistSectionKey): number {
  return draft[section].length;
}

export function isDraftFull(draft: ArtistDraft, section: ArtistSectionKey): boolean {
  return draft[section].length >= ARTIST_EDITOR_LIMITS[section];
}

export function hasDraftItem(
  draft: ArtistDraft,
  section: ArtistSectionKey,
  itemId: string,
): boolean {
  return draft[section].some((item) => item.itemId === itemId);
}

/** Adds once: a second pick of the same item is ignored, as is a full block. */
export function addDraftItem(
  draft: ArtistDraft,
  section: ArtistSectionKey,
  item: ArtistDraftItem,
): ArtistDraft {
  if (!item.itemId) return draft;
  if (isDraftFull(draft, section)) return draft;
  if (hasDraftItem(draft, section, item.itemId)) return draft;
  return { ...draft, [section]: [...draft[section], item] };
}

export function removeDraftItem(
  draft: ArtistDraft,
  section: ArtistSectionKey,
  itemId: string,
): ArtistDraft {
  return { ...draft, [section]: draft[section].filter((item) => item.itemId !== itemId) };
}

/** Body for POST /api/artist-page/items — same shape the menus send. */
export function draftItemPayload(item: ArtistDraftItem): ArtistPageAddItem {
  return {
    id: item.itemId,
    title: item.title,
    artist: item.subtitle ?? undefined,
    coverUrl: item.coverUrl ?? undefined,
    duration: item.duration,
    youtubeId: item.youtubeId,
    browseId: item.browseId,
    trackCount: item.trackCount,
  };
}

export interface DraftAddition {
  section: ArtistSectionKey;
  item: ArtistDraftItem;
}

/** Every chip in the form: one save posts exactly these, and nothing else. */
export function draftAdditions(draft: ArtistDraft): DraftAddition[] {
  const additions: DraftAddition[] = [];
  for (const section of Object.keys(draft) as ArtistSectionKey[]) {
    for (const item of draft[section]) additions.push({ section, item });
  }
  return additions;
}

/* ── Search result mapping ──────────────────────────────────────────────── */

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function httpsOrNull(value: unknown): string | null {
  const url = str(value).trim();
  return /^https:\/\//i.test(url) ? url : null;
}

function songResult(value: unknown): ArtistDraftItem | null {
  const row = asRecord(value);
  if (!row) return null;
  const videoId = str(row.videoId);
  const title = str(row.title);
  if (!videoId || !title) return null;
  return {
    itemId: videoId,
    title,
    subtitle: str(row.artist) || null,
    coverUrl: httpsOrNull(row.thumbnail),
    duration: num(row.duration),
    youtubeId: videoId,
    browseId: "",
    trackCount: 0,
  };
}

function playlistResult(value: unknown): ArtistDraftItem | null {
  const row = asRecord(value);
  if (!row) return null;
  const browseId = str(row.browseId);
  const title = str(row.title);
  if (!browseId || !title) return null;
  return {
    itemId: browseId,
    title,
    subtitle: str(row.author) || null,
    coverUrl: httpsOrNull(row.thumbnail),
    duration: 0,
    youtubeId: "",
    browseId,
    trackCount: num(row.trackCount) || num(row.songCount) || num(row.track_count),
  };
}

function albumResult(value: unknown): ArtistDraftItem | null {
  const row = asRecord(value);
  if (!row) return null;
  const browseId = str(row.browseId);
  const title = str(row.title);
  if (!browseId || !title) return null;
  return {
    itemId: browseId,
    title,
    subtitle: str(row.artist) || null,
    coverUrl: httpsOrNull(row.thumbnail),
    duration: 0,
    youtubeId: "",
    browseId,
    trackCount: 0,
  };
}

function artistPageResult(value: unknown): ArtistDraftItem | null {
  const row = asRecord(value);
  if (!row) return null;
  const slug = str(row.slug);
  const displayName = str(row.displayName);
  if (!slug || !displayName) return null;
  return {
    itemId: slug,
    title: displayName,
    subtitle: "Artist page",
    coverUrl: httpsOrNull(row.coverUrl),
    duration: 0,
    youtubeId: "",
    // No catalogue id: the card links to /u/<slug> instead of /artist/<id>.
    browseId: "",
    trackCount: 0,
  };
}

function catalogueArtistResult(value: unknown): ArtistDraftItem | null {
  const row = asRecord(value);
  if (!row) return null;
  const browseId = str(row.browseId);
  const name = str(row.name);
  if (!browseId || !name) return null;
  return {
    itemId: browseId,
    title: name,
    subtitle: "Artist",
    coverUrl: httpsOrNull(row.thumbnail),
    duration: 0,
    youtubeId: "",
    browseId,
    trackCount: 0,
  };
}

/**
 * Turns one search response into this block's items. Each block reads only its
 * own key, so a song block can never show a playlist by mistake.
 */
export function draftItemsFromSearch(
  section: ArtistSectionKey,
  payload: unknown,
): ArtistDraftItem[] {
  const body = asRecord(payload);
  if (!body) return [];

  let rows: unknown[] = [];
  let parse: (value: unknown) => ArtistDraftItem | null = songResult;

  if (section === "picks") {
    rows = Array.isArray(body.tracks) ? body.tracks : [];
    parse = songResult;
  } else if (section === "playlists") {
    rows = Array.isArray(body.playlists) ? body.playlists : [];
    parse = playlistResult;
  } else if (section === "albums") {
    rows = Array.isArray(body.albums) ? body.albums : [];
    parse = albumResult;
  } else {
    // The artist block searches the catalogue and our own public pages, so an
    // artist can always be found even when no one has made a page for them.
    const rows = [
      ...(Array.isArray(body.artists) ? body.artists : []),
      ...(Array.isArray(body.artistPages) ? body.artistPages : []),
    ];
    const seenArtists = new Set<string>();
    const items: ArtistDraftItem[] = [];
    for (const row of rows) {
      const item = catalogueArtistResult(row) ?? artistPageResult(row);
      if (!item || seenArtists.has(item.itemId)) continue;
      seenArtists.add(item.itemId);
      items.push(item);
    }
    return items;
  }

  const seen = new Set<string>();
  const items: ArtistDraftItem[] = [];
  for (const row of rows) {
    const item = parse(row);
    if (!item || seen.has(item.itemId)) continue;
    seen.add(item.itemId);
    items.push(item);
  }
  return items;
}
