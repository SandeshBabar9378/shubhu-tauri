import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { query, queryOne, withTransaction } from "@/lib/db";
import { getSessionUserId } from "@/lib/auth";
import { isShareMode } from "@/lib/shareLinks";

/**
 * Owner-only share controls for one playlist.
 *
 * The token is created here, on the first Share click, never at playlist
 * creation. A second Share click returns the same token.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as {
    action?: string;
    mode?: unknown;
  };

  const userId = await getSessionUserId(req);
  if (!userId) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

  const playlist = await queryOne<{
    id: string;
    user_id: string;
    share_token: string | null;
    share_mode: string | null;
  }>("SELECT id, user_id, share_token, share_mode FROM playlists WHERE id = $1", [id]);

  if (!playlist) return NextResponse.json({ error: "Playlist not found" }, { status: 404 });
  if (playlist.user_id !== userId) {
    return NextResponse.json({ error: "Only the owner can share this playlist" }, { status: 403 });
  }

  const action = body.action;

  if (action === "open") {
    // Sharing always starts in the default owner-edit (sync) mode. Legacy
    // "simple" links are merged into it; only "two_way" keeps everyone edit.
    const row = await queryOne<{ share_token: string | null; share_mode: string | null }>(
      `UPDATE playlists
          SET share_token = COALESCE(share_token, $1),
              share_mode = CASE WHEN share_mode = 'two_way' THEN 'two_way' ELSE 'one_way' END
        WHERE id = $2 AND user_id = $3
      RETURNING share_token, share_mode`,
      [crypto.randomBytes(16).toString("base64url"), id, userId],
    );
    return NextResponse.json({
      token: row?.share_token ?? null,
      mode: row?.share_mode === "two_way" ? "two_way" : "one_way",
    });
  }

  if (action === "mode") {
    if (!isShareMode(body.mode)) {
      return NextResponse.json({ error: "Invalid share mode" }, { status: 400 });
    }
    const mode = body.mode;

    await withTransaction(async (tx) => {
      // Same token on every mode change; create it only if it is still missing.
      await tx.query(
        `UPDATE playlists
            SET share_mode = $1,
                share_token = COALESCE(share_token, $2)
          WHERE id = $3 AND user_id = $4`,
        [mode, crypto.randomBytes(16).toString("base64url"), id, userId],
      );
      // Leaving two-way removes every editor reference. Saved copies stay.
      if (mode !== "two_way") {
        await tx.query("DELETE FROM playlist_collaborators WHERE playlist_id = $1", [id]);
      }
    });

    const row = await queryOne<{ share_token: string | null; share_mode: string | null }>(
      "SELECT share_token, share_mode FROM playlists WHERE id = $1",
      [id],
    );
    return NextResponse.json({ token: row?.share_token ?? null, mode: row?.share_mode ?? null });
  }

  if (action === "stop") {
    await withTransaction(async (tx) => {
      await tx.query("DELETE FROM playlist_collaborators WHERE playlist_id = $1", [id]);
      await tx.query(
        "UPDATE playlists SET share_token = NULL, share_mode = NULL WHERE id = $1 AND user_id = $2",
        [id, userId],
      );
    });
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: "Invalid action" }, { status: 400 });
}
