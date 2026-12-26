"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  DEFAULT_VIDEO_QUALITY,
  getActiveVideoQuality,
  markVideoQualityHydrated,
  setActiveVideoQuality,
  subscribeVideoQuality,
  type VideoQuality,
} from "@/lib/videoQuality";

export type { VideoQuality } from "@/lib/videoQuality";
export {
  VIDEO_QUALITY_STORAGE_KEY,
  VIDEO_QUALITY_EVENT,
  DEFAULT_VIDEO_QUALITY,
  getActiveVideoQuality,
  markVideoQualityHydrated,
} from "@/lib/videoQuality";

/** Subscribes a component to the saved video quality (video mode only). */
export function useVideoQuality(): {
  quality: VideoQuality;
  setQuality: (quality: VideoQuality) => void;
} {
  useEffect(() => {
    markVideoQualityHydrated();
  }, []);

  const quality = useSyncExternalStore(
    subscribeVideoQuality,
    getActiveVideoQuality,
    () => DEFAULT_VIDEO_QUALITY,
  );

  const setQuality = useCallback(
    (next: VideoQuality) => setActiveVideoQuality(next),
    [],
  );

  return { quality, setQuality };
}
