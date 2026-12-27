import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { query, queryOne, withTransaction } from "@/lib/db";
import { resolveUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { FOLDER_LIMIT, cleanFolderItem, cleanFolderName, type FolderItem, type FolderItemType } from "@/lib/libraryFolders";

interface FolderRow {
  id: string;
  name: string;
  created_at: Date | string;
}

interface ItemRow {
  folder_id: string;
  item_type: FolderItemType;
  item_id: string;
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

function toFolder(folder: FolderRow, items: FolderItem[]) {
  return {
    id: folder.id,
    name: folder.name,
    createdAt: new Date(folder.created_at).toISOString(),
    items,
  };
}

/**
 * Public-per-identity read, exactly like /api/library: a session wins, and a
 * guest device id is accepted so folders work before signing in.
 */
export async function GET(req: NextRequest) {
  const claimedId = new URL(req.url).searchParams.get("userId");
  try {
    const userId = await resolveUserId(req, claimedId);
    if (!userId) return bad("userId required");

    const [folderRows, itemRows] = await Promise.all([
      query<FolderRow>(
        "SELECT id, name, created_at FROM library_folders WHERE user_id = $1 ORDER BY created_at ASC, id ASC",
        [userId],
      ),
      query<ItemRow>(
        "SELECT folder_id, item_type, item_id FROM library_folder_items WHERE user_id = $1 ORDER BY added_at ASC",
        [userId],
      ),
    ]);

    const itemsByFolder = new Map<string, FolderItem[]>();
    for (const row of itemRows) {
      const list = itemsByFolder.get(row.folder_id) ?? [];
      list.push({ type: row.item_type, id: row.item_id });
      itemsByFolder.set(row.folder_id, list);
    }

    return NextResponse.json({
      folders: folderRows.map((folder) => toFolder(folder, itemsByFolder.get(folder.id) ?? [])),
    });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /library-folders GET error:", err);
    return bad("Internal server error", 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const userId = await resolveUserId(req, body.userId);
    if (!userId) return bad("userId required");

    const folderOfUser = async (folderId: unknown): Promise<string | null> => {
      if (typeof folderId !== "string" || !folderId) return null;
      const row = await queryOne<{ id: string }>("SELECT id FROM library_folders WHERE id = $1 AND user_id = $2", [
        folderId,
        userId,
      ]);
      return row ? row.id : null;
    };

    /** Moving an item is delete-then-insert: one item lives in one folder. */
    const linkItem = async (folderId: string, item: FolderItem) => {
      await withTransaction(async (tx) => {
        await tx.query("DELETE FROM library_folder_items WHERE user_id = $1 AND item_type = $2 AND item_id = $3", [
          userId,
          item.type,
          item.id,
        ]);
        await tx.query(
          "INSERT INTO library_folder_items (folder_id, user_id, item_type, item_id) VALUES ($1, $2, $3, $4)",
          [folderId, userId, item.type, item.id],
        );
      });
    };

    switch (body.action) {
      case "create_folder": {
        const name = cleanFolderName(body.name);
        if (!name) return bad("name required");
        const item = cleanFolderItem(body.item);
        const count = await queryOne<{ n: number }>(
          "SELECT COUNT(*)::int AS n FROM library_folders WHERE user_id = $1",
          [userId],
        );
        if ((count?.n ?? 0) >= FOLDER_LIMIT) return bad(`Limit of ${FOLDER_LIMIT} folders reached`);
        const id = "fld_" + crypto.randomBytes(6).toString("hex");
        await query("INSERT INTO library_folders (id, user_id, name) VALUES ($1, $2, $3)", [id, userId, name]);
        if (item) await linkItem(id, item);
        const folder = await queryOne<FolderRow>("SELECT id, name, created_at FROM library_folders WHERE id = $1", [id]);
        return NextResponse.json({
          success: true,
          folder: folder
            ? toFolder(folder, item ? [item] : [])
            : { id, name, createdAt: new Date().toISOString(), items: item ? [item] : [] },
        });
      }

      case "move_item": {
        const item = cleanFolderItem({ type: body.itemType, id: body.itemId });
        if (!item) return bad("itemType and itemId required");
        const folderId = await folderOfUser(body.folderId);
        if (!folderId) return bad("Folder not found", 404);
        await linkItem(folderId, item);
        return NextResponse.json({ success: true });
      }

      case "remove_item": {
        const item = cleanFolderItem({ type: body.itemType, id: body.itemId });
        if (!item) return bad("itemType and itemId required");
        await query("DELETE FROM library_folder_items WHERE user_id = $1 AND item_type = $2 AND item_id = $3", [
          userId,
          item.type,
          item.id,
        ]);
        return NextResponse.json({ success: true });
      }

      case "delete_folder": {
        if (typeof body.folderId !== "string" || !body.folderId) return bad("folderId required");
        // ON DELETE CASCADE drops the links only; playlists and albums stay.
        const deleted = await query<{ id: string }>(
          "DELETE FROM library_folders WHERE id = $1 AND user_id = $2 RETURNING id",
          [body.folderId, userId],
        );
        return NextResponse.json({ success: true, deleted: deleted.length });
      }

      default:
        return bad("Invalid action");
    }
  } catch (err) {
    console.error("API /library-folders POST error:", err);
    return bad("Internal server error", 500);
  }
}
