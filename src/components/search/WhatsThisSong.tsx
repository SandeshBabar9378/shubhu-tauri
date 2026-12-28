"use client";

/**
 * "What's this song?" — YouTube Music style song finder.
 *
 * The listener opens it from the mic button inside the search bar (phone and
 * desktop). The phone gets a full-screen listening page; the laptop gets a
 * popup box. The mic records up to 10 seconds, converts the clip to 16 kHz
 * mono WAV in the browser, and posts it to /api/whats-this-song. The server
 * asks Gemini to identify the song from humming, singing, wrong lyrics or
 * spoken words.
 *
 * As soon as a song name comes back, the listening UI closes, the search bar
 * fills with "Title Artist" and the search submits itself, so the listener
 * lands straight on the search results and its top result.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, AudioLines, Loader2, MicOff, RotateCcw, X } from "lucide-react";
import { geminiErrorMessage, geminiFetch, GeminiKeyError } from "@/lib/gemini/geminiClient";
import { useAppShell } from "@/context/AppShellContext";

type Phase = "requesting" | "listening" | "identifying" | "nomatch" | "error";

interface WhatsThisSongProps {
  open: boolean;
  variant: "mobile" | "desktop";
  onClose: () => void;
}

interface IdentifyResponse {
  matched?: boolean;
  title?: string;
  artist?: string;
  confidence?: number;
  heard?: string;
  alternatives?: { title?: string; artist?: string }[];
  error?: string;
}

const MAX_RECORD_MS = 10_000;
const MIN_RECORD_MS = 600;
const TARGET_SAMPLE_RATE = 16_000;

function pickRecorderMime(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}

/** Encodes mono float samples as a 16-bit PCM WAV buffer. */
function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeString(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Decodes the recorded clip and re-encodes it as 16 kHz mono WAV base64. */
async function blobToWavBase64(blob: Blob): Promise<string> {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) throw new Error("AudioContext unavailable");
  const decodeCtx = new AudioCtx();
  let decoded: AudioBuffer;
  try {
    decoded = await new Promise<AudioBuffer>((resolve, reject) => {
      const maybePromise = decodeCtx.decodeAudioData(
        arrayBuffer.slice(0),
        (buffer) => resolve(buffer),
        (error) => reject(error instanceof Error ? error : new Error("decode failed")),
      );
      if (maybePromise && typeof (maybePromise as Promise<AudioBuffer>).then === "function") {
        (maybePromise as Promise<AudioBuffer>).then(resolve, reject);
      }
    });
  } finally {
    void decodeCtx.close().catch(() => {});
  }

  const duration = Math.max(0.1, Math.min(decoded.duration, 20));
  const frameCount = Math.max(1, Math.ceil(duration * TARGET_SAMPLE_RATE));
  const OfflineCtor =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;

  let mono: Float32Array;
  if (OfflineCtor) {
    const offline = new OfflineCtor(1, frameCount, TARGET_SAMPLE_RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    mono = rendered.getChannelData(0);
  } else {
    const channels = Math.max(1, decoded.numberOfChannels);
    const inputLength = decoded.length;
    const ratio = decoded.sampleRate / TARGET_SAMPLE_RATE;
    mono = new Float32Array(frameCount);
    for (let i = 0; i < frameCount; i += 1) {
      const sourceIndex = Math.min(inputLength - 1, Math.floor(i * ratio));
      let sum = 0;
      for (let c = 0; c < channels; c += 1) sum += decoded.getChannelData(c)[sourceIndex] ?? 0;
      mono[i] = sum / channels;
    }
  }

  return bytesToBase64(new Uint8Array(encodeWav(mono, TARGET_SAMPLE_RATE)));
}

export function WhatsThisSong({ open, variant, onClose }: WhatsThisSongProps) {
  const { submitSearch } = useAppShell();

  // Keep the latest callbacks in refs so the recording effect never restarts.
  const onCloseRef = useRef(onClose);
  const submitSearchRef = useRef(submitSearch);
  useEffect(() => {
    onCloseRef.current = onClose;
    submitSearchRef.current = submitSearch;
  }, [onClose, submitSearch]);

  const [phase, setPhase] = useState<Phase>("requesting");
  const [error, setError] = useState<string | null>(null);
  const [heard, setHeard] = useState("");

  const runIdRef = useRef(0);
  const cancelledRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const autoStopRef = useRef<number | null>(null);

  const stopStream = useCallback(() => {
    const stream = streamRef.current;
    streamRef.current = null;
    stream?.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // Track may already be ended.
      }
    });
  }, []);

  const cancelListening = useCallback(() => {
    runIdRef.current += 1;
    cancelledRef.current = true;
    if (autoStopRef.current !== null) {
      window.clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // Recorder may already be stopped.
      }
    }
    chunksRef.current = [];
    stopStream();
  }, [stopStream]);

  const stopAndIdentify = useCallback(() => {
    if (autoStopRef.current !== null) {
      window.clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // Ignore: onstop will not fire if the recorder was already closed.
      }
    }
  }, []);

  const startListening = useCallback(async () => {
    cancelListening();
    const runId = runIdRef.current;
    cancelledRef.current = false;
    setPhase("requesting");
    setError(null);
    setHeard("");

    if (typeof window === "undefined") return;
    const RecorderCtor = window.MediaRecorder;
    if (!navigator.mediaDevices?.getUserMedia || typeof RecorderCtor === "undefined") {
      setPhase("error");
      setError("This browser cannot record audio. Use a newer browser to try.");
      return;
    }

    let stream: MediaStream;
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
    } catch (err) {
      if (runId !== runIdRef.current) return;
      const name = (err as { name?: string } | null)?.name;
      setPhase("error");
      setError(
        name === "NotAllowedError" || name === "SecurityError"
          ? "Microphone permission is blocked. Allow mic access and try again."
          : "No microphone found. Check your device and try again.",
      );
      return;
    }

    if (runId !== runIdRef.current || cancelledRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    streamRef.current = stream;

    let recorder: MediaRecorder;
    try {
      const mime = pickRecorderMime();
      recorder = mime ? new RecorderCtor(stream, { mimeType: mime }) : new RecorderCtor(stream);
    } catch {
      try {
        recorder = new RecorderCtor(stream);
      } catch {
        stopStream();
        setPhase("error");
        setError("Could not start recording. Try again.");
        return;
      }
    }
    recorderRef.current = recorder;
    chunksRef.current = [];
    startedAtRef.current = Date.now();

    const finishRecording = async (blob: Blob) => {
      if (runId !== runIdRef.current || cancelledRef.current) return;
      if (Date.now() - startedAtRef.current < MIN_RECORD_MS || blob.size < 800) {
        setPhase("error");
        setError("Recording was too short. Hold the phone close and try again.");
        return;
      }
      setPhase("identifying");
      try {
        const wavBase64 = await blobToWavBase64(blob);
        if (runId !== runIdRef.current || cancelledRef.current) return;
        const res = await geminiFetch("/api/whats-this-song", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ audioBase64: wavBase64, mimeType: "audio/wav" }),
        });
        if (runId !== runIdRef.current || cancelledRef.current) return;
        const data = (await res.json().catch(() => ({}))) as IdentifyResponse & {
          code?: string;
          message?: string;
        };
        if (!res.ok) {
          setPhase("error");
          setError(
            data.error === "disabled"
              ? geminiErrorMessage(data.code || "missing_shared_key", data.message)
              : geminiErrorMessage(data.code || data.error, data.message || "Couldn't listen right now. Please try again."),
          );
          return;
        }
        if (!data.matched || !data.title) {
          setHeard(data.heard || "");
          setPhase("nomatch");
          return;
        }

        // Song name is known: close this UI and search it right away so the
        // listener lands on the search page with the top result.
        const query = [data.title, data.artist].filter(Boolean).join(" ").trim();
        cancelListening();
        onCloseRef.current();
        submitSearchRef.current(query);
      } catch (err) {
        if (runId === runIdRef.current && !cancelledRef.current) {
          setPhase("error");
          setError(
            err instanceof GeminiKeyError
              ? err.message
              : "Couldn't process the recording. Please try again.",
          );
        }
      }
    };

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onerror = () => {
      if (runId === runIdRef.current && !cancelledRef.current) {
        stopStream();
        setPhase("error");
        setError("Recording failed. Please try again.");
      }
    };
    recorder.onstop = () => {
      if (runId !== runIdRef.current || cancelledRef.current) {
        stopStream();
        return;
      }
      stopStream();
      const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
      chunksRef.current = [];
      void finishRecording(blob);
    };

    try {
      recorder.start();
    } catch {
      stopStream();
      setPhase("error");
      setError("Could not start recording. Try again.");
      return;
    }

    setPhase("listening");
    autoStopRef.current = window.setTimeout(() => {
      if (runId === runIdRef.current) stopAndIdentify();
    }, MAX_RECORD_MS);
  }, [cancelListening, stopAndIdentify, stopStream]);

  // Start on open, clean up on close or unmount.
  useEffect(() => {
    if (!open) return;
    void startListening();
    return () => {
      cancelListening();
    };
  }, [open, startListening, cancelListening]);

  // Lock the page scroll behind the full-screen phone page.
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  // Escape closes both the phone page and the laptop popup.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  const handleClose = () => {
    cancelListening();
    onClose();
  };

  const isMobile = variant === "mobile";
  const stageSize = isMobile ? "h-[268px] w-[268px]" : "h-[156px] w-[156px]";
  const showStage = phase === "requesting" || phase === "listening" || phase === "identifying";

  const stage = (
    <div className={`shubhu-wts-stage ${stageSize} ${phase === "identifying" ? "is-thinking" : "is-live"}`}>
      <span className="shubhu-wts-ring shubhu-wts-ring-outer" aria-hidden="true" />
      <span className="shubhu-wts-ring shubhu-wts-ring-inner" aria-hidden="true" />
      <span className="shubhu-wts-blob" aria-hidden="true">
        {phase === "identifying" ? (
          <Loader2 className="h-10 w-10 animate-spin text-white sm:h-8 sm:w-8" strokeWidth={2.4} />
        ) : (
          <AudioLines className={isMobile ? "h-14 w-14" : "h-9 w-9"} strokeWidth={2.6} />
        )}
      </span>
    </div>
  );

  const body = showStage ? (
    <div className="flex w-full flex-col items-center text-center">
      {stage}
      <p className="mt-8 text-[18px] font-semibold text-white" aria-live="polite">
        {phase === "requesting"
          ? "Starting microphone…"
          : phase === "listening"
            ? "Listening..."
            : "Finding the song…"}
      </p>
      {phase === "listening" && (
        <>
          <p className="mt-1.5 text-[12.5px] text-white/45">
            Hum, sing, or say the lyrics. It stops by itself.
          </p>
          <button
            type="button"
            onClick={stopAndIdentify}
            className="mt-6 cursor-pointer rounded-full px-5 py-2 text-[15px] font-semibold text-[#a5b4fc] transition-colors hover:text-white"
          >
            Stop
          </button>
        </>
      )}
      {phase === "requesting" && (
        <p className="mt-1.5 text-[12.5px] text-white/45">Allow microphone access if your browser asks.</p>
      )}
      {phase === "identifying" && heard && (
        <p className="mt-1.5 max-w-[280px] text-[12.5px] text-white/45">Heard: {heard}</p>
      )}
    </div>
  ) : (
    <div className="w-full max-w-[340px] text-center">
      <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-white/[0.06] text-white/70">
        <MicOff className="h-6 w-6" />
      </span>
      <p className="mt-4 text-[16px] font-bold text-white">
        {phase === "nomatch" ? "No match found" : "Couldn't listen"}
      </p>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-white/55">
        {phase === "nomatch"
          ? "Try again and hum the tune louder, or sing a few words from the song."
          : error ?? "Something went wrong. Please try again."}
      </p>
      <div className="mt-5 flex items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={() => void startListening()}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-white/15"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Try again
        </button>
        <button
          type="button"
          onClick={handleClose}
          className="cursor-pointer rounded-full border border-white/15 px-4 py-2 text-[13px] font-semibold text-white/80 transition-colors hover:bg-white/10"
        >
          Close
        </button>
      </div>
    </div>
  );

  if (isMobile) {
    return createPortal(
      <div
        role="dialog"
        aria-modal="true"
        aria-label="What's this song?"
        className="shubhu-wts-mobile fixed inset-0 z-[340] flex flex-col bg-black text-white"
      >
        <header className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-[max(0.9rem,env(safe-area-inset-top))]">
          <button
            type="button"
            onClick={handleClose}
            aria-label="Back"
            className="grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-full text-white transition-colors hover:bg-white/10"
          >
            <ArrowLeft className="h-6 w-6" />
          </button>
          <h1 className="min-w-0 flex-1 truncate text-[22px] font-bold leading-none tracking-[-0.02em] text-white">
            What&apos;s this song?
          </h1>
        </header>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-20">
          {body}
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[340] flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-[12vh] backdrop-blur-sm"
      onMouseDown={handleClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="What's this song?"
        onMouseDown={(event) => event.stopPropagation()}
        className="relative w-full max-w-[400px] rounded-3xl border border-white/10 bg-[#111114] p-5 pb-7 text-white shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h1 className="text-[18px] font-bold tracking-[-0.01em] text-white">What&apos;s this song?</h1>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close"
            className="grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>
        <div className="flex min-h-[240px] flex-col items-center justify-center">{body}</div>
      </div>
    </div>,
    document.body,
  );
}
