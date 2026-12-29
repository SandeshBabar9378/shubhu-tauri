/**
 * Native Android audio engine for the Tauri wrapper.
 *
 * The mobile wrapper loads the remote web app inside Android WebView. A hidden
 * YouTube iframe (and plain <audio>) is paused by Android when the app goes to
 * the background, so streaming songs are handed to a native Media3 ExoPlayer
 * running inside a MediaSessionService foreground service instead. That keeps
 * audio alive on lock/minimize and provides working system play/pause controls.
 *
 * The plugin exposes a small command surface over Tauri IPC. We poll its state
 * while a track is loaded so notification/lock-screen actions are reflected in
 * the React UI as soon as the WebView is running again.
 */

import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import type { OfflineRepeatMode } from "./offlineQueue";
import {
  resolveAudioStreamWithFetch,
  type StreamFetch,
  type StreamQuality,
} from "@/lib/ytStream";

export type NativeStreamQuality = StreamQuality;

export type NativeAudioStatus = "idle" | "loading" | "playing" | "ended" | "error";

export interface NativeAudioState {
  status: NativeAudioStatus;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  buffering: boolean;
  rate: number;
  error?: string;
  localQueue?: boolean;
  localTrackId?: string;
  localPreviousId?: string;
  localNextId?: string;
  localSleepEnded?: boolean;
  localTransitionReason?: number;
  failedLocalIds?: string[];
}

interface NativeLocalQueueItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  uri?: string;
  artworkUri?: string;
  audio?: () => Promise<{ blob: Blob; key: string; artwork?: string; published?: { uri: string; bytes: number } } | null>;
}

interface NativeQueueOptions {
  shuffle: boolean;
  repeat: OfflineRepeatMode;
  sleep: boolean;
}

export interface NativeTrackRequest {
  videoId: string;
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  quality?: NativeStreamQuality;
  startSeconds?: number;
  autoplay?: boolean;
  /** Downloaded audio bytes; played from a local file instead of the network. */
  localBlob?: Blob;
  /** Stable key used to store the local file on the device. */
  localKey?: string;
  /** Android MediaStore item. Media3 reads this directly via ContentResolver. */
  contentUri?: string;
  localQueue?: { items: NativeLocalQueueItem[]; selected: string; options: NativeQueueOptions };
}

export interface NativeAudioCallbacks {
  onState?: (state: NativeAudioState) => void;
  onEnded?: () => void;
  onError?: (message: string) => void;
  /** Notification / headset next button. */
  onNext?: () => void;
  /** Notification / headset previous button. */
  onPrevious?: () => void;
}

export interface NativeAudioEngine {
  loadNativeTrack: (request: NativeTrackRequest) => void;
  loadVideoById: (params: { videoId: string; startSeconds?: number } | string) => void;
  cueVideoById?: (params: { videoId: string; startSeconds?: number } | string) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  unMute?: () => void;
  mute?: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  setVolume: (volume: number) => void;
  getVolume: () => number;
  setPlaybackRate: (rate: number) => void;
  getPlaybackRate: () => number;
  getAvailablePlaybackRates: () => number[];
  getCurrentTime: () => number;
  getDuration: () => number;
  setPlaybackQuality?: (quality: string) => void;
  getAvailableQualityLevels?: () => string[];
  /** True once this session has handed a source URL to the native player. */
  hasLoadedSource: () => boolean;
  supportsLocalBlobs: () => boolean;
  ownsLocalQueue: () => boolean;
  setLocalQueueOptions: (options: NativeQueueOptions) => void;
  stepLocalQueue: (next: boolean) => boolean;
  swipeLocalQueue: (next: boolean, fromId: string, targetId: string) => void;
  orderLocalQueue: (ids: string[]) => void;
  /** Pull the native state immediately (used after returning to foreground). */
  syncNow: () => void;
  destroy: () => void;
}

type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

interface NativeBridgeResult {
  ok?: boolean;
  error?: string;
  state?: NativeAudioState;
  streamUrl?: string;
  mimeType?: string;
  localUrl?: string;
  verified?: boolean;
}

/** JavaScript interface injected by MainActivity in the Android shell. */
interface ShubhuNativeBridge {
  initialize(): string;
  setTrackSource?(src: string, title: string | null, artist: string | null, artworkUrl: string | null, id: string, album: string | null): string;
  setSource(src: string | null, title: string | null, artist: string | null, artworkUrl: string | null): string;
  play(): string;
  pause(): string;
  seekTo(position: number): string;
  setRate(rate: number): string;
  getState(): string;
  resolveStream(videoId: string, quality: string): string;
  uploadLocalAudio(trackId: string, offset: number, base64Chunk: string, last: boolean): string;
  lookupLocalAudio?(key: string, size: number): string;
  verifyPublicDownload?(uri: string, bytes: number): string;
  setLocalQueue?(items: string, selected: string, start: number, shuffle: boolean, repeat: string, sleep: boolean): string;
  setLocalQueueOptions?(shuffle: boolean, repeat: string, sleep: boolean): string;
  stepLocalQueue?(next: boolean): string;
  swipeLocalQueue?(next: boolean, fromId: string, targetId: string): string;
  orderLocalQueue?(ids: string): string;
  selfTest?(videoId: string, quality: string): string;
}

function getBridge(): ShubhuNativeBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { ShubhuNative?: ShubhuNativeBridge }).ShubhuNative;
  return bridge && typeof bridge.initialize === "function" ? bridge : null;
}

function parseBridgeResult(raw: string): NativeBridgeResult {
  try {
    return JSON.parse(raw) as NativeBridgeResult;
  } catch {
    return { ok: false, error: "Invalid native response" };
  }
}

function getInvoke(): TauriInvoke | null {
  if (typeof window === "undefined") return null;
  const internals = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: TauriInvoke };
  }).__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function" ? internals.invoke.bind(internals) : null;
}

/** True only inside the Tauri Android shell (desktop/web keep their engines). */
export function isTauriAndroid(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (getBridge()) return true;
  return !!getInvoke() && /Android/i.test(navigator.userAgent);
}

// InnerTube rejects requests carrying a third-party Origin header. The native
// HTTP plugin forwards headers as-is, so send YouTube's own origin.
const nativeYoutubeFetch: StreamFetch = (input, init) =>
  tauriFetch(input, {
    ...(init as RequestInit),
    headers: {
      ...((init?.headers as Record<string, string> | undefined) ?? {}),
      Origin: "https://www.youtube.com",
    },
  }) as Promise<Pick<Response, "ok" | "status" | "json">>;

/**
 * Resolves a playable audio URL from the phone itself. googlevideo URLs are
 * bound to the IP that requested them, so resolving on-device lets ExoPlayer
 * stream the whole file directly (with native HTTP Range seeking) instead of
 * relaying bytes through a serverless function.
 */
async function resolveViaServer(videoId: string, quality: NativeStreamQuality): Promise<string> {
  const res = await fetch(
    `/api/stream?videoId=${encodeURIComponent(videoId)}&quality=${encodeURIComponent(quality)}`,
    { cache: "no-store" },
  );
  if (!res.ok) throw new Error(`Stream API returned ${res.status}`);
  const data = (await res.json()) as { streamUrl?: string | null };
  if (!data?.streamUrl) throw new Error("Stream API returned no audio URL");
  return data.streamUrl;
}

async function resolveNativeStreamUrl(
  videoId: string,
  quality: NativeStreamQuality,
): Promise<string> {
  // Best path on Android: resolve inside the native bridge using the phone's
  // own network. Datacenter IPs (including Vercel) mint googlevideo URLs that
  // can be rejected with HTTP 403 when the phone later fetches them.
  const bridge = getBridge();
  if (bridge) {
    try {
      const result = parseBridgeResult(bridge.resolveStream(videoId, quality));
      if (result.ok && result.streamUrl) {
        console.info("[NativeAudio] Stream resolved via bridge");
        return result.streamUrl;
      }
      console.warn("[NativeAudio] Bridge stream resolve failed", result.error || "no stream");
    } catch (bridgeErr) {
      console.warn("[NativeAudio] Bridge stream resolve threw", bridgeErr);
    }
  } else {
    console.warn("[NativeAudio] No native bridge; resolving through Tauri HTTP");
  }

  // Next: resolve on the phone with the native HTTP plugin so the URL is
  // minted for the device's own IP.
  try {
    const stream = await resolveAudioStreamWithFetch(
      videoId,
      { preferMp4: true, quality },
      nativeYoutubeFetch,
    );
    if (stream.status === "ok" && stream.streamUrl) {
      console.info("[NativeAudio] Stream resolved via Tauri HTTP");
      return stream.streamUrl;
    }
    console.warn("[NativeAudio] Tauri HTTP resolve returned no stream", stream.status);
  } catch (deviceErr) {
    console.warn("[NativeAudio] On-device stream resolve failed", deviceErr);
  }

  // Last fallback: same-origin server resolution (plain HTTPS fetch).
  try {
    console.info("[NativeAudio] Falling back to server stream resolve");
    return await resolveViaServer(videoId, quality);
  } catch (serverErr) {
    console.warn("[NativeAudio] Server stream resolve failed", serverErr);
  }

  throw new Error("YouTube did not provide a direct audio stream for this song.");
}

export function getNativeBridge() {
  return getBridge();
}

const LOCAL_CHUNK_BYTES = 512 * 1024;

/** Uploads a downloaded Blob to the app's private files dir for offline ExoPlayer playback. */
async function uploadLocalBlob(
  bridge: ShubhuNativeBridge,
  key: string,
  blob: Blob,
): Promise<string> {
  let offset = 0;
  let localUrl = "";
  while (offset < blob.size) {
    const slice = blob.slice(offset, Math.min(blob.size, offset + LOCAL_CHUNK_BYTES));
    const bytes = new Uint8Array(await slice.arrayBuffer());
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(
        null,
        bytes.subarray(i, i + step) as unknown as number[],
      );
    }
    const last = offset + bytes.length >= blob.size;
    const result = parseBridgeResult(
      bridge.uploadLocalAudio(key, offset, btoa(binary), last),
    );
    if (!result.ok) {
      throw new Error(result.error || "Could not store the offline audio file.");
    }
    if (last) localUrl = String(result.localUrl || "");
    offset += bytes.length;
  }
  if (!localUrl) throw new Error("The offline audio file is unavailable.");
  return localUrl;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return "Native audio failed";
}

function parseParams(
  params: { videoId: string; startSeconds?: number } | string,
): { videoId: string; startSeconds?: number } {
  return typeof params === "string" ? { videoId: params } : params;
}

const POLL_INTERVAL_MS = 500;

export function createNativeAudioEngine(callbacks: NativeAudioCallbacks): NativeAudioEngine {
  let invoke = getInvoke();

  let disposed = false;
  let initialized = false;
  let initPromise: Promise<void> | null = null;

  let generation = 0;
  let hasSource = false;
  let sourceRequest: NativeTrackRequest | null = null;
  let chain: Promise<void> = Promise.resolve();
  let pendingOps = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let inFlightGetState = false;

  let currentTimeCache = 0;
  let durationCache = 0;
  let rateCache = 1;
  let volumeCache = 100;
  let playingCache = false;
  /** Whether the last command asked ExoPlayer to play (covers buffering). */
  let playIntent = false;
  let lastStateAt = 0;
  let endedFired = false;
  let lastNotifiedError: string | null = null;
  let localQueue = false;

  const mediaActionHandler = (action: string) => {
    if (disposed) return;
    if (action === "next") callbacks.onNext?.();
    else if (action === "previous" || action === "prev") callbacks.onPrevious?.();
  };
  if (typeof window !== "undefined") {
    (window as unknown as { __shubhuMediaAction?: (action: string) => void }).__shubhuMediaAction =
      mediaActionHandler;
  }

  function now(): number {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  async function callApi<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    const bridge = getBridge();
    if (bridge) {
      let raw: string;
      switch (command) {
        case "initialize":
          raw = bridge.initialize();
          break;
        case "set_source": {
          const src = String(args?.src ?? "");
          const title = args?.title == null ? null : String(args.title);
          const artist = args?.artist == null ? null : String(args.artist);
          const artwork = args?.artworkUrl == null ? null : String(args.artworkUrl);
          raw = bridge.setTrackSource
            ? bridge.setTrackSource(src, title, artist, artwork, String(args?.id ?? ""), args?.album == null ? null : String(args.album))
            : bridge.setSource(src, title, artist, artwork);
          break;
        }
        case "play":
          raw = bridge.play();
          break;
        case "pause":
          raw = bridge.pause();
          break;
        case "seek_to":
          raw = bridge.seekTo(Number(args?.position ?? 0));
          break;
        case "set_rate":
          raw = bridge.setRate(Number(args?.rate ?? 1));
          break;
        case "get_state":
          raw = bridge.getState();
          break;
        default:
          throw new Error(`Unsupported native command: ${command}`);
      }
      const result = parseBridgeResult(raw);
      if (!result.ok || !result.state) throw new Error(result.error || "Native audio error");
      return result.state as T;
    }
    if (!invoke) invoke = getInvoke();
    if (!invoke) throw new Error("Native IPC is unavailable");
    return (await invoke(`plugin:native-audio|${command}`, args ?? {})) as T;
  }

  async function ensureInit(): Promise<void> {
    if (initialized) return;
    if (!initPromise) {
      initPromise = (async () => {
        await callApi<NativeAudioState>("initialize");
        initialized = true;
      })();
    }
    try {
      await initPromise;
    } catch (err) {
      initPromise = null;
      throw err;
    }
  }

  function applyState(state: NativeAudioState): void {
    if (disposed || !state) return;
    localQueue = state.localQueue === true;
    const t = Number(state.currentTime);
    if (Number.isFinite(t) && t >= 0) currentTimeCache = t;
    const d = Number(state.duration);
    if (Number.isFinite(d) && d > 0) durationCache = d;
    const r = Number(state.rate);
    if (Number.isFinite(r) && r > 0) rateCache = r;

    // ExoPlayer reports isPlaying=false while buffering and while paused with
    // a buffered source. Combine the plugin state with our last play/pause
    // intent so buffering shows as playing, but a cued/paused track stays
    // paused even if it is still buffering.
    let playing: boolean;
    if (state.status === "ended" || state.status === "error" || state.status === "idle") {
      playing = state.status === "idle" ? state.isPlaying : false;
      playIntent = playing;
    } else if (state.status === "playing" || state.isPlaying) {
      playing = true;
      playIntent = true;
    } else {
      // status === "loading" while buffering
      playing = playIntent;
    }
    playingCache = playing;
    lastStateAt = now();

    callbacks.onState?.({ ...state, isPlaying: playing });

    const ended = state.status === "ended" || state.localSleepEnded === true;
    if (!ended) endedFired = false;
    if (ended && !endedFired) {
      endedFired = true;
      callbacks.onEnded?.();
    }
    if (state.status === "error" && state.error) {
      if (state.error !== lastNotifiedError) {
        lastNotifiedError = state.error;
        callbacks.onError?.(state.error);
      }
    } else if (state.status !== "error") {
      lastNotifiedError = null;
    }
  }

  function syncNow(): void {
    if (disposed || !initialized || !hasSource || pendingOps > 0 || inFlightGetState) return;
    const gen = generation;
    inFlightGetState = true;
    callApi<NativeAudioState>("get_state")
      .then((state) => {
        if (!disposed && gen === generation && pendingOps === 0) applyState(state);
      })
      .catch(() => {
        /* transient IPC failure while backgrounded */
      })
      .finally(() => {
        inFlightGetState = false;
      });
  }

  function startPolling(): void {
    if (pollTimer !== null || disposed) return;
    pollTimer = setInterval(syncNow, POLL_INTERVAL_MS);
  }

  function enqueue(label: string, gen: number, task: () => Promise<void>): void {
    pendingOps++;
    chain = chain
      .then(async () => {
        if (disposed || gen !== generation) return;
        try {
          await task();
        } catch (err) {
          if (!disposed && gen === generation) {
            console.warn(`[NativeAudio] ${label} failed`, err);
            callbacks.onError?.(errorMessage(err));
          }
        }
      })
      .finally(() => {
        pendingOps = Math.max(0, pendingOps - 1);
      });
  }

  function loadNativeTrack(request: NativeTrackRequest): void {
    generation++;
    const gen = generation;
    hasSource = true;
    sourceRequest = request;
    endedFired = false;
    localQueue = false;
    lastNotifiedError = null;
    const start = Math.max(0, Number(request.startSeconds) || 0);
    currentTimeCache = start;
    durationCache = 0;
    playIntent = request.autoplay !== false;
    lastStateAt = now();

    enqueue("set_source", gen, async () => {
      await ensureInit();
      // The JS bridge is enough on its own; Tauri IPC is only a fallback for
      // older shells without the bridge.
      if (!getBridge()) {
        if (!invoke) invoke = getInvoke();
        if (!invoke) throw new Error("Tauri IPC is unavailable");
      }

      const bridge = getBridge();
      if (request.localQueue && bridge?.setLocalQueue) {
        const { items, selected, options } = request.localQueue;
        const prepared = [];
        for (const item of items) {
          if (disposed || gen !== generation) return;
          let uri = item.uri;
          let artworkUrl = item.artworkUri;
          if (!uri && item.audio) {
            try {
              const record = await item.audio();
              if (disposed || gen !== generation) return;
              if (record) {
                const published = record.published;
                const result = published && bridge.verifyPublicDownload?.(published.uri, published.bytes);
                if (published && result && parseBridgeResult(result).verified) {
                  uri = published.uri;
                } else {
                  const existing = bridge.lookupLocalAudio?.(record.key, record.blob.size);
                  uri = (existing && parseBridgeResult(existing).localUrl) ||
                    await uploadLocalBlob(bridge, record.key, record.blob);
                }
                if (record.artwork) {
                  try {
                    const blob = await (await fetch(record.artwork)).blob();
                    const key = `art:${record.key}`;
                    const cached = bridge.lookupLocalAudio?.(key, blob.size);
                    artworkUrl = (cached && parseBridgeResult(cached).localUrl) || await uploadLocalBlob(bridge, key, blob);
                  } catch { /* Audio can play without artwork. */ }
                }
              }
            } catch (error) {
              console.warn("[NativeAudio] Could not stage offline track", item.id, errorMessage(error));
            }
          }
          if (uri) prepared.push({ id: item.id, uri, title: item.title, artist: item.artist, album: item.album, artworkUrl });
        }
        if (disposed || gen !== generation) return;
        if (prepared.some(item => item.id === selected)) {
          const result = parseBridgeResult(bridge.setLocalQueue(JSON.stringify(prepared), selected, start, options.shuffle, options.repeat, options.sleep));
          if (result.ok && result.state) {
            const state = playIntent ? await callApi<NativeAudioState>("play") : result.state;
            if (disposed || gen !== generation) return;
            startPolling();
            applyState(state);
            return;
          }
        }
      }
      if (request.localQueue && !request.contentUri && !request.localBlob) {
        throw new Error("The selected offline audio is unavailable.");
      }
      if (request.localBlob && !request.contentUri && !bridge?.uploadLocalAudio) {
        throw new Error("The Android offline audio bridge is unavailable.");
      }
      const streamUrl = request.contentUri ??
        (request.localBlob && request.localKey && bridge
          ? await uploadLocalBlob(bridge, request.localKey, request.localBlob)
          : await resolveNativeStreamUrl(request.videoId, request.quality || "high"));
      if (disposed || gen !== generation) return;

      let state = await callApi<NativeAudioState>("set_source", {
        src: streamUrl,
        title: request.title || "Shubhu",
        artist: request.artist || "",
        album: request.album,
        id: request.videoId,
        ...(request.artworkUrl ? { artworkUrl: request.artworkUrl } : {}),
      });
      if (disposed || gen !== generation) return;

      if (start > 0) {
        state = await callApi<NativeAudioState>("seek_to", { position: start });
        if (disposed || gen !== generation) return;
      }

      if (request.autoplay !== false) {
        state = await callApi<NativeAudioState>("play");
        if (disposed || gen !== generation) return;
      }

      startPolling();
      applyState(state);
    });
  }

  function setLocalQueueOptions(options: NativeQueueOptions): void {
    const gen = generation;
    enqueue("local_queue_options", gen, async () => {
      const raw = getBridge()?.setLocalQueueOptions?.(options.shuffle, options.repeat, options.sleep);
      const state = raw && parseBridgeResult(raw).state;
      if (state && gen === generation) applyState(state);
    });
  }

  function stepLocalQueue(next: boolean): boolean {
    if (!localQueue) return false;
    const gen = generation;
    enqueue("local_queue_step", gen, async () => {
      const raw = getBridge()?.stepLocalQueue?.(next);
      const state = raw && parseBridgeResult(raw).state;
      if (state && gen === generation) applyState(state);
    });
    return true;
  }

  function swipeLocalQueue(next: boolean, fromId: string, targetId: string): void {
    if (!localQueue) return;
    const gen = generation;
    enqueue("local_queue_swipe", gen, async () => {
      const raw = getBridge()?.swipeLocalQueue?.(next, fromId, targetId);
      const state = raw && parseBridgeResult(raw).state;
      if (state && gen === generation) applyState(state);
    });
  }

  function orderLocalQueue(ids: string[]): void {
    const gen = generation;
    enqueue("local_queue_order", gen, async () => {
      const raw = getBridge()?.orderLocalQueue?.(JSON.stringify(ids));
      const state = raw && parseBridgeResult(raw).state;
      if (state && gen === generation) applyState(state);
    });
  }

  function playVideo(): void {
    if (!hasSource) return;
    playIntent = true;
    const gen = generation;
    enqueue("play", gen, async () => {
      const state = await callApi<NativeAudioState>("play");
      if (disposed || gen !== generation) return;
      applyState(state);
    });
  }

  function pauseVideo(): void {
    if (!hasSource) return;
    playIntent = false;
    playingCache = false;
    lastStateAt = now();
    const gen = generation;
    enqueue("pause", gen, async () => {
      const state = await callApi<NativeAudioState>("pause");
      if (disposed || gen !== generation) return;
      applyState(state);
    });
  }

  function seekTo(seconds: number): void {
    if (!Number.isFinite(seconds)) return;
    const safe = Math.max(0, seconds);
    currentTimeCache = safe;
    lastStateAt = now();
    if (!hasSource) return;
    const gen = generation;
    enqueue("seek_to", gen, async () => {
      const state = await callApi<NativeAudioState>("seek_to", { position: safe });
      if (disposed || gen !== generation) return;
      applyState(state);
    });
  }

  function setPlaybackRate(rate: number): void {
    if (!Number.isFinite(rate) || rate <= 0) return;
    rateCache = rate;
    if (!hasSource) return;
    const gen = generation;
    enqueue("set_rate", gen, async () => {
      const state = await callApi<NativeAudioState>("set_rate", { rate });
      if (disposed || gen !== generation) return;
      applyState(state);
    });
  }

  function loadVideoById(params: { videoId: string; startSeconds?: number } | string): void {
    const parsed = parseParams(params);
    const metadata = sourceRequest;
    loadNativeTrack({
      videoId: parsed.videoId,
      startSeconds: parsed.startSeconds ?? 0,
      autoplay: true,
      // Reuse last metadata when the generic YT interface is used.
      title: metadata?.title || "Shubhu",
      artist: metadata?.artist || "",
      artworkUrl: metadata?.artworkUrl,
      quality: metadata?.quality,
    });
  }

  function cueVideoById(params: { videoId: string; startSeconds?: number } | string): void {
    const parsed = parseParams(params);
    const metadata = sourceRequest;
    loadNativeTrack({
      videoId: parsed.videoId,
      startSeconds: parsed.startSeconds ?? 0,
      autoplay: false,
      title: metadata?.title || "Shubhu",
      artist: metadata?.artist || "",
      artworkUrl: metadata?.artworkUrl,
      quality: metadata?.quality,
    });
  }

  const onVisibilityChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") syncNow();
  };
  const onWindowFocus = () => syncNow();
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("pageshow", onWindowFocus);
  }

  // Warm the native player and ask for the notification permission as soon as
  // the shell starts, so the media notification/lock-screen controls are ready
  // before the first song is played.
  void ensureInit().catch((err) => {
    console.warn("[NativeAudio] initialize failed", err);
  });

  return {
    loadNativeTrack,
    loadVideoById,
    cueVideoById,
    playVideo,
    pauseVideo,
    unMute: () => {
      /* Android media volume is controlled by the system. */
    },
    mute: () => {
      /* Android media volume is controlled by the system. */
    },
    seekTo,
    setVolume: (volume) => {
      volumeCache = Math.min(100, Math.max(0, volume));
    },
    getVolume: () => volumeCache,
    setPlaybackRate,
    getPlaybackRate: () => rateCache,
    getAvailablePlaybackRates: () => [0.5, 0.75, 1, 1.25, 1.5, 2],
    getCurrentTime: () => {
      if (!playingCache) return currentTimeCache;
      const elapsed = Math.max(0, (now() - lastStateAt) / 1000) * rateCache;
      const projected = currentTimeCache + elapsed;
      return durationCache > 0 ? Math.min(durationCache, projected) : projected;
    },
    getDuration: () => durationCache,
    setPlaybackQuality: () => {
      /* Quality is selected when resolving the stream URL. */
    },
    getAvailableQualityLevels: () => [],
    hasLoadedSource: () => hasSource,
    supportsLocalBlobs: () => typeof getBridge()?.uploadLocalAudio === "function",
    ownsLocalQueue: () => localQueue,
    setLocalQueueOptions,
    stepLocalQueue,
    swipeLocalQueue,
    orderLocalQueue,
    syncNow,
    destroy: () => {
      disposed = true;
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onWindowFocus);
        window.removeEventListener("pageshow", onWindowFocus);
        const holder = window as unknown as { __shubhuMediaAction?: (action: string) => void };
        if (holder.__shubhuMediaAction === mediaActionHandler) {
          delete holder.__shubhuMediaAction;
        }
      }
    },
  };
}
