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

import { publicPublishOutcome } from "./downloadOutcome";
import { requestDownloadsOpen } from "./shellNavigation";
import { buildDownloadNotificationPayload } from "./downloadNotification";
import type { Track } from "./types";
import { getActiveAudioQuality } from "@/lib/audioQuality";
import type { StreamQuality } from "./ytStream";
import { audioStorage, isQuotaExceededError, updateAudioMetadata, type DownloadPublicStorage, type StoredAudioRecord } from "./audioStorage";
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
  | "paused"
  | "waiting-network"
  | "downloading"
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
  publicCopies?: Record<string, DownloadPublicStorage>;
  status: DownloadStatus;
  /** Bytes received so far. Real, from the stream. */
  loaded: number;
  /** Expected total bytes (Content-Length/provider hint); 0 if unknown. */
  total: number;
  error?: string;
  groupKind?: DownloadGroupKind;
  groupId?: string;
  groupTitle?: string;
  groupIndex?: number;
  groupTotal?: number;
  batchId?: string;
  groupIds?: string[];
  retryCount?: number;
  retryAt?: number;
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
  duration?: number;
  durationMeasured?: boolean;
  publicStorage?: DownloadPublicStorage;
  publicCopies?: Record<string, DownloadPublicStorage>;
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
    if (job.status === "queued" || job.status === "downloading" || job.status === "publishing" || job.status === "paused" || job.status === "waiting-network") counts.pending++;
    else counts[job.status]++;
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

interface QueueEntry {
  track: Track;
  group?: DownloadGroupInfo;
  groupIndex?: number;
  groupTotal?: number;
  batchId: string;
  recover?: boolean;
}

function recordToMeta(record: StoredAudioRecord): DownloadRecordMeta {
  return {
    id: record.id,
    title: record.title,
    artist: record.artist,
    album: record.album,
    coverUrl: record.coverUrl,
    duration: record.duration,
    durationMeasured: record.durationMeasured,
    publicStorage: record.publicStorage,
    publicCopies: record.publicCopies,
    size: record.size,
    savedAt: record.savedAt,
    sourceId: record.sourceId,
    youtubeId: record.youtubeId,
    // Older podcast downloads carry no flag; the group kind still tells us.
    isPodcast: record.isPodcast ?? record.groupKind === "podcast",
    quality: record.quality,
    groupKind: record.groupKind,
    groupId: record.groupId,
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

/** JavaScript interface added by MainActivity in the Android shell. */
interface NativeDownloadBridge {
  startDownload(jobId: string, videoId: string, quality: string): string;
  setDownloadTitle?(jobId: string, title: string): void;
  getDownloadState(jobId: string): string;
  readDownloadChunk(jobId: string, offset: number, length: number): string;
  finishDownload(jobId: string): string;
  finishDownloadAsync?(jobId: string): string;
  finishPublicPublishAsync?(jobId: string): string;
  getPublicPublishResult?(jobId: string): string;
  cancelDownload(jobId: string): string;
  /** Public storage publishing of bytes downloaded by the web layer. */
  beginPublicPublish?(jobId: string, title: string, mimeType: string): string;
  appendPublicPublishChunk?(jobId: string, base64Chunk: string): string;
  finishPublicPublish?(jobId: string): string;
  cancelPublicPublish?(jobId: string): string;
  getDownloadPermissionStatus?(): string;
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
  try { return publicPublishOutcome((await finishPublication(bridge, id, true)).public, received); }
  catch { return { status: "failed" }; }
}

export function downloadCompletionLabel(storage?: DownloadPublicStorage): string {
  if (storage?.status === "published") return "Saved to Music/Shubhu";
  if (storage?.status === "failed") return "Saved in app · public copy failed";
  if (storage?.status === "app-only") return "Saved in app";
  if (!storage && typeof window !== "undefined" && "ShubhuNative" in window) return "Saved in app · public copy unverified";
  return "Downloaded";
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
async function publishViaNativeBridge(opts: {
  bridge: NativeDownloadBridge;
  jobId: string;
  title: string;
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
    const begun = parseNativeJson(bridge.beginPublicPublish(jobId, title, mimeType));
    if (!begun.ok) return { status: "failed" };
    let sent = 0;
    for await (const chunk of chunks) {
      if (!chunk || !chunk.byteLength) continue;
      for (let offset = 0; offset < chunk.byteLength; offset += NATIVE_CHUNK_BYTES) {
        const part = chunk.subarray(offset, offset + NATIVE_CHUNK_BYTES);
        const appended = parseNativeJson(bridge.appendPublicPublishChunk(jobId, bytesToBase64(part)));
        sent += part.byteLength;
        if (!appended.ok || appended.bytes !== sent) {
          try { bridge.cancelPublicPublish?.(jobId); } catch {}
          return { status: "failed" };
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
  signal: AbortSignal;
  onProgress: (loaded: number, total: number) => void;
}): Promise<{ chunks: Uint8Array[]; mimeType: string; received: number }> {
  const { bridge, jobId, videoId, quality, title, signal, onProgress } = opts;
  try {
    if (title && typeof bridge.setDownloadTitle === "function") {
      bridge.setDownloadTitle(jobId, title);
    }
  } catch { /* title is only for the notification */ }
  const started = parseNativeJson(bridge.startDownload(jobId, videoId, quality));
  if (!started.ok) throw new Error(started.error || "Native download could not start.");

  for (;;) {
    if (signal.aborted) {
      try { bridge.cancelDownload(jobId); } catch { /* bridge closed */ }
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

export type DownloadNetworkPolicy = "wifi" | "cellular" | "both";
export function getDownloadNetworkPolicy(): DownloadNetworkPolicy {
  try { const value = window.localStorage.getItem("shubhu_download_network"); return value === "wifi" || value === "cellular" ? value : "both"; } catch { return "both"; }
}
export function setDownloadNetworkPolicy(value: DownloadNetworkPolicy) {
  window.localStorage.setItem("shubhu_download_network", value);
  downloadManager.networkChanged();
}
export function networkAllowed(policy: DownloadNetworkPolicy, transport: string): boolean {
  return transport !== "offline" && (policy === "both" || transport === policy);
}
const QUEUE_KEY = "shubhu_download_queue_v2";
const MAX_RETRIES = 3;
class DownloadManager {
  private activeEntries = new Map<string, QueueEntry>();
  private groups = new Map<string, Set<string>>();
  private groupInfo = new Map<string, DownloadGroupInfo>();
  private pausedGroups = new Set<string>();
  private manuallyPaused = new Set<string>();
  private interrupted = new Set<string>();
  private lastPersist = "";
  private lastNotification = "";
  private notificationIds = new Set<string>();
  private notificationFinished = false;
  private lastNetworkState = "";
  private transport(): string {
    try { const transport = getNativeDownloadBridge()?.getDownloadNetwork?.(); if (transport) return transport; } catch {}
    if (!this.online) return "offline";
    return "unknown";
  }
  private allowed(): boolean { return networkAllowed(getDownloadNetworkPolicy(), this.transport()); }
  private groupKey(group?: DownloadGroupInfo) { return group?.id ?? "@single"; }
  private registerRequest(id: string, group?: DownloadGroupInfo) {
    if (group) this.groupInfo.set(group.id, group);
    const owners = this.groups.get(id) ?? new Set<string>();
    owners.add(this.groupKey(group)); this.groups.set(id, owners);
    const job = this.jobs.get(id); if (job) job.groupIds = [...owners];
  }
  private hasRunnableOwner(id: string) {
    return !this.manuallyPaused.has(id) && [...(this.groups.get(id) ?? new Set(["@single"]))].some(g => !this.pausedGroups.has(g));
  }
  private persistQueue() {
    if (!this.hydrated) return;
    try {
      const entries = [...this.queue, ...this.activeEntries.values()];
      const state = JSON.stringify({ jobs: this.order.map(id => this.jobs.get(id)).filter(Boolean).map(j => ({ ...j, loaded: j?.status === "downloading" ? 0 : j?.loaded })), entries, groups: [...this.groups].map(([id, owners]) => [id, [...owners]]), groupInfo: [...this.groupInfo], pausedGroups: [...this.pausedGroups], manuallyPaused: [...this.manuallyPaused], batches: [...this.batches.values()], notificationIds: [...this.notificationIds], notificationFinished: this.notificationFinished });
      if (state !== this.lastPersist) { window.localStorage.setItem(QUEUE_KEY, state); this.lastPersist = state; }
    } catch {}
  }
  private restoreQueue() {
    try {
      const raw = window.localStorage.getItem(QUEUE_KEY); if (!raw) return;
      const data = JSON.parse(raw);
      for (const [id, owners] of data.groups ?? []) this.groups.set(id, new Set(owners));
      this.groupInfo = new Map(data.groupInfo ?? []);
      this.pausedGroups = new Set(data.pausedGroups ?? []);
      this.manuallyPaused = new Set(data.manuallyPaused ?? []);
      this.notificationIds = new Set(Array.isArray(data.notificationIds) ? data.notificationIds : []);
      this.notificationFinished = Boolean(data.notificationFinished);
      for (const batch of data.batches ?? []) { this.batches.set(batch.id, batch); this.batchOrder.push(batch.id); }
      for (const job of data.jobs ?? []) {
        if (this.jobs.has(job.id)) continue;
        if (job.status === "downloading" || job.status === "publishing") job.status = "queued";
        this.jobs.set(job.id, job); this.order.push(job.id);
      }
      for (const entry of data.entries ?? []) {
        const job = this.jobs.get(entry.track.id);
        if (!job || !PENDING_STATUSES.includes(job.status) || this.queue.some(e => e.track.id === job.id)) continue;
        if (this.records.has(job.id)) {
          if (!this.needsPublicRecovery(this.records.get(job.id)!) && !this.needsGroupCopy(this.records.get(job.id)!,entry.group)) { this.markTerminal(job, "completed"); continue; }
          entry.recover = true;
        }
        this.tracks.set(job.id, entry.track); this.queue.push(entry);
        if (job.retryAt && job.retryAt > Date.now()) setTimeout(() => this.pump(), job.retryAt - Date.now());
      }
    } catch {}
  }
  networkChanged = () => {
    getNativeDownloadBridge()?.setDownloadNetworkPolicy?.(getDownloadNetworkPolicy());
    const allowed = this.allowed();
    const networkState = this.transport() + ":" + getDownloadNetworkPolicy();
    let changed = this.lastNetworkState !== networkState; this.lastNetworkState = networkState;
    for (const [id, controller] of this.controllers) {
      if (!allowed && !this.finalizing.has(id)) { this.offlineInterrupted.add(id); controller.abort(); }
    }
    for (const job of this.jobs.values()) {
      if (job.status === "queued" && !allowed && !this.queue.find(e => e.track.id === job.id)?.recover) { job.status = "waiting-network"; changed=true; }
      if (job.status === "waiting-network" && allowed) { job.status = this.hasRunnableOwner(job.id) ? "queued" : "paused"; changed=true; }
    }
    if (changed) this.emit(); this.pump();
  };
  pause(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || !PENDING_STATUSES.includes(job.status) || this.finalizing.has(id)) return false;
    this.manuallyPaused.add(id); this.suspend(id); return true;
  }
  private suspend(id: string) {
    const job = this.jobs.get(id); if (!job || this.finalizing.has(id) || !PENDING_STATUSES.includes(job.status)) return;
    job.status = "paused"; job.error = undefined;
    if (this.controllers.has(id)) { this.interrupted.add(id); this.controllers.get(id)?.abort(); }
    this.emit(); this.pump();
  }
  resume(id: string): boolean {
    const job = this.jobs.get(id); if (!job || job.status !== "paused") return false;
    this.manuallyPaused.delete(id);
    for (const group of this.groups.get(id) ?? []) this.pausedGroups.delete(group);
    job.status = "queued"; job.retryAt = undefined; this.emit(); this.networkChanged(); return true;
  }
  pauseAll() { for (const job of this.jobs.values()) if (job.status !== "paused") this.pause(job.id); }
  resumeAll() { for (const job of this.jobs.values()) if (job.status === "paused") this.resume(job.id); }
  pauseGroup(groupId: string) {
    this.pausedGroups.add(groupId);
    for (const [id, owners] of this.groups) if (owners.has(groupId) && !this.hasRunnableOwner(id)) this.suspend(id);
    this.emit();
  }
  resumeGroup(groupId: string) {
    this.pausedGroups.delete(groupId);
    for (const [id, owners] of this.groups) if (owners.has(groupId) && this.hasRunnableOwner(id)) {
      if (this.jobs.get(id)?.status === "paused") this.jobs.get(id)!.status = "queued";
      else { const record=this.records.get(id),group=this.groupInfo.get(groupId); if(record&&group&&this.needsGroupCopy(record,group)&&!PENDING_STATUSES.includes(this.jobs.get(id)?.status as DownloadStatus)) this.queueRecovery(this.recordTrack(record),record,this.createBatch([this.recordTrack(record)],group),group); }
    }
    this.emit(); this.networkChanged();
  }
  cancelGroup(groupId: string) {
    const cancelled:string[]=[];
    this.pausedGroups.delete(groupId);
    for (const [id, owners] of this.groups) {
      if (!owners.has(groupId)) continue;
      const job = this.jobs.get(id);
      if (!job || !PENDING_STATUSES.includes(job.status) || this.finalizing.has(id)) continue;
      cancelled.push(id); owners.delete(groupId); job.groupIds = [...owners];
      if (!owners.size) this.cancel(id);
      else if (!this.hasRunnableOwner(id)) this.suspend(id);
    }
    for(const listener of this.groupCancelledListeners) listener(groupId,cancelled);
    this.emit();
  }

  private jobs = new Map<string, DownloadJob>();
  /** Full original tracks, retained so retry keeps every source field. */
  private tracks = new Map<string, Track>();
  private records = new Map<string, DownloadRecordMeta>();
  private batches = new Map<string, DownloadBatch>();
  private batchOrder: string[] = [];
  private order: string[] = [];
  private queue: QueueEntry[] = [];
  private controllers = new Map<string, AbortController>();
  private running = new Set<string>();
  /** Monotonic run token per job; invalidated on cancel/retry so an aborted
   *  worker can never overwrite a newer queued/retried job state. */
  private runTokens = new Map<string, number>();
  private runSequence = 0;
  private finalizing = new Set<string>();
  /** Jobs aborted because connectivity was lost, not because the user cancelled. */
  private offlineInterrupted = new Set<string>();
  private completedListeners = new Set<CompletedListener>();
  private groupCancelledListeners = new Set<(id:string, tracks:string[])=>void>();
  private removedListeners = new Set<RemovedListener>();
  private snapshotListeners = new Set<SnapshotListener>();
  private online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
  private hydrated = false;
  private hydratePromise: Promise<void> | null = null;

  // ── Subscriptions ────────────────────────────────────────────────────────
  subscribe(listener: SnapshotListener): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  onGroupCancelled(listener:(id:string,tracks:string[])=>void):()=>void { this.groupCancelledListeners.add(listener); return ()=>{this.groupCancelledListeners.delete(listener)}; }

  onCompleted(listener: CompletedListener): () => void {
    this.completedListeners.add(listener);
    return () => this.completedListeners.delete(listener);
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
    } catch {}
    this.persistQueue();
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

  private needsGroupCopy(record: DownloadRecordMeta, group?: DownloadGroupInfo): boolean {
    return Boolean(group && getNativeDownloadBridge()?.setDownloadCollection && record.publicCopies?.[group.id]?.status !== "published");
  }
  private legacyGroup(record: DownloadRecordMeta): DownloadGroupInfo | undefined {
    return record.groupKind && record.groupTitle ? { id:record.groupId || record.groupKind+":"+record.groupTitle, kind:record.groupKind,title:record.groupTitle,index:record.groupIndex,total:record.groupTotal } : undefined;
  }
  private needsPublicRecovery(record: DownloadRecordMeta): boolean {
    return Boolean(getNativeDownloadBridge()?.beginPublicPublish) && record.publicStorage?.status !== "published";
  }

  private recordTrack(record: DownloadRecordMeta): Track {
    return { id: record.id, title: record.title || record.id, artist: record.artist || "", album: record.album || "", coverUrl: record.coverUrl || "", duration: record.duration || 0, youtubeId: record.youtubeId, isPodcast: record.isPodcast } as Track;
  }

  private queueRecovery(track: Track, record: DownloadRecordMeta, batchId: string, group?: DownloadGroupInfo) {
    this.registerRequest(track.id, group);
    const job = this.ensureJob(track, group, batchId);
    job.groupIds = [...(this.groups.get(track.id) ?? [])];
    job.batchId = batchId;
    job.status = this.hasRunnableOwner(track.id) ? "queued" : "paused";
    job.publicStorage = record.publicStorage ?? { status: "app-only" };
    job.loaded = record.size;
    job.total = record.size;
    job.error = undefined;
    job.finishedAt = undefined;
    this.queue.push({ track, group, batchId, recover: true });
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
      const group = this.legacyGroup(record);
      // Recover missing public copies and copy older flat group downloads into
      // the collection folder. Never remove the original verified file.
      if (!(this.needsPublicRecovery(record) || this.needsGroupCopy(record,group)) || PENDING_STATUSES.includes(this.jobs.get(record.id)?.status as DownloadStatus) || this.manuallyPaused.has(record.id) || this.jobs.get(record.id)?.status === "cancelled") continue;
      const track = this.recordTrack(record);
      this.queueRecovery(track, record, this.createBatch([track],group),group);
    }
    this.emit();
    this.pump();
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
      async function* chunks() {
        for (let offset = 0; offset < record!.blob.size; offset += NATIVE_CHUNK_BYTES) {
          yield new Uint8Array(await record!.blob.slice(offset, offset + NATIVE_CHUNK_BYTES).arrayBuffer());
          await delay(0);
        }
      }
      bridge.setDownloadCollection?.(job.id, entry.group?.title ?? "");
      const published = await publishViaNativeBridge({ bridge, jobId: job.id, title: job.title,
        mimeType: record.mimeType, chunks: chunks(), received: record.size });
      const publicCopies = { ...record.publicCopies };
      // Old databases may have one verified file rather than a copy map.
      // Keep its reference on migration, even if publishing the new copy fails.
      if (record.publicStorage?.status === "published" && record.publicStorage.uri && !Object.values(publicCopies).some(copy=>copy.uri===record.publicStorage?.uri)) {
        publicCopies["@legacy"] = record.publicStorage;
      }
      publicCopies[entry.group?.id ?? "@single"] = published;
      const publicStorage = published.status === "published" ? published : record.publicStorage?.status === "published" ? record.publicStorage : published;
      await updateAudioMetadata(job.id, record.savedAt, { publicStorage, publicCopies });
      if (this.records.get(job.id)?.savedAt === record.savedAt) {
        this.records.set(job.id, { ...recordToMeta(record), publicStorage, publicCopies });
      }
      job.publicStorage = publicStorage;
      this.markTerminal(job, published.status === "published" ? "completed" : "failed", record.size, record.size,
        published.status === "published" ? undefined : "Saved offline; public copy failed. Retry publishing.");
      const recoveredRecord = { ...recordToMeta(record), publicStorage, publicCopies };
      void this.attachLyrics(recoveredRecord);
      if (entry.group) for (const listener of this.completedListeners) await listener({ ...recoveredRecord, groupId: entry.group.id, groupKind: entry.group.kind, groupTitle: entry.group.title });
    } catch (err) {
      this.markTerminal(job, "failed", job.loaded, job.total, classifyError(err));
    } finally {
      this.activeEntries.delete(job.id);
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
      for (const row of rows) this.records.set(row.id, recordToMeta(row));
    } catch {
      // Storage may be unavailable (private mode); downloads will report it.
    }
    this.restoreQueue();
    this.hydrated = true;
    this.networkChanged();
    const bridge = getNativeDownloadBridge();
    if (bridge?.getDownloadNetwork || bridge?.consumeDownloadAction) {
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
      // Consume a cold-start launch intent as soon as the queue is restored.
      poll();
      setInterval(poll, 500);
    }
    // Wait until initial UI hydration finishes; process stored blobs in the same bounded queue.
    setTimeout(() => this.scheduleRecovery(), 1500);
  }

  private handleOnline = () => {
    this.online = true;
    this.emit();
    this.networkChanged();
  };

  private handleOffline = () => {
    this.online = false;
    this.networkChanged();
  };

  async refreshFromStorage(): Promise<void> {
    try {
      const rows = await audioStorage.list();
      const present = new Set(rows.map((row) => row.id));
      this.records.clear();
      for (const row of rows) {
        this.records.set(row.id, recordToMeta(row));
        const job = this.jobs.get(row.id);
        if (job && !PENDING_STATUSES.includes(job.status)) job.publicStorage = row.publicStorage;
      }
      for (const [id, job] of this.jobs) {
        if (job.status === "completed" && !present.has(id)) this.jobs.delete(id);
      }
    } catch {}
    this.emit();
  }

  hasCompleted(id: string): boolean {
    return this.records.has(id);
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
    await this.hydrate();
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

    tracks.forEach((rawTrack, position) => {
      if (!rawTrack?.id) return;
      const track = { ...rawTrack, quality: capturedQuality } as Track & {
        quality?: StreamQuality;
      };
      this.tracks.set(track.id, track);
      const record = this.records.get(track.id);
      const existing = this.jobs.get(track.id);
      this.registerRequest(track.id, group);
      if (
        existing &&
        PENDING_STATUSES.includes(existing.status)
      ) {
        if (existing.status === "paused" && this.hasRunnableOwner(track.id)) existing.status = "queued";
        result.duplicates.push(track.id);
        batch.duplicates++;
        return;
      }
      if (record) {
        if (this.needsPublicRecovery(record) || this.needsGroupCopy(record, group)) {
          this.queueRecovery(track, record, batch.id, group);
          result.added.push(track.id);
        } else {
          result.duplicates.push(track.id);
          batch.duplicates++;
          // A song added to another collection can copy lyrics into that folder.
          void this.attachLyrics(record);
          if (group) for (const listener of this.completedListeners) void Promise.resolve(listener({ ...record, groupId: group.id, groupKind: group.kind, groupTitle: group.title })).catch(() => {});
        }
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
      job.groupIds = [...(this.groups.get(track.id) ?? [])];
      job.status = this.hasRunnableOwner(track.id) ? "queued" : "paused";
      job.retryCount = 0; job.retryAt = undefined;
      job.loaded = 0;
      job.total = getDownloadTestFileSize(track.id) ?? track.fileSize ?? 0;
      job.error = undefined;
      job.startedAt = undefined;
      job.finishedAt = undefined;
      batch.queued++;
      this.queue.push({
        track,
        group,
        groupIndex: startIndex + position,
        groupTotal,
        batchId: batch.id,
      });
      result.added.push(track.id);
    });

    this.checkBatch(batch);
    this.emit();
    this.networkChanged();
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

  private cancelJob(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || this.finalizing.has(id) || !PENDING_STATUSES.includes(job.status)) return false;
    this.queue = this.queue.filter((entry) => entry.track.id !== id);
    this.manuallyPaused.delete(id);
    // Keep collection ownership (`groups`) so a retry can publish all copies
    // and no other collection using this track is affected by the cancel.
    const nativeBridge = getNativeDownloadBridge();
    if (nativeBridge) {
      try { nativeBridge.cancelDownload?.(id); } catch { /* bridge closed */ }
    }
    this.runTokens.delete(id);
    this.controllers.get(id)?.abort();
    this.markTerminal(job, "cancelled", job.loaded, job.total, "Download cancelled.");
    return true;
  }

  cancel(id: string): boolean {
    const cancelled = this.cancelJob(id);
    if (!cancelled) return false;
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
      if (this.cancelJob(job.id)) cancelled.push(job.id);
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
    this.manuallyPaused.delete(id);
    this.detachFromBatch(job);
    this.jobs.delete(id);
    this.tracks.delete(id);
    this.order = this.order.filter((entry) => entry !== id);
    this.notificationIds.delete(id);
    this.emit();
    return true;
  }

  canRetry(id: string): boolean {
    const job = this.jobs.get(id);
    if (job && PENDING_STATUSES.includes(job.status)) return false;
    const record = this.records.get(id);
    return record ? this.needsPublicRecovery(record) || this.needsGroupCopy(record,job?.groupId ? this.groupInfo.get(job.groupId) ?? this.legacyGroup(record) : this.legacyGroup(record)) : Boolean(job && resolveTrackDownloadSource(job as Track));
  }

  retry(id: string): boolean {
    const job = this.jobs.get(id);
    if (job && PENDING_STATUSES.includes(job.status)) return false;
    // Retrying explicitly clears every pause flag that could block this track.
    this.manuallyPaused.delete(id);
    const knownOwners = this.groups.get(id);
    for (const groupId of knownOwners ?? []) this.pausedGroups.delete(groupId);
    if (job?.groupId) this.pausedGroups.delete(job.groupId);
    const record = this.records.get(id);
    if (record) {
      const group = job?.groupId ? this.groupInfo.get(job.groupId) ?? this.legacyGroup(record) : this.legacyGroup(record);
      if (!this.needsPublicRecovery(record) && !this.needsGroupCopy(record,group)) return false;
      const track = this.recordTrack(record);
      this.queueRecovery(track, record, this.createBatch([track],group),group);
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

    const hasKnownOwners = knownOwners !== undefined;
    if (knownOwners && knownOwners.size > 0) {
      for (const groupId of knownOwners) {
        const info = this.groupInfo.get(groupId);
        if (info) this.registerRequest(id, info);
      }
      job.groupIds = [...knownOwners];
    } else if (!hasKnownOwners && job.groupId && job.groupKind) {
      // Legacy queue entries saved before ownership was persisted separately.
      this.registerRequest(id, { id: job.groupId, kind: job.groupKind, title: job.groupTitle || "" });
    }
    const retryGroup = (!hasKnownOwners || (knownOwners?.size ?? 0) > 0) && job.groupId && job.groupKind
      ? { kind: job.groupKind, id: job.groupId, title: job.groupTitle || "", index: job.groupIndex, total: job.groupTotal }
      : undefined;
    job.status = this.allowed() ? "queued" : "waiting-network";
    job.retryCount = 0; job.retryAt = undefined;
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
    this.runTokens.delete(id);
    this.queue.push({
      track,
      group: retryGroup,
      groupIndex: job.groupIndex,
      groupTotal: job.groupTotal,
      batchId: job.batchId ?? "retry",
    });
    this.emit();
    this.pump();
    return true;
  }

  async removeGroupCopy(id: string, groupId: string): Promise<void> {
    const record = this.records.get(id); const copy = record?.publicCopies?.[groupId];
    if (!record || !copy || !record.publicCopies) return;
    const copies = { ...record.publicCopies }; delete copies[groupId];
    if (copy.status === "published" && copy.uri && copy.path && !Object.values(copies).some(c => c.uri === copy.uri)) {
      const raw = getNativeDownloadBridge()?.deleteManagedDownload?.(copy.uri,copy.path); if (!raw || !parseNativeJson(raw).ok) throw new Error("Could not delete collection copy");
      // Delete only this collection copy's managed lyrics; other copies stay.
      deleteLyricsSidecarForCopy(copy);
    }
    const publicStorage = record.publicStorage?.uri === copy.uri ? Object.values(copies).find(c=>c.status==="published") ?? {status:"app-only" as const} : record.publicStorage;
    await updateAudioMetadata(id,record.savedAt,{publicStorage,publicCopies:copies});
    this.records.set(id,{...record,publicCopies:copies,publicStorage}); this.groups.get(id)?.delete(groupId); this.emit();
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
    this.groups.delete(id); this.manuallyPaused.delete(id);
    this.tracks.delete(id);
    this.order = this.order.filter((entry) => entry !== id);
    try {
      const record = this.records.get(id);
      const copies = new Map([record?.publicStorage, ...Object.values(record?.publicCopies ?? {})].filter((x): x is DownloadPublicStorage => !!x && x.status === "published" && !!x.uri && !!x.path).map(x=>[x.uri,x]));
      for (const storage of copies.values()) {
        const bridge = getNativeDownloadBridge();
        const raw = bridge?.deleteManagedDownload?.(storage.uri!, storage.path!);
        if (bridge?.deleteManagedDownload && (!raw || !parseNativeJson(raw).ok)) throw new Error("Could not delete public copy");
        deleteLyricsSidecarForCopy(storage);
      }
      await audioStorage.remove(id);
      removeOfflineLyricsLocal(id);
      this.records.delete(id);
    } catch (error) {
      this.emit(); throw error;
    }
    {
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
    this.emit();
  }

  /** Signs out / clears this device: aborts work and forgets local state. */
  reset(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    this.queue = [];
    this.groups.clear(); this.groupInfo.clear(); this.notificationIds.clear(); this.notificationFinished = false; this.manuallyPaused.clear(); this.pausedGroups.clear(); this.activeEntries.clear();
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
      const next = this.queue.findIndex(entry => { const job = this.jobs.get(entry.track.id); return !this.running.has(entry.track.id) && job?.status === "queued" && (!job.retryAt || job.retryAt <= Date.now()) && this.hasRunnableOwner(entry.track.id) && (this.allowed() || entry.recover); });
      if (next < 0) break;
      const [entry] = this.queue.splice(next, 1);
      if (this.running.has(entry.track.id)) continue;
      const job = this.jobs.get(entry.track.id);
      if (!job || job.status !== "queued") continue;
      this.activeEntries.set(job.id, entry);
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
    const runToken = ++this.runSequence;
    this.runTokens.set(job.id, runToken);
    this.offlineInterrupted.delete(job.id);
    this.controllers.set(job.id, controller);
    const timeout = setTimeout(() => { if (!this.finalizing.has(job.id)) controller.abort(new Error("Download timeout")); }, 120000);
    this.running.add(job.id);
    job.status = "downloading";
    job.loaded = 0;
    job.error = undefined;
    job.startedAt = Date.now();
    this.emit();

    const isYoutubeSource = source.sourceId === YOUTUBE_DOWNLOAD_SOURCE_ID;
    const downloadVideoId = entry.track.youtubeId || (isValidVideoId(entry.track.id) ? entry.track.id : "");
    const androidBridge = getNativeDownloadBridge();
    androidBridge?.setDownloadCollection?.(job.id, entry.group?.title ?? "");
    const nativeBridge = isYoutubeSource && downloadVideoId ? androidBridge : null;
    let nativeNeedsCleanup = false;
    const discardNative = () => {
      if (!nativeBridge || !nativeNeedsCleanup) return;
      nativeNeedsCleanup = false;
      try { nativeBridge.cancelDownload(job.id); } catch { /* bridge closed */ }
      try { nativeBridge.finishDownload(job.id); } catch { /* bridge closed */ }
    };

    try {
      let chunks: Uint8Array[] = [];
      let received = 0;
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
            quality:
              (entry.track as Track & { quality?: StreamQuality }).quality ?? job.quality ?? "medium",
            signal: controller.signal,
            onProgress: (loaded, total) => {
              job.loaded = loaded;
              if (total > 0) job.total = total;
              this.emit();
            },
          });
          chunks = result.chunks;
          received = result.received;
          contentType = result.mimeType || contentType;
          nativeDone = true;
        } catch (nativeErr) {
          discardNative();
          if (controller.signal.aborted || !this.allowed()) { if(!this.allowed()) this.offlineInterrupted.add(job.id); throw nativeErr; }
          // Native path failed: fall through to the server relay below.
          console.warn("[Downloads] Native download failed; trying server relay", nativeErr);
        }
      }

      if (!nativeDone) {
        const response = await fetch(source.url, {
          signal: controller.signal,
          cache: "no-store",
          credentials: "same-origin",
        });
        if (!response.ok) {
          let detail = "";
          try {
            const payload = (await response.json()) as { error?: unknown };
            if (typeof payload?.error === "string") detail = payload.error;
          } catch {
            // The error body was not JSON; use the generic message below.
          }
          throw new Error(
            detail ? `${detail} (HTTP ${response.status})` :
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

        const declared = Number(response.headers.get("Content-Length")) || source.expectedSize || 0;
        job.total = declared > 0 ? declared : job.total;

        const reader = response.body?.getReader();

        if (!reader) {
          const blob = await response.blob();
          received = blob.size;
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
      if (job.total > 0 && received < job.total * 0.98) {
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
      const runnableOwners = [...(this.groups.get(job.id) ?? [])].filter(g=>!this.pausedGroups.has(g));
      const primary = runnableOwners.includes(entry.group?.id ?? "@single") ? entry.group?.id ?? "@single" : runnableOwners[0];
      if(primary) { entry.group=this.groupInfo.get(primary); androidBridge?.setDownloadCollection?.(job.id,entry.group?.title??""); }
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

      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
      const durableRecord = await audioStorage.get(job.id);
      if (durableRecord && durableRecord.savedAt === savedAt) {
        this.records.set(job.id, recordToMeta(durableRecord));
        this.emit();
      }
      const publicStorage = nativeDone && nativeBridge
        ? await finishNativeDownload(nativeBridge, job.id, received)
        : androidBridge
          ? await publishViaNativeBridge({
              bridge: androidBridge,
              jobId: job.id,
              title: job.title,
              mimeType: contentType || source.mimeType,
              chunks,
              received,
            })
          : undefined;
      if (nativeDone) nativeNeedsCleanup = false;
      job.publicStorage = publicStorage;
      const publicCopies: Record<string, DownloadPublicStorage> = {};
      if (publicStorage) {
        publicCopies[entry.group?.id ?? "@single"] = publicStorage;
        if (androidBridge?.setDownloadCollection) for (const groupId of this.groups.get(job.id) ?? []) {
          if (this.pausedGroups.has(groupId)) continue;
          if (groupId === (entry.group?.id ?? "@single")) continue;
          androidBridge.setDownloadCollection(job.id, this.groupInfo.get(groupId)?.title ?? "");
          publicCopies[groupId] = await publishViaNativeBridge({ bridge: androidBridge, jobId:job.id,title:job.title,mimeType:contentType,chunks,received });
        }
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
      this.records.set(job.id, record);
      this.markTerminal(job, publicStorage && publicStorage.status !== "published" ? "failed" : "completed", received, received,
        publicStorage && publicStorage.status !== "published" ? "Saved offline; public copy incomplete. Retry publishing." : undefined);
      this.emit();
      // Attach lyrics after the audio is safely stored; never fail the download.
      void this.attachLyrics(record);

      for (const listener of this.completedListeners) {
        try {
          const owners = [...(this.groups.get(job.id) ?? [])].filter(g => g !== "@single" && !this.pausedGroups.has(g));
          const groups = [...owners, ...((this.groups.get(job.id)?.has("@single") || !owners.length) ? [undefined] : [])];
          for (const groupId of groups) await listener({ ...record, groupId, groupTitle: this.groupInfo.get(groupId ?? "")?.title ?? record.groupTitle, groupKind: groupId?.startsWith("album:") ? "album" : groupId?.startsWith("podcast:") ? "podcast" : groupId ? "playlist" : record.groupKind });
        } catch {
          // The file is safe; library metadata sync can retry.
        }
      }
    } catch (err) {
      if (this.runTokens.get(job.id) === runToken) {
        const retryable = this.offlineInterrupted.has(job.id) || /timeout|network|fetch|load failed|interrupted|\b(408|429|5\d\d|403|410)\b/i.test(String(err)) || controller.signal.reason instanceof Error;
        if ((job.status as DownloadStatus) === "cancelled" || !this.jobs.has(job.id)) { /* explicit cancellation wins */ }
        else if (this.interrupted.has(job.id)) { this.queue.push(entry); if (!this.hasRunnableOwner(job.id)) job.status = "paused"; }
        else if (retryable && (this.offlineInterrupted.has(job.id) || (job.retryCount ?? 0) < MAX_RETRIES)) {
          job.status = this.allowed() ? "queued" : "waiting-network"; job.loaded = 0; job.error = undefined;
          if (!this.offlineInterrupted.has(job.id)) { job.retryCount = (job.retryCount ?? 0) + 1; const backoff = 500 * 2 ** (job.retryCount - 1); job.retryAt = Date.now() + backoff; setTimeout(() => this.pump(), backoff); }
          this.queue.push(entry);
        } else { this.markTerminal(job, "failed", job.loaded, job.total, classifyError(err)); }
        this.emit();
      }
    } finally {
      if (this.runTokens.get(job.id) === runToken) this.runTokens.delete(job.id);
      clearTimeout(timeout);
      discardNative();
      this.interrupted.delete(job.id);
      this.activeEntries.delete(job.id);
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
