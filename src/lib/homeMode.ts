/**
 * Mobile Home layout preference (Old / New / Apple).
 *
 * Mirrors `dataMode.ts`: no React import so non-React callers can read it, and
 * React subscribes through `useHomeMode`. "new" is the current MobileHome
 * layout and is the default, so existing users keep exactly what they have.
 * "old" renders the committed legacy layout from `MobileHomeOld.tsx`; "apple"
 * renders the separate Apple-inspired phone layout from `MobileHomeApple.tsx`.
 */

export type HomeMode = "old" | "new" | "apple";

export const HOME_MODE_STORAGE_KEY = "shubhu_home_mode";
export const DEFAULT_HOME_MODE: HomeMode = "new";

type Listener = (mode: HomeMode) => void;

const listeners = new Set<Listener>();
let activeMode: HomeMode | null = null;
let storageBound = false;

export function normaliseHomeMode(value: string | null | undefined): HomeMode {
  return value === "old" || value === "new" || value === "apple" ? value : DEFAULT_HOME_MODE;
}

function readStoredMode(): HomeMode {
  if (typeof window === "undefined") return DEFAULT_HOME_MODE;
  // layout.tsx writes this before React hydrates, so non-React callers get the
  // saved mode even before the first effect runs.
  const bootstrap = window.document.documentElement.getAttribute("data-home-mode");
  if (bootstrap === "old" || bootstrap === "new" || bootstrap === "apple") return bootstrap;
  try {
    return normaliseHomeMode(window.localStorage.getItem(HOME_MODE_STORAGE_KEY));
  } catch {
    return DEFAULT_HOME_MODE;
  }
}

function emit(next: HomeMode) {
  activeMode = next;
  if (typeof window !== "undefined") {
    window.document.documentElement.setAttribute("data-home-mode", next);
  }
  listeners.forEach((listener) => listener(next));
}

function onStorage(event: StorageEvent) {
  if (event.key !== HOME_MODE_STORAGE_KEY) return;
  emit(normaliseHomeMode(event.newValue));
}

/** Current mode for non-React callers, including before the first render. */
export function getActiveHomeMode(): HomeMode {
  if (activeMode === null) activeMode = readStoredMode();
  return activeMode;
}

/** React subscription. The server snapshot stays at the default for hydration. */
export function subscribeHomeMode(listener: Listener): () => void {
  listeners.add(listener);

  if (!storageBound && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
    storageBound = true;
  }

  listener(getActiveHomeMode());

  return () => {
    listeners.delete(listener);
  };
}

export function setActiveHomeMode(next: HomeMode): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(HOME_MODE_STORAGE_KEY, next);
    }
  } catch {
    // Storage can be unavailable; keep the in-memory value for this session.
  }
  emit(next);
}
