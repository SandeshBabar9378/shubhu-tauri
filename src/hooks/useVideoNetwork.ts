"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/**
 * Network rule for video mode:
 *   wifi   — only when on Wi-Fi / ethernet
 *   mobile — only when on cellular data
 *   any    — on both (default)
 */
export type VideoNetworkPreference = "wifi" | "mobile" | "any";

export const VIDEO_NETWORK_STORAGE_KEY = "shubhu_video_network";
export const VIDEO_NETWORK_EVENT = "shubhu:video-network";
export const DEFAULT_VIDEO_NETWORK_PREFERENCE: VideoNetworkPreference = "any";

type Listener = (preference: VideoNetworkPreference) => void;

const listeners = new Set<Listener>();
let activePreference: VideoNetworkPreference | null = null;
let eventsBound = false;
let hydrated = false;

function normalise(value: string | null | undefined): VideoNetworkPreference {
  return value === "wifi" || value === "mobile" || value === "any"
    ? value
    : DEFAULT_VIDEO_NETWORK_PREFERENCE;
}

function readStored(): VideoNetworkPreference {
  if (typeof window === "undefined" || !hydrated) return DEFAULT_VIDEO_NETWORK_PREFERENCE;
  try {
    const stored = window.localStorage.getItem(VIDEO_NETWORK_STORAGE_KEY);
    if (stored === "wifi" || stored === "mobile" || stored === "any") return stored;
  } catch {
    // Ignore storage errors.
  }
  return DEFAULT_VIDEO_NETWORK_PREFERENCE;
}

function apply(next: VideoNetworkPreference) {
  activePreference = next;
  listeners.forEach((listener) => listener(next));
}

function syncFromStorage() {
  apply(readStored());
}

function bindWindowEvents() {
  if (eventsBound || typeof window === "undefined") return;
  window.addEventListener("storage", (event) => {
    if (event.key === VIDEO_NETWORK_STORAGE_KEY) syncFromStorage();
  });
  window.addEventListener(VIDEO_NETWORK_EVENT, syncFromStorage);
  eventsBound = true;
}

export function getActiveVideoNetworkPreference(): VideoNetworkPreference {
  if (!hydrated) return DEFAULT_VIDEO_NETWORK_PREFERENCE;
  if (activePreference === null) activePreference = readStored();
  return activePreference;
}

export function subscribeVideoNetwork(listener: Listener): () => void {
  listeners.add(listener);
  bindWindowEvents();
  return () => {
    listeners.delete(listener);
  };
}

export function setActiveVideoNetworkPreference(next: VideoNetworkPreference): void {
  hydrated = true;
  const value = normalise(next);
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(VIDEO_NETWORK_STORAGE_KEY, value);
    }
  } catch {
    // Ignore storage errors.
  }
  if (typeof window !== "undefined") {
    apply(value);
    window.dispatchEvent(new CustomEvent(VIDEO_NETWORK_EVENT, { detail: value }));
  } else {
    apply(value);
  }
}

export function useVideoNetworkPreference(): {
  preference: VideoNetworkPreference;
  setPreference: (preference: VideoNetworkPreference) => void;
} {
  useEffect(() => {
    hydrated = true;
    syncFromStorage();
  }, []);

  const preference = useSyncExternalStore(
    subscribeVideoNetwork,
    getActiveVideoNetworkPreference,
    () => DEFAULT_VIDEO_NETWORK_PREFERENCE,
  );

  const setPreference = useCallback(
    (next: VideoNetworkPreference) => setActiveVideoNetworkPreference(next),
    [],
  );

  return { preference, setPreference };
}

type ConnectionLike = {
  type?: string;
  effectiveType?: string;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
};

function readConnection(): { online: boolean; kind: "wifi" | "mobile" | "unknown" } {
  if (typeof window === "undefined") return { online: true, kind: "unknown" };
  const online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
  const connection = (navigator as Navigator & { connection?: ConnectionLike }).connection;
  const rawType = (connection?.type || "").toLowerCase();
  let kind: "wifi" | "mobile" | "unknown" = "unknown";
  if (rawType === "wifi" || rawType === "ethernet" || rawType === "wimax") kind = "wifi";
  else if (rawType === "cellular") kind = "mobile";
  else if (rawType === "none") kind = "unknown";
  else if (connection?.effectiveType) kind = "mobile";
  return { online, kind };
}

/** Whether video mode is allowed on the current connection for this preference. */
export function useVideoNetworkGate(preference: VideoNetworkPreference): {
  allowed: boolean;
  connection: "wifi" | "mobile" | "unknown";
  online: boolean;
} {
  const [state, setState] = useState(() => readConnection());

  useEffect(() => {
    if (typeof window === "undefined") return;
    const update = () => setState(readConnection());
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    const connection = (navigator as Navigator & { connection?: ConnectionLike }).connection;
    connection?.addEventListener?.("change", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      connection?.removeEventListener?.("change", update);
    };
  }, []);

  let allowed = state.online;
  if (allowed && preference === "wifi" && state.kind === "mobile") allowed = false;
  if (allowed && preference === "mobile" && state.kind === "wifi") allowed = false;

  return { allowed, connection: state.kind, online: state.online };
}
