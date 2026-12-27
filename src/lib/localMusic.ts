/**
 * Native local-music (MediaStore) integration.
 *
 * The newer Android shell exposes a synchronous JS bridge (`window.ShubhuNative`)
 * plus callbacks (`window.__shubhuLocalSongs`, `window.__shubhuAudioPermission`).
 * This module wraps those in one typed API and a small shared store so Home,
 * Search, Library, Settings and the player all read the same scanned songs.
 *
 * The native scanner returns content:// URIs. Those are played directly by
 * ExoPlayer — files are never copied into IndexedDB or app storage.
 */

import type { Track } from "@/lib/types";
import { useSyncExternalStore } from "react";

export type AudioPermissionStatus =
  | "not_requested"
  | "requesting"
  | "granted"
  | "denied"
  | "permanently_denied"
  | "revoked"
  | string;

export interface AudioPermissionPayload {
  ok?: boolean;
  granted?: boolean;
  status?: AudioPermissionStatus;
  permission?: string;
  canRequest?: boolean;
  shouldShowRationale?: boolean;
  canOpenSettings?: boolean;
  message?: string;
  error?: string;
}

export interface NativeLocalSong {
  id: number | string;
  mediaId?: number;
  title: string;
  artist: string;
  album: string;
  albumId?: number;
  durationMs?: number;
  fileSize?: number;
  size?: number;
  mimeType?: string;
  displayName?: string;
  relativePath?: string;
  contentUri: string;
  dateModified?: number;
  dateModifiedMs?: number;
  albumArtwork?: string | null;
  isMusic?: boolean;
  source?: string;
}

export interface LocalScanResult {
  ok: boolean;
  granted: boolean;
  count?: number;
  songs: NativeLocalSong[];
  scannedAt?: number;
  scanDurationMs?: number;
  permission?: string;
  sdk?: number;
  source?: string;
  errorCode?: string;
  error?: string;
}

export interface NativeStorageStatus {
  ok: boolean;
  sdk?: number;
  targetSdk?: number;
  granted?: boolean;
  status?: string;
  permission?: AudioPermissionPayload;
  scanner?: { available?: boolean; lastScanAt?: number; lastCount?: number };
  rootFolder?: string;
  androidFolder?: string;
  downloadsFolder?: string;
  publicStorage?: { ok?: boolean; status?: string; [key: string]: unknown };
  error?: string;
  [key: string]: unknown;
}

interface ShubhuNativeLocalBridge {
  initialize?(): string;
  checkAudioPermission?(): string;
  requestAudioPermission?(): string;
  openAudioPermissionSettings?(): string;
  scanLocalMusic?(): string;
  rescanLocalMusic?(): string;
  getStorageStatus?(): string;
  getLastScanResult?(): string;
  exportDownloadedAudio?(
    trackId: string,
    title: string,
    category: string,
    folder?: string | null,
    mimeType?: string | null,
  ): string;
  publicStorageStatus?(): string;
  requestPublicStorageAccess?(): string;
  openNotificationSettings?(): string;
}

function getBridge(): ShubhuNativeLocalBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { ShubhuNative?: ShubhuNativeLocalBridge }).ShubhuNative;
  return bridge ?? null;
}

export function isNativeLocalMusicAvailable(): boolean {
  const bridge = getBridge();
  return Boolean(
    bridge &&
      (typeof bridge.scanLocalMusic === "function" || typeof bridge.getStorageStatus === "function"),
  );
}

function parseJson<T>(raw: unknown): T | null {
  if (typeof raw !== "string") {
    return (raw as T) ?? null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// ── Shared store ───────────────────────────────────────────────────────────

export interface LocalMusicSnapshot {
  ready: boolean;
  localAvailable: boolean;
  permissionStatus: AudioPermissionStatus;
  granted: boolean;
  songs: NativeLocalSong[];
  scannedAt: number;
  lastError: string | null;
}

type StoreListener = () => void;
const storeListeners = new Set<StoreListener>();

let snapshot: LocalMusicSnapshot = {
  ready: false,
  localAvailable: false,
  permissionStatus: "not_requested",
  granted: false,
  songs: [],
  scannedAt: 0,
  lastError: null,
};

const serverSnapshot = snapshot;

function emitLocal(next: Partial<LocalMusicSnapshot>) {
  snapshot = { ...snapshot, ...next };
  storeListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* isolate */
    }
  });
}

export function getLocalMusicSnapshot(): LocalMusicSnapshot {
  return snapshot;
}

export function subscribeLocalMusic(listener: StoreListener): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

export function useLocalMusic() {
  return useSyncExternalStore(subscribeLocalMusic, getLocalMusicSnapshot, () => serverSnapshot);
}

function applyScanResult(result: LocalScanResult | null) {
  if (!result) return;
  const songs = result.granted && Array.isArray(result.songs)
    ? result.songs.filter((song) => song?.contentUri?.startsWith("content://media/"))
    : [];
  emitLocal({
    ready: true,
    localAvailable: isNativeLocalMusicAvailable(),
    granted: Boolean(result.granted),
    permissionStatus: result.granted
      ? "granted"
      : snapshot.permissionStatus === "not_requested" && !result.ok
        ? snapshot.permissionStatus
        : snapshot.permissionStatus,
    songs,
    scannedAt: result.scannedAt || Date.now(),
    lastError: result.ok ? null : result.error || null,
  });
}

function applyPermission(payload: AudioPermissionPayload | null) {
  if (!payload) return;
  const status = payload.status;
  let granted = Boolean(payload.granted);
  if (!status && typeof granted !== "boolean") return;
  const derivedGranted = status ? status === "granted" : granted;
  emitLocal({
    ready: true,
    localAvailable: isNativeLocalMusicAvailable(),
    granted: derivedGranted,
    permissionStatus: status || (derivedGranted ? "granted" : snapshot.permissionStatus),
    ...(!derivedGranted ? { songs: [] } : {}),
  });
  if (derivedGranted && snapshot.songs.length === 0) {
    // Permission just arrived; load the cached/current scan.
    const last = readLastScan();
    if (last) applyScanResult(last);
  }
}

let callbacksInstalled = false;
let initialized = false;

function installWindowCallbacks() {
  if (callbacksInstalled || typeof window === "undefined") return;
  callbacksInstalled = true;
  const w = window as unknown as {
    __shubhuLocalSongs?: (json: string | LocalScanResult) => void;
    __shubhuAudioPermission?: (json: string | AudioPermissionPayload) => void;
    __shubhuStorageStatus?: (json: string | NativeStorageStatus) => void;
  };
  w.__shubhuLocalSongs = (payload) => {
    const parsed = parseJson<LocalScanResult>(payload);
    if (parsed) applyScanResult(parsed);
  };
  w.__shubhuAudioPermission = (payload) => {
    const parsed = parseJson<AudioPermissionPayload>(payload);
    if (parsed) applyPermission(parsed);
  };
  w.__shubhuStorageStatus = (payload) => {
    const parsed = parseJson<NativeStorageStatus>(payload);
    if (parsed) emitLocal({ ready: true, lastError: parsed.ok ? null : parsed.error || null });
  };
}

/** Call once on the client; restores cached scan + permission state. */
export async function initLocalMusic(): Promise<void> {
  installWindowCallbacks();
  const localAvailable = isNativeLocalMusicAvailable();
  if (!initialized) initialized = true;
  if (!localAvailable) {
    emitLocal({ ready: true, localAvailable: false });
    return;
  }
  const bridge = getBridge();
  try {
    bridge?.initialize?.();
  } catch {
    /* ignore */
  }
  const status = checkAudioPermissionNative();
  if (status) applyPermission(status);
  const storage = getStorageStatusNative();
  if (storage?.permission) {
    applyPermission({
      ...storage.permission,
      granted: storage.granted ?? storage.permission.granted,
      status: storage.permission.status ?? storage.status,
    });
  }
  const last = readLastScan();
  if (last) {
    applyScanResult(last);
  } else if (snapshot.granted) {
    // No cached result yet: ask the native scanner (cached/MediaStore).
    scanLocalMusicNative(false);
  } else {
    emitLocal({ ready: true, localAvailable: true });
  }
}

// ── Native calls ───────────────────────────────────────────────────────────

export function checkAudioPermissionNative(): AudioPermissionPayload | null {
  const bridge = getBridge();
  if (!bridge?.checkAudioPermission) return null;
  try {
    return parseJson<AudioPermissionPayload>(bridge.checkAudioPermission());
  } catch {
    return null;
  }
}

export function requestAudioPermissionNative(): AudioPermissionPayload | null {
  const bridge = getBridge();
  if (!bridge?.requestAudioPermission) return null;
  try {
    const parsed = parseJson<AudioPermissionPayload>(bridge.requestAudioPermission());
    if (parsed) applyPermission(parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function openAudioPermissionSettingsNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.openAudioPermissionSettings) return false;
  try {
    const parsed = parseJson<{ ok?: boolean }>(bridge.openAudioPermissionSettings());
    return Boolean(parsed?.ok);
  } catch {
    return false;
  }
}

export function readLastScan(): LocalScanResult | null {
  const bridge = getBridge();
  if (!bridge?.getLastScanResult) return null;
  try {
    return parseJson<LocalScanResult>(bridge.getLastScanResult());
  } catch {
    return null;
  }
}

/** Runs the MediaStore scan/refresh through the native bridge. */
export function scanLocalMusicNative(force = false): LocalScanResult | null {
  const bridge = getBridge();
  if (!bridge) return null;
  try {
    const raw = force
      ? bridge.rescanLocalMusic?.() ?? bridge.scanLocalMusic?.()
      : bridge.scanLocalMusic?.() ?? bridge.rescanLocalMusic?.();
    const result = parseJson<LocalScanResult>(raw);
    if (result) {
      applyScanResult(result);
      if (!result.granted) {
        // A failed scan usually means the permission changed.
        const perm = checkAudioPermissionNative();
        if (perm) applyPermission(perm);
      }
    }
    return result;
  } catch (err) {
    emitLocal({ ready: true, lastError: err instanceof Error ? err.message : "Local scan failed" });
    return null;
  }
}

export function getStorageStatusNative(): NativeStorageStatus | null {
  const bridge = getBridge();
  if (!bridge?.getStorageStatus) return null;
  try {
    return parseJson<NativeStorageStatus>(bridge.getStorageStatus());
  } catch {
    return null;
  }
}

export function openNotificationSettingsNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.openNotificationSettings) return false;
  try {
    return Boolean(parseJson<{ ok?: boolean }>(bridge.openNotificationSettings())?.ok);
  } catch {
    return false;
  }
}

export interface ExportDownloadResult {
  ok: boolean;
  existing?: boolean;
  uri?: string;
  relativePath?: string;
  displayName?: string;
  publicPath?: string;
  bytes?: number;
  mimeType?: string;
  error?: string;
}

/**
 * Copies an already-downloaded offline audio file into public
 * Music/Shubhu/<category>/ via MediaStore. Never overwrites an existing file.
 */
export function exportDownloadedAudioNative(
  trackId: string,
  title: string,
  category: string,
  folder?: string | null,
  mimeType?: string | null,
): ExportDownloadResult | null {
  const bridge = getBridge();
  if (!bridge?.exportDownloadedAudio) return null;
  try {
    const parsed = parseJson<ExportDownloadResult>(
      bridge.exportDownloadedAudio(trackId, title, category, folder ?? null, mimeType ?? null),
    );
    return parsed;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Export failed" };
  }
}

export function publicStorageStatusNative(): { ok?: boolean; status?: string } | null {
  const bridge = getBridge();
  if (!bridge?.publicStorageStatus) return null;
  try {
    return parseJson(bridge.publicStorageStatus());
  } catch {
    return null;
  }
}

// ── Mapping native songs to app Tracks ─────────────────────────────────────

export const LOCAL_TRACK_PREFIX = "local:";

export function localTrackId(song: NativeLocalSong): string {
  return `${LOCAL_TRACK_PREFIX}${song.mediaId ?? song.id}`;
}

export function isLocalTrackId(id: string | undefined | null): boolean {
  return typeof id === "string" && id.startsWith(LOCAL_TRACK_PREFIX);
}

export function isLocalTrack(track: Track | null | undefined): boolean {
  if (!track) return false;
  const candidate = track as Track & { contentUri?: string; localUri?: string; source?: string; isLocal?: boolean };
  return Boolean(
    candidate.isLocal ||
      candidate.source === "mediastore" ||
      candidate.contentUri ||
      candidate.localUri ||
      isLocalTrackId(candidate.id),
  );
}

export function getTrackContentUri(track: Track | null | undefined): string | null {
  if (!track) return null;
  const candidate = track as Track & { contentUri?: string; localUri?: string };
  const uri = candidate.contentUri || candidate.localUri;
  return typeof uri === "string" && uri.startsWith("content://media/") ? uri : null;
}

export function nativeSongToTrack(song: NativeLocalSong): Track {
  const durationMs = Number(song.durationMs || 0);
  const artwork = song.albumArtwork ? String(song.albumArtwork) : "";
  // Use a content:// artwork URL when the device reported an album-art id.
  const coverUrl = artwork || "/placeholder.svg";
  return {
    id: localTrackId(song),
    title: song.title || song.displayName || "Unknown Title",
    artist: song.artist || "Unknown Artist",
    album: song.album || "Unknown Album",
    coverUrl,
    duration: durationMs > 0 ? Math.round(durationMs / 1000) : 0,
    contentUri: song.contentUri,
    source: "mediastore",
  };
}

export function getLocalTracksFromSnapshot(snap: LocalMusicSnapshot = snapshot): Track[] {
  return snap.songs.map(nativeSongToTrack);
}

export function searchLocalTracks(
  tracks: Track[],
  query: string,
  limit = 40,
): Track[] {
  const q = query.trim().toLowerCase();
  if (!q) return tracks.slice(0, limit);
  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: { track: Track; score: number }[] = [];
  for (const track of tracks) {
    const title = (track.title || "").toLowerCase();
    const artist = (track.artist || "").toLowerCase();
    const album = (track.album || "").toLowerCase();
    const haystack = `${title} ${artist} ${album}`;
    if (!tokens.every((token) => haystack.includes(token))) continue;
    let score = 10;
    if (title.startsWith(q)) score += 8;
    else if (title.includes(q)) score += 5;
    if (artist.includes(q)) score += 3;
    if (album.includes(q)) score += 1;
    scored.push({ track, score });
  }
  scored.sort((a, b) => b.score - a.score || a.track.title.localeCompare(b.track.title));
  return scored.slice(0, limit).map((item) => item.track);
}

/** Stable content-based dedupe key for local/MediaStore tracks. */
export function localDedupeKey(track: Track): string {
  const contentUri = getTrackContentUri(track);
  if (contentUri) return `uri:${contentUri}`;
  const normalise = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  return `meta:${normalise(track.title || "")}|${normalise(track.artist || "")}|${normalise(track.album || "")}|${track.duration || 0}`;
}
