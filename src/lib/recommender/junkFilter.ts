import { JUNK } from "./config";

export interface JunkTrackLike {
  title?: string | null;
  duration?: number | null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whole-word match: `test` / `sample` only when they stand alone, so
 * "Greatest" and "Latest" (which merely contain the letters) pass. `\b` in
 * JavaScript is ASCII-word based, which is what we want here: "test_song"
 * and "attest" do not match, while "My Test" and "sample track" do.
 */
const BANNED_TITLE_RE = new RegExp(
  `\\b(${JUNK.bannedTitleWords.map(escapeRegExp).join("|")})\\b`,
  "i",
);

export function isJunkTitle(title: string | null | undefined): boolean {
  if (!title) return false;
  return BANNED_TITLE_RE.test(title);
}

/**
 * A track is junk when its known duration is below the floor, or its title
 * contains a banned whole word. An unknown (0) duration is never junk: missing
 * metadata must not silently remove real songs.
 */
export function isJunkItem(item: JunkTrackLike): boolean {
  const duration = Number(item.duration ?? 0);
  if (Number.isFinite(duration) && duration > 0 && duration < JUNK.minDurationSeconds) {
    return true;
  }
  return isJunkTitle(typeof item.title === "string" ? item.title : "");
}

export function filterJunk<T extends JunkTrackLike>(items: readonly T[]): T[] {
  return items.filter((item) => !isJunkItem(item));
}
