/**
 * Central Download Manager (mobile only).
 *
 * Real behaviour only — there is no simulated progress:
 *  - `fetch` retrieves the actual audio bytes from the legal provider,
 *  - progress is reported from bytes received vs Content-Length,
 *  - the complete Blob is written through the single audio storage adapter,
 *  - a job is marked completed only after the Blob is durably stored.
 *
 * The manager owns queueing, concurrency, cancellation, retries, duplicate
 * prevention, offline/online state, batch outcomes and error classification.
 * React state is a subscription in PlayerContext; this module has no React
 * dependency. A future Capacitor Filesystem adapter replaces only
 * AudioStorageAdapter in audioStorage.ts.
 */

import { matchesResumeResponse, publicPublishOutcome, resumableResponse } from "./downloadOutcome";
import { requestDownloadsOpen } from "./shellNavigation";
import { buildDownloadNotificationPayload } from "./downloadNotification";
import type { Track } from "./types";
import { getActiveAudioQuality } from "@/lib/audioQuality";
import type { StreamQuality } from "./ytStream";
import { audioStorage, isQuotaExceededError, partialDownloadStorage, updateAudioMetadata, type DownloadPublicStorage, type PartialDownload, type StoredAudioRecord } from "./audioStorage";
import { isValidVideoId } from "@/lib/videoId";
import {
  getDownloadTestFileSize,
  isDownloadTestTrack,
  isDownloadTestTrackId,
  resolveDownloadSource,
  type DownloadSource,
} from "./testDownloadProvider";
import { isDownloadLyricsWithSongsEnabled } from "@/lib/lyrics/offlineLyricsPrefs";
import {
  deleteLyricsSidecarForCopy,
  downloadMissingLyricsForRecords,
  removeOfflineLyricsLocal,
  saveLyricsForDownloadedTrack,
  type MissingLyricsSummary,
} from "@/lib/lyrics/offlineLyricsClient";

export const YOUTUBE_DOWNLOAD_SOURCE_ID = "youtube";

/**
 * Resolves where a track's downloadable bytes come from. Test fixtures use
 * their bundled file; YouTube tracks use the same-origin server relay so the
 * WebView never has to fetch a CORS-blocked googlevideo URL directly.
 */
export function resolveTrackDownloadSource(track: Track): DownloadSource | null {
  const bundled = resolveDownloadSource(track);
  if (bundled) return bundled;

  const videoId = track.youtubeId || (isValidVideoId(track.id) ? track.id : undefined);
  if (!videoId || !isValidVideoId(videoId)) return null;

  const quality = (track as Track & { quality?: StreamQuality }).quality ?? "medium";
  return {
    url: `/api/download?videoId=${encodeURIComponent(videoId)}&quality=${encodeURIComponent(quality)}`,
    mimeType: "audio/mp4",
    expectedSize: track.fileSize ?? 0,
    sourceId: YOUTUBE_DOWNLOAD_SOURCE_ID,
    label: "YouTube audio",
  };
}

export type DownloadStatus =
  | "queued"
  | "downloading"
  | "paused"
  | "waiting-network"
  | "publishing"
  | "completed"
  | "failed"
  | "cancelled"
  | "unavailable";

export type DownloadGroupKind = "album" | "playlist" | "podcast";

export interface DownloadGroupInfo {
  kind: DownloadGroupKind;
  /** Stable group id, e.g. "playlist:abc" or "album:xyz". */
  id: string;
  title: string;
  /** Optional starting position of the first track in the group. */
  index?: number;
  total?: number;
  /** Collection metadata, stored by the collection registry (never in audio). */
  artworkUrl?: string;
  author?: string;
  description?: string;
}

export interface DownloadJob {
  id: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  duration: number;
  publicStorage?: DownloadPublicStorage;
  status: DownloadStatus;
  /** Bytes received so far. Real, from the stream. */
  loaded: number;
  /** Expected total bytes (Content-Length/provider hint); 0 if unknown. */
  total: number;
  error?: string;
  groupKind?: DownloadGroupKind;
  groupId?: string;
  groupIds?: string[];
  groupTitle?: string;
  groupIndex?: number;
  groupTotal?: number;
  batchId?: string;
  startedAt?: number;
  finishedAt?: number;
  /** Original source fields are retained so retry never loses provenance. */
  previewUrl?: string;
  downloadUrl?: string;
  downloadMimeType?: string;
  fileSize?: number;
  source?: string;
  isTest?: boolean;
  isPodcast?: boolean;
  youtubeId?: string;
  /** Data mode captured when this download was queued. */
  quality?: StreamQuality;
  retryCount?: number;
  retryAt?: number;
}

/** A single enqueue call. A batch is only successful when no track failed. */
export interface DownloadBatch {
  id: string;
  kind?: DownloadGroupKind;
  title: string;
  total: number;
  queued: number;
  duplicates: number;
  completed: number;
  failed: number;
  cancelled: number;
  unavailable: number;
  done: boolean;
  successful: boolean;
  startedAt: number;
  finishedAt?: number;
}

export interface DownloadRecordMeta {
  id: string;
  title?: string;
  artist?: string;
  album?: string;
  coverUrl?: string;
  localArtwork?: string;
  duration?: number;
  durationMeasured?: boolean;
  publicStorage?: DownloadPublicStorage;
  publicCopies?: Record<string, DownloadPublicStorage>;
  playable?: boolean;
  size: number;
  savedAt: number;
  sourceId?: string;
  youtubeId?: string;
  isPodcast?: boolean;
  groupKind?: DownloadGroupKind;
  groupId?: string;
  groupTitle?: string;
  groupIndex?: number;
  groupTotal?: number;
  quality?: StreamQuality;
}

export interface DownloadSnapshot {
  jobs: DownloadJob[];
  records: DownloadRecordMeta[];
  batches: DownloadBatch[];
  online: boolean;
}

export interface EnqueueResult {
  added: string[];
  duplicates: string[];
  unavailable: string[];
  batchId: string;
}

export interface DownloadJobCounts {
  pending: number;
  completed: number;
  failed: number;
  cancelled: number;
  unavailable: number;
}

/** Accurate counts for the Download Manager header. */
export function countDownloadJobs(jobs: DownloadJob[]): DownloadJobCounts {
  const counts: DownloadJobCounts = {
    pending: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    unavailable: 0,
  };
  for (const job of jobs) {
    if (job.status === "completed" || job.status === "failed" || job.status === "cancelled" || job.status === "unavailable") counts[job.status]++;
    else counts.pending++;
  }
  return counts;
}

export interface DownloadCompletedRecord {
  id: string;
  title?: string;
  artist?: string;
  album?: string;
  coverUrl?: string;
  duration?: number;
  durationMeasured?: boolean;
  publicStorage?: DownloadPublicStorage;
  publicCopies?: Record<string, DownloadPublicStorage>;
  size: number;
  savedAt: number;
  youtubeId?: string;
  isPodcast?: boolean;
  quality?: StreamQuality;
  groupKind?: DownloadGroupKind;
  groupId?: string;
  groupTitle?: string;
  groupIndex?: number;
  groupTotal?: number;
}

type CompletedListener = (record: DownloadCompletedRecord) => void | Promise<void>;
type RemovedListener = (id: string) => void | Promise<void>;
type SnapshotListener = (snapshot: DownloadSnapshot) => void;

const CONCURRENCY = 2;
const MIN_VALID_AUDIO_BYTES = 1024;
const HISTORY_LIMIT = 250;

const PENDING_STATUSES: DownloadStatus[] = ["queued", "downloading", "publishing", "paused", "waiting-network"];
const TERMINAL_STATUSES: DownloadStatus[] = ["completed", "failed", "cancelled", "unavailable"];
const QUEUE_STORAGE_KEY = "shubhu.download-queue.v1";
const SINGLE_REQUEST = "";
const MAX_RETRIES = 3;
const queueStorage = () => typeof localStorage !== "undefined" ? localStorage : window.localStorage;
export type DownloadNetworkPolicy = "wifi" | "cellular" | "both";
export function getDownloadNetworkPolicy(): DownloadNetworkPolicy {
  try { const value = queueStorage().getItem("shubhu_download_network"); return value === "wifi" || value === "cellular" ? value : "both"; } catch { return "both"; }
}
export function setDownloadNetworkPolicy(value: DownloadNetworkPolicy) {
  queueStorage().setItem("shubhu_download_network", value);
  downloadManager.networkChanged();
}
export function networkAllowed(policy: DownloadNetworkPolicy, transport: string): boolean {
  return transport !== "offline" && (policy === "both" || transport === policy);
}

interface QueueEntry {
  track: Track;
  group?: DownloadGroupInfo;
  groupIndex?: number;
  groupTotal?: number;
  batchId: string;
  recover?: boolean;
  additionalDestinations?: Array<{ group?: DownloadGroupInfo }>;
}

interface DownloadRequest {
  entry: QueueEntry;
  owners: string[];
  paused: boolean;
}

function recordToMeta(record: StoredAudioRecord): DownloadRecordMeta {
  const copies = record.publicCopies ? { ...record.publicCopies } : undefined;
  // Normalize old receipt keys without touching or copying the actual file.
  if (copies?.["playlist:liked-songs"] && !copies["playlist:liked"]) {
    copies["playlist:liked"] = copies["playlist:liked-songs"];
    delete copies["playlist:liked-songs"];
  }
  if (copies?.["@single"] && !copies[SINGLE_REQUEST]) {
    copies[SINGLE_REQUEST] = copies["@single"];
    delete copies["@single"];
  }
  return {
    id: record.id,
    title: record.title,
    artist: record.artist,
    album: record.album,
    coverUrl: record.coverUrl,
    localArtwork: record.localArtwork,
    duration: record.duration,
    durationMeasured: record.durationMeasured,
    publicStorage: record.publicStorage,
    publicCopies: copies,
    size: record.size,
    savedAt: record.savedAt,
    sourceId: record.sourceId,
    youtubeId: record.youtubeId,
    // Older podcast downloads carry no flag; the group kind still tells us.
    isPodcast: record.isPodcast ?? record.groupKind === "podcast",
    quality: record.quality,
    groupKind: record.groupKind,
    groupId: record.groupId === "playlist:liked-songs" ? "playlist:liked" : record.groupId,
    groupTitle: record.groupTitle,
    groupIndex: record.groupIndex,
    groupTotal: record.groupTotal,
  };
}

function jobFromTrack(track: Track, group?: DownloadGroupInfo, batchId?: string): DownloadJob {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    coverUrl: track.coverUrl,
    duration: track.duration || 0,
    status: "queued",
    loaded: 0,
    total: getDownloadTestFileSize(track.id) ?? track.fileSize ?? 0,
    groupKind: group?.kind,
    groupId: group?.id,
    groupTitle: group?.title,
    groupIndex: group?.index,
    groupTotal: group?.total,
    batchId,
    previewUrl: track.previewUrl,
    downloadUrl: track.downloadUrl,
    downloadMimeType: track.downloadMimeType,
    fileSize: track.fileSize,
    source: track.source,
    isTest: track.isTest,
    isPodcast: track.isPodcast,
    youtubeId: track.youtubeId,
    quality: (track as Track & { quality?: StreamQuality }).quality,
  };
}

function classifyError(err: unknown): string {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return "You are offline. Reconnect, then retry this download.";
  }
  if (isQuotaExceededError(err)) {
    return "Not enough storage space on this device. Remove some downloads and try again.";
  }
  if (err instanceof DOMException) {
    if (err.name === "AbortError") return "Download cancelled.";
    if (err.name === "NotReadableError" || err.name === "InvalidStateError") {
      return "The downloaded file could not be saved. Try again.";
    }
  }
  if (err instanceof TypeError) {
    return "Network interrupted. Check your connection and retry.";
  }
  const message = err instanceof Error ? err.message : "";
  if (/quota|storage full|out of space/i.test(message)) {
    return "Not enough storage space on this device. Remove some downloads and try again.";
  }
  if (/network|fetch|load failed/i.test(message)) {
    return "Network interrupted. Check your connection and retry.";
  }
  return message || "Download failed. Tap retry.";
}

/** Looks like a real MP3/audio payload (guards against HTML error pages). */
function looksLikeAudio(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return true;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true;
  const ascii = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  return ["OggS", "fLaC"].includes(ascii(0)) || (ascii(0) === "RIFF" && ascii(8) === "WAVE") || ascii(4) === "ftyp";
}

async function inspectStoredAudio(row: StoredAudioRecord): Promise<DownloadRecordMeta> {
  const record = recordToMeta(row);
  try {
    record.playable = looksLikeAudio(new Uint8Array(await row.blob.slice(0, 12).arrayBuffer()));
  } catch {
    record.playable = false;
  }
  return record;
}

/** JavaScript interface added by MainActivity in the Android shell. */
interface NativeDownloadBridge {
  startDownload(jobId: string, videoId: string, quality: string): string;
  setDownloadDestination?(jobId: string, destination: string): void;
  setDownloadTitle?(jobId: string, title: string): void;
  getDownloadState(jobId: string): string;
  readDownloadChunk(jobId: string, offset: number, length: number): string;
  finishDownload(jobId: string): string;
  finishDownloadAsync?(jobId: string): string;
  finishPublicPublishAsync?(jobId: string): string;
  getPublicPublishResult?(jobId: string): string;
  cancelDownload(jobId: string): string;
  pauseDownload?(jobId: string): string;
  /** Public storage publishing of bytes downloaded by the web layer. */
  beginCollectionPublish?(jobId: string, title: string, mimeType: string, destination: string): string;
  beginPublicPublish?(jobId: string, title: string, mimeType: string): string;
  appendPublicPublishChunk?(jobId: string, base64Chunk: string): string;
  finishPublicPublish?(jobId: string): string;
  cancelPublicPublish?(jobId: string): string;
  getDownloadPermissionStatus?(): string;
  retireSongFolderCopy?(oldUri: string, newUri: string, title: string): boolean;
  verifyPublicDownload?(uri: string, bytes: number): string;
  getDownloadNetwork?(): string;
  setDownloadNetworkPolicy?(policy: string): void;
  setDownloadCollection?(jobId: string, folder: string): void;
  deleteManagedDownload?(uri: string, path: string): string;
  setDownloadQueueState?(json: string): void;
  consumeDownloadAction?(): string;
}

interface NativeDownloadState {
  ok?: boolean;
  error?: string;
  status?: string;
  loaded?: number;
  total?: number;
  mimeType?: string;
  data?: string;
  eof?: boolean;
  public?: NativeDownloadState;
  verified?: boolean;
  sourceBytes?: number;
  result?: NativeDownloadState;
  uri?: string;
  publicPath?: string;
  bytes?: number;
}

async function finishPublication(bridge: NativeDownloadBridge, id: string, nativeDownload: boolean): Promise<NativeDownloadState> {
  const start = nativeDownload ? bridge.finishDownloadAsync : bridge.finishPublicPublishAsync;
  if (start && bridge.getPublicPublishResult) {
    const started = parseNativeJson(nativeDownload ? bridge.finishDownloadAsync!(id) : bridge.finishPublicPublishAsync!(id));
    if (!started.ok) return started;
    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      await delay(100);
      const polled = parseNativeJson(bridge.getPublicPublishResult(id));
      if (!polled.ok) return polled;
      if (polled.status === "done") return polled.result ?? { ok: false };
      if (polled.status !== "publishing") return { ok: false };
    }
    return { ok: false, error: "Public publishing timed out" };
  }
  return parseNativeJson(nativeDownload ? bridge.finishDownload(id) : bridge.finishPublicPublish!(id));
}

async function finishNativeDownload(bridge: NativeDownloadBridge, id: string, received: number): Promise<DownloadPublicStorage> {
  try {
    const finished = await finishPublication(bridge, id, true);
    return publicPublishOutcome(finished.public ?? finished, received);
  }
  catch { return { status: "failed" }; }
}

export function downloadCompletionLabel(storage?: DownloadPublicStorage): string {
  if (storage?.status === "published") return "Saved to Music/Shubhu";
  if (storage?.status === "failed") return "Saved in app · public copy failed";
  if (storage?.status === "app-only") return "Saved in app";
  if (!storage && typeof window !== "undefined" && "ShubhuNative" in window) return "Saved in app · public copy unverified";
  return "Downloaded";
}

function publicCopyError(storage: DownloadPublicStorage): string {
  return `Saved offline. Public copy failed. ${storage.error || "Retry publishing."}`;
}

function measureAudioDuration(blob: Blob): Promise<number | undefined> {
  if (typeof document === "undefined") return Promise.resolve(undefined);
  return new Promise(resolve => {
    const audio = document.createElement("audio");
    const url = URL.createObjectURL(blob);
    const finish = (duration?: number) => {
      clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.ondurationchange = null;
      audio.onerror = null;
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    const onMetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) finish(audio.duration);
    };
    const timer = setTimeout(finish, 1800);
    audio.preload = "metadata";
    audio.onloadedmetadata = onMetadata;
    audio.ondurationchange = onMetadata;
    audio.onerror = () => finish();
    audio.src = url;
  });
}

function getNativeDownloadBridge(): NativeDownloadBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { ShubhuNative?: Partial<NativeDownloadBridge> }).ShubhuNative;
  if (
    !bridge ||
    typeof bridge.startDownload !== "function" ||
    typeof bridge.getDownloadState !== "function" ||
    typeof bridge.readDownloadChunk !== "function" ||
    typeof bridge.finishDownload !== "function"
  ) {
    return null;
  }
  return bridge as NativeDownloadBridge;
}

function parseNativeJson(raw: string): NativeDownloadState {
  try {
    return JSON.parse(raw) as NativeDownloadState;
  } catch {
    return { ok: false, error: "Invalid native download response" };
  }
}

function base64ToBytes(input: string): Uint8Array {
  if (!input) return new Uint8Array(0);
  const binary = atob(input);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x2000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/**
 * Sends bytes the web layer already fetched to the native MediaStore
 * publisher, so direct-URL downloads also land in Music/Shubhu/Downloads.
 * Only "published" is returned when the native side verified the stored URL,
 * file size and location.
 */
function nativeDestination(group?: Pick<DownloadGroupInfo, "id" | "kind" | "title">): string {
  if (!group) return "";
  const id = group.id === "playlist:liked-songs" ? "playlist:liked" : group.id;
  const kind = id === "playlist:liked" ? "liked" : id.startsWith("mix:") ? "mix" : group.kind;
  return JSON.stringify({ id, kind, title: group.title });
}

async function publishViaNativeBridge(opts: {
  bridge: NativeDownloadBridge;
  jobId: string;
  title: string;
  group?: DownloadGroupInfo;
  mimeType: string;
  chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>;
  received: number;
}): Promise<DownloadPublicStorage> {
  const { bridge, jobId, title, mimeType, chunks, received } = opts;
  if (
    typeof bridge.beginPublicPublish !== "function" ||
    typeof bridge.appendPublicPublishChunk !== "function" ||
    typeof bridge.finishPublicPublish !== "function"
  ) {
    return { status: "app-only" };
  }
  try {
    if (!bridge.beginCollectionPublish) bridge.setDownloadCollection?.(jobId, opts.group?.title ?? "");
    const begun = parseNativeJson(bridge.beginCollectionPublish
      ? bridge.beginCollectionPublish(jobId, title, mimeType, nativeDestination(opts.group))
      : bridge.beginPublicPublish(jobId, title, mimeType));
    if (!begun.ok) return { status: "failed", error: begun.error };
    let sent = 0;
    for await (const chunk of chunks) {
      if (!chunk || !chunk.byteLength) continue;
      for (let offset = 0; offset < chunk.byteLength; offset += NATIVE_CHUNK_BYTES) {
        const part = chunk.subarray(offset, offset + NATIVE_CHUNK_BYTES);
        const appended = parseNativeJson(bridge.appendPublicPublishChunk(jobId, bytesToBase64(part)));
        sent += part.byteLength;
        if (!appended.ok || appended.bytes !== sent) {
          try { bridge.cancelPublicPublish?.(jobId); } catch {}
          return { status: "failed", error: appended.error || "Android received an incomplete public copy." };
        }
        await delay(0);
      }
    }
    if (sent !== received) { bridge.cancelPublicPublish?.(jobId); return { status: "failed" }; }
    return publicPublishOutcome(await finishPublication(bridge, jobId, false), received);
  } catch {
    try { bridge.cancelPublicPublish?.(jobId); } catch { /* bridge closed */ }
  }
  return { status: "failed" };
}

const NATIVE_CHUNK_BYTES = 512 * 1024;

/**
 * Downloads a song on the phone itself: the native side resolves the audio
 * URL with the device's own IP and streams the bytes into a temp file, while
 * this loop reports real progress, then reads the file back in chunks.
 */
async function downloadViaNativeBridge(opts: {
  bridge: NativeDownloadBridge;
  jobId: string;
  videoId: string;
  quality: string;
  title?: string;
  group?: DownloadGroupInfo;
  signal: AbortSignal;
  onProgress: (loaded: number, total: number) => void;
}): Promise<{ chunks: Uint8Array[]; mimeType: string; received: number }> {
  const { bridge, jobId, videoId, quality, title, signal, onProgress } = opts;
  try {
    bridge.setDownloadDestination?.(jobId, nativeDestination(opts.group));
    if (title && typeof bridge.setDownloadTitle === "function") {
      bridge.setDownloadTitle(jobId, title);
    }
  } catch { /* title is only for the notification */ }
  const started = parseNativeJson(bridge.startDownload(jobId, videoId, quality));
  if (!started.ok) throw new Error(started.error || "Native download could not start.");

  for (;;) {
    if (signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    await delay(250);
    const state = parseNativeJson(bridge.getDownloadState(jobId));
    if (!state.ok) throw new Error(state.error || "Native download state is unavailable.");
    const loaded = Number(state.loaded) || 0;
    const total = Number(state.total) || 0;
    onProgress(loaded, total);
    const status = String(state.status || "");
    if (status === "done") break;
    if (status === "paused") throw new DOMException("Native download paused", "NativeDownloadPaused");
    if (status === "cancelled") throw new DOMException("Aborted", "AbortError");
    if (status === "error") throw new Error(state.error || "Native download failed.");
  }

  const done = parseNativeJson(bridge.getDownloadState(jobId));
  const mimeType = (done.mimeType || "audio/mp4").split(";")[0].trim().toLowerCase();
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let received = 0;
  for (;;) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const part = parseNativeJson(bridge.readDownloadChunk(jobId, offset, NATIVE_CHUNK_BYTES));
    if (!part.ok) throw new Error(part.error || "Could not read the downloaded file.");
    const bytes = base64ToBytes(typeof part.data === "string" ? part.data : "");
    if (bytes.byteLength === 0) break;
    chunks.push(bytes);
    offset += bytes.byteLength;
    received += bytes.byteLength;
    onProgress(received, received);
    if (part.eof) break;
  }
  return { chunks, mimeType, received };
}

class DownloadManager {
  private jobs = new Map<string, DownloadJob>();
  /** Full original tracks, retained so retry keeps every source field. */
  private tracks = new Map<string, Track>();
  private records = new Map<string, DownloadRecordMeta>();
  private batches = new Map<string, DownloadBatch>();
  private batchOrder: string[] = [];
  private order: string[] = [];
  private queue: QueueEntry[] = [];
  private requests = new Map<string, DownloadRequest>();
  private knownGroups = new Map<string, DownloadGroupInfo>();
  /** Cancelled jobs kept in history only after a bulk cancel (for restart/retry). */
  private persistedCancelled = new Set<string>();
  private pausedGroups = new Set<string>();
  private suspendedDestinations = new Map<string, Map<string, DownloadGroupInfo>>();
  private groupCancelledListeners = new Set<(id: string, tracks: string[]) => void>();
  private lastNetworkState = "";
  private lastNotification = "";
  private notificationIds = new Set<string>();
  private notificationFinished = false;
  private controllers = new Map<string, AbortController>();
  private running = new Set<string>();
  private finalizing = new Set<string>();
  /** Jobs aborted because connectivity was lost, not because the user cancelled. */
  private offlineInterrupted = new Set<string>();
  private completedListeners = new Set<CompletedListener>();
  private removedListeners = new Set<RemovedListener>();
  private snapshotListeners = new Set<SnapshotListener>();
  private online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
  private hydrated = false;
  private readonly artworkAttempted = new Set<string>();
  private hydratePromise: Promise<void> | null = null;

  // ── Subscriptions ────────────────────────────────────────────────────────
  subscribe(listener: SnapshotListener): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  onCompleted(listener: CompletedListener): () => void {
    this.completedListeners.add(listener);
    return () => this.completedListeners.delete(listener);
  }

  onGroupCancelled(listener: (id: string, tracks: string[]) => void): () => void {
    this.groupCancelledListeners.add(listener);
    return () => { this.groupCancelledListeners.delete(listener); };
  }

  onRemoved(listener: RemovedListener): () => void {
    this.removedListeners.add(listener);
    return () => this.removedListeners.delete(listener);
  }

  getSnapshot(): DownloadSnapshot {
    return {
      jobs: this.order
        .map((id) => this.jobs.get(id))
        .filter((job): job is DownloadJob => job !== undefined)
        .map((job) => ({ ...job })),
      records: [...this.records.values()].map((record) => ({ ...record })),
      batches: this.batchOrder
        .map((id) => this.batches.get(id))
        .filter((batch): batch is DownloadBatch => batch !== undefined)
        .map((batch) => ({ ...batch })),
      online: this.online,
    };
  }

  private emit() {
    if (this.hydrated) this.persistQueue();
    try {
      const jobs = this.getSnapshot().jobs;
      const pending = jobs.filter(j => PENDING_STATUSES.includes(j.status));
      if (pending.length && this.notificationFinished) {
        // New download work always starts a fresh notification generation.
        this.notificationIds.clear();
        this.notificationFinished = false;
      }
      for (const job of pending) this.notificationIds.add(job.id);
      const payload = buildDownloadNotificationPayload(jobs, this.notificationIds);
      const json = JSON.stringify(payload);
      if (json !== this.lastNotification) {
        getNativeDownloadBridge()?.setDownloadQueueState?.(json);
        this.lastNotification = json;
      }
      if (!pending.length && this.notificationIds.size) this.notificationFinished = true;
    } catch { /* Optional Android bridge. */ }
    if (this.snapshotListeners.size === 0) return;
    const snapshot = this.getSnapshot();
    for (const listener of this.snapshotListeners) {
      try {
        listener(snapshot);
      } catch {
        // A broken subscriber must never stop downloads.
      }
    }
  }

  // ── Hydration / lifecycle ────────────────────────────────────────────────
  async hydrate(): Promise<void> {
    if (this.hydrated) return;
    if (this.hydratePromise) return this.hydratePromise;
    this.hydratePromise = this.readStorage();
    return this.hydratePromise;
  }

  /** Automatically saves lyrics next to the downloaded audio when enabled. */
  private async attachLyrics(record: DownloadCompletedRecord | DownloadRecordMeta): Promise<void> {
    if (!isDownloadLyricsWithSongsEnabled() || record.isPodcast || isDownloadTestTrackId(record.id)) return;
    try {
      await saveLyricsForDownloadedTrack({
        id: record.id,
        title: record.title || record.id,
        artist: record.artist || "",
        album: record.album || "",
        duration: record.duration || 0,
        youtubeId: record.youtubeId,
        isPodcast: record.isPodcast,
        isTest: isDownloadTestTrackId(record.id),
        publicStorage: record.publicStorage,
        publicCopies: record.publicCopies,
      });
    } catch {
      // Lyrics failures never block or fail the audio download.
    }
  }

  /** Settings → Downloads: fetch missing lyrics without re-downloading audio. */
  async downloadMissingLyrics(
    onProgress?: (done: number, total: number) => void,
  ): Promise<MissingLyricsSummary> {
    await this.hydrate();
    const records = [...this.records.values()].map((record) => ({
      id: record.id,
      title: record.title || record.id,
      artist: record.artist || "",
      album: record.album || "",
      duration: record.duration || 0,
      youtubeId: record.youtubeId,
      isPodcast: record.isPodcast ?? record.groupKind === "podcast",
      isTest: isDownloadTestTrackId(record.id),
      publicStorage: record.publicStorage,
      publicCopies: record.publicCopies,
    }));
    return downloadMissingLyricsForRecords(records, { onProgress });
  }

  private async cacheArtwork() {
    const canFetch = () => this.online && globalThis.__shubhuConnectivityOnline !== false;
    if (typeof document === "undefined" || typeof createImageBitmap !== "function" || !canFetch()) return;
    const candidates = [...this.records.values()].filter(row =>
      row.playable !== false && !row.localArtwork && (row.coverUrl?.startsWith("/api/image") || /^https?:\/\//.test(row.coverUrl ?? "") || isValidVideoId(row.youtubeId ?? "")),
    );
    for (const row of candidates) {
      if (!canFetch()) break;
      if (this.artworkAttempted.has(row.id)) continue;
      this.artworkAttempted.add(row.id);
      try {
        const cover = row.coverUrl && /^(https?:\/\/|\/api\/image)/.test(row.coverUrl)
          ? row.coverUrl : `https://i.ytimg.com/vi/${row.youtubeId}/hqdefault.jpg`;
        const response = await fetch(cover, { signal: AbortSignal.timeout(5000) });
        if (!response.ok) continue;
        const blob = await response.blob();
        if (!blob.type.startsWith("image/") || blob.size > 2_000_000) continue;
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        const localArtwork = canvas.toDataURL("image/jpeg", 0.82);
        if (localArtwork.length > 160_000 || !localArtwork.startsWith("data:image/jpeg;base64,")) continue;
        await updateAudioMetadata(row.id, row.savedAt, { localArtwork });
        const current = this.records.get(row.id);
        if (current?.savedAt === row.savedAt) {
          this.records.set(row.id, { ...current, localArtwork });
          this.emit();
        }
      } catch { /* Retry when connectivity is restored. */ }
    }
  }

  private needsPublicRecovery(record: DownloadRecordMeta, group?: DownloadGroupInfo): boolean {
    const bridge = getNativeDownloadBridge();
    if (record.playable === false || !bridge?.beginPublicPublish) return false;
    if (!bridge.beginCollectionPublish && !bridge.setDownloadCollection) return record.publicStorage?.status !== "published";
    const receipt = record.publicCopies?.[group?.id ?? SINGLE_REQUEST] ?? (!group ? record.publicCopies?.["@single"] : undefined);
    if (receipt?.status !== "published") return true;
    if (!bridge.verifyPublicDownload || !receipt.uri || !receipt.bytes) return false;
    try {
      const checked = parseNativeJson(bridge.verifyPublicDownload(receipt.uri, receipt.bytes));
      return checked.ok === true && checked.verified === false;
    } catch { return false; }
  }

  private recordTrack(record: DownloadRecordMeta): Track {
    return { id: record.id, title: record.title || record.id, artist: record.artist || "", album: record.album || "", coverUrl: record.coverUrl || "", duration: record.duration || 0, youtubeId: record.youtubeId, isPodcast: record.isPodcast } as Track;
  }

  private queueRecovery(track: Track, record: DownloadRecordMeta, batchId: string, group?: DownloadGroupInfo) {
    const job = this.ensureJob(track, group, batchId);
    job.batchId = batchId;
    job.status = "queued";
    job.publicStorage = record.publicStorage ?? { status: "app-only" };
    job.loaded = record.size;
    job.total = record.size;
    job.error = undefined;
    job.finishedAt = undefined;
    this.schedule({ track, group, batchId, recover: true });
    this.persistQueue();
    const batch = this.batches.get(batchId);
    if (batch) batch.queued++;
  }

  private scheduleRecovery() {
    const bridge = getNativeDownloadBridge();
    if (!bridge?.beginPublicPublish) return;
    try {
      const permission = bridge.getDownloadPermissionStatus?.();
      if (permission) {
        const p = JSON.parse(permission);
        if (p.required && !p.granted) return; // Do not prompt during startup.
      }
    } catch { return; }
    for (const record of this.records.values()) {
      if (PENDING_STATUSES.includes(this.jobs.get(record.id)?.status as DownloadStatus)) continue;
      if (this.jobs.get(record.id)?.status === "cancelled") continue;
      const receipt = record.publicStorage;
      if (receipt?.status === "published" && bridge.verifyPublicDownload) {
        try {
          const check = receipt.uri && receipt.bytes ? parseNativeJson(bridge.verifyPublicDownload(receipt.uri, receipt.bytes)) : { ok: true, verified: false };
          if (check.ok && check.verified === false) {
            record.publicStorage = { status: "app-only", error: "The public file is missing or unreadable." };
          }
        } catch { /* Keep the existing receipt if verification was interrupted. */ }
      }
      const track = this.recordTrack(record);
      const group = record.groupId && record.groupTitle && record.groupKind
        ? { id: record.groupId, title: record.groupTitle, kind: record.groupKind }
        : undefined;
      this.rememberGroup(group);
      if (!this.needsPublicRecovery(record, group)) continue;
      this.queueRecovery(track, record, this.createBatch([track], group), group);
    }
    this.emit();
    this.pump();
  }

  private async publishRequestedCopies(
    bridge: NativeDownloadBridge, entry: QueueEntry, job: DownloadJob,
    record: StoredAudioRecord, receipts: Record<string, DownloadPublicStorage>,
    initial?: DownloadPublicStorage,
  ): Promise<DownloadPublicStorage> {
    async function* chunks() {
      for (let offset = 0; offset < record.blob.size; offset += NATIVE_CHUNK_BYTES) {
        yield new Uint8Array(await record.blob.slice(offset, offset + NATIVE_CHUNK_BYTES).arrayBuffer());
      }
    }
    const primary = initial ?? await publishViaNativeBridge({
      bridge, jobId: job.id, title: job.title, group: entry.group,
      mimeType: record.mimeType, chunks: chunks(), received: record.size,
    });
    receipts[entry.group?.id ?? SINGLE_REQUEST] = primary;
    if (bridge.beginCollectionPublish || bridge.setDownloadCollection) {
      for (const { group } of entry.additionalDestinations ?? []) {
        const owner = group?.id ?? SINGLE_REQUEST;
        if (!this.requests.get(job.id)?.owners.includes(owner)) continue;
        if (group && this.pausedGroups.has(owner)) {
          const deferred = this.suspendedDestinations.get(owner) ?? new Map<string, DownloadGroupInfo>();
          deferred.set(job.id, group);
          this.suspendedDestinations.set(owner, deferred);
          continue;
        }
        receipts[owner] = await publishViaNativeBridge({
          bridge, jobId: job.id, title: job.title, group,
          mimeType: record.mimeType, chunks: chunks(), received: record.size,
        });
      }
    }
    return primary;
  }

  private async runRecovery(entry: QueueEntry, job: DownloadJob) {
    this.running.add(job.id);
    this.finalizing.add(job.id);
    job.status = "publishing";
    this.emit();
    try {
      const record = await audioStorage.get(job.id);
      const bridge = getNativeDownloadBridge();
      if (!record || !bridge) throw new Error("Offline audio is unavailable.");
      const publicCopies = { ...recordToMeta(record).publicCopies };
      const publicStorage = await this.publishRequestedCopies(bridge, entry, job, record, publicCopies);
      const previous = record.publicStorage;
      if (previous?.status === "published" && previous.uri && !Object.values(publicCopies).some(copy => copy.uri === previous.uri)) {
        publicCopies["@legacy"] = previous;
      }
      const migrating = previous?.status === "published" && !record.publicCopies && Boolean(bridge.retireSongFolderCopy);
      const replacingPrimary = previous?.uri === recordToMeta(record).publicCopies?.[entry.group?.id ?? SINGLE_REQUEST]?.uri;
      const playbackCopy = publicStorage.status === "published" && (migrating || replacingPrimary) ? publicStorage
        : previous?.status === "published" ? previous : publicStorage;
      await updateAudioMetadata(job.id, record.savedAt, { publicStorage: playbackCopy, publicCopies });
      if (migrating && previous?.uri && playbackCopy.uri && previous.uri !== playbackCopy.uri) {
        if (!bridge.retireSongFolderCopy?.(previous.uri, playbackCopy.uri, job.title)) {
          console.warn("[Downloads] Preserved an old public file that could not be safely retired", previous.path);
        } else {
          delete publicCopies["@legacy"];
          await updateAudioMetadata(job.id, record.savedAt, { publicStorage: playbackCopy, publicCopies });
        }
      }
      if (this.records.get(job.id)?.savedAt === record.savedAt) {
        this.records.set(job.id, { ...recordToMeta(record), publicStorage: playbackCopy, publicCopies });
      }
      const recoveredRecord = { ...recordToMeta(record), publicStorage: playbackCopy, publicCopies };
      job.publicStorage = publicStorage;
      this.markTerminal(job, publicStorage.status === "published" ? "completed" : "failed", record.size, record.size,
        publicStorage.status === "published" ? undefined : publicCopyError(publicStorage));
      void this.attachLyrics(recoveredRecord);
      for (const { group } of [{ group: entry.group }, ...(entry.additionalDestinations ?? [])]) {
        if (!group || publicCopies[group.id]?.status !== "published") continue;
        for (const listener of this.completedListeners) {
          try { await listener({ ...recoveredRecord, groupId: group.id, groupKind: group.kind, groupTitle: group.title }); } catch {}
        }
      }
    } catch (err) {
      this.markTerminal(job, "failed", job.loaded, job.total, classifyError(err));
    } finally {
      this.finalizing.delete(job.id);
      this.running.delete(job.id);
      this.emit();
      this.pump();
    }
  }

  private async readStorage(): Promise<void> {
    if (typeof window !== "undefined") {
      this.online = navigator.onLine !== false;
      window.addEventListener("online", this.handleOnline);
      window.addEventListener("offline", this.handleOffline);
    }
    try {
      const rows = await audioStorage.list();
      this.records.clear();
      for (const record of await Promise.all(rows.map(inspectStoredAudio))) this.records.set(record.id, record);
    } catch {
      // Storage may be unavailable (private mode); downloads will report it.
    }
    this.restoreQueue();
    this.hydrated = true;
    this.networkChanged();
    this.emit();
    const bridge = getNativeDownloadBridge();
    if (typeof window !== "undefined" && (bridge?.getDownloadNetwork || bridge?.consumeDownloadAction)) {
      const poll = () => {
        this.networkChanged();
        try {
          const action = getNativeDownloadBridge()?.consumeDownloadAction?.();
          if (action === "pause") this.pauseAll();
          else if (action === "resume") this.resumeAll();
          else if (action === "cancel") this.cancelAll();
          else if (action === "retry") this.retryCancelledForNotification();
          else if (action === "open") requestDownloadsOpen(window);
        } catch {}
      };
      poll();
      setInterval(poll, 500);
    }
    // Wait until initial UI hydration finishes; process stored blobs in the same bounded queue.
    setTimeout(() => {
      this.scheduleRecovery();
      void this.cacheArtwork();
    }, 1500);
    if (typeof window !== "undefined") window.addEventListener("shubhu:online", () => {
      this.artworkAttempted.clear();
      void this.cacheArtwork();
    });
  }

  private persistQueue() {
    try {
      queueStorage().setItem(QUEUE_STORAGE_KEY, JSON.stringify({
        groups: [...this.pausedGroups],
        suspendedDestinations: [...this.suspendedDestinations].map(([id, map]) => [id, [...map]]),
        knownGroups: [...this.knownGroups],
        requests: [...this.requests.values()].flatMap(request => {
          const job = this.jobs.get(request.entry.track.id);
          return job ? [{ ...request, job }] : [];
        }),
        failed: this.order.flatMap(id => {
          const job = this.jobs.get(id);
          return job?.status === "failed" ? [{ job, track: this.tracks.get(id) }] : [];
        }),
        terminal: this.order.flatMap(id => {
          const job = this.jobs.get(id);
          if (!job || !TERMINAL_STATUSES.includes(job.status)) return [];
          if (job.status === "cancelled" && !this.persistedCancelled.has(id)) return [];
          return [{ job: { ...job, loaded: job.status === "downloading" ? 0 : job.loaded }, track: this.tracks.get(id) }];
        }),
        notificationIds: [...this.notificationIds],
        notificationFinished: this.notificationFinished,
      }));
    } catch {
      // The live queue is still usable when storage is restricted.
    }
  }

  private restoreQueue() {
    try {
      const storage = queueStorage();
      const canonical = storage.getItem(QUEUE_STORAGE_KEY);
      const saved = JSON.parse(canonical || "{}");
      // The locally approved release used v2 before integration's resumable
      // queue format. Import its owners/destinations only once, then use the
      // canonical request representation so cancelled work cannot reappear.
      if (!canonical) {
        const previous = JSON.parse(storage.getItem("shubhu_download_queue_v2") || "{}");
        const owners = new Map<string, string[]>(previous.groups ?? []);
        const groups = new Map<string, DownloadGroupInfo>(previous.groupInfo ?? []);
        const previousJobs = new Map<string, DownloadJob>((previous.jobs ?? []).map((job: DownloadJob) => [job.id, job]));
        const manual = new Set(previous.manuallyPaused ?? []);
        saved.groups = previous.pausedGroups ?? [];
        saved.knownGroups = previous.groupInfo ?? [];
        saved.notificationIds = previous.notificationIds ?? [];
        saved.notificationFinished = Boolean(previous.notificationFinished);
        saved.requests = (previous.entries ?? []).flatMap((entry: QueueEntry) => {
          const job = previousJobs.get(entry.track?.id);
          if (!job || !PENDING_STATUSES.includes(job.status)) return [];
          const requestOwners = (owners.get(job.id) ?? [entry.group?.id ?? SINGLE_REQUEST]).map(owner => owner === "@single" ? SINGLE_REQUEST : owner);
          if (!requestOwners.length) return [];
          const additionalDestinations = requestOwners.filter(owner => owner !== (entry.group?.id ?? SINGLE_REQUEST)).flatMap(owner => owner === SINGLE_REQUEST ? [{ group: undefined }] : groups.has(owner) ? [{ group: groups.get(owner) }] : []);
          return [{ entry: { ...entry, additionalDestinations }, owners: requestOwners, paused: manual.has(job.id), job }];
        });
        saved.failed = (previous.jobs ?? []).filter((job: DownloadJob) => job.status === "failed").map((job: DownloadJob) => ({ job }));
      }
      this.pausedGroups = new Set(Array.isArray(saved.groups) ? saved.groups : []);
      this.knownGroups = new Map(Array.isArray(saved.knownGroups) ? saved.knownGroups : []);
      this.notificationIds = new Set(Array.isArray(saved.notificationIds) ? saved.notificationIds : []);
      this.notificationFinished = Boolean(saved.notificationFinished);
      for (const [id, items] of saved.suspendedDestinations ?? []) this.suspendedDestinations.set(id, new Map(items));
      for (const request of (Array.isArray(saved.requests) ? saved.requests : []) as (DownloadRequest & { job: DownloadJob })[]) {
        const id = request.entry?.track?.id;
        if (!id || this.requests.has(id) || !Array.isArray(request.owners) || !request.job) continue;
        const record = this.records.get(id);
        if (record && record.playable !== false && !request.entry.additionalDestinations?.length && !this.needsPublicRecovery(record, request.entry.group)) continue;
        const entry = { ...request.entry, batchId: this.createBatch([request.entry.track], request.entry.group), recover: Boolean(record && record.playable !== false) };
        this.rememberGroup(entry.group);
        for (const item of entry.additionalDestinations ?? []) this.rememberGroup(item.group);
        const restored = { entry, owners: request.owners, paused: request.paused };
        this.requests.set(id, restored);
        this.tracks.set(id, entry.track);
        this.jobs.set(id, { ...request.job, id, batchId: entry.batchId, status: this.requestActive(restored) ? "queued" : "paused" });
        this.batches.get(entry.batchId)!.queued++;
        this.order.push(id);
        this.queue.push(entry);
        this.syncRequest(id);
        if (request.job.retryAt && request.job.retryAt > Date.now()) setTimeout(() => this.pump(), request.job.retryAt! - Date.now());
      }
      for (const failure of (Array.isArray(saved.failed) ? saved.failed : []) as { job: DownloadJob; track?: Track }[]) {
        const job = failure.job;
        if (!job?.id || job.status !== "failed" || this.jobs.has(job.id)) continue;
        if (this.records.get(job.id)?.publicStorage?.status === "published") continue;
        this.jobs.set(job.id, { ...job, batchId: undefined });
        if (failure.track) this.tracks.set(job.id, failure.track);
        this.order.push(job.id);
      }
      for (const item of (Array.isArray(saved.terminal) ? saved.terminal : []) as { job: DownloadJob; track?: Track }[]) {
        const job = item.job;
        if (!job?.id || !TERMINAL_STATUSES.includes(job.status) || this.jobs.has(job.id)) continue;
        if (job.status === "failed" && this.records.get(job.id)?.publicStorage?.status === "published") continue;
        this.jobs.set(job.id, { ...job, batchId: undefined });
        if (job.status === "cancelled") this.persistedCancelled.add(job.id);
        if (item.track) this.tracks.set(job.id, item.track);
        this.order.push(job.id);
      }
      this.persistQueue();
    } catch {
      // A corrupt queue snapshot does not affect the downloaded audio store.
    }
  }

  private requestActive(request: DownloadRequest) {
    return !request.paused && request.owners.some(owner => !this.pausedGroups.has(owner));
  }

  private transport(): string {
    try { const transport = getNativeDownloadBridge()?.getDownloadNetwork?.(); if (transport) return transport; } catch {}
    return this.online ? "unknown" : "offline";
  }

  private allowed(): boolean { return this.online && networkAllowed(getDownloadNetworkPolicy(), this.transport()); }

  networkChanged = () => {
    try { getNativeDownloadBridge()?.setDownloadNetworkPolicy?.(getDownloadNetworkPolicy()); } catch {}
    const state = this.transport() + ":" + getDownloadNetworkPolicy();
    if (state !== this.lastNetworkState) {
      this.lastNetworkState = state;
      for (const id of this.requests.keys()) this.syncRequest(id);
      this.emit();
    }
    this.pump();
  };

  isGroupPaused(id: string) {
    return this.pausedGroups.has(id);
  }

  hasGroupRequest(groupId: string, trackId: string) {
    return Boolean(this.requests.get(trackId)?.owners.includes(groupId));
  }

  private syncRequest(id: string) {
    const request = this.requests.get(id);
    const job = this.jobs.get(id);
    if (!request || !job || this.finalizing.has(id)) return;
    this.rememberGroup(request.entry.group);
    for (const item of request.entry.additionalDestinations ?? []) this.rememberGroup(item.group);
    const primary = request.entry.group?.id ?? SINGLE_REQUEST;
    if (!request.owners.includes(primary) || this.pausedGroups.has(primary)) {
      const next = request.entry.additionalDestinations?.find(item => request.owners.includes(item.group?.id ?? SINGLE_REQUEST) && !this.pausedGroups.has(item.group?.id ?? SINGLE_REQUEST));
      if (next) {
        const previous = request.entry.group;
        request.entry.group = next.group;
        request.entry.additionalDestinations = request.entry.additionalDestinations?.filter(item => item !== next);
        if (request.owners.includes(primary)) request.entry.additionalDestinations?.push({ group: previous });
        job.groupId = next.group?.id;
        job.groupKind = next.group?.kind;
        job.groupTitle = next.group?.title;
        job.groupIndex = next.group?.index;
        job.groupTotal = next.group?.total;
      }
    }
    job.groupIds = request.owners.map(owner => owner || "@single");
    if (!this.requestActive(request) || (!request.entry.recover && !this.allowed())) {
      job.status = this.requestActive(request) ? "waiting-network" : "paused";
      if (!this.queue.some(entry => entry.track.id === id)) this.queue.push(request.entry);
      this.controllers.get(id)?.abort("pause");
    } else if (job.status === "paused" || job.status === "waiting-network") {
      job.status = "queued";
    }
  }

  setPaused(id: string, paused: boolean): boolean {
    const request = this.requests.get(id);
    if (!request || this.finalizing.has(id)) return false;
    request.paused = paused;
    if (!paused && !this.requestActive(request) && !request.owners.includes(SINGLE_REQUEST)) {
      request.owners.push(SINGLE_REQUEST);
    }
    this.syncRequest(id);
    this.persistQueue();
    this.emit();
    this.pump();
    return true;
  }

  setGroupPaused(id: string, paused: boolean) {
    if (paused) this.pausedGroups.add(id);
    else this.pausedGroups.delete(id);
    for (const [trackId, request] of this.requests) {
      if (request.owners.includes(id)) {
        if (!paused) request.paused = false;
        this.syncRequest(trackId);
      }
    }
    this.persistQueue();
    this.emit();
    this.pump();
  }

  pause(id: string) { return this.setPaused(id, true); }
  resume(id: string) { return this.setPaused(id, false); }
  pauseAll() { for (const id of this.requests.keys()) this.setPaused(id, true); }
  resumeAll() {
    this.pausedGroups.clear();
    for (const id of this.requests.keys()) this.setPaused(id, false);
    for (const id of this.suspendedDestinations.keys()) this.resumeGroup(id);
  }
  pauseGroup(id: string) { this.setGroupPaused(id, true); }
  resumeGroup(id: string) {
    this.setGroupPaused(id, false);
    const deferred = this.suspendedDestinations.get(id);
    if (!deferred) return;
    this.suspendedDestinations.delete(id);
    for (const [trackId, group] of deferred) {
      const record = this.records.get(trackId);
      if (record && this.needsPublicRecovery(record, group)) {
        const track = this.recordTrack(record);
        void this.enqueue([track], group);
      }
    }
  }
  cancelGroup(id: string) {
    const cancelled: string[] = [];
    this.pausedGroups.delete(id);
    this.suspendedDestinations.delete(id);
    for (const [trackId, request] of this.requests) {
      if (!request.owners.includes(id) || this.finalizing.has(trackId)) continue;
      cancelled.push(trackId);
      request.owners = request.owners.filter(owner => owner !== id);
      if (!request.owners.length) { this.cancel(trackId); continue; }
      request.entry.additionalDestinations = request.entry.additionalDestinations?.filter(item => item.group?.id !== id);
      this.syncRequest(trackId);
    }
    for (const listener of this.groupCancelledListeners) listener(id, cancelled);
    this.emit();
    this.pump();
  }

  private rememberGroup(group?: DownloadGroupInfo) {
    if (!group?.id) return;
    this.knownGroups.set(group.id, group);
  }

  private schedule(entry: QueueEntry, owner = entry.group?.id ?? SINGLE_REQUEST, owners?: string[]) {
    this.rememberGroup(entry.group);
    for (const item of entry.additionalDestinations ?? []) this.rememberGroup(item.group);
    this.requests.set(entry.track.id, {
      entry,
      owners: owners?.length ? [...new Set(owners)] : [owner],
      paused: false,
    });
    this.queue.push(entry);
    this.syncRequest(entry.track.id);
  }

  private forgetRequest(id: string) {
    const request = this.requests.get(id);
    if (!request) return;
    this.requests.delete(id);
    for (const owner of request.owners) {
      if (!this.suspendedDestinations.has(owner) && ![...this.requests.values()].some(item => item.owners.includes(owner))) this.pausedGroups.delete(owner);
    }
    this.persistQueue();
  }

  private handleOnline = () => {
    this.online = true;
    this.lastNetworkState = "";
    this.networkChanged();
  };

  private handleOffline = () => {
    this.online = false;
    this.lastNetworkState = "";
    this.networkChanged();
  };

  async refreshFromStorage(): Promise<void> {
    try {
      const before = new Map(this.records);
      const rows = await audioStorage.list();
      const present = new Set(rows.map((row) => row.id));
      const scanned = await Promise.all(rows.map(inspectStoredAudio));
      for (const row of scanned) {
        const previous = before.get(row.id);
        if (this.records.get(row.id) !== previous) continue;
        this.records.set(row.id, previous?.savedAt === row.savedAt && previous.playable === false ? { ...row, playable: false } : row);
        const job = this.jobs.get(row.id);
        if (job && !PENDING_STATUSES.includes(job.status)) job.publicStorage = row.publicStorage;
      }
      for (const [id, previous] of before) {
        if (present.has(id) || this.records.get(id) !== previous) continue;
        this.records.delete(id);
        if (this.jobs.get(id)?.status === "completed") this.jobs.delete(id);
      }
    } catch {}
    this.emit();
  }

  hasCompleted(id: string): boolean {
    const record = this.records.get(id);
    return Boolean(record && record.playable !== false);
  }

  isReady(): boolean {
    return this.hydrated;
  }

  reportUnreadable(id: string): void {
    const record = this.records.get(id);
    if (!record || record.playable === false) return;
    this.records.set(id, { ...record, playable: false });
    this.emit();
  }

  // ── Batch accounting ─────────────────────────────────────────────────────
  private createBatch(tracks: Track[], group?: DownloadGroupInfo): string {
    const id = `batch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    this.batches.set(id, {
      id,
      kind: group?.kind,
      title: group?.title || tracks[0]?.title || "Download",
      total: group?.total ?? tracks.length,
      queued: 0,
      duplicates: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      unavailable: 0,
      done: false,
      successful: true,
      startedAt: Date.now(),
    });
    this.batchOrder.push(id);
    if (this.batchOrder.length > HISTORY_LIMIT) {
      const old = this.batchOrder.shift()!;
      this.batches.delete(old);
    }
    return id;
  }

  private batchFor(job: DownloadJob): DownloadBatch | undefined {
    return job.batchId ? this.batches.get(job.batchId) : undefined;
  }

  private batchKey(status: DownloadStatus): "completed" | "failed" | "cancelled" | "unavailable" | null {
    if (status === "completed" || status === "failed" || status === "cancelled" || status === "unavailable") {
      return status;
    }
    return null;
  }

  private checkBatch(batch: DownloadBatch): void {
    if (batch.done || batch.queued > 0) return;
    batch.done = true;
    batch.finishedAt = Date.now();
    batch.successful = batch.failed === 0 && batch.cancelled === 0 && batch.unavailable === 0;
  }

  /** Moves a job to a terminal state and keeps its batch counters honest. */
  private markTerminal(
    job: DownloadJob,
    status: "completed" | "failed" | "cancelled" | "unavailable",
    loaded?: number,
    total?: number,
    error?: string,
  ): void {
    const previous = job.status;
    if (previous === status) return;

    const batch = this.batchFor(job);
    if (batch) {
      const prevKey = this.batchKey(previous);
      if (prevKey) batch[prevKey] = Math.max(0, batch[prevKey] - 1);
      if (PENDING_STATUSES.includes(previous)) batch.queued = Math.max(0, batch.queued - 1);
      batch[status]++;
    }

    job.status = status;
    if (typeof loaded === "number") job.loaded = loaded;
    if (typeof total === "number") job.total = total;
    job.error = error;
    job.finishedAt = Date.now();
    this.forgetRequest(job.id);

    if (batch) this.checkBatch(batch);
  }

  private detachFromBatch(job: DownloadJob): void {
    const batch = this.batchFor(job);
    if (!batch) return;
    const key = this.batchKey(job.status);
    if (key) batch[key] = Math.max(0, batch[key] - 1);
    if (PENDING_STATUSES.includes(job.status)) batch.queued = Math.max(0, batch.queued - 1);
    this.checkBatch(batch);
  }

  // ── Queueing ─────────────────────────────────────────────────────────────
  async enqueue(tracks: Track[], group?: DownloadGroupInfo): Promise<EnqueueResult> {
    const emptyBatchId = tracks.length > 0 ? this.createBatch(tracks, group) : "empty";
    if (!tracks.length) {
      return { added: [], duplicates: [], unavailable: [], batchId: emptyBatchId };
    }
    await this.hydrate();

    const result: EnqueueResult = { added: [], duplicates: [], unavailable: [], batchId: emptyBatchId };
    const batch = this.batches.get(emptyBatchId)!;
    const groupTotal = group?.total ?? tracks.length;
    const startIndex = group?.index ?? 0;
    // Capture once per batch so a mode change mid-download cannot retag it.
    const capturedQuality = getActiveAudioQuality();
    const owner = group?.id ?? SINGLE_REQUEST;

    tracks.forEach((rawTrack, position) => {
      if (!rawTrack?.id) return;
      const track = { ...rawTrack, quality: capturedQuality } as Track & {
        quality?: StreamQuality;
      };
      this.tracks.set(track.id, track);
      const record = this.records.get(track.id);
      const existing = this.jobs.get(track.id);
      if (
        existing &&
        PENDING_STATUSES.includes(existing.status)
      ) {
        const request = this.requests.get(track.id);
        if (request && !request.owners.includes(owner)) {
          request.owners.push(owner);
          (request.entry.additionalDestinations ??= []).push({ group });
        }
        this.syncRequest(track.id);
        result.duplicates.push(track.id);
        batch.duplicates++;
        return;
      }
      if (record && record.playable !== false) {
        if (this.needsPublicRecovery(record, group)) {
          this.queueRecovery(track, record, batch.id, group);
          result.added.push(track.id);
        } else { result.duplicates.push(track.id); batch.duplicates++; }
        return;
      }
      if (!resolveTrackDownloadSource(track)) {
        result.unavailable.push(track.id);
        const job = this.ensureJob(track, group, batch.id);
        // This entry was never queued in this batch. Do not decrement an
        // unrelated pending job or finish the batch before enqueue is done.
        job.status = "unavailable";
        job.loaded = 0;
        job.error = isDownloadTestTrack(track)
          ? "This test track has no downloadable audio file."
          : "This song has no playable audio source to download.";
        job.finishedAt = Date.now();
        batch.unavailable++;
        return;
      }

      const job = this.ensureJob(track, group, batch.id);
      job.status = "queued";
      job.loaded = 0;
      job.total = getDownloadTestFileSize(track.id) ?? track.fileSize ?? 0;
      job.error = undefined;
      job.startedAt = undefined;
      job.finishedAt = undefined;
      batch.queued++;
      this.schedule({
        track,
        group,
        groupIndex: startIndex + position,
        groupTotal,
        batchId: batch.id,
      });
      result.added.push(track.id);
    });

    this.checkBatch(batch);
    this.persistQueue();
    this.emit();
    this.pump();
    return result;
  }

  private ensureJob(track: Track, group?: DownloadGroupInfo, batchId?: string): DownloadJob {
    let job = this.jobs.get(track.id);
    if (!job) {
      job = jobFromTrack(track, group, batchId);
      this.jobs.set(track.id, job);
      this.order.push(track.id);
      this.trimHistory();
    } else {
      job.title = track.title || job.title;
      job.artist = track.artist || job.artist;
      job.album = track.album || job.album;
      job.coverUrl = track.coverUrl || job.coverUrl;
      job.duration = track.duration || job.duration;
      job.previewUrl = track.previewUrl ?? job.previewUrl;
      job.downloadUrl = track.downloadUrl ?? job.downloadUrl;
      job.downloadMimeType = track.downloadMimeType ?? job.downloadMimeType;
      job.fileSize = track.fileSize ?? job.fileSize;
      job.source = track.source ?? job.source;
      job.isTest = track.isTest ?? job.isTest;
      job.youtubeId = track.youtubeId ?? job.youtubeId;
      job.quality = (track as Track & { quality?: StreamQuality }).quality ?? job.quality;
      if (group) {
        job.groupKind = group.kind;
        job.groupId = group.id;
        job.groupTitle = group.title;
        if (typeof group.index === "number") job.groupIndex = group.index;
        if (typeof group.total === "number") job.groupTotal = group.total;
      }
      if (batchId && job.batchId !== batchId) job.batchId = batchId;
    }
    return job;
  }

  private trimHistory() {
    if (this.order.length <= HISTORY_LIMIT) return;
    const finished = this.order.filter((id) => {
      const job = this.jobs.get(id);
      return job ? TERMINAL_STATUSES.includes(job.status) : false;
    });
    while (this.order.length > HISTORY_LIMIT && finished.length > 0) {
      const id = finished.shift()!;
      const job = this.jobs.get(id);
      if (job) this.detachFromBatch(job);
      this.jobs.delete(id);
      this.order = this.order.filter((entry) => entry !== id);
    }
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || this.finalizing.has(id) || !PENDING_STATUSES.includes(job.status)) return false;
    const request = this.requests.get(id);
    if (request) job.groupIds = request.owners.map(owner => owner || "@single");
    this.queue = this.queue.filter((entry) => entry.track.id !== id);
    const nativeBridge = getNativeDownloadBridge();
    if (nativeBridge) {
      try { nativeBridge.cancelDownload(id); } catch { /* bridge closed */ }
    }
    this.controllers.get(id)?.abort();
    void partialDownloadStorage.remove(id).catch(() => {});
    this.markTerminal(job, "cancelled", job.loaded, job.total, "Download cancelled.");
    this.emit();
    this.pump();
    return true;
  }

  /**
   * Cancels every unfinished (active, queued, waiting, paused) download while
   * preserving completed downloads, collection ownership and the containing
   * group metadata so cancelled records can be retried later. Never restarts
   * cancelled work automatically.
   */
  cancelAll(): string[] {
    const cancelled: string[] = [];
    for (const job of [...this.jobs.values()]) {
      if (this.cancel(job.id)) {
        cancelled.push(job.id);
        this.persistedCancelled.add(job.id);
      }
    }
    if (cancelled.length) {
      this.pausedGroups.clear();
      this.emit();
      this.pump();
    }
    return cancelled;
  }

  /** Notification "Retry": only cancelled downloads in the current notification batch. */
  retryCancelledForNotification(): string[] {
    const ids = [...this.notificationIds].filter((id) => {
      const job = this.jobs.get(id);
      return job?.status === "cancelled" && this.canRetry(id);
    });
    const retried: string[] = [];
    for (const id of ids) if (this.retry(id)) retried.push(id);
    return retried;
  }

  /**
   * Removes only the cancelled queue record. Stored audio and other
   * collections using the same track are untouched.
   */
  removeCancelledRecord(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.status !== "cancelled" || this.finalizing.has(id)) return false;
    this.queue = this.queue.filter((entry) => entry.track.id !== id);
    this.detachFromBatch(job);
    this.jobs.delete(id);
    this.tracks.delete(id);
    this.persistedCancelled.delete(id);
    this.order = this.order.filter((entry) => entry !== id);
    this.notificationIds.delete(id);
    this.emit();
    return true;
  }

  private ownersForJob(job: DownloadJob): string[] {
    const raw = (job.groupIds ?? []).map(owner =>
      owner === "@single" ? SINGLE_REQUEST : owner === "playlist:liked-songs" ? "playlist:liked" : owner,
    );
    const owners = [...new Set(raw.filter(owner => owner === SINGLE_REQUEST || Boolean(owner)))];
    if (owners.length) return owners;
    return [job.groupId === "playlist:liked-songs" ? "playlist:liked" : job.groupId ?? SINGLE_REQUEST];
  }

  private retryGroupFor(job: DownloadJob, owner: string): DownloadGroupInfo | undefined {
    if (!owner) return undefined;
    const known = this.knownGroups.get(owner);
    if (known) return known;
    if (owner === job.groupId && job.groupKind && job.groupTitle) {
      return { id: job.groupId, kind: job.groupKind, title: job.groupTitle, index: job.groupIndex, total: job.groupTotal };
    }
    const kind: DownloadGroupKind = owner.startsWith("album:") ? "album" : owner.startsWith("podcast:") ? "podcast" : "playlist";
    const title = owner.replace(/^[^:]+:/, "").replace(/[-_]+/g, " ").trim() || owner;
    return { id: owner, kind, title };
  }

  canRetry(id: string): boolean {
    const job = this.jobs.get(id);
    if (job && PENDING_STATUSES.includes(job.status)) return false;
    const record = this.records.get(id);
      const group = job?.groupId && job.groupTitle && job.groupKind ? { id: job.groupId, title: job.groupTitle, kind: job.groupKind } : record?.groupId && record.groupTitle && record.groupKind
      ? { id: record.groupId, title: record.groupTitle, kind: record.groupKind } : undefined;
    return record && record.playable !== false ? this.needsPublicRecovery(record, group) : Boolean(job && resolveTrackDownloadSource(job as Track));
  }

  retry(id: string): boolean {
    const job = this.jobs.get(id);
    if (job && PENDING_STATUSES.includes(job.status)) return false;
    const retryOwners = job ? this.ownersForJob(job) : [];
    for (const owner of retryOwners) if (owner) this.pausedGroups.delete(owner);
    const record = this.records.get(id);
    if (record && record.playable !== false) {
      const track = this.recordTrack(record);
      const group = job?.groupId && job.groupTitle && job.groupKind
        ? { id: job.groupId, title: job.groupTitle, kind: job.groupKind }
        : record.groupId && record.groupTitle && record.groupKind
        ? { id: record.groupId, title: record.groupTitle, kind: record.groupKind }
        : undefined;
      if (!this.needsPublicRecovery(record, group)) return false;
      this.queueRecovery(track, record, this.createBatch([track], group), group);
      this.emit(); this.pump(); return true;
    }
    if (!job) return false;
    if (!resolveTrackDownloadSource(job as Track)) {
      this.markTerminal(
        job,
        "unavailable",
        0,
        getDownloadTestFileSize(id) ?? job.total,
        "This song has no playable audio source to download.",
      );
      this.emit();
      return false;
    }

    const batch = this.batchFor(job);
    if (batch) {
      const key = this.batchKey(job.status);
      if (key) batch[key] = Math.max(0, batch[key] - 1);
      batch.queued++;
      batch.done = false;
      batch.finishedAt = undefined;
      batch.successful = true;
    }

    job.status = "queued";
    job.retryCount = 0;
    job.retryAt = undefined;
    job.error = undefined;
    job.loaded = 0;
    job.total = getDownloadTestFileSize(id) ?? job.total;
    job.startedAt = undefined;
    job.finishedAt = undefined;
    const original = this.tracks.get(id);
    const track: Track = original
      ? { ...original }
      : {
          id: job.id,
          title: job.title,
          artist: job.artist,
          album: job.album,
          coverUrl: job.coverUrl,
          duration: job.duration,
          previewUrl: job.previewUrl,
          downloadUrl: job.downloadUrl,
          downloadMimeType: job.downloadMimeType,
          fileSize: job.fileSize,
          source: job.source as Track["source"],
          isTest: job.isTest,
          isPodcast: job.isPodcast,
          youtubeId: job.youtubeId,
          quality: job.quality,
        } as Track & { quality?: StreamQuality };
    this.tracks.set(id, track);
    const destinationOwners = retryOwners.length ? retryOwners : [job.groupId ?? SINGLE_REQUEST];
    const jobGroup = job.groupKind && job.groupId && job.groupTitle
      ? {
          kind: job.groupKind,
          id: job.groupId,
          title: job.groupTitle,
          index: job.groupIndex,
          total: job.groupTotal,
        }
      : undefined;
    const primaryOwner = job.groupId && destinationOwners.includes(job.groupId) ? job.groupId : destinationOwners[0];
    const primaryGroup = primaryOwner === job.groupId ? jobGroup : this.retryGroupFor(job, primaryOwner);
    const additionalDestinations = destinationOwners
      .filter(owner => owner !== primaryOwner)
      .map(owner => ({ group: this.retryGroupFor(job, owner) }));
    this.schedule({
      track,
      group: primaryGroup,
      groupIndex: job.groupIndex,
      groupTotal: job.groupTotal,
      batchId: job.batchId ?? "retry",
      additionalDestinations,
    }, primaryOwner, destinationOwners);
    this.persistQueue();
    this.emit();
    this.pump();
    return true;
  }

  async remove(id: string): Promise<void> {
    if (this.finalizing.has(id)) return;
    this.queue = this.queue.filter((entry) => entry.track.id !== id);
    const job = this.jobs.get(id);
    if (job) this.detachFromBatch(job);
    this.controllers.get(id)?.abort();
    this.controllers.delete(id);
    this.running.delete(id);
    this.jobs.delete(id);
    this.tracks.delete(id);
    this.forgetRequest(id);
    this.order = this.order.filter((entry) => entry !== id);
    try {
      const record = this.records.get(id);
      const copies = new Map([record?.publicStorage, ...Object.values(record?.publicCopies ?? {})].filter((copy): copy is DownloadPublicStorage => !!copy && copy.status === "published" && !!copy.uri && !!copy.path).map(copy => [copy.uri, copy]));
      const bridge = getNativeDownloadBridge();
      for (const copy of copies.values()) {
        if (bridge?.deleteManagedDownload && !parseNativeJson(bridge.deleteManagedDownload(copy.uri!, copy.path!)).ok) throw new Error("Could not delete public copy");
        deleteLyricsSidecarForCopy(copy);
      }
      await partialDownloadStorage.remove(id).catch(() => {});
      await audioStorage.remove(id);
      removeOfflineLyricsLocal(id);
      this.records.delete(id);
    } finally {
      this.emit();
      for (const listener of this.removedListeners) {
        try {
          await listener(id);
        } catch {
          // Library sync can retry independently of local removal.
        }
      }
      this.pump();
    }
  }

  async removeGroupCopy(id: string, groupId: string): Promise<void> {
    const record = this.records.get(id);
    const copy = record?.publicCopies?.[groupId];
    if (!record || !copy || this.finalizing.has(id)) return;
    const copies = { ...record.publicCopies };
    delete copies[groupId];
    if (copy.status === "published" && copy.uri && copy.path && !Object.values(copies).some(other => other.uri === copy.uri)) {
      const result = getNativeDownloadBridge()?.deleteManagedDownload?.(copy.uri, copy.path);
      if (!result || !parseNativeJson(result).ok) throw new Error("Could not delete collection copy");
      deleteLyricsSidecarForCopy(copy);
    }
    const publicStorage = record.publicStorage?.uri === copy.uri ? Object.values(copies).find(other => other.status === "published") ?? { status: "app-only" as const } : record.publicStorage;
    await updateAudioMetadata(id, record.savedAt, { publicStorage, publicCopies: copies });
    this.records.set(id, { ...record, publicStorage, publicCopies: copies });
    this.emit();
  }

  /** Reconcile legacy records after the player has decoded their actual duration. */
  notePlaybackDuration(id: string, duration: number) {
    const record = this.records.get(id);
    if (!record || !Number.isFinite(duration) || duration <= 0 ||
        (record.durationMeasured && Math.abs((record.duration ?? 0) - duration) < 0.5)) return;
    const measured = { duration, durationMeasured: true };
    this.records.set(id, { ...record, ...measured });
    this.emit();
    void updateAudioMetadata(id, record.savedAt, measured).catch(() => {});
  }

  clearFinished(): void {
    const removable = this.order.filter((id) => {
      const job = this.jobs.get(id);
      return job ? TERMINAL_STATUSES.includes(job.status) : false;
    });
    for (const id of removable) {
      const job = this.jobs.get(id);
      if (job) this.detachFromBatch(job);
      this.jobs.delete(id);
    }
    const removableSet = new Set(removable);
    this.order = this.order.filter((entry) => !removableSet.has(entry));
    this.persistQueue();
    this.emit();
  }

  /** Signs out / clears this device: aborts work and forgets local state. */
  reset(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    this.queue = [];
    this.requests.clear();
    this.knownGroups.clear();
    this.suspendedDestinations.clear();
    this.pausedGroups.clear();
    this.notificationIds.clear();
    this.notificationFinished = false;
    this.persistedCancelled.clear();
    this.persistQueue();
    void partialDownloadStorage.clear().catch(() => {});
    this.running.clear();
    this.jobs.clear();
    this.tracks.clear();
    this.records.clear();
    this.batches.clear();
    this.batchOrder = [];
    this.order = [];
    this.emit();
  }

  // ── Worker ───────────────────────────────────────────────────────────────
  private pump() {
    while (this.running.size < CONCURRENCY && this.queue.length > 0) {
      const next = this.queue.findIndex(entry => !this.running.has(entry.track.id) &&
        this.jobs.get(entry.track.id)?.status === "queued" && (this.allowed() || entry.recover) && (this.jobs.get(entry.track.id)?.retryAt ?? 0) <= Date.now());
      if (next < 0) break;
      const [entry] = this.queue.splice(next, 1);
      if (this.running.has(entry.track.id)) continue;
      const job = this.jobs.get(entry.track.id);
      if (!job || job.status !== "queued") continue;
      if (entry.recover) void this.runRecovery(entry, job);
      else void this.run(entry, job);
    }
  }

  private async run(entry: QueueEntry, job: DownloadJob): Promise<void> {
    const source = resolveTrackDownloadSource(entry.track);
    if (!source) {
      this.markTerminal(
        job,
        "unavailable",
        0,
        job.total,
        "This song has no playable audio source to download.",
      );
      this.emit();
      this.pump();
      return;
    }
    if (!this.allowed()) {
      job.status = "waiting-network";
      this.queue.unshift(entry);
      this.emit();
      return;
    }

    const controller = new AbortController();
    this.offlineInterrupted.delete(job.id);
    this.controllers.set(job.id, controller);
    this.running.add(job.id);
    job.status = "downloading";
    job.error = undefined;
    job.startedAt = Date.now();
    this.emit();

    const isYoutubeSource = source.sourceId === YOUTUBE_DOWNLOAD_SOURCE_ID;
    const downloadVideoId = entry.track.youtubeId || (isValidVideoId(entry.track.id) ? entry.track.id : "");
    const androidBridge = getNativeDownloadBridge();
    const nativeBridge = isYoutubeSource && downloadVideoId ? androidBridge : null;
    let nativeNeedsCleanup = false;
    const discardNative = () => {
      if (!nativeBridge || !nativeNeedsCleanup) return;
      nativeNeedsCleanup = false;
      if (controller.signal.reason === "pause" && nativeBridge.pauseDownload) {
        try { nativeBridge.pauseDownload(job.id); } catch { /* bridge closed */ }
        return;
      }
      try { nativeBridge.cancelDownload(job.id); } catch { /* bridge closed */ }
      try { nativeBridge.finishDownload(job.id); } catch { /* bridge closed */ }
    };

    let chunks: Uint8Array[] = [];
    let received = 0;
    let resumeMetadata: Omit<PartialDownload, "blob"> | undefined;
    try {
      let contentType = source.mimeType.split(";")[0].trim().toLowerCase();
      let nativeDone = false;

      if (nativeBridge && downloadVideoId) {
        nativeNeedsCleanup = true;
        try {
          const result = await downloadViaNativeBridge({
            bridge: nativeBridge,
            jobId: job.id,
            videoId: downloadVideoId,
            title: job.title,
            group: entry.group,
            quality:
              (entry.track as Track & { quality?: StreamQuality }).quality ?? job.quality ?? "medium",
            signal: controller.signal,
            onProgress: (loaded, total) => {
              job.loaded = loaded;
              job.total = total;
              this.emit();
            },
          });
          chunks = result.chunks;
          received = result.received;
          contentType = result.mimeType || contentType;
          nativeDone = true;
        } catch (nativeErr) {
          // A native policy interruption may be detected before the JS poll.
          // Never fall back to the network relay while the selected transport is barred.
          if (!this.allowed()) this.syncRequest(job.id);
          else if (nativeErr instanceof DOMException && nativeErr.name === "NativeDownloadPaused" && !controller.signal.aborted) {
            job.status = "queued";
            if (!this.queue.some(item => item.track.id === job.id)) this.queue.push(entry);
            controller.abort("pause");
          }
          discardNative();
          if (controller.signal.aborted) throw nativeErr;
          // Native path failed: fall through to the server relay below.
          console.warn("[Downloads] Native download failed; trying server relay", nativeErr);
        }
      }

      if (!nativeDone) {
        if (!this.allowed()) {
          this.syncRequest(job.id);
          throw new DOMException("Waiting for an eligible network", "AbortError");
        }
        let partial = await partialDownloadStorage.get(job.id).catch(() => undefined);
        if (partial?.url !== source.url || !partial.blob.size || partial.blob.size >= partial.total) partial = undefined;
        const fetchAudio = (headers?: HeadersInit) => fetch(source.url, {
          signal: controller.signal,
          cache: "no-store",
          credentials: "same-origin",
          headers,
        });
        let response = await fetchAudio(partial ? { Range: `bytes=${partial.blob.size}-`, "If-Range": partial.etag } : undefined);
        if (partial && !matchesResumeResponse(response, { ...partial, size: partial.blob.size })) {
          partial = undefined;
          if (response.status !== 200) {
            await response.body?.cancel().catch(() => {});
            response = await fetchAudio();
          }
          await partialDownloadStorage.remove(job.id).catch(() => {});
        }
        if (!response.ok) {
          let detail = "";
          try {
            const payload = (await response.json()) as { error?: unknown };
            if (typeof payload?.error === "string") detail = payload.error;
          } catch {
            // The error body was not JSON; use the generic message below.
          }
          throw new Error(
            detail ||
              (response.status === 404
                ? "The audio file was not found."
                : `The audio source refused the download (${response.status}).`),
          );
        }

        contentType = (response.headers.get("Content-Type") || source.mimeType)
          .split(";")[0]
          .trim()
          .toLowerCase();
        if (contentType.includes("text/html") || contentType.includes("application/json")) {
          throw new Error("The audio source returned an error page, not audio.");
        }

        const contentEncoding = response.headers.get("Content-Encoding");
        const declared = partial?.total || (!contentEncoding || contentEncoding === "identity" ? Number(response.headers.get("Content-Length")) || 0 : 0);
        const validator = resumableResponse(response.headers);
        if (validator && Number.isSafeInteger(declared) && declared > 0) {
          resumeMetadata = { id: job.id, url: source.url, etag: validator, mimeType: contentType, total: declared };
        }
        if (partial) {
          chunks.push(new Uint8Array(await partial.blob.arrayBuffer()));
          received = partial.blob.size;
        }
        job.loaded = received;
        job.total = declared;
        this.emit();

        const reader = response.body?.getReader();

        if (!reader) {
          const blob = await response.blob();
          received += blob.size;
          chunks.push(new Uint8Array(await blob.arrayBuffer()));
          job.loaded = received;
          this.emit();
        } else {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            chunks.push(value);
            received += value.byteLength;
            job.loaded = received;
            // Emit every real chunk so the UI reflects streamed bytes, not a timer.
            this.emit();
          }
        }
      }

      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (received < MIN_VALID_AUDIO_BYTES) {
        throw new Error("The audio source returned an empty file.");
      }
      if (job.total > 0 && received !== job.total) {
        throw new Error("The download was interrupted before the full file arrived.");
      }
      const header = new Uint8Array(await new Blob(chunks as BlobPart[]).slice(0, 12).arrayBuffer());
      if (!looksLikeAudio(header)) {
        throw new Error("The downloaded file is not valid audio.");
      }

      const blob = new Blob(chunks as BlobPart[], { type: contentType || source.mimeType });
      const measuredDuration = await measureAudioDuration(blob);
      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (measuredDuration !== undefined) job.duration = measuredDuration;
      this.finalizing.add(job.id);
      job.status = "publishing";
      job.total = received;
      job.loaded = received;
      this.emit();

      const savedAt = Date.now();
      const groupIndex = entry.groupIndex ?? job.groupIndex;
      const groupTotal = entry.groupTotal ?? job.groupTotal;
      job.groupIndex = groupIndex;
      job.groupTotal = groupTotal;
      await audioStorage.save({
        id: job.id,
        blob,
        savedAt,
        size: received,
        mimeType: contentType || source.mimeType,
        publicStorage: androidBridge ? { status: "app-only" } : undefined,
        sourceId: source.sourceId,
        title: job.title,
        artist: job.artist,
        album: job.album,
        coverUrl: job.coverUrl,
        duration: job.duration,
        durationMeasured: measuredDuration !== undefined,
        youtubeId: job.youtubeId,
        isPodcast: job.isPodcast,
        quality: job.quality,
        groupKind: entry.group?.kind,
        groupId: entry.group?.id,
        groupTitle: entry.group?.title,
        groupIndex,
        groupTotal,
      });
      await partialDownloadStorage.remove(job.id).catch(() => {});

      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
      const durableRecord = await audioStorage.get(job.id);
      if (durableRecord && durableRecord.savedAt === savedAt) {
        this.records.set(job.id, recordToMeta(durableRecord));
        this.emit();
      }
      if (nativeDone && nativeBridge) nativeBridge.setDownloadDestination?.(job.id, nativeDestination(entry.group));
      const publicStorage = nativeDone && nativeBridge
        ? await finishNativeDownload(nativeBridge, job.id, received)
        : androidBridge
          ? await publishViaNativeBridge({
              bridge: androidBridge,
              jobId: job.id,
              title: job.title,
              group: entry.group,
              mimeType: contentType || source.mimeType,
              chunks,
              received,
            })
          : undefined;
      if (nativeDone) nativeNeedsCleanup = false;
      job.publicStorage = publicStorage;
      const publicCopies = {};
      if (publicStorage && durableRecord && androidBridge) {
        await this.publishRequestedCopies(androidBridge, entry, job, durableRecord, publicCopies, publicStorage);
        await updateAudioMetadata(job.id, savedAt, { publicStorage, publicCopies }).catch(() => {});
      }
      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");

      const record: DownloadCompletedRecord = {
        id: job.id,
        title: job.title,
        artist: job.artist,
        album: job.album,
        coverUrl: job.coverUrl,
        duration: job.duration,
        durationMeasured: measuredDuration !== undefined,
        publicStorage,
        publicCopies,
        size: received,
        savedAt,
        youtubeId: job.youtubeId,
        isPodcast: job.isPodcast,
        quality: job.quality,
        groupKind: entry.group?.kind,
        groupId: entry.group?.id,
        groupTitle: entry.group?.title,
        groupIndex,
        groupTotal,
      };
      const completedDestinations = [entry.group, ...(entry.additionalDestinations ?? []).map(item => item.group)].filter(group => !group || !this.pausedGroups.has(group.id));
      this.records.set(job.id, { ...record, publicCopies });
      this.artworkAttempted.delete(job.id);
      void this.cacheArtwork();
      this.markTerminal(job, publicStorage && publicStorage.status !== "published" ? "failed" : "completed", received, received,
        publicStorage && publicStorage.status !== "published" ? publicCopyError(publicStorage) : undefined);
      this.emit();
      // Attach lyrics after the audio is safely stored; never fail the download.
      void this.attachLyrics({ ...record, publicCopies });

      for (const listener of this.completedListeners) {
        try {
          for (const group of completedDestinations) await listener({ ...record, groupId: group?.id, groupKind: group?.kind, groupTitle: group?.title, groupIndex: group?.index ?? record.groupIndex, groupTotal: group?.total ?? record.groupTotal });
        } catch {
          // The file is safe; library metadata sync can retry.
        }
      }
    } catch (err) {
      if (this.requests.get(job.id)?.entry !== entry) return;
      if (controller.signal.aborted && controller.signal.reason === "pause") {
        if (resumeMetadata && received > 0 && received < resumeMetadata.total && this.requests.has(job.id)) {
          await partialDownloadStorage.save({
            ...resumeMetadata, blob: new Blob(chunks as BlobPart[], { type: resumeMetadata.mimeType }),
          }).catch(() => {});
        }
        this.persistQueue();
      } else if (!controller.signal.aborted && /timeout|network|fetch|load failed|interrupted|\b(408|429|5\d\d|403|410)\b/i.test(String(err)) && (job.retryCount ?? 0) < MAX_RETRIES) {
        job.retryCount = (job.retryCount ?? 0) + 1;
        const backoff = 500 * 2 ** (job.retryCount - 1);
        job.retryAt = Date.now() + backoff;
        job.status = "queued";
        this.queue.push(entry);
        this.syncRequest(job.id);
        setTimeout(() => this.pump(), backoff);
      } else if (controller.signal.aborted) {
        this.markTerminal(job, "cancelled", job.loaded, job.total, "Download cancelled.");
      } else {
        this.markTerminal(job, "failed", job.loaded, job.total, classifyError(err));
      }
      this.emit();
    } finally {
      discardNative();
      this.finalizing.delete(job.id);
      this.controllers.delete(job.id);
      this.offlineInterrupted.delete(job.id);
      this.running.delete(job.id);
      this.emit();
      this.pump();
    }
  }
}

/** The single app-wide manager. */
export const downloadManager = new DownloadManager();
