/**
 * Download storage permission + destination helper.
 *
 * Android 10+ publishes app-created audio through MediaStore and needs no
 * storage permission, so downloads never show a permission dialog there.
 * Android 8/9 need WRITE_EXTERNAL_STORAGE; that dialog is requested only when
 * the user starts a download, and an approved result continues the download
 * automatically.
 */

import { useSyncExternalStore } from "react";

export interface DownloadPermissionStatus {
  ok?: boolean;
  sdk?: number;
  required?: boolean;
  granted?: boolean;
  permission?: string;
  status?: string;
  canRequest?: boolean;
  canOpenSettings?: boolean;
  folder?: string;
  message?: string;
}

interface DownloadPermissionBridge {
  getDownloadPermissionStatus?(): string;
  requestDownloadPermission?(): string;
}

export type DownloadPlatform = "android" | "windows" | "web";

export interface DownloadPermissionSnapshot {
  platform: DownloadPlatform;
  status: DownloadPermissionStatus | null;
  checked: boolean;
}

interface PermissionResult {
  ok: boolean;
  error?: string;
}

function getBridge(): DownloadPermissionBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { ShubhuNative?: DownloadPermissionBridge }).ShubhuNative;
  if (!bridge || typeof bridge.getDownloadPermissionStatus !== "function") return null;
  return bridge;
}

function detectPlatform(): DownloadPlatform {
  if (typeof window === "undefined") return "web";
  if (getBridge()) return "android";
  if ("__TAURI_INTERNALS__" in window) return "windows";
  return "web";
}

function parse(raw: unknown): DownloadPermissionStatus | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as DownloadPermissionStatus;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

const SERVER_SNAPSHOT: DownloadPermissionSnapshot = {
  platform: "web",
  status: null,
  checked: false,
};

let current: DownloadPermissionSnapshot = SERVER_SNAPSHOT;
const listeners = new Set<() => void>();
let callbackInstalled = false;
const pending = new Set<(result: PermissionResult) => void>();

function emit() {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* isolate */
    }
  });
}

function setSnapshot(next: DownloadPermissionSnapshot) {
  current = next;
  emit();
}

function settlePending(status: DownloadPermissionStatus) {
  if (!status || status.status === "requesting") return;
  const granted = Boolean(status.granted);
  const result: PermissionResult = granted
    ? { ok: true }
    : { ok: false, error: status.message || "Storage permission not granted." };
  const waiting = Array.from(pending);
  pending.clear();
  waiting.forEach((resolve) => resolve(result));
}

function installCallback() {
  if (callbackInstalled || typeof window === "undefined") return;
  callbackInstalled = true;
  const w = window as unknown as {
    __shubhuDownloadPermission?: (payload: string | DownloadPermissionStatus) => void;
  };
  w.__shubhuDownloadPermission = (payload) => {
    const parsed = parse(payload);
    if (!parsed) return;
    setSnapshot({ platform: detectPlatform(), status: parsed, checked: true });
    settlePending(parsed);
  };
}

/** Reads the live status from the Android bridge. Safe to call repeatedly. */
export function refreshDownloadPermission(): DownloadPermissionStatus | null {
  const bridge = getBridge();
  const platform = detectPlatform();
  if (!bridge) {
    setSnapshot({ platform, status: null, checked: platform !== "web" });
    return null;
  }
  installCallback();
  try {
    const parsed = parse(bridge.getDownloadPermissionStatus?.());
    if (parsed) {
      setSnapshot({ platform: "android", status: parsed, checked: true });
      settlePending(parsed);
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getDownloadPermissionSnapshot(): DownloadPermissionSnapshot {
  return current;
}

export function subscribeDownloadPermission(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDownloadPermissionSnapshot(): DownloadPermissionSnapshot {
  return useSyncExternalStore(
    subscribeDownloadPermission,
    getDownloadPermissionSnapshot,
    () => SERVER_SNAPSHOT,
  );
}

/**
 * Called right before a download starts. Returns { ok: true } when no
 * permission is needed or it is already granted. When the platform needs a
 * dialog, it shows Android's own permission dialog and resolves from its
 * answer, so an approval continues the same download without another tap.
 */
export function ensureDownloadPermission(): Promise<PermissionResult> {
  const bridge = getBridge();
  if (!bridge) return Promise.resolve({ ok: true });
  installCallback();
  const status = refreshDownloadPermission();
  if (!status) return Promise.resolve({ ok: true });
  if (!status.required || status.granted) return Promise.resolve({ ok: true });
  if (status.status === "permanently_denied") {
    try {
      bridge.requestDownloadPermission?.();
    } catch {
      /* native dialog is best effort */
    }
    return Promise.resolve({
      ok: false,
      error: status.message || "Storage permission is blocked. Allow it in Android Settings.",
    });
  }
  return new Promise<PermissionResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: PermissionResult) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      pending.delete(finish);
      resolve(result);
    };
    timer = setTimeout(() => {
      finish({ ok: false, error: "Storage permission request timed out." });
    }, 120_000);
    pending.add(finish);
    try {
      const parsed = parse(bridge.requestDownloadPermission?.());
      if (parsed) {
        setSnapshot({ platform: "android", status: parsed, checked: true });
        if (parsed.status !== "requesting") {
          finish(
            parsed.granted
              ? { ok: true }
              : { ok: false, error: parsed.message || "Storage permission not granted." },
          );
        }
      }
    } catch {
      finish({ ok: false, error: "Could not request storage permission." });
    }
  });
}

/**
 * Text for the read-only Settings > Downloads row. Never claims the public
 * folder when the platform cannot write there.
 */
export function downloadLocationLabel(snapshot: DownloadPermissionSnapshot): string {
  const { platform, status } = snapshot;
  if (platform === "android") {
    if (!status) return "Checking storage…";
    if (status.required && !status.granted) {
      return status.status === "permanently_denied"
        ? "Storage permission blocked in Android Settings"
        : "Storage permission not granted";
    }
    return status.folder || "Internal Storage/Music/Shubhu/Downloads";
  }
  if (platform === "windows") return "Inside Shubhu app storage (Windows)";
  return "Inside app storage";
}
