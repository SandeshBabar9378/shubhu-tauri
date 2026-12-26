"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  getActiveRadioEnabled as readRadioEnabled,
  setActiveRadioEnabled,
  subscribeRadioEnabled,
  DEFAULT_RADIO_ENABLED,
  getActiveRadioSearchEnabled as readRadioSearchEnabled,
  setActiveRadioSearchEnabled,
  subscribeRadioSearchEnabled,
  DEFAULT_RADIO_SEARCH_ENABLED,
} from "@/lib/radioSettings";

export {
  RADIO_SETTINGS_STORAGE_KEY,
  DEFAULT_RADIO_ENABLED,
  getActiveRadioEnabled,
  RADIO_SEARCH_STORAGE_KEY,
  DEFAULT_RADIO_SEARCH_ENABLED,
  getActiveRadioSearchEnabled,
} from "@/lib/radioSettings";

/**
 * Whether the desktop sidebar shows the Radio entry. Defaults to off; the
 * user opts in from Settings on a laptop. The phone Radio tab is not gated.
 */
export function useRadioEnabled(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  const enabled = useSyncExternalStore(
    subscribeRadioEnabled,
    readRadioEnabled,
    () => DEFAULT_RADIO_ENABLED,
  );

  const setEnabled = useCallback((next: boolean) => setActiveRadioEnabled(next), []);

  return { enabled, setEnabled };
}

/**
 * Phone-only preference for showing Radio stations in the Search page.
 * Defaults to off. Laptop uses the desktop Radio switch instead.
 */
export function useRadioSearchEnabled(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  const enabled = useSyncExternalStore(
    subscribeRadioSearchEnabled,
    readRadioSearchEnabled,
    () => DEFAULT_RADIO_SEARCH_ENABLED,
  );

  const setEnabled = useCallback((next: boolean) => setActiveRadioSearchEnabled(next), []);

  return { enabled, setEnabled };
}
