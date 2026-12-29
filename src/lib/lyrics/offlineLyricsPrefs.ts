import { useSyncExternalStore } from "react";

/**
 * Settings → Downloads preference: automatically save available lyrics with
 * downloaded songs. Default is OFF. Stored in localStorage as a plain
 * on/off flag (no secrets).
 */
export const DOWNLOAD_LYRICS_WITH_SONGS_KEY = "shubhu_download_lyrics_with_songs";
const CHANGE_EVENT = "shubhu-download-lyrics-pref-change";

export function isDownloadLyricsWithSongsEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DOWNLOAD_LYRICS_WITH_SONGS_KEY) === "1";
  } catch {
    return false;
  }
}

export function setDownloadLyricsWithSongsEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DOWNLOAD_LYRICS_WITH_SONGS_KEY, enabled ? "1" : "0");
  } catch {
    // Storage unavailable: preference applies for this session via the event.
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: { enabled } }));
}

interface PrefState {
  value: boolean;
}

let prefState: PrefState | null = null;

function readPrefState(): PrefState {
  if (!prefState) prefState = { value: isDownloadLyricsWithSongsEnabled() };
  return prefState;
}

function subscribePref(listener: () => void): () => void {
  const onChange = () => {
    prefState = { value: isDownloadLyricsWithSongsEnabled() };
    listener();
  };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useDownloadLyricsWithSongs(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  const enabled = useSyncExternalStore(
    subscribePref,
    () => readPrefState().value,
    () => false,
  );
  return { enabled, setEnabled: setDownloadLyricsWithSongsEnabled };
}
