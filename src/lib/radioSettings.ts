/**
 * Desktop-only visibility switch for Radio.
 *
 * Mirrors `podcastSettings.ts`: the desktop Settings page has a "Radio" toggle
 * (off by default). When on, the left sidebar shows the Radio entry. The phone
 * dock always keeps its Radio tab; this preference never touches phone nav.
 */

export const RADIO_SETTINGS_STORAGE_KEY = "shubhu_radio_enabled";
export const DEFAULT_RADIO_ENABLED = false;

type Listener = (enabled: boolean) => void;

const listeners = new Set<Listener>();
let activeEnabled: boolean | null = null;
let storageBound = false;

function readStoredEnabled(): boolean {
  if (typeof window === "undefined") return DEFAULT_RADIO_ENABLED;
  try {
    return window.localStorage.getItem(RADIO_SETTINGS_STORAGE_KEY) === "true";
  } catch {
    return DEFAULT_RADIO_ENABLED;
  }
}

function emit(next: boolean) {
  activeEnabled = next;
  listeners.forEach((listener) => listener(next));
}

function onStorage(event: StorageEvent) {
  if (event.key !== RADIO_SETTINGS_STORAGE_KEY) return;
  emit(event.newValue === "true");
}

/** Current value for non-React callers, including before the first render. */
export function getActiveRadioEnabled(): boolean {
  if (activeEnabled === null) activeEnabled = readStoredEnabled();
  return activeEnabled;
}

/** React subscription. The server snapshot stays at the default (off). */
export function subscribeRadioEnabled(listener: Listener): () => void {
  listeners.add(listener);

  if (!storageBound && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
    storageBound = true;
  }

  listener(getActiveRadioEnabled());

  return () => {
    listeners.delete(listener);
  };
}

export function setActiveRadioEnabled(next: boolean): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(RADIO_SETTINGS_STORAGE_KEY, next ? "true" : "false");
    }
  } catch {
    // Storage can be unavailable; keep the in-memory value for this session.
  }
  emit(next);
}

/**
 * Phone-only switch for Radio stations in the Search page.
 *
 * Phone always keeps its Radio tab in the bottom dock. This switch only
 * controls whether the Search page shows a Radio stations shelf. Default off.
 * Laptop ignores this value and reuses the desktop Radio switch above.
 */
export const RADIO_SEARCH_STORAGE_KEY = "shubhu_radio_search_enabled";
export const DEFAULT_RADIO_SEARCH_ENABLED = false;

const searchListeners = new Set<Listener>();
let activeSearchEnabled: boolean | null = null;
let searchStorageBound = false;

function readStoredSearchEnabled(): boolean {
  if (typeof window === "undefined") return DEFAULT_RADIO_SEARCH_ENABLED;
  try {
    return window.localStorage.getItem(RADIO_SEARCH_STORAGE_KEY) === "true";
  } catch {
    return DEFAULT_RADIO_SEARCH_ENABLED;
  }
}

function emitSearch(next: boolean) {
  activeSearchEnabled = next;
  searchListeners.forEach((listener) => listener(next));
}

function onSearchStorage(event: StorageEvent) {
  if (event.key !== RADIO_SEARCH_STORAGE_KEY) return;
  emitSearch(event.newValue === "true");
}

/** Current value for non-React callers, including before the first render. */
export function getActiveRadioSearchEnabled(): boolean {
  if (activeSearchEnabled === null) activeSearchEnabled = readStoredSearchEnabled();
  return activeSearchEnabled;
}

/** React subscription. The server snapshot stays at the default (off). */
export function subscribeRadioSearchEnabled(listener: Listener): () => void {
  searchListeners.add(listener);

  if (!searchStorageBound && typeof window !== "undefined") {
    window.addEventListener("storage", onSearchStorage);
    searchStorageBound = true;
  }

  listener(getActiveRadioSearchEnabled());

  return () => {
    searchListeners.delete(listener);
  };
}

export function setActiveRadioSearchEnabled(next: boolean): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(RADIO_SEARCH_STORAGE_KEY, next ? "true" : "false");
    }
  } catch {
    // Storage can be unavailable; keep the in-memory value for this session.
  }
  emitSearch(next);
}
