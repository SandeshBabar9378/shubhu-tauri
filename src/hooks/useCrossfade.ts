"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  DEFAULT_CROSSFADE_SETTINGS,
  getActiveCrossfade,
  markCrossfadeHydrated,
  setActiveCrossfade,
  setActiveDjMix,
  setTransitionMode,
  subscribeCrossfade,
  type CrossfadeDuration,
  type DjStyle,
  type TransitionMode,
} from "@/lib/crossfade";

export {
  CROSSFADE_DURATIONS,
  DJ_MIX_DURATIONS,
  DJ_STYLES,
  type CrossfadeDuration,
  type DjMixDuration,
  type DjStyle,
  type TransitionMode,
} from "@/lib/crossfade";

/**
 * Subscribes a component to the saved transition settings. One mode is
 * active at a time — "off", "crossfade", or "dj" (DJ Mix) — so enabling one
 * automatically turns the other off. The shared store listens to both
 * `storage` (other tabs) and the `shubhu:crossfade` custom event, so changes
 * apply to the player immediately.
 */
export function useCrossfade(): {
  /** Back-compat: true when any transition is on. */
  enabled: boolean;
  seconds: CrossfadeDuration;
  mode: TransitionMode;
  djEnabled: boolean;
  djStyle: DjStyle;
  djSeconds: number;
  setEnabled: (enabled: boolean) => void;
  setSeconds: (seconds: CrossfadeDuration) => void;
  setMode: (mode: TransitionMode) => void;
  setDjEnabled: (enabled: boolean) => void;
  setDjStyle: (style: DjStyle) => void;
  setDjSeconds: (seconds: number) => void;
} {
  useEffect(() => {
    markCrossfadeHydrated();
  }, []);

  const settings = useSyncExternalStore(
    subscribeCrossfade,
    getActiveCrossfade,
    () => DEFAULT_CROSSFADE_SETTINGS,
  );

  const setEnabled = useCallback(
    (enabled: boolean) => setActiveCrossfade({ enabled }),
    [],
  );
  const setSeconds = useCallback(
    (seconds: CrossfadeDuration) => setActiveCrossfade({ seconds }),
    [],
  );
  const setMode = useCallback((mode: TransitionMode) => setTransitionMode(mode), []);
  const setDjEnabled = useCallback(
    (enabled: boolean) => setActiveDjMix({ enabled }),
    [],
  );
  const setDjStyle = useCallback(
    (style: DjStyle) => setActiveDjMix({ style }),
    [],
  );
  const setDjSeconds = useCallback(
    (seconds: number) => setActiveDjMix({ seconds }),
    [],
  );

  return {
    enabled: settings.enabled,
    seconds: settings.seconds,
    mode: settings.mode,
    djEnabled: settings.mode === "dj",
    djStyle: settings.djStyle,
    djSeconds: settings.djSeconds,
    setEnabled,
    setSeconds,
    setMode,
    setDjEnabled,
    setDjStyle,
    setDjSeconds,
  };
}
