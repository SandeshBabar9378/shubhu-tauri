import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSessionUserId } from "@/lib/auth";
import { queryOne, withTransaction } from "@/lib/db";
import {
  ARTIST_SECTION_ITEM_TYPE,
  ARTIST_SECTION_LIMITS,
  isArtistSectionKey,
  parseArtistPageItem,
} from "@/lib/artistPageContent";

/**
 * The four curated rows of the owner's public artist page.
 *
 * Every write resolves the page from the session cookie, so a visitor can never
 * add to (or delete from) someone else's page. Items are snapshots: they keep
 * working when the source playlist is renamed, and the playlist delete path
 * removes them explicitly.
 */

interface ItemRow {
  id: string;
  section: string;
  item_type: string;
  item_id: string;
  title: string;
  subtitle: string | null;
  cover_url: string | null;
  duration: number;
  meta: string;
  created_at: string;
}

const ITEM_COLUMNS =
  "id, section, item_type, item_id, title, subtitle, cover_url, duration, meta, created_at";

function fail(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

async function pageIdFor(userId: string): Promise<string | null> {
  const row = await queryOne<{ id: string }>("SELECT id FROM user_artist_pages WHERE user_id = $1", [userId]);
  return row?.id ?? null;
}

async function readBody(req: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const parsed = (await req.json()) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser) return fail("Sign in to add to your artist page", 403);

  const body = await readBody(req);
  if (!body) return fail("Invalid request", 400);

  const section = body.section;
  if (!isArtistSectionKey(section)) return fail("Unknown row", 400);

  const parsed = parseArtistPageItem(section, body.item);
  if (!parsed.ok) return fail(parsed.error, 400);
  const value = parsed.value;

  const pageId = await pageIdFor(sessionUser);
  if (!pageId) return fail("You don't have an artist page yet", 404);

  const itemType = ARTIST_SECTION_ITEM_TYPE[section];
  const limit = ARTIST_SECTION_LIMITS[section];
  const meta = JSON.stringify({
    youtubeId: value.youtubeId,
    browseId: value.browseId,
    trackCount: value.trackCount,
  });

  try {
    const outcome = await withTransaction(async (tx) => {
      const existing = await tx.queryOne<{ id: string }>(
        `SELECT id FROM user_artist_page_items
          WHERE page_id = $1 AND section = $2 AND item_type = $3 AND item_id = $4`,
        [pageId, section, itemType, value.itemId],
      );
      if (existing) return { kind: "duplicate" as const };

      const counted = await tx.queryOne<{ count: number }>(
        "SELECT COUNT(*)::int AS count FROM user_artist_page_items WHERE page_id = $1 AND section = $2",
        [pageId, section],
      );
      const position = counted?.count ?? 0;
      if (position >= limit) return { kind: "full" as const };

      const row = await tx.queryOne<ItemRow>(
        `INSERT INTO user_artist_page_items
           (id, page_id, section, item_type, item_id, title, subtitle, cover_url, duration, meta, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (page_id, section, item_type, item_id) DO NOTHING
         RETURNING ${ITEM_COLUMNS}`,
        [
          `uapi_${crypto.randomBytes(8).toString("hex")}`,
          pageId,
          section,
          itemType,
          value.itemId,
          value.title,
          value.subtitle,
          value.coverUrl,
          value.duration,
          meta,
          position,
        ],
      );
      return row ? ({ kind: "inserted" as const, row }) : ({ kind: "duplicate" as const });
    });

    if (outcome.kind === "duplicate") {
      return NextResponse.json({ duplicate: true, error: "Already on your artist page" }, { status: 409 });
    }
    if (outcome.kind === "full") {
      return fail("This row is full — remove something first.", 409);
    }
    return NextResponse.json(
      {
        success: true,
        item: {
          id: outcome.row.id,
          title: outcome.row.title,
          subtitle: outcome.row.subtitle,
          coverUrl: outcome.row.cover_url,
        },
      },
      { status: 201 },
    );
  } catch (err) {
    console.error("API /artist-page/items POST error:", err);
    return fail("Couldn't add that to your artist page", 500);
  }
}

/**
 * Horizontal order inside one row. The client sends the row and its item ids
 * in the new left-to-right order; only the owner's own page is updated.
 */
export async function PATCH(req: NextRequest) {
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser) return fail("Sign in to reorder your artist page", 403);

  const body = await readBody(req);
  if (!body) return fail("Invalid request", 400);

  const section = body.section;
  if (!isArtistSectionKey(section)) return fail("Unknown row", 400);

  const rawOrder = Array.isArray(body.order) ? body.order : null;
  if (!rawOrder) return fail("Send the cards in their new order", 400);
  const order = rawOrder
    .filter((id): id is string => typeof id === "string")
    .map((id) => id.trim().slice(0, 200))
    .filter(Boolean);
  if (order.length === 0) return fail("Send the cards in their new order", 400);
  if (new Set(order).size !== order.length) return fail("Duplicate cards in the order", 400);
  if (order.length > ARTIST_SECTION_LIMITS[section]) return fail("Too many cards", 400);

  const pageId = await pageIdFor(sessionUser);
  if (!pageId) return fail("You don't have an artist page yet", 404);

  try {
    await withTransaction(async (tx) => {
      for (let index = 0; index < order.length; index += 1) {
        await tx.query(
          `UPDATE user_artist_page_items
              SET position = $1
            WHERE page_id = $2 AND section = $3 AND item_id = $4`,
          [index, pageId, section, order[index]],
        );
      }
    });
    return NextResponse.json({ success: true, order });
  } catch (err) {
    console.error("API /artist-page/items PATCH error:", err);
    return fail("Couldn't save the new order", 500);
  }
}

export async function DELETE(req: NextRequest) {
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser) return fail("Sign in to change your artist page", 403);

  const body = await readBody(req);
  if (!body) return fail("Invalid request", 400);

  const section = body.section;
  if (!isArtistSectionKey(section)) return fail("Unknown row", 400);
  const itemId = typeof body.itemId === "string" ? body.itemId.trim().slice(0, 200) : "";
  if (!itemId) return fail("Missing item", 400);

  const pageId = await pageIdFor(sessionUser);
  if (!pageId) return fail("You don't have an artist page yet", 404);

  try {
    const row = await queryOne<{ id: string }>(
      `DELETE FROM user_artist_page_items
        WHERE page_id = $1 AND section = $2 AND item_id = $3
        RETURNING id`,
      [pageId, section, itemId],
    );
    return NextResponse.json({ success: true, removed: Boolean(row) });
  } catch (err) {
    console.error("API /artist-page/items DELETE error:", err);
    return fail("Couldn't update your artist page", 500);
  }
}
