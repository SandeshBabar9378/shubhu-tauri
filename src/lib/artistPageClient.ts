/**
 * Client side of "Add to artist page".
 *
 * Every surface (song row, playlist header, album header) only broadcasts an
 * event; one mounted <ArtistPageQuickAdd /> owns sign-in, page creation and the
 * actual POST. That keeps the menus tiny and the owner check on the server.
 */

import type { ArtistSectionKey } from "@/lib/artistPageContent";

export const ARTIST_PAGE_ADD_EVENT = "shubhu:artist-page-add";
export const ARTIST_PAGE_CHANGED_EVENT = "shubhu:artist-page-changed";

export interface ArtistPageAddItem {
  id: string;
  title: string;
  youtubeId?: string;
  browseId?: string;
  artist?: string;
  author?: string;
  coverUrl?: string;
  duration?: number;
  trackCount?: number;
}

export interface ArtistPageAddRequest {
  section: ArtistSectionKey;
  item: ArtistPageAddItem;
}

export interface ArtistPageAddResult {
  ok: boolean;
  status: number;
  error?: string;
  duplicate?: boolean;
}

/** Fire-and-forget: the global handler decides what to do next. */
export function requestArtistPageAdd(request: ArtistPageAddRequest): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ArtistPageAddRequest>(ARTIST_PAGE_ADD_EVENT, { detail: request }));
}

export function notifyArtistPageChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(ARTIST_PAGE_CHANGED_EVENT));
}

/** Sends the raw card data; the server does the validation and ownership. */
export async function postArtistPageItem(request: ArtistPageAddRequest): Promise<ArtistPageAddResult> {
  try {
    const res = await fetch("/api/artist-page/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    const body: { error?: string; duplicate?: boolean } = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true, status: res.status };
    return {
      ok: false,
      status: res.status,
      error: body.error || "Couldn't add that to your artist page",
      duplicate: body.duplicate === true,
    };
  } catch {
    return { ok: false, status: 0, error: "Network error — try again" };
  }
}

/**
 * Cleanup for a source that disappeared from the Library. Best effort: a guest
 * (or a stale page) is allowed to fail silently; no UI depends on the answer.
 */
export async function removeArtistPageItem(section: ArtistSectionKey, itemId: string): Promise<void> {
  try {
    await fetch("/api/artist-page/items", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ section, itemId }),
    });
    notifyArtistPageChanged();
  } catch {
    // The next successful request cleans it up; the page itself never breaks.
  }
}
