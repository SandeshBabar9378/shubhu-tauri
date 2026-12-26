"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  getActiveHomeMode as readHomeMode,
  setActiveHomeMode,
  subscribeHomeMode,
  DEFAULT_HOME_MODE,
  type HomeMode,
} from "@/lib/homeMode";

export type { HomeMode } from "@/lib/homeMode";
export {
  HOME_MODE_STORAGE_KEY,
  DEFAULT_HOME_MODE,
  getActiveHomeMode,
} from "@/lib/homeMode";

/** Saved Old / New layout choice, shared with every subscriber and tab. */
export function useHomeMode(): {
  mode: HomeMode;
  setMode: (mode: HomeMode) => void;
} {
  const mode = useSyncExternalStore(
    subscribeHomeMode,
    readHomeMode,
    () => DEFAULT_HOME_MODE,
  );

  const setMode = useCallback((next: HomeMode) => setActiveHomeMode(next), []);

  return { mode, setMode };
}
