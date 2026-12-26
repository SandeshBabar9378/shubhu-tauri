/**
 * Library folders — shared shape and validation.
 *
 * A folder is one level deep and only ever links to a playlist or an album;
 * the playlist/album rows themselves are never moved or copied, so deleting a
 * folder can only ever remove folder rows. Items without a link keep appearing
 * at the top level of the Library.
 */

export type FolderItemType = "playlist" | "album" | "podcast";

export interface FolderItem {
  type: FolderItemType;
  id: string;
}

export interface LibraryFolder {
  id: string;
  name: string;
  createdAt: string;
  items: FolderItem[];
}

export const FOLDER_NAME_MAX = 40;
/** Per identity. Keeps the sheet and the phone Library usable. */
export const FOLDER_LIMIT = 50;

/** Stable key for "which item is this" across the Library and a folder. */
export function folderItemKey(type: FolderItemType, id: string): string {
  return `${type}:${id}`;
}

/** Folder names are trimmed and whitespace-collapsed; null when unusable. */
export function cleanFolderName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > FOLDER_NAME_MAX) return null;
  return name;
}

/** Accepts an untrusted {type, id}; null for anything that is not a link. */
export function cleanFolderItem(raw: unknown): FolderItem | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const type = value.type;
  if (type !== "playlist" && type !== "album" && type !== "podcast") return null;
  if (typeof value.id !== "string") return null;
  const id = value.id.trim();
  if (!id || id.length > 200) return null;
  return { type, id };
}
