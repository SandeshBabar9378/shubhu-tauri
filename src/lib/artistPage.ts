/**
 * Shared rules for a user's public artist page.
 *
 * Pure helpers only: the API does the SQL, the page does the rendering, and
 * both agree on the same limits and validation. Slugs are frozen at creation so
 * renaming a profile can never break an already shared /u/<slug> link.
 */

import type { ArtistPageSection } from "@/lib/artistPageContent";

export const ARTIST_PAGE_BIO_MAX = 300;
export const ARTIST_PAGE_NAME_MIN = 2;
export const ARTIST_PAGE_NAME_MAX = 60;
export const ARTIST_PAGE_PLAYLIST_LIMIT = 12;
export const ARTIST_PAGE_FAVOURITE_LIMIT = 12;
export const ARTIST_PAGE_SLUG_MAX = 30;
export const ARTIST_PAGE_SLUG_RE = /^[a-z0-9][a-z0-9-]{2,29}$/;

export interface ArtistPage {
  id: string;
  slug: string;
  displayName: string;
  bio: string | null;
  coverUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ArtistPagePayload {
  page: ArtistPage;
  owner: { username: string; avatar: string };
  isOwner: boolean;
  /** First artwork on the page, used when the page has no cover of its own. */
  coverFallbackUrl: string | null;
  /** Only the rows the owner added, already in their saved order. */
  sections: ArtistPageSection[];
}

/** Username/display name → a stable, URL-safe base slug. */
export function slugifyArtistPage(value: string): string {
  const base = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, ARTIST_PAGE_SLUG_MAX);
  if (base.length >= 3) return base;
  const padded = `user-${base}`.slice(0, ARTIST_PAGE_SLUG_MAX);
  return padded.replace(/-+$/g, "") || "user";
}

/** `sandy`, `sandy-2`, `sandy-3` … for slug collisions. */
export function slugAttempt(base: string, attempt: number): string {
  if (attempt <= 1) return base.slice(0, ARTIST_PAGE_SLUG_MAX);
  const suffix = `-${attempt}`;
  const head = base.slice(0, ARTIST_PAGE_SLUG_MAX - suffix.length).replace(/-+$/g, "");
  return `${head || "user"}${suffix}`;
}

export type CoverUrlResult = { ok: true; url: string | null } | { ok: false; error: string };

/** Cover is a URL only for now, and only https (no javascript:, no data:). */
export function normalizeArtistCoverUrl(value: unknown): CoverUrlResult {
  if (value === undefined) return { ok: true, url: null };
  if (value === null) return { ok: true, url: null };
  if (typeof value !== "string") return { ok: false, error: "Cover must be a URL" };
  const trimmed = value.trim();
  if (trimmed.length === 0) return { ok: true, url: null };
  if (trimmed.length > 1000) return { ok: false, error: "Cover URL is too long" };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Cover must be a valid https URL" };
  }
  if (parsed.protocol !== "https:") return { ok: false, error: "Cover must use https://" };
  return { ok: true, url: trimmed };
}

export interface ArtistPageInput {
  displayName?: string;
  bio?: string | null;
  coverUrl?: string | null;
}

export type InputResult = { ok: true; value: ArtistPageInput } | { ok: false; error: string };

/**
 * Validates a create (`partial: false`, display name required) or an update
 * payload. Absent keys are left alone on update; explicit null/"" clears.
 */
export function parseArtistPageInput(
  body: Record<string, unknown>,
  { partial }: { partial: boolean },
): InputResult {
  const value: ArtistPageInput = {};

  if (body.displayName !== undefined || !partial) {
    if (typeof body.displayName !== "string") return { ok: false, error: "Display name is required" };
    const name = body.displayName.trim();
    if (name.length < ARTIST_PAGE_NAME_MIN) return { ok: false, error: "Display name is too short" };
    if (name.length > ARTIST_PAGE_NAME_MAX) return { ok: false, error: "Display name is too long" };
    value.displayName = name;
  }

  if (body.bio !== undefined) {
    if (body.bio === null) {
      value.bio = null;
    } else if (typeof body.bio !== "string") {
      return { ok: false, error: "Bio must be text" };
    } else {
      const bio = body.bio.trim();
      if (bio.length > ARTIST_PAGE_BIO_MAX) {
        return { ok: false, error: `Bio must be ${ARTIST_PAGE_BIO_MAX} characters or fewer` };
      }
      value.bio = bio.length > 0 ? bio : null;
    }
  }

  if (body.coverUrl !== undefined) {
    const cover = normalizeArtistCoverUrl(body.coverUrl);
    if (!cover.ok) return { ok: false, error: cover.error };
    value.coverUrl = cover.url;
  }

  return { ok: true, value };
}

/** "Sandy K" → "SK", "listener ktvu" → "LK". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean).slice(0, 2);
  if (words.length === 0) return "?";
  return words.map((word) => word[0]?.toUpperCase() ?? "").join("") || "?";
}
