"use client";

import type Hls from "hls.js";
import type { RadioEngineStatus, RadioStation } from "./types";
import { resolveAssetUrl } from "../offlineRuntime";

/**
 * Live radio playback engine. Completely separate from the song transport:
 * it owns one HTMLAudioElement (plus an hls.js instance for HLS manifests) and
 * never touches YouTube, the song queue, or song history.
 *
 * - Progressive streams (MP3/AAC/AAC+/OGG/Opus) play directly in <audio>.
 * - HLS plays through hls.js (dynamic import, warmed on app start) or native
 *   HLS where MSE is unavailable. Official AIR/CloudFront manifests are routed
 *   through the same-origin relay at /api/radio/stream.
 * - Disconnects / fatal errors move to `reconnecting` with bounded backoff
 *   (1s, 2s, 4s → then `error`), never an infinite silent spinner.
 * - `onPlaying` fires once per listening session when audio is really playing,
 *   which is what records Recently Played and Last Played Radio.
 */

const MAX_RECONNECT_ATTEMPTS = 3;
const BACKOFF_MS = [1000, 2000, 4000];
const CONNECT_TIMEOUT_MS = 12_000;
const STALL_TIMEOUT_MS = 9000;

/** Hosts whose HLS manifests/segments must go through /api/radio/stream. */
const PROXY_HLS_HOSTS = new Set([
  "d3r9rhourdc02u.cloudfront.net",
  "air.pc.cdn.bitgravity.com",
  "airhlspush.pc.cdn.bitgravity.com",
  "feeds.intoday.in",
]);

/** The URL actually handed to <audio>/hls.js for a station. */
export function radioPlaybackUrl(station: Pick<RadioStation, "codec" | "streamUrl">): string {
  if (station.codec !== "hls") return station.streamUrl;
  try {
    const parsed = new URL(station.streamUrl);
    if (parsed.protocol === "https:" && PROXY_HLS_HOSTS.has(parsed.hostname.toLowerCase())) {
      return resolveAssetUrl(`/api/radio/stream?url=${encodeURIComponent(station.streamUrl)}`);
    }
  } catch {
    /* fall through to the direct URL */
  }
  return station.streamUrl;
}

export interface RadioEngineCallbacks {
  onStatus: (status: RadioEngineStatus, error: string | null) => void;
  /** Fired once per session, only after the audio element reports `playing`. */
  onPlaying: (station: RadioStation) => void;
}

export interface RadioEngine {
  play: (station: RadioStation) => void;
  pause: () => void;
  resume: () => void;
  retry: () => void;
  stop: () => void;
  setVolume: (volume01: number) => void;
  setMuted: (muted: boolean) => void;
  getStatus: () => RadioEngineStatus;
  getStationId: () => string | null;
  destroy: () => void;
}

export function createRadioEngine(cb: RadioEngineCallbacks): RadioEngine {
  let audio: HTMLAudioElement | null = null;
  let hls: Hls | null = null;
  let station: RadioStation | null = null;
  let status: RadioEngineStatus = "idle";
  let error: string | null = null;
  let attempt = 0;
  let gen = 0;
  let switching = false;
  let pausedByUser = false;
  let recordedThisSession = false;
  let destroyed = false;
  let volume = 1;
  let muted = false;

  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdog: ReturnType<typeof setTimeout> | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer(t: ReturnType<typeof setTimeout> | null): null {
    if (t !== null) clearTimeout(t);
    return null;
  }

  function clearWatchdogs(): void {
    watchdog = clearTimer(watchdog);
    stallTimer = clearTimer(stallTimer);
  }

  function setStatus(next: RadioEngineStatus, nextError: string | null = null): void {
    if (destroyed) return;
    if (status === next && error === nextError) return;
    status = next;
    error = nextError;
    cb.onStatus(next, nextError);
  }

  function teardownSource(): void {
    switching = true;
    clearWatchdogs();
    if (hls) {
      try {
        hls.destroy();
      } catch {
        /* already detached */
      }
      hls = null;
    }
    if (audio) {
      try {
        audio.onplaying = null;
        audio.onerror = null;
        audio.onwaiting = null;
        audio.onstalled = null;
        audio.onended = null;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      } catch {
        /* element may be gone */
      }
    }
    switching = false;
  }

  function handlePlaying(myGen: number): void {
    if (destroyed || myGen !== gen || switching) return;
    clearWatchdogs();
    attempt = 0;
    setStatus("playing", null);
    const current = station;
    if (current && !recordedThisSession) {
      recordedThisSession = true;
      cb.onPlaying(current);
    }
  }

  function scheduleReconnect(): void {
    if (destroyed || !station || pausedByUser) return;
    teardownSource();
    if (attempt >= MAX_RECONNECT_ATTEMPTS) {
      setStatus(
        "error",
        "Couldn't connect to this station. It may be offline or blocked on this network.",
      );
      return;
    }
    const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
    attempt += 1;
    setStatus("reconnecting", null);
    reconnectTimer = clearTimer(reconnectTimer);
    const myStation = station;
    const myGen = gen;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (destroyed || !station || station.id !== myStation.id || pausedByUser || myGen !== gen) return;
      void beginAttempt(myStation, myGen);
    }, wait);
  }

  function handlePlayRejection(err: unknown, myGen: number): void {
    if (destroyed || myGen !== gen || switching) return;
    const name = (err as { name?: string } | null)?.name || "";
    if (name === "AbortError") return; // a newer load() / pause aborted this play()
    if (name === "NotAllowedError") {
      // The browser wants a direct tap before audio can start.
      gen += 1; // invalidate this attempt's async callbacks
      teardownSource();
      pausedByUser = true;
      setStatus("paused", null);
      return;
    }
    // NotSupportedError before the manifest parsed is expected for hls.js;
    // MANIFEST_PARSED calls play() again. Everything else is a real failure.
    if (name === "NotSupportedError" && station?.codec === "hls") return;
    scheduleReconnect();
  }

  function startWatchdog(myGen: number): void {
    watchdog = clearTimer(watchdog);
    watchdog = setTimeout(() => {
      watchdog = null;
      if (destroyed || myGen !== gen) return;
      if (status === "connecting" || status === "reconnecting") {
        scheduleReconnect();
      }
    }, CONNECT_TIMEOUT_MS);
  }

  function armStallWatch(myGen: number): void {
    if (stallTimer !== null) return;
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (destroyed || myGen !== gen) return;
      if (status === "playing" && audio && audio.readyState < 3) {
        scheduleReconnect();
      }
    }, STALL_TIMEOUT_MS);
  }

  function ensureAudio(): HTMLAudioElement {
    if (audio) return audio;
    const el = new Audio();
    el.preload = "none";
    (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
    el.volume = muted ? 0 : volume;
    el.muted = muted;
    audio = el;
    return el;
  }

  async function beginAttempt(target: RadioStation, myGen: number): Promise<void> {
    if (destroyed || myGen !== gen) return;
    clearWatchdogs();
    const a = ensureAudio();

    // Reset any previous source before attaching the new one.
    switching = true;
    if (hls) {
      try {
        hls.destroy();
      } catch {
        /* noop */
      }
      hls = null;
    }
    try {
      a.pause();
      a.removeAttribute("src");
      a.load();
    } catch {
      /* noop */
    }
    switching = false;

    a.volume = muted ? 0 : volume;
    a.muted = muted;
    a.onplaying = () => handlePlaying(myGen);
    a.onerror = () => {
      if (destroyed || switching || myGen !== gen) return;
      scheduleReconnect();
    };
    a.onended = () => {
      // Live streams should never end; treat it as a dropped connection.
      if (destroyed || switching || myGen !== gen) return;
      if (status === "playing" || status === "connecting") scheduleReconnect();
    };
    a.onwaiting = () => {
      if (destroyed || switching || myGen !== gen) return;
      if (status === "playing" || status === "connecting") armStallWatch(myGen);
    };
    a.onstalled = () => {
      if (destroyed || switching || myGen !== gen) return;
      if (status === "playing" || status === "connecting") armStallWatch(myGen);
    };

    setStatus(attempt > 0 ? "reconnecting" : "connecting", null);
    startWatchdog(myGen);

    const url = radioPlaybackUrl(target);

    if (target.codec === "hls") {
      let HlsCtor: typeof Hls | null = null;
      try {
        const mod = await import("hls.js");
        HlsCtor = mod.default;
      } catch {
        HlsCtor = null;
      }
      if (destroyed || myGen !== gen) return;

      let nativeHls = false;
      try {
        nativeHls = a.canPlayType("application/vnd.apple.mpegurl") !== "";
      } catch {
        nativeHls = false;
      }

      if (HlsCtor && HlsCtor.isSupported()) {
        const instance = new HlsCtor({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 30,
          maxBufferLength: 20,
          maxMaxBufferLength: 40,
          manifestLoadingTimeOut: 9000,
          manifestLoadingMaxRetry: 0,
          levelLoadingTimeOut: 9000,
          levelLoadingMaxRetry: 0,
          fragLoadingTimeOut: 12000,
          fragLoadingMaxRetry: 1,
          liveSyncDurationCount: 2,
        });
        hls = instance;
        instance.on(HlsCtor.Events.ERROR, (_evt, data) => {
          if (destroyed || myGen !== gen || hls !== instance) return;
          if (!data || !data.fatal) return;
          if (data.type === HlsCtor.ErrorTypes.MEDIA_ERROR && data.details !== "manifestParsingError") {
            try {
              instance.recoverMediaError();
              return;
            } catch {
              /* fall through to reconnect */
            }
          }
          scheduleReconnect();
        });
        instance.on(HlsCtor.Events.MANIFEST_PARSED, () => {
          if (destroyed || myGen !== gen || hls !== instance || !audio) return;
          audio.play().catch((err) => handlePlayRejection(err, myGen));
        });
        try {
          instance.loadSource(url);
          instance.attachMedia(a);
        } catch {
          scheduleReconnect();
          return;
        }
        // Try immediately as well: keeps the user gesture's activation for
        // autoplay where the browser allows it. Pre-manifest NotSupportedError
        // is ignored; MANIFEST_PARSED retries.
        a.play().catch((err) => handlePlayRejection(err, myGen));
      } else if (nativeHls) {
        a.src = url;
        a.load();
        a.play().catch((err) => handlePlayRejection(err, myGen));
      } else {
        clearWatchdogs();
        setStatus("error", "HLS streams aren't supported in this browser.");
      }
      return;
    }

    a.src = url;
    a.load();
    try {
      await a.play();
    } catch (err) {
      handlePlayRejection(err, myGen);
    }
  }

  const engine: RadioEngine = {
    play(nextStation) {
      if (destroyed) return;
      if (station && station.id === nextStation.id) {
        if (status === "paused" || pausedByUser) {
          engine.resume();
          return;
        }
        if (status === "playing" || status === "connecting" || status === "reconnecting") return;
      }
      station = nextStation;
      recordedThisSession = false;
      pausedByUser = false;
      attempt = 0;
      reconnectTimer = clearTimer(reconnectTimer);
      gen += 1;
      void beginAttempt(nextStation, gen);
    },

    pause() {
      if (destroyed || !station) return;
      pausedByUser = true;
      reconnectTimer = clearTimer(reconnectTimer);
      gen += 1;
      teardownSource();
      setStatus("paused", null);
    },

    resume() {
      if (destroyed || !station) return;
      pausedByUser = false;
      attempt = 0;
      reconnectTimer = clearTimer(reconnectTimer);
      gen += 1;
      void beginAttempt(station, gen);
    },

    retry() {
      if (destroyed || !station) return;
      pausedByUser = false;
      attempt = 0;
      reconnectTimer = clearTimer(reconnectTimer);
      gen += 1;
      void beginAttempt(station, gen);
    },

    stop() {
      gen += 1;
      reconnectTimer = clearTimer(reconnectTimer);
      teardownSource();
      station = null;
      pausedByUser = false;
      recordedThisSession = false;
      attempt = 0;
      setStatus("idle", null);
    },

    setVolume(v) {
      volume = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 1));
      if (audio) audio.volume = muted ? 0 : volume;
    },

    setMuted(m) {
      muted = Boolean(m);
      if (audio) {
        audio.muted = muted;
        audio.volume = muted ? 0 : volume;
      }
    },

    getStatus: () => status,
    getStationId: () => station?.id ?? null,

    destroy() {
      destroyed = true;
      gen += 1;
      reconnectTimer = clearTimer(reconnectTimer);
      teardownSource();
      station = null;
      status = "idle";
    },
  };

  return engine;
}
