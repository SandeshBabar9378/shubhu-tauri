"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  DEFAULT_OG_ACCENT,
  getActiveOgAccent,
  setActiveOgAccent,
  subscribeOgAccent,
  type OgAccentId,
} from "@/lib/ogAccent";

export type { OgAccentId } from "@/lib/ogAccent";
export { DEFAULT_OG_ACCENT, OG_ACCENT_OPTIONS, OG_ACCENT_STORAGE_KEY } from "@/lib/ogAccent";

/** Saved OG accent colour (Red / Black / Ocean / Aurora / Dynamic). */
export function useOgAccent(): {
  accent: OgAccentId;
  setAccent: (accent: OgAccentId) => void;
} {
  const accent = useSyncExternalStore(
    subscribeOgAccent,
    getActiveOgAccent,
    () => DEFAULT_OG_ACCENT,
  );

  const setAccent = useCallback((next: OgAccentId) => {
    setActiveOgAccent(next);
  }, []);

  return { accent, setAccent };
}
