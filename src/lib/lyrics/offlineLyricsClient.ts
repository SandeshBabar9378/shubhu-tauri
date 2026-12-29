/**
 * Offline lyrics sidecar orchestration (browser/client side).
 *
 * - Uses the same multi-provider lyrics resolver as online playback.
 * - Saves `.lyrics.json` sidecars next to each published audio copy through
 *   the native bridge, which verifies the stored file before reporting success.
 * - Keeps a local cached copy per song for offline playback even when the
 *   public sidecar cannot be written.
 * - Deletes only the managed sidecar for the audio copy being removed.
 */

import type { DownloadPublicStorage } from "@/lib/audioStorage";
import { DEFAULT_PROVIDER_ORDER, WORD_PROVIDER_ORDER, type LyricsSyncType } from "@/lib/lyrics/providers";
import { loadResolvedLyrics } from "@/lib/lyrics/resolveClient";
import { readCachedTranscripts, writeCachedTranscripts, loadTranscripts } from "@/lib/transcriptClient";
import { hasNonLatinLetters, isValidTranscriptList } from "@/lib/transcript";
import {
  buildOfflineLyricsSidecar,
  parseLyricsSidecar,
  serializeLyricsSidecar,
  type OfflineLyricsSidecar,
  type SidecarTrackInfo,
} from "@/lib/lyrics/lyricsSidecar";

const LOCAL_PREFIX = "shubhu_offline_lyrics_v1:";

export interface OfflineLyricsTrack extends SidecarTrackInfo {
  isPodcast?: boolean;
  isTest?: boolean;
  duration?: number;
  publicStorage?: DownloadPublicStorage;
  publicCopies?: Record<string, DownloadPublicStorage>;
}

interface NativeLyricsBridge {
  writeManagedLyricsSidecar?(audioUri: string, audioPath: string, json: string): string;
  readManagedLyricsSidecar?(audioUri: string, audioPath: string): string;
  deleteManagedLyricsSidecar?(audioUri: string, audioPath: string): string;
  getDownloadNetwork?(): string;
}

function getBridge(): NativeLyricsBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { ShubhuNative?: NativeLyricsBridge }).ShubhuNative;
  return bridge ?? null;
}

function parseBridgeResult(raw: string | undefined): {
  ok: boolean;
  verified?: boolean;
  content?: string;
  error?: string;
  publicPath?: string;
} {
  if (!raw) return { ok: false, error: "empty bridge response" };
  try {
    const parsed = JSON.parse(raw) as {
      ok?: boolean;
      verified?: boolean;
      content?: string;
      error?: string;
      publicPath?: string;
    };
    return {
      ok: parsed.ok === true,
      verified: parsed.verified === true,
      content: typeof parsed.content === "string" ? parsed.content : undefined,
      error: parsed.error,
      publicPath: parsed.publicPath,
    };
  } catch {
    return { ok: false, error: "invalid bridge response" };
  }
}

// ─── Local cache (original + Roman stored separately) ───────────────────────

export function saveOfflineLyricsLocal(sidecar: OfflineLyricsSidecar): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_PREFIX + sidecar.songId, serializeLyricsSidecar(sidecar));
  } catch {
    // Quota or private mode: public sidecar still exists when publishing worked.
  }
}

export function readOfflineLyricsLocal(songId: string): OfflineLyricsSidecar | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCAL_PREFIX + songId);
    if (!raw) return null;
    const parsed = parseLyricsSidecar(raw);
    if (!parsed) window.localStorage.removeItem(LOCAL_PREFIX + songId);
    return parsed;
  } catch {
    return null;
  }
}

export function hasOfflineLyricsLocal(songId: string): boolean {
  return readOfflineLyricsLocal(songId) !== null;
}

export function removeOfflineLyricsLocal(songId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LOCAL_PREFIX + songId);
  } catch {
    // Ignore storage errors.
  }
}

/** Cached Roman lines for a sidecar (separate cache key per song). */
export function readSidecarRoman(sidecar: OfflineLyricsSidecar): string[] | null {
  const lines = sidecar.lines.map((line) => line.text);
  if (Array.isArray(sidecar.romanizedLines) && sidecar.romanizedLines.some((line) => line.trim())) {
    // Keep the separate Roman cache warm so offline playback never needs Gemini.
    writeCachedTranscripts(sidecar.songId, sidecar.romanizedLines);
    return sidecar.romanizedLines;
  }
  return readCachedTranscripts(sidecar.songId, lines);
}

// ─── Public sidecar publish / read / delete ─────────────────────────────────

function uniquePublishedCopies(
  copies: Array<DownloadPublicStorage | undefined | null>,
): DownloadPublicStorage[] {
  const seen = new Set<string>();
  const out: DownloadPublicStorage[] = [];
  for (const copy of copies) {
    if (!copy || copy.status !== "published" || !copy.uri || !copy.path) continue;
    const key = `${copy.uri}|${copy.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(copy);
  }
  return out;
}

export function collectTrackPublicCopies(track: {
  publicStorage?: DownloadPublicStorage;
  publicCopies?: Record<string, DownloadPublicStorage>;
}): DownloadPublicStorage[] {
  return uniquePublishedCopies([
    track.publicStorage,
    ...Object.values(track.publicCopies ?? {}),
  ]);
}

export interface SidecarPublishResult {
  supported: boolean;
  attempted: number;
  verified: number;
  failed: number;
  errors: string[];
}

/**
 * Writes the sidecar next to every published audio copy. A copy counts as
 * saved only when the native side verified the stored file.
 */
export async function publishSidecarToPublicCopies(
  sidecar: OfflineLyricsSidecar,
  track: { publicStorage?: DownloadPublicStorage; publicCopies?: Record<string, DownloadPublicStorage> },
): Promise<SidecarPublishResult> {
  const copies = collectTrackPublicCopies(track);
  const bridge = getBridge();
  const result: SidecarPublishResult = {
    supported: typeof bridge?.writeManagedLyricsSidecar === "function",
    attempted: 0,
    verified: 0,
    failed: 0,
    errors: [],
  };
  if (!result.supported || !bridge?.writeManagedLyricsSidecar || copies.length === 0) {
    return result;
  }
  const json = serializeLyricsSidecar(sidecar);
  for (const copy of copies) {
    result.attempted += 1;
    try {
      const raw = bridge.writeManagedLyricsSidecar(copy.uri!, copy.path!, json);
      const parsed = parseBridgeResult(raw);
      if (parsed.ok && parsed.verified) {
        result.verified += 1;
      } else {
        result.failed += 1;
        result.errors.push(parsed.error || "Sidecar verification failed");
      }
    } catch (error) {
      result.failed += 1;
      result.errors.push(error instanceof Error ? error.message : "Sidecar write failed");
    }
  }
  return result;
}

/** Reads a sidecar from any published audio copy (fallback when local is clear). */
export async function readPublicSidecar(
  track: { publicStorage?: DownloadPublicStorage; publicCopies?: Record<string, DownloadPublicStorage> },
): Promise<OfflineLyricsSidecar | null> {
  const bridge = getBridge();
  if (!bridge?.readManagedLyricsSidecar) return null;
  for (const copy of collectTrackPublicCopies(track)) {
    try {
      const raw = bridge.readManagedLyricsSidecar(copy.uri!, copy.path!);
      const parsed = parseBridgeResult(raw);
      if (parsed.ok && parsed.content) {
        const sidecar = parseLyricsSidecar(parsed.content);
        if (sidecar) return sidecar;
      }
    } catch {
      // Try the next copy.
    }
  }
  return null;
}

/** Deletes only the managed sidecar that belongs to this audio copy. */
export function deleteLyricsSidecarForCopy(copy: DownloadPublicStorage | undefined | null): void {
  if (!copy || copy.status !== "published" || !copy.uri || !copy.path) return;
  const bridge = getBridge();
  if (!bridge?.deleteManagedLyricsSidecar) return;
  try {
    bridge.deleteManagedLyricsSidecar(copy.uri, copy.path);
  } catch {
    // Missing sidecar or bridge closed: audio deletion continues.
  }
}

/** Offline playback loader: local cache first, then the public sidecar file. */
export async function loadOfflineLyricsForTrack(
  songId: string,
  track?: { publicStorage?: DownloadPublicStorage; publicCopies?: Record<string, DownloadPublicStorage> },
): Promise<OfflineLyricsSidecar | null> {
  const local = readOfflineLyricsLocal(songId);
  if (local) return local;
  if (!track) return null;
  const remote = await readPublicSidecar(track);
  if (remote) {
    if (remote.songId === songId) saveOfflineLyricsLocal(remote);
    return remote;
  }
  return null;
}

// ─── Resolution + download ──────────────────────────────────────────────────

function currentNetworkPolicy(): "wifi" | "cellular" | "both" {
  if (typeof window === "undefined") return "both";
  try {
    const value = window.localStorage.getItem("shubhu_download_network");
    return value === "wifi" || value === "cellular" ? value : "both";
  } catch {
    return "both";
  }
}

function networkPermitsLyrics(): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  const policy = currentNetworkPolicy();
  if (policy === "both") return true;
  const transport = (() => {
    try {
      const value = getBridge()?.getDownloadNetwork?.();
      if (value === "wifi" || value === "cellular" || value === "offline") return value;
    } catch {
      // Fall through to unknown.
    }
    return "unknown";
  })();
  if (transport === "offline") return false;
  if (transport === "unknown") return true;
  return transport === policy;
}

async function fetchRomanizedLines(
  track: OfflineLyricsTrack,
  lines: Array<{ text: string; romanization: string | null }>,
): Promise<string[] | undefined> {
  const needs = lines.some((line) => hasNonLatinLetters(line.text) && !line.romanization?.trim());
  if (!needs) return undefined;
  const sourceLines = lines.map((line) => line.text);
  const cached = readCachedTranscripts(track.id, sourceLines);
  if (cached) return cached;
  try {
    const result = await loadTranscripts(track.id, sourceLines);
    if (isValidTranscriptList(sourceLines, result.transcriptions)) {
      return result.transcriptions;
    }
  } catch {
    // Romanization is optional; never block the sidecar.
  }
  return undefined;
}

export interface DownloadLyricsResult {
  ok: boolean;
  status:
    | "saved"
    | "already-saved"
    | "offline"
    | "network-policy"
    | "not-found"
    | "error";
  reason?: string;
  sidecar?: OfflineLyricsSidecar;
  publish?: SidecarPublishResult;
}

export async function resolveAndSaveOfflineLyrics(
  track: OfflineLyricsTrack,
  options: { skipNetworkCheck?: boolean } = {},
): Promise<DownloadLyricsResult> {
  if (track.isPodcast || track.isTest) {
    return { ok: false, status: "not-found", reason: "Lyrics are not saved for this item." };
  }
  const title = (track.title || "").trim();
  const artist = (track.artist || "").trim();
  if (!title && !artist) return { ok: false, status: "not-found", reason: "Missing song metadata." };

  if (!options.skipNetworkCheck) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return { ok: false, status: "offline", reason: "Offline: lyrics need an internet connection." };
    }
    if (!networkPermitsLyrics()) {
      return { ok: false, status: "network-policy", reason: "Download network setting does not allow lyrics right now." };
    }
  }

  const query = {
    title,
    artist,
    album: track.album || "",
    durationSec: Math.max(0, Math.round(track.duration ?? 0)),
    videoId: track.youtubeId ?? null,
  };

  try {
    let result = await loadResolvedLyrics({ order: [...DEFAULT_PROVIDER_ORDER], query });
    if (result.status === "aborted") return { ok: false, status: "error", reason: "Cancelled." };
    if (result.status === "ok" && result.payload.syncType !== "word") {
      // Try word-synchronized providers without blocking the line result for long.
      const upgrade = await Promise.race([
        loadResolvedLyrics({ order: [...WORD_PROVIDER_ORDER], query }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
      ]);
      if (upgrade && upgrade.status === "ok" && upgrade.payload.syncType === "word") {
        result = upgrade;
      }
    }
    if (result.status !== "ok") {
      return {
        ok: false,
        status: result.code === "lyrics_not_found" ? "not-found" : "error",
        reason: result.message,
      };
    }

    const payload = result.payload;
    const romanized = await fetchRomanizedLines(
      track,
      payload.lyrics.lines.map((line) => ({ text: line.text, romanization: line.romanization })),
    );
    const sidecar = buildOfflineLyricsSidecar(track, payload, romanized);
    saveOfflineLyricsLocal(sidecar);
    const publish = await publishSidecarToPublicCopies(sidecar, track);
    return { ok: true, status: "saved", sidecar, publish };
  } catch (error) {
    return {
      ok: false,
      status: "error",
      reason: error instanceof Error ? error.message : "Lyrics could not be saved.",
    };
  }
}

/** Called by the download manager once the audio itself is safely stored. */
export async function saveLyricsForDownloadedTrack(
  track: OfflineLyricsTrack,
): Promise<DownloadLyricsResult> {
  return resolveAndSaveOfflineLyrics(track);
}

export interface MissingLyricsSummary {
  total: number;
  processed: number;
  saved: number;
  sidecarsVerified: number;
  sidecarsFailed: number;
  failed: number;
  skipped: number;
  alreadyHave: number;
  messages: string[];
}

/**
 * Settings → Downloads → "Download missing lyrics".
 * Fetches lyrics only; never re-downloads audio.
 */
export async function downloadMissingLyricsForRecords(
  records: OfflineLyricsTrack[],
  options: {
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<MissingLyricsSummary> {
  const candidates = records.filter((record) => !record.isPodcast && !record.isTest);
  const summary: MissingLyricsSummary = {
    total: candidates.length,
    processed: 0,
    saved: 0,
    sidecarsVerified: 0,
    sidecarsFailed: 0,
    failed: 0,
    skipped: 0,
    alreadyHave: 0,
    messages: [],
  };
  if (candidates.length === 0) return summary;
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    summary.skipped = candidates.length;
    summary.messages.push("You are offline. Connect to the internet to download lyrics.");
    return summary;
  }
  if (!networkPermitsLyrics()) {
    summary.skipped = candidates.length;
    summary.messages.push("Download network setting does not allow lyrics right now.");
    return summary;
  }

  for (const record of candidates) {
    if (options.signal?.aborted) break;
    summary.processed += 1;
    options.onProgress?.(summary.processed, candidates.length);
    if (hasOfflineLyricsLocal(record.id)) {
      summary.alreadyHave += 1;
      continue;
    }
    const result = await resolveAndSaveOfflineLyrics(record);
    if (result.ok) {
      summary.saved += 1;
      if (result.publish) {
        if (!result.publish.supported) {
          summary.messages.push("Public lyrics files are not available on this platform; lyrics are saved inside the app.");
        } else if (result.publish.failed > 0) {
          summary.sidecarsFailed += result.publish.failed;
          summary.messages.push(
            `Saved in app for ${record.title}, but ${result.publish.failed} public lyrics file(s) could not be verified.`,
          );
        }
        summary.sidecarsVerified += result.publish.verified;
      }
    } else if (result.status === "offline" || result.status === "network-policy") {
      summary.skipped += 1;
      if (result.reason) summary.messages.push(result.reason);
      break;
    } else if (result.status === "not-found") {
      summary.skipped += 1;
    } else {
      summary.failed += 1;
      if (result.reason) summary.messages.push(result.reason);
    }
  }
  return summary;
}

export function lyricsSyncTypeLabel(syncType: LyricsSyncType | string): string {
  if (syncType === "word") return "Word synced";
  if (syncType === "line") return "Line synced";
  return "Plain lyrics";
}
