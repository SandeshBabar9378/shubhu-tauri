import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getSessionUserId, rethrowPrerenderSignal } from "@/lib/auth";

/** Settings → Shareable links: only the owner's two-way playlists. */
export async function GET(req: NextRequest) {
  try {
    const userId = await getSessionUserId(req);
    if (!userId) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

    const rows = await query<{ id: string; name: string; share_token: string }>(
      `SELECT id, name, share_token
         FROM playlists
        WHERE user_id = $1 AND share_mode = 'two_way' AND share_token IS NOT NULL
        ORDER BY created_at DESC, id`,
      [userId],
    );

    return NextResponse.json({
      links: rows.map((row) => ({ id: row.id, name: row.name, token: row.share_token })),
    });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /playlists/shared-links error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
