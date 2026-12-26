import type { OgMix } from "@/lib/ogHome";

const MIX_STORAGE_PREFIX = "shubhu_og_mix_v1:";

/** Description tag that marks a Library playlist as a saved Mix copy. */
export const MIX_DESCRIPTION_PREFIX = "Mix · ";

/** Store a stable Mix id inside the playlist description. */
export function mixPlaylistDescription(mixId: string, subtitle?: string): string {
  const cleanSubtitle = (subtitle || "Made for you").trim();
  return `${MIX_DESCRIPTION_PREFIX}${mixId} · ${cleanSubtitle}`;
}

const KNOWN_MIX_TITLES: Record<string, string> = {
  "my supermix": "supermix",
  "my mix 1": "mix-1",
  "my mix 2": "mix-2",
  "my mix 3": "mix-3",
};

/** Mix id for a saved Library playlist, or null for a normal playlist. */
export function mixIdFromPlaylist(name: string, description?: string | null): string | null {
  if (typeof description === "string" && description.startsWith(MIX_DESCRIPTION_PREFIX)) {
    const rest = description.slice(MIX_DESCRIPTION_PREFIX.length).trim();
    const id = rest.split(" · ")[0]?.trim();
    if (id) return id;
  }
  return KNOWN_MIX_TITLES[(name || "").trim().toLowerCase()] ?? null;
}

/** Remember one personal mix so its page can open after navigation/reload. */
export function saveLocalMix(mix: OgMix): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${MIX_STORAGE_PREFIX}${mix.id}`, JSON.stringify(mix));
  } catch {
    // Storage can be unavailable; the page then shows its not-found state.
  }
}

/** Read a saved personal mix by id, or null when it is missing or invalid. */
export function readLocalMix(id: string): OgMix | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${MIX_STORAGE_PREFIX}${id}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OgMix> | null;
    if (!parsed || typeof parsed.title !== "string" || !Array.isArray(parsed.tracks)) return null;
    return {
      id: typeof parsed.id === "string" ? parsed.id : id,
      title: parsed.title,
      subtitle: typeof parsed.subtitle === "string" ? parsed.subtitle : "",
      tracks: parsed.tracks,
    };
  } catch {
    return null;
  }
}
