"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  DEFAULT_FEEDBACK_SOUND,
  getFeedbackSoundEnabled,
  markFeedbackSoundHydrated,
  setFeedbackSoundEnabled,
  subscribeFeedbackSound,
} from "@/lib/settingsFeedback";

/** Subscribes to the saved "Feedback sound" preference. */
export function useFeedbackSound(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  useEffect(() => {
    markFeedbackSoundHydrated();
  }, []);

  const enabled = useSyncExternalStore(
    subscribeFeedbackSound,
    getFeedbackSoundEnabled,
    () => DEFAULT_FEEDBACK_SOUND,
  );

  const setEnabled = useCallback(
    (next: boolean) => setFeedbackSoundEnabled(next),
    [],
  );

  return { enabled, setEnabled };
}
