import { useSyncExternalStore } from "react";

/**
 * Device-level Transcript preference.
 *
 * Transcript stays ON across minimizing the player, reopening it, and page
 * reloads. Only the user can turn it off, with one automatic exception: if
 * the device stays offline for TRANSCRIPT_OFFLINE_AUTO_OFF_MS, transcript is
 * turned off so the player falls back to normal lyrics.
 *
 * Follows the small external-store pattern used by podcastSettings.ts.
 */

export const TRANSCRIPT_STORAGE_KEY = "shubhu_transcript_enabled";
export const TRANSCRIPT_OFFLINE_AUTO_OFF_MS = 15 * 60 * 1000;

interface StoredTranscriptPreference {
  enabled: boolean;
  lastActiveAt: number;
  offlineSince: number | null;
}

type Listener = (enabled: boolean) => void;

const listeners = new Set<Listener>();
let activeEnabled: boolean | null = null;
let offlineSince: number | null = null;
let watcherStarted = false;
let checkTimer: number | null = null;

function isOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

function readStored(): StoredTranscriptPreference | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(TRANSCRIPT_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const value = parsed as Record<string, unknown>;
    if (typeof value.enabled !== "boolean") return null;
    return {
      enabled: value.enabled,
      lastActiveAt: typeof value.lastActiveAt === "number" ? value.lastActiveAt : 0,
      offlineSince: typeof value.offlineSince === "number" ? value.offlineSince : null,
    };
  } catch {
    return null;
  }
}

function persist(enabled: boolean, since: number | null): void {
  if (typeof window === "undefined") return;
  try {
    const value: StoredTranscriptPreference = {
      enabled,
      lastActiveAt: Date.now(),
      offlineSince: enabled ? since : null,
    };
    window.localStorage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage can be unavailable; keep the in-memory value for this session.
  }
}

function emit(next: boolean): void {
  activeEnabled = next;
  listeners.forEach((listener) => listener(next));
}

function isOfflineExpired(since: number | null): boolean {
  return since !== null && Date.now() - since >= TRANSCRIPT_OFFLINE_AUTO_OFF_MS;
}

/** Turn transcript off only after the offline window has fully elapsed. */
function checkOfflineAutoOff(): void {
  if (activeEnabled !== true) return;
  if (isOnline()) {
    if (offlineSince !== null) {
      offlineSince = null;
      persist(true, null);
    }
    return;
  }
  if (offlineSince === null) {
    offlineSince = Date.now();
    persist(true, offlineSince);
    return;
  }
  if (isOfflineExpired(offlineSince)) {
    offlineSince = null;
    activeEnabled = false;
    persist(false, null);
    emit(false);
  }
}

function handleOffline(): void {
  if (activeEnabled !== true) return;
  if (offlineSince === null) {
    offlineSince = Date.now();
    persist(true, offlineSince);
  }
}

function handleOnline(): void {
  checkOfflineAutoOff();
}

function ensureWatcher(): void {
  if (watcherStarted || typeof window === "undefined") return;
  watcherStarted = true;
  window.addEventListener("offline", handleOffline);
  window.addEventListener("online", handleOnline);
  // A 30s tick is enough to catch the 15-minute offline window while the page
  // stays open in the background.
  checkTimer = window.setInterval(checkOfflineAutoOff, 30_000);
}

/** React subscription through useSyncExternalStore. Server snapshot stays off. */
export function subscribeTranscriptEnabled(listener: Listener): () => void {
  ensureWatcher();
  listeners.add(listener);
  listener(getActiveTranscriptEnabled());
  return () => {
    listeners.delete(listener);
  };
}

/** Current value for non-React callers and before the first render. */
export function getActiveTranscriptEnabled(): boolean {
  if (typeof window === "undefined") return false;
  if (activeEnabled === null) {
    const stored = readStored();
    if (!stored || !stored.enabled) {
      activeEnabled = false;
      offlineSince = null;
      return false;
    }
    if (isOfflineExpired(stored.offlineSince)) {
      activeEnabled = false;
      offlineSince = null;
      // Do not write or notify during render; clean up right after it.
      queueMicrotask(() => {
        if (activeEnabled === false) persist(false, null);
      });
      return false;
    }
    activeEnabled = true;
    offlineSince = isOnline() ? null : (stored.offlineSince ?? Date.now());
  }
  if (activeEnabled === true && !isOnline()) {
    if (offlineSince === null) {
      offlineSince = Date.now();
      queueMicrotask(() => {
        if (activeEnabled === true) persist(true, offlineSince);
      });
    } else if (isOfflineExpired(offlineSince)) {
      // Expired while the page was open/closed: fall back without notifying
      // during render; the periodic watcher or next render picks this up.
      offlineSince = null;
      activeEnabled = false;
      queueMicrotask(() => {
        if (activeEnabled === false) persist(false, null);
      });
      return false;
    }
  }
  return activeEnabled === true;
}

export function setActiveTranscriptEnabled(next: boolean): void {
  ensureWatcher();
  offlineSince = next && !isOnline() ? Date.now() : null;
  persist(next, offlineSince);
  emit(next);
}

export function useTranscriptEnabled(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  const enabled = useSyncExternalStore(
    subscribeTranscriptEnabled,
    getActiveTranscriptEnabled,
    () => false,
  );
  return { enabled, setEnabled: setActiveTranscriptEnabled };
}

// Kept visible for tests/tools that need to release the interval if needed.
export function stopTranscriptWatcher(): void {
  if (typeof window === "undefined") return;
  if (!watcherStarted) return;
  watcherStarted = false;
  window.removeEventListener("offline", handleOffline);
  window.removeEventListener("online", handleOnline);
  if (checkTimer !== null) {
    window.clearInterval(checkTimer);
    checkTimer = null;
  }
}
