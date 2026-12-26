"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  DEFAULT_IMAGE_QUALITY,
  getActiveImageQuality,
  markImageQualityHydrated,
  setActiveImageQuality,
  subscribeImageQuality,
  type ImageQuality,
} from "@/lib/imageQuality";

export type { ImageQuality } from "@/lib/imageQuality";
export {
  DEFAULT_IMAGE_QUALITY,
  IMAGE_QUALITY_EVENT,
  IMAGE_QUALITY_STORAGE_KEY,
  getActiveImageQuality,
  markImageQualityHydrated,
} from "@/lib/imageQuality";

/**
 * Subscribes a component to the saved image quality. The shared store listens
 * to both `storage` (other tabs) and the `shubhu:image-quality` custom event,
 * so changing the setting re-renders every mounted list and player immediately.
 */
export function useImageQuality(): {
  quality: ImageQuality;
  setQuality: (quality: ImageQuality) => void;
} {
  useEffect(() => {
    markImageQualityHydrated();
  }, []);

  const quality = useSyncExternalStore(
    subscribeImageQuality,
    getActiveImageQuality,
    () => DEFAULT_IMAGE_QUALITY,
  );

  const setQuality = useCallback(
    (next: ImageQuality) => setActiveImageQuality(next),
    [],
  );

  return { quality, setQuality };
}
