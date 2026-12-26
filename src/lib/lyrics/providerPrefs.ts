import {
  DEFAULT_PROVIDER_ORDER,
  LYRICS_PROVIDERS,
  isLyricsProviderId,
  type LyricsProviderId,
} from "@/lib/lyrics/providers";

export interface LyricsProviderPrefs {
  order: LyricsProviderId[];
  enabled: Partial<Record<LyricsProviderId, boolean>>;
}

const PREFS_KEY = "shubhu-lyrics-providers-v1";

export function defaultLyricsPrefs(): LyricsProviderPrefs {
  const enabled: Partial<Record<LyricsProviderId, boolean>> = {};
  for (const id of DEFAULT_PROVIDER_ORDER) enabled[id] = true;
  return { order: [...DEFAULT_PROVIDER_ORDER], enabled };
}

/** Accepts any stored shape and fills in missing or newer providers. */
export function normalizeLyricsPrefs(value: unknown): LyricsProviderPrefs {
  const defaults = defaultLyricsPrefs();
  if (!value || typeof value !== "object") return defaults;
  const record = value as { order?: unknown; enabled?: unknown };

  const order: LyricsProviderId[] = [];
  if (Array.isArray(record.order)) {
    for (const entry of record.order) {
      if (isLyricsProviderId(entry) && !order.includes(entry)) order.push(entry);
    }
  }
  for (const id of DEFAULT_PROVIDER_ORDER) {
    if (!order.includes(id)) order.push(id);
  }

  const enabled: Partial<Record<LyricsProviderId, boolean>> = {};
  const storedEnabled =
    record.enabled && typeof record.enabled === "object"
      ? (record.enabled as Record<string, unknown>)
      : {};
  for (const id of DEFAULT_PROVIDER_ORDER) {
    const stored = storedEnabled[id];
    enabled[id] = typeof stored === "boolean" ? stored : true;
  }

  return { order, enabled };
}

export function readLyricsPrefs(): LyricsProviderPrefs {
  if (typeof window === "undefined") return defaultLyricsPrefs();
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return defaultLyricsPrefs();
    return normalizeLyricsPrefs(JSON.parse(raw));
  } catch {
    return defaultLyricsPrefs();
  }
}

export function writeLyricsPrefs(prefs: LyricsProviderPrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage may be full or unavailable; preferences still live in state.
  }
}

export function enabledLyricsOrder(prefs: LyricsProviderPrefs): LyricsProviderId[] {
  return prefs.order.filter(
    (id) => isLyricsProviderId(id) && prefs.enabled[id] !== false && LYRICS_PROVIDERS[id],
  );
}
