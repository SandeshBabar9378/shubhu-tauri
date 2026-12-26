"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  getActivePodcastsEnabled as readPodcastsEnabled,
  setActivePodcastsEnabled,
  subscribePodcastsEnabled,
  DEFAULT_PODCASTS_ENABLED,
} from "@/lib/podcastSettings";

export {
  PODCASTS_STORAGE_KEY,
  DEFAULT_PODCASTS_ENABLED,
  getActivePodcastsEnabled,
} from "@/lib/podcastSettings";

/**
 * Whether podcast discovery (sidebar entry + search results) is shown.
 * Defaults to off; the user opts in from Settings. Library contents are
 * never gated by this preference.
 */
export function usePodcastsEnabled(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  const enabled = useSyncExternalStore(
    subscribePodcastsEnabled,
    readPodcastsEnabled,
    () => DEFAULT_PODCASTS_ENABLED,
  );

  const setEnabled = useCallback((next: boolean) => setActivePodcastsEnabled(next), []);

  return { enabled, setEnabled };
}
