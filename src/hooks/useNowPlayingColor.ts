"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  DEFAULT_NOW_PLAYING_COLOR,
  getActiveNowPlayingColor,
  setActiveNowPlayingColor,
  subscribeNowPlayingColor,
  type NowPlayingColorSource,
} from "@/lib/nowPlayingColor";

export type { NowPlayingColorSource } from "@/lib/nowPlayingColor";
export {
  DEFAULT_NOW_PLAYING_COLOR,
  NOW_PLAYING_COLOR_STORAGE_KEY,
  getActiveNowPlayingColor,
} from "@/lib/nowPlayingColor";

/** Saved Album / Theme choice for the full-screen Now Playing backdrop. */
export function useNowPlayingColor(): {
  source: NowPlayingColorSource;
  setSource: (source: NowPlayingColorSource) => void;
} {
  const source = useSyncExternalStore(
    subscribeNowPlayingColor,
    getActiveNowPlayingColor,
    () => DEFAULT_NOW_PLAYING_COLOR,
  );

  const setSource = useCallback(
    (next: NowPlayingColorSource) => setActiveNowPlayingColor(next),
    [],
  );

  return { source, setSource };
}
