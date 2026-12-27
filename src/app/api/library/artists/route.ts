import { NextRequest, NextResponse } from "next/server";
import { getSessionUserId } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";
import { ARTIST_LIBRARY_LIMIT } from "@/lib/artistPageContent";
import { ARTIST_PAGE_SLUG_RE } from "@/lib/artistPage";

/**
 * The Library "Artists" row: public artist pages this listener added.
 *
 * Signed-in only (guests get the sign-in CTA instead), and always scoped to the
 * session account. The account's own artist page comes first (isOwner: true) so
 * it can never get lost, then the newest additions. A page that is also in the
 * list is shown once only, as the owner card.
 */

interface AddedArtist {
  slug: string;
  displayName: string;
  coverUrl: string | null;
  addedAt?: string;
  isOwner?: boolean;
}

function fail(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser) return fail("Sign in to keep artists in your library", 403);

  try {
    const [ownPage, rows] = await Promise.all([
      queryOne<{ slug: string; display_name: string; cover_url: string | null }>(
        "SELECT slug, display_name, cover_url FROM user_artist_pages WHERE user_id = $1",
        [sessionUser],
      ),
      query<{
        slug: string;
        display_name: string;
        cover_url: string | null;
        added_at: string;
      }>(
        `SELECT slug, display_name, cover_url, added_at
           FROM user_library_artists
          WHERE user_id = $1
          ORDER BY added_at DESC, slug
          LIMIT ${ARTIST_LIBRARY_LIMIT}`,
        [sessionUser],
      ),
    ]);

    const artists: AddedArtist[] = rows
      .filter((row) => row.slug !== ownPage?.slug)
      .map((row) => ({
        slug: row.slug,
        displayName: row.display_name,
        coverUrl: row.cover_url,
        addedAt: row.added_at,
      }));
    if (ownPage) {
      artists.unshift({
        slug: ownPage.slug,
        displayName: ownPage.display_name,
        coverUrl: ownPage.cover_url,
        addedAt: "",
        isOwner: true,
      });
    }
    return NextResponse.json({ artists });
  } catch (err) {
    console.error("API /library/artists GET error:", err);
    return fail("Couldn't load your artists", 500);
  }
}

export async function POST(req: NextRequest) {
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser) return fail("Sign in to add artists", 403);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail("Invalid request", 400);
  }
  const slug = typeof body.slug === "string" ? body.slug.trim().toLowerCase() : "";
  if (!ARTIST_PAGE_SLUG_RE.test(slug)) return fail("Invalid artist page", 400);

  try {
    const existing = await queryOne<{ slug: string; display_name: string; cover_url: string | null }>(
      "SELECT slug, display_name, cover_url FROM user_library_artists WHERE user_id = $1 AND slug = $2",
      [sessionUser, slug],
    );
    if (existing) {
      const artist: AddedArtist = {
        slug: existing.slug,
        displayName: existing.display_name,
        coverUrl: existing.cover_url,
      };
      return NextResponse.json({ artist, duplicate: true });
    }

    const page = await queryOne<{ slug: string; display_name: string; cover_url: string | null }>(
      "SELECT slug, display_name, cover_url FROM user_artist_pages WHERE slug = $1",
      [slug],
    );
    if (!page) return fail("That artist page doesn't exist", 404);

    const counted = await queryOne<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM user_library_artists WHERE user_id = $1",
      [sessionUser],
    );
    if ((counted?.count ?? 0) >= ARTIST_LIBRARY_LIMIT) {
      return fail(`Your artists row is full (${ARTIST_LIBRARY_LIMIT}). Remove one first.`, 409);
    }

    await query(
      `INSERT INTO user_library_artists (user_id, slug, display_name, cover_url)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, slug) DO NOTHING`,
      [sessionUser, page.slug, page.display_name, page.cover_url],
    );
    const artist: AddedArtist = {
      slug: page.slug,
      displayName: page.display_name,
      coverUrl: page.cover_url,
    };
    return NextResponse.json({ artist }, { status: 201 });
  } catch (err) {
    console.error("API /library/artists POST error:", err);
    return fail("Couldn't add that artist", 500);
  }
}

export async function DELETE(req: NextRequest) {
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser) return fail("Sign in to change your artists", 403);

  let slug = "";
  try {
    slug = (new URL(req.url).searchParams.get("slug") ?? "").trim().toLowerCase();
  } catch {
    slug = "";
  }
  if (!ARTIST_PAGE_SLUG_RE.test(slug)) return fail("Invalid artist page", 400);

  try {
    await query("DELETE FROM user_library_artists WHERE user_id = $1 AND slug = $2", [sessionUser, slug]);
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("API /library/artists DELETE error:", err);
    return fail("Couldn't remove that artist", 500);
  }
}
