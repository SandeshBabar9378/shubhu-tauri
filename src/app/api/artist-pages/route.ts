import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { ARTIST_PAGE_SEARCH_LIMIT } from "@/lib/artistPageContent";

/**
 * Public search over artist pages by display name or slug. This is what makes
 * a page discoverable from anywhere in the app, without the owner sending a
 * link first.
 *
 * Matching uses position/substring helpers instead of LIKE patterns, so a query
 * like "50%" needs no wildcard escaping.
 */
export async function GET(req: NextRequest) {
  let q = "";
  try {
    q = (new URL(req.url).searchParams.get("q") ?? "").trim();
  } catch {
    q = "";
  }
  if (q.length < 2) return NextResponse.json({ results: [] });
  const needle = q.slice(0, 40);

  try {
    const rows = await query<{ slug: string; display_name: string; cover_url: string | null }>(
      `SELECT slug, display_name, cover_url
         FROM user_artist_pages
        WHERE strpos(lower(display_name), lower($1)) > 0
           OR strpos(lower(slug), lower($1)) > 0
        ORDER BY (lower(slug) = lower($1)) DESC,
                 (left(lower(display_name), length($1)) = lower($1)) DESC,
                 updated_at DESC
        LIMIT $2`,
      [needle, ARTIST_PAGE_SEARCH_LIMIT],
    );
    return NextResponse.json({
      results: rows.map((row) => ({
        slug: row.slug,
        displayName: row.display_name,
        coverUrl: row.cover_url,
      })),
    });
  } catch (err) {
    console.error("API /artist-pages GET error:", err);
    return NextResponse.json({ results: [] }, { status: 500 });
  }
}
