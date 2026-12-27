import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { getSessionUserId } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";
import {
  ARTIST_PAGE_SLUG_RE,
  parseArtistPageInput,
  slugAttempt,
  slugifyArtistPage,
} from "@/lib/artistPage";
import {
  ARTIST_SECTION_KEYS,
  ARTIST_SECTION_ITEM_TYPE,
  catalogueArtistBrowseId,
  defaultArtistSectionTitle,
  isArtistSectionKey,
  type ArtistItemType,
  type ArtistPageItem,
  type ArtistPageSection,
  type ArtistSectionKey,
} from "@/lib/artistPageContent";

/**
 * One public artist page per account.
 *
 * GET is public (a /u/<slug> link is readable by anyone, signed in or not) and
 * returns only what the owner deliberately added. There is no auto-fill from
 * followed artists or liked songs.
 *
 * POST/PATCH/DELETE always resolve the owner from the session cookie — the body
 * never names a user — so a guest cannot create/edit and nobody can touch
 * another account's page. Display name lives in `user_artist_pages` only; the
 * shared `users` table is never written here.
 */

interface PageRow {
  id: string;
  user_id: string;
  slug: string;
  display_name: string;
  bio: string | null;
  cover_url: string | null;
  created_at: string;
  updated_at: string;
}

interface ItemRow {
  id: string;
  section: string;
  item_type: string;
  item_id: string;
  title: string;
  subtitle: string | null;
  cover_url: string | null;
  duration: number;
  meta: string | null;
  created_at: string;
}

const PAGE_COLUMNS =
  "id, user_id, slug, display_name, bio, cover_url, created_at, updated_at";

function mapPage(row: PageRow) {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    bio: row.bio,
    coverUrl: row.cover_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Row → client item; meta is a small JSON text column, so it never fails hard. */
function mapItem(row: ItemRow): ArtistPageItem {
  let meta: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.meta ?? "{}") as unknown;
    if (parsed && typeof parsed === "object") meta = parsed as Record<string, unknown>;
  } catch {
    meta = {};
  }
  const storedBrowseId = typeof meta.browseId === "string" ? meta.browseId : "";
  return {
    id: row.id,
    type: row.item_type as ArtistItemType,
    itemId: row.item_id,
    title: row.title,
    subtitle: row.subtitle,
    coverUrl: row.cover_url,
    duration: row.duration,
    youtubeId: typeof meta.youtubeId === "string" ? meta.youtubeId : "",
    // Older artist picks stored the page slug in browseId, which would send the
    // card to /artist/<slug>. Keep only real catalogue channel ids.
    browseId:
      row.item_type === "artist" ? catalogueArtistBrowseId(storedBrowseId) : storedBrowseId,
    trackCount: Number(meta.trackCount) || 0,
  };
}

function fail(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

async function loadPageByUser(userId: string) {
  return queryOne<PageRow>(`SELECT ${PAGE_COLUMNS} FROM user_artist_pages WHERE user_id = $1`, [userId]);
}

async function loadPageBySlug(slug: string) {
  return queryOne<PageRow>(`SELECT ${PAGE_COLUMNS} FROM user_artist_pages WHERE slug = $1`, [slug]);
}

export async function GET(req: NextRequest) {
  let slug = "";
  try {
    slug = new URL(req.url).searchParams.get("slug") ?? "";
  } catch {
    slug = "";
  }
  const sessionUser = await getSessionUserId(req);

  // No slug: the editor's prefill / the add flow's "do I have a page?" check.
  if (!slug) {
    if (!sessionUser) return fail("Sign in required", 403);
    const page = await loadPageByUser(sessionUser);
    return NextResponse.json({ page: page ? mapPage(page) : null });
  }

  let pageRow: PageRow | null = null;
  if (slug === "me") {
    if (!sessionUser) return fail("Sign in required", 403);
    pageRow = (await loadPageByUser(sessionUser)) ?? null;
  } else if (ARTIST_PAGE_SLUG_RE.test(slug)) {
    pageRow = (await loadPageBySlug(slug)) ?? null;
  }
  if (!pageRow) return fail("Artist page not found", 404);

  const [owner, itemRows, orderRows] = await Promise.all([
    queryOne<{ username: string; avatar: string }>("SELECT username, avatar FROM users WHERE id = $1", [pageRow.user_id]),
    query<ItemRow>(
      `SELECT id, section, item_type, item_id, title, subtitle, cover_url, duration, meta, created_at
         FROM user_artist_page_items
        WHERE page_id = $1
        ORDER BY position ASC, created_at DESC, id`,
      [pageRow.id],
    ),
    query<{ section: string; position: number; title: string | null }>(
      "SELECT section, position, title FROM user_artist_page_sections WHERE page_id = $1 ORDER BY position",
      [pageRow.id],
    ),
  ]);

  // Saved order wins; any section without a row falls back to the default spot.
  const order: ArtistSectionKey[] = [];
  for (const row of orderRows) {
    if (isArtistSectionKey(row.section) && !order.includes(row.section)) order.push(row.section);
  }
  for (const key of ARTIST_SECTION_KEYS) {
    if (!order.includes(key)) order.push(key);
  }
  const customTitles = new Map<string, string>();
  for (const row of orderRows) {
    if (isArtistSectionKey(row.section) && row.title) customTitles.set(row.section, row.title);
  }

  const items = itemRows.map(mapItem);

  // Older playlist snapshots never stored a track count, so the card read
  // "0 songs". Fill what the local library already knows; the client asks the
  // counts route for anything still missing (YouTube header lookup).
  const missingCounts = items
    .filter((item) => item.type === "playlist" && item.trackCount === 0)
    .map((item) => item.itemId);
  if (missingCounts.length > 0) {
    try {
      const [saved, localPlaylists] = await Promise.all([
        query<{ playlist_id: string; track_count: number }>(
          `SELECT playlist_id, track_count FROM saved_playlists
            WHERE playlist_id = ANY($1::text[])`,
          [missingCounts],
        ),
        query<{ id: string; count: number }>(
          `SELECT p.id, COUNT(ps.id)::int AS count
             FROM playlists p
             LEFT JOIN playlist_songs ps ON ps.playlist_id = p.id
            WHERE p.id = ANY($1::text[])
            GROUP BY p.id`,
          [missingCounts],
        ),
      ]);
      const known = new Map<string, number>();
      for (const row of localPlaylists) if (row.count > 0) known.set(row.id, row.count);
      for (const row of saved) {
        if (!known.has(row.playlist_id) && row.track_count > 0) {
          known.set(row.playlist_id, row.track_count);
        }
      }
      for (const item of items) {
        const count = known.get(item.itemId);
        if (item.type === "playlist" && item.trackCount === 0 && count) {
          item.trackCount = count;
        }
      }
    } catch {
      // Optional enrichment only — never fail the page for it.
    }
  }

  const sections: ArtistPageSection[] = order
    .map((key) => ({
      key,
      title: customTitles.get(key) ?? defaultArtistSectionTitle(pageRow.display_name, key),
      items: items.filter((item) => item.type === ARTIST_SECTION_ITEM_TYPE[key]),
    }))
    .filter((section) => section.items.length > 0);

  const coverItem = sections
    .flatMap((section) => section.items)
    .find((item) => Boolean(item.coverUrl));

  return NextResponse.json({
    page: mapPage(pageRow),
    owner: { username: owner?.username ?? "", avatar: owner?.avatar ?? "" },
    isOwner: sessionUser === pageRow.user_id,
    coverFallbackUrl: coverItem?.coverUrl ?? null,
    sections,
  });
}

export async function POST(req: NextRequest) {
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser) return fail("Sign in to create an artist page", 403);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail("Invalid request", 400);
  }

  const parsed = parseArtistPageInput(body, { partial: false });
  if (!parsed.ok) return fail(parsed.error, 400);
  const input = parsed.value;

  if (await loadPageByUser(sessionUser)) return fail("You already have an artist page", 409);

  const profile = await queryOne<{ username: string }>("SELECT username FROM users WHERE id = $1", [sessionUser]);
  const requested = typeof body.slug === "string" ? body.slug.trim().toLowerCase() : "";
  const base =
    requested && ARTIST_PAGE_SLUG_RE.test(requested)
      ? requested
      : slugifyArtistPage(input.displayName || profile?.username || "user");

  const id = `uap_${crypto.randomBytes(8).toString("hex")}`;
  for (let attempt = 1; attempt <= 25; attempt += 1) {
    const slug = slugAttempt(base, attempt);
    if (!ARTIST_PAGE_SLUG_RE.test(slug)) continue;
    const inserted = await queryOne<PageRow>(
      `INSERT INTO user_artist_pages (id, user_id, slug, display_name, bio, cover_url)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING
       RETURNING ${PAGE_COLUMNS}`,
      [id, sessionUser, slug, input.displayName, input.bio ?? null, input.coverUrl ?? null],
    );
    if (inserted) {
      return NextResponse.json({ page: mapPage(inserted) }, { status: 201 });
    }
  }

  return fail("Could not pick a free artist page URL. Try a different name.", 409);
}

export async function PATCH(req: NextRequest) {
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser) return fail("Sign in to edit your artist page", 403);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail("Invalid request", 400);
  }

  const parsed = parseArtistPageInput(body, { partial: true });
  if (!parsed.ok) return fail(parsed.error, 400);
  const input = parsed.value;

  const updates: string[] = [];
  const values: unknown[] = [];
  if (input.displayName !== undefined) {
    values.push(input.displayName);
    updates.push(`display_name = $${values.length}`);
  }
  if (input.bio !== undefined) {
    values.push(input.bio);
    updates.push(`bio = $${values.length}`);
  }
  if (input.coverUrl !== undefined) {
    values.push(input.coverUrl);
    updates.push(`cover_url = $${values.length}`);
  }
  if (updates.length === 0) return fail("Nothing to update", 400);

  updates.push("updated_at = now()");
  values.push(sessionUser);
  const row = await queryOne<PageRow>(
    `UPDATE user_artist_pages SET ${updates.join(", ")}
      WHERE user_id = $${values.length}
      RETURNING ${PAGE_COLUMNS}`,
    values,
  );
  if (!row) return fail("Artist page not found", 404);
  return NextResponse.json({ page: mapPage(row) });
}

export async function DELETE(req: NextRequest) {
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser) return fail("Sign in to delete your artist page", 403);
  const row = await queryOne<{ id: string }>(
    "DELETE FROM user_artist_pages WHERE user_id = $1 RETURNING id",
    [sessionUser],
  );
  if (!row) return fail("Artist page not found", 404);
  return NextResponse.json({ success: true });
}
