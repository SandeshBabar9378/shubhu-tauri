import { NextRequest, NextResponse } from "next/server";
import { getSessionUserId } from "@/lib/auth";
import { queryOne, withTransaction } from "@/lib/db";
import { ARTIST_SECTION_KEYS, isArtistSectionKey } from "@/lib/artistPageContent";

/**
 * Row order for the owner's public page. The client sends all four keys; the
 * order is persisted, so a reload (or another visitor) sees the same layout.
 */
export async function PATCH(req: NextRequest) {
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser) {
    return NextResponse.json({ error: "Sign in to reorder your artist page" }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const order = Array.isArray(body.order) ? body.order : null;
  if (
    !order ||
    order.length !== ARTIST_SECTION_KEYS.length ||
    !order.every((key) => isArtistSectionKey(key)) ||
    new Set(order).size !== ARTIST_SECTION_KEYS.length
  ) {
    return NextResponse.json({ error: "Send all four rows in their new order" }, { status: 400 });
  }
  const keys = order as string[];

  const page = await queryOne<{ id: string }>(
    "SELECT id FROM user_artist_pages WHERE user_id = $1",
    [sessionUser],
  );
  if (!page) return NextResponse.json({ error: "Artist page not found" }, { status: 404 });

  try {
    await withTransaction(async (tx) => {
      for (let index = 0; index < keys.length; index += 1) {
        await tx.query(
          `INSERT INTO user_artist_page_sections (page_id, section, position)
           VALUES ($1, $2, $3)
           ON CONFLICT (page_id, section) DO UPDATE SET position = EXCLUDED.position`,
          [page.id, keys[index], index],
        );
      }
    });
    return NextResponse.json({ success: true, order: keys });
  } catch (err) {
    console.error("API /artist-page/sections PATCH error:", err);
    return NextResponse.json({ error: "Couldn't save the new order" }, { status: 500 });
  }
}
