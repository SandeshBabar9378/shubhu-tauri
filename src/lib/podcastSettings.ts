/**
 * Device-level feature visibility.
 *
 * `podcastsEnabled` is opt-in: most listeners don't use podcasts, so the
 * sidebar entry and podcast search results stay hidden until the user
 * turns Podcasts on in Settings. Library is intentionally NOT gated by
 * this — saved podcasts and the Podcasts library section/filter stay
 * available either way, so turning the feature off never deletes or
 * hides anything the user already saved.
 *
 * Follows the tiny external-store pattern used by `homeMode.ts` /
 * `settingsFeedback.ts`: readable from non-React code, subsribed to
 * from React through `usePodcastsEnabled`.
 */

export const PODCASTS_STORAGE_KEY = "shubhu_podcasts_enabled";
export const DEFAULT_PODCASTS_ENABLED = false;

type Listener = (enabled: boolean) => void;

const listeners = new Set<Listener>();
let activeEnabled: boolean | null = null;
let storageBound = false;

function readStoredEnabled(): boolean {
  if (typeof window === "undefined") return DEFAULT_PODCASTS_ENABLED;
  try {
    return window.localStorage.getItem(PODCASTS_STORAGE_KEY) === "true";
  } catch {
    return DEFAULT_PODCASTS_ENABLED;
  }
}

function emit(next: boolean) {
  activeEnabled = next;
  listeners.forEach((listener) => listener(next));
}

function onStorage(event: StorageEvent) {
  if (event.key !== PODCASTS_STORAGE_KEY) return;
  emit(event.newValue === "true");
}

/** Current value for non-React callers, including before the first render. */
export function getActivePodcastsEnabled(): boolean {
  if (activeEnabled === null) activeEnabled = readStoredEnabled();
  return activeEnabled;
}

/** React subscription. The server snapshot stays at the default (off). */
export function subscribePodcastsEnabled(listener: Listener): () => void {
  listeners.add(listener);

  if (!storageBound && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
    storageBound = true;
  }

  listener(getActivePodcastsEnabled());

  return () => {
    listeners.delete(listener);
  };
}

export function setActivePodcastsEnabled(next: boolean): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(PODCASTS_STORAGE_KEY, next ? "true" : "false");
    }
  } catch {
    // Storage can be unavailable; keep the in-memory value for this session.
  }
  emit(next);
}
