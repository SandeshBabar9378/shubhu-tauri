"use client";

import { useSyncExternalStore } from "react";

export const MINI_PLAYER_SWIPE_KEY = "shubhu_mini_player_swipe";
const CHANGE_EVENT = "shubhu:mini-player-swipe-change";
let sessionOverride: boolean | undefined;

function subscribe(notify: () => void) {
  const storageChanged = (event: StorageEvent) => {
    if (event.key === MINI_PLAYER_SWIPE_KEY || event.key === null) {
      sessionOverride = undefined;
      notify();
    }
  };
  window.addEventListener(CHANGE_EVENT, notify);
  window.addEventListener("storage", storageChanged);
  return () => {
    window.removeEventListener(CHANGE_EVENT, notify);
    window.removeEventListener("storage", storageChanged);
  };
}

function readPreference(): boolean {
  if (sessionOverride !== undefined) return sessionOverride;
  try {
    const saved = window.localStorage.getItem(MINI_PLAYER_SWIPE_KEY);
    return saved === null ? window.localStorage.getItem("shubhu_mini_swipe") !== "0" : saved !== "false";
  } catch {
    return true;
  }
}

function setEnabled(enabled: boolean) {
  try {
    window.localStorage.setItem(MINI_PLAYER_SWIPE_KEY, String(enabled));
    sessionOverride = undefined;
  } catch {
    // Keep same-session changes when storage is unavailable.
    sessionOverride = enabled;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useMiniPlayerSwipePreference() {
  const enabled = useSyncExternalStore(subscribe, readPreference, () => true);
  return { enabled, setEnabled };
}
