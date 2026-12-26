"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  DEFAULT_AUDIO_QUALITY,
  getActiveAudioQuality,
  markAudioQualityHydrated,
  setActiveAudioQuality,
  subscribeAudioQuality,
  type AudioQuality,
} from "@/lib/audioQuality";

export type { AudioQuality } from "@/lib/audioQuality";
export {
  AUDIO_QUALITY_STORAGE_KEY,
  DEFAULT_AUDIO_QUALITY,
  getActiveAudioQuality,
  markAudioQualityHydrated,
} from "@/lib/audioQuality";

/**
 * Subscribes a component to the saved audio quality. The shared store listens
 * to both `storage` (other tabs) and the `shubhu:audio-quality` custom event,
 * so changing the setting updates the player immediately.
 */
export function useAudioQuality(): {
  quality: AudioQuality;
  setQuality: (quality: AudioQuality) => void;
} {
  useEffect(() => {
    markAudioQualityHydrated();
  }, []);

  const quality = useSyncExternalStore(
    subscribeAudioQuality,
    getActiveAudioQuality,
    () => DEFAULT_AUDIO_QUALITY,
  );

  const setQuality = useCallback(
    (next: AudioQuality) => setActiveAudioQuality(next),
    [],
  );

  return { quality, setQuality };
}
