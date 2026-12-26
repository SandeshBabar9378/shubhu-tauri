/**
 * Per-device song preferences that need no backend.
 *
 * "Not interested" hides a song from the phone Home shelves. The id list lives
 * in localStorage and a window event tells mounted shelves to refresh at once.
 */

export const NOT_INTERESTED_STORAGE_KEY = "shubhu_not_interested_songs";
export const NOT_INTERESTED_EVENT = "shubhu:not-interested";

export function getNotInterestedIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = JSON.parse(window.localStorage.getItem(NOT_INTERESTED_STORAGE_KEY) || "[]");
    if (!Array.isArray(raw)) return new Set();
    return new Set(raw.filter((id): id is string => typeof id === "string" && id.length > 0));
  } catch {
    return new Set();
  }
}

export function markNotInterested(track: { id?: string }): Set<string> {
  const ids = getNotInterestedIds();
  if (track?.id) ids.add(track.id);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(NOT_INTERESTED_STORAGE_KEY, JSON.stringify([...ids]));
    } catch {
      // Storage can be unavailable; the in-memory event still updates shelves.
    }
    window.dispatchEvent(new CustomEvent(NOT_INTERESTED_EVENT, { detail: { id: track?.id } }));
  }
  return ids;
}
