/**
 * Global connectivity manager.
 *
 * The app deliberately keeps one source of truth for "can we reach the
 * backend right now?" instead of reading navigator.onLine all over the UI:
 *  - navigator.onLine is used as an immediate hint (false => definitely offline)
 *  - a lightweight /api/health request verifies the real state when the browser
 *    claims to be online
 *  - every page subscribes through useConnectivity() and reloads its data when
 *    the state flips back to online or the user presses Retry
 *
 * Playback is never touched here: offline transitions only update UI/data
 * state, never pause or stop local/downloaded audio.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiResponseError, installOfflineRuntime } from "./offlineRuntime";

export interface ConnectivitySnapshot {
  online: boolean;
  isOnline: boolean;
  isOffline: boolean;
  /** Increments on every offline->online transition and on explicit Retry. */
  epoch: number;
  lastCheckedAt: number;
}

type Listener = () => void;

const HEALTH_URL = "/api/health";
const PROBE_TIMEOUT_MS = 4500;
const OFFLINE_POLL_MS = 8000;
const ONLINE_POLL_MS = 40000;

const listeners = new Set<Listener>();
let snapshot: ConnectivitySnapshot = {
  online: true,
  isOnline: true,
  isOffline: false,
  epoch: 0,
  lastCheckedAt: 0,
};
let probePromise: Promise<boolean> | null = null;
let monitorStarted = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let onlineTicks = 0;

function readNavigatorOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

function syncDocumentFlag() {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.shubhuOffline = snapshot.online ? "0" : "1";
}

function emit(next: Partial<ConnectivitySnapshot>, bumpEpoch = false) {
  const wasOnline = snapshot.online;
  const online = next.online ?? snapshot.online;
  const epoch = next.epoch ?? (bumpEpoch ? snapshot.epoch + 1 : snapshot.epoch);
  if (
    snapshot.online === online &&
    snapshot.epoch === epoch &&
    snapshot.lastCheckedAt === (next.lastCheckedAt ?? snapshot.lastCheckedAt)
  ) {
    return;
  }
  snapshot = {
    online,
    isOnline: online,
    isOffline: !online,
    epoch,
    lastCheckedAt: next.lastCheckedAt ?? snapshot.lastCheckedAt,
  };
  globalThis.__shubhuConnectivityOnline = online;
  try {
    syncDocumentFlag();
  } catch {
    /* ignore */
  }
  if (typeof window !== "undefined") {
    if (!wasOnline && online) {
      try {
        window.dispatchEvent(new CustomEvent("shubhu:online"));
      } catch {
        /* ignore */
      }
    }
    if (wasOnline && !online) {
      try {
        window.dispatchEvent(new CustomEvent("shubhu:offline"));
      } catch {
        /* ignore */
      }
    }
  }
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* isolate listeners */
    }
  });
}

/** Immediate (non-request) flag: false when definitely offline. */
export function isConnectivityOffline(): boolean {
  return snapshot.isOffline || !readNavigatorOnline();
}

export function getConnectivitySnapshot(): ConnectivitySnapshot {
  return snapshot;
}

export function subscribeConnectivity(listener: Listener): () => void {
  listeners.add(listener);
  ensureMonitorStarted();
  return () => {
    listeners.delete(listener);
  };
}

async function probeHealth(): Promise<boolean> {
  if (!readNavigatorOnline()) {
    emit({ online: false, lastCheckedAt: Date.now() }, false);
    return false;
  }
  if (typeof fetch !== "function") {
    emit({ online: true, lastCheckedAt: Date.now() }, false);
    return true;
  }
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer =
    controller !== null
      ? setTimeout(() => {
          try {
            controller.abort();
          } catch {
            /* ignore */
          }
        }, PROBE_TIMEOUT_MS)
      : null;
  try {
    const options: RequestInit = {
      method: "GET",
      cache: "no-store",
      signal: controller?.signal,
    };
    let res = await fetch(HEALTH_URL, options).catch((error: unknown) => {
      if (error instanceof ApiResponseError && error.status === 404) return null;
      throw error;
    });
    // The currently deployed backend predates /api/health. Empty search
    // returns a small JSON response without contacting the catalog provider.
    const legacy = !res || res.status === 404;
    if (legacy) res = await fetch("/api/search", options);
    const json = res?.ok && /\bapplication\/json\b/i.test(res.headers.get("content-type") || "")
      ? await res.json()
      : null;
    const ok = readNavigatorOnline() && (legacy ? Array.isArray(json?.tracks) : json?.ok === true);
    emit({ online: ok, lastCheckedAt: Date.now() }, false);
    return ok;
  } catch {
    // If the browser still reports a network, one failed health probe means
    // the backend is unreachable, which is what offline mode handles.
    emit({ online: false, lastCheckedAt: Date.now() }, false);
    return false;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Re-check real connectivity. Resolves true when online.
 * `force` avoids joining an in-flight probe (used by Retry).
 */
export async function checkConnectivity(options?: { force?: boolean }): Promise<boolean> {
  if (!readNavigatorOnline()) {
    emit({ online: false, lastCheckedAt: Date.now() }, false);
    return false;
  }
  if (probePromise && !options?.force) return probePromise;
  const task = probeHealth().finally(() => {
    if (probePromise === task) probePromise = null;
  });
  probePromise = task;
  return task;
}

/**
 * Explicit user Retry: re-probe and notify subscribers (bumps epoch when the
 * network comes back or when already online so pages reload fresh data).
 */
export async function retryConnection(): Promise<boolean> {
  emit({ epoch: snapshot.epoch + 1 }, false);
  const online = await checkConnectivity({ force: true });
  if (online) emit({ online: true, epoch: snapshot.epoch + 1 }, false);
  return online;
}

function schedulePoll() {
  if (typeof window === "undefined") return;
  if (pollTimer !== null) clearInterval(pollTimer);
  pollTimer = setInterval(
    () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!snapshot.online) {
        void checkConnectivity();
        return;
      }
      onlineTicks += 1;
      if (onlineTicks * OFFLINE_POLL_MS >= ONLINE_POLL_MS) {
        onlineTicks = 0;
        void checkConnectivity();
      }
    },
    OFFLINE_POLL_MS,
  );
}

function handleOnlineEvent() {
  // The OS says a network exists; verify against the actual backend.
  void checkConnectivity({ force: true });
}

function handleOfflineEvent() {
  // Instant UI response; audio that is already playing locally is untouched.
  emit({ online: false, lastCheckedAt: Date.now() }, false);
}

function handleVisibility() {
  if (typeof document !== "undefined" && document.visibilityState === "visible") {
    if (!snapshot.online) void checkConnectivity();
  }
}

let listenersBound = false;

function bindGlobalListeners() {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;
  window.addEventListener("online", handleOnlineEvent);
  window.addEventListener("offline", handleOfflineEvent);
  document.addEventListener("visibilitychange", handleVisibility);
  schedulePoll();
}

export function ensureMonitorStarted() {
  if (monitorStarted || typeof window === "undefined") return;
  monitorStarted = true;
  installOfflineRuntime();
  try {
    syncDocumentFlag();
    globalThis.__shubhuConnectivityOnline = snapshot.online;
  } catch {
    /* ignore */
  }
  bindGlobalListeners();
  // Initial verification right away (real request, not just navigator.onLine).
  void checkConnectivity();
}

// Ensure the monitor runs as soon as this module is loaded on the client.
if (typeof window !== "undefined") {
  queueMicrotask(() => ensureMonitorStarted());
}

/**
 * React binding. `online` starts true on the server and updates after mount
 * (or immediately if the store already knows better).
 */
export function useConnectivity(): {
  online: boolean;
  isOnline: boolean;
  isOffline: boolean;
  epoch: number;
  lastCheckedAt: number;
  retry: () => Promise<boolean>;
  check: () => Promise<boolean>;
} {
  const snap = useSyncExternalStore(
    subscribeConnectivity,
    getConnectivitySnapshot,
    () => ({ online: true, isOnline: true, isOffline: false, epoch: 0, lastCheckedAt: 0 }),
  );
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setHydrated(true);
    ensureMonitorStarted();
  }, []);
  // Match the server snapshot until hydrated so client markup matches SSR.
  const effectiveOnline = hydrated ? !isConnectivityOffline() && snap.online : true;
  return {
    online: effectiveOnline,
    isOnline: effectiveOnline,
    isOffline: !effectiveOnline,
    epoch: snap.epoch,
    lastCheckedAt: snap.lastCheckedAt,
    retry: retryConnection,
    check: () => checkConnectivity({ force: true }),
  };
}

/** Calls `reload` whenever connectivity is restored or Retry is pressed. */
export function useOnlineReload(reload: () => void, enabled = true) {
  const { isOffline, epoch } = useConnectivity();
  const reloadRef = useRef(reload);
  const wasOfflineRef = useRef(isOffline);
  useEffect(() => {
    reloadRef.current = reload;
  });
  useEffect(() => {
    const cameBack = wasOfflineRef.current && !isOffline;
    wasOfflineRef.current = isOffline;
    if (!enabled) return;
    if (!isOffline && cameBack) {
      reloadRef.current();
    }
  }, [enabled, isOffline, epoch]);
}

declare global {
  interface Window {
    __shubhuConnectivityOnline?: boolean;
  }
  // eslint-disable-next-line no-var
  var __shubhuConnectivityOnline: boolean | undefined;
}
