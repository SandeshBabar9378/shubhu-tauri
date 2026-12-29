"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Loader2,
  Mic,
  MicOff,
  Music2,
  Play,
  Plus,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import type { Track } from "@/lib/types";
import {
  parseLocalAssistantCommand,
  validateAssistantIntent,
  type AssistantIntent,
} from "@/lib/assistant/intent";
import {
  confirmDeleteAssistantPlaylist,
  executeAssistantIntent,
  parseOfflineIntent,
  saveGeneratedPlaylist,
  type AssistantPlayerServices,
  type AssistantPlaylistPreview,
} from "@/lib/assistant/engine";
import { geminiErrorMessage, geminiFetch } from "@/lib/gemini/geminiClient";

interface AssistantSheetProps {
  open: boolean;
  onClose: () => void;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  tracks?: Track[];
  playlist?: AssistantPlaylistPreview;
  saved?: boolean;
  savedId?: string;
  saveError?: string;
  confirmDelete?: { id: string; name: string };
  pendingDelete?: boolean;
}

const SUGGESTIONS = [
  "Kuch Bollywood chill songs lagao",
  "Arijit Singh ke sad songs play karo",
  "Make a romantic playlist",
  "Play something I haven't heard recently",
  "Play songs similar to this one",
  "Play downloaded chill songs",
  "Play energetic gym songs",
  "Shuffle my playlist",
];

// Minimal typing for the browser SpeechRecognition API (not in every TS DOM lib).
interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0?: { transcript?: string };
}
interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function voiceErrorMessage(code?: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone permission was blocked. Allow microphone access in your device or browser settings.";
    case "no-speech":
      return "No speech was detected. Tap the microphone and try again.";
    case "audio-capture":
      return "No microphone was found on this device.";
    case "network":
      return "Speech recognition needs a network connection on this device.";
    case "aborted":
    case "cancelled":
      return "Voice input cancelled.";
    case "no-match":
      return "I could not understand the speech. Tap the microphone and try again.";
    case "unavailable":
      return "Speech recognition is not available on this device. Enable a voice input service or type your command.";
    default:
      return "Voice input failed. Please try again or type your command.";
  }
}

function PlaylistPreviewCard({
  playlist,
  onPlay,
  onSave,
  saved,
  saveError,
}: {
  playlist: AssistantPlaylistPreview;
  onPlay: () => void;
  onSave: () => void;
  saved?: boolean;
  saveError?: string;
}) {
  const cover = playlist.tracks.find((track) => track.coverUrl)?.coverUrl;
  return (
    <div className="mt-2 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.04]">
      <div className="flex items-center gap-3 p-3">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white/10">
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cover} alt="" className="h-full w-full object-cover" />
          ) : (
            <Music2 className="h-6 w-6 text-white/50" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white">{playlist.name}</p>
          <p className="text-xs text-white/50">{playlist.tracks.length} songs</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onPlay}
              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-black transition hover:bg-emerald-400"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              Play
            </button>
            <button
              type="button"
              onClick={onSave}
              disabled={saved}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/10 disabled:cursor-default disabled:opacity-60"
            >
              {saved ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Plus className="h-3.5 w-3.5" />}
              {saved ? "Saved to Library" : "Save Playlist"}
            </button>
          </div>
          {saveError && <p className="mt-1.5 text-[11px] text-amber-400">{saveError}</p>}
        </div>
      </div>
      <ul className="max-h-44 overflow-y-auto border-t border-white/5 px-3 py-2">
        {playlist.tracks.map((track, index) => (
          <li key={`${track.id}-${index}`} className="flex items-center gap-2 py-1.5 text-xs text-white/70">
            <span className="w-4 shrink-0 text-right text-[10px] text-white/35">{index + 1}</span>
            <span className="min-w-0 flex-1 truncate">
              <span className="text-white/90">{track.title}</span>
              <span className="text-white/45"> · {track.artist}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AssistantSheet({ open, onClose }: AssistantSheetProps) {
  const player = usePlayer();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [voiceState, setVoiceState] = useState<"idle" | "listening" | "processing">("idle");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceLang, setVoiceLang] = useState<"en-IN" | "hi-IN">("en-IN");
  const [interimText, setInterimText] = useState("");
  const [mounted, setMounted] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const clearNativeVoiceCallback = useCallback(() => {
    if (typeof window === "undefined") return;
    delete (window as unknown as { __shubhuVoiceResult?: unknown }).__shubhuVoiceResult;
  }, []);

  const services = useMemo<AssistantPlayerServices>(() => ({
    user: player.user ? { id: player.user.id } : null,
    currentTrack: player.currentTrack,
    isPlaying: player.isPlaying,
    likedSongIds: player.likedSongIds,
    playlists: player.playlists,
    downloadRecords: player.downloadRecords,
    playTrack: player.playTrack,
    togglePlay: player.togglePlay,
    nextTrack: player.nextTrack,
    prevTrack: player.prevTrack,
    toggleShuffle: player.toggleShuffle,
    toggleLike: player.toggleLike,
    createPlaylist: player.createPlaylist,
    addToPlaylist: player.addToPlaylist,
    deletePlaylist: player.deletePlaylist,
    refreshLibrary: player.refreshLibrary,
  }), [
    player.user,
    player.currentTrack,
    player.isPlaying,
    player.likedSongIds,
    player.playlists,
    player.downloadRecords,
    player.playTrack,
    player.togglePlay,
    player.nextTrack,
    player.prevTrack,
    player.toggleShuffle,
    player.toggleLike,
    player.createPlaylist,
    player.addToPlaylist,
    player.deletePlaylist,
    player.refreshLibrary,
  ]);

  const pushMessage = useCallback((message: Omit<ChatMessage, "id">) => {
    setMessages((prev) => [...prev, { ...message, id: makeId() }]);
  }, []);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => inputRef.current?.focus(), 150);
    return () => {
      document.body.style.overflow = previous;
      window.clearTimeout(timer);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy, voiceState]);

  // Stop any active recognition when the sheet closes or unmounts.
  useEffect(() => {
    if (open) return;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    clearNativeVoiceCallback();
    setVoiceState("idle");
    setInterimText("");
  }, [open, clearNativeVoiceCallback]);

  const runIntent = useCallback(async (intent: AssistantIntent) => {
    const result = await executeAssistantIntent(intent, services);
    pushMessage({
      role: "assistant",
      text: result.reply,
      tracks: result.tracks,
      playlist: result.playlist,
      confirmDelete:
        result.kind === "confirm-delete" && result.deletePlaylistId && result.deletePlaylistName
          ? { id: result.deletePlaylistId, name: result.deletePlaylistName }
          : undefined,
    });
  }, [pushMessage, services]);

  const sendMessage = useCallback(async (rawText: string) => {
    const text = rawText.trim();
    if (!text || busy) return;
    setInput("");
    setVoiceError(null);
    pushMessage({ role: "user", text });
    setBusy(true);
    try {
      // 1. Basic playback / like commands are parsed and run locally.
      const local = parseLocalAssistantCommand(text);
      if (local) {
        await runIntent(local);
        return;
      }

      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      if (offline) {
        const offlineIntent = parseOfflineIntent(text);
        if (offlineIntent) {
          await runIntent(offlineIntent);
          return;
        }
        pushMessage({
          role: "assistant",
          text:
            "You are offline. Next, previous, pause, resume, shuffle, like and playing downloaded songs still work offline. Connect to the internet for other AI requests.",
        });
        return;
      }

      // 2. Online: Gemini maps language to a validated allowlisted intent.
      //    No listening history or personal data is sent, only the command text.
      const res = await geminiFetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text.slice(0, 500) }),
      });
      const data = (await res.json().catch(() => null)) as {
        intent?: unknown;
        error?: string;
        code?: string;
        message?: string;
      } | null;
      if (!res.ok) {
        pushMessage({
          role: "assistant",
          text: geminiErrorMessage(data?.code || data?.error, data?.message),
        });
        return;
      }
      const intent = validateAssistantIntent(data?.intent);
      if (!intent) {
        pushMessage({
          role: "assistant",
          text: "I could not understand that command. Try asking me to play songs or make a playlist.",
        });
        return;
      }
      await runIntent(intent);
    } catch (error) {
      const message =
        error instanceof Error && error.name === "GeminiKeyError"
          ? error.message
          : "Could not reach the assistant. Check your connection and try again.";
      pushMessage({ role: "assistant", text: message });
    } finally {
      setBusy(false);
    }
  }, [busy, pushMessage, runIntent]);

  const playPlaylist = useCallback(async (playlist: AssistantPlaylistPreview) => {
    if (playlist.tracks.length === 0) return;
    try {
      await services.playTrack(playlist.tracks[0], playlist.tracks, { appendSimilar: false });
      pushMessage({ role: "assistant", text: `Playing "${playlist.name}".` });
    } catch {
      pushMessage({ role: "assistant", text: "Could not start playback for that playlist." });
    }
  }, [pushMessage, services]);

  const savePlaylist = useCallback(async (messageId: string, playlist: AssistantPlaylistPreview) => {
    const result = await saveGeneratedPlaylist(playlist, services);
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === messageId
          ? {
              ...msg,
              saved: result.ok,
              savedId: result.playlistId,
              saveError: result.ok
                ? undefined
                : result.error || "Could not save the playlist.",
            }
          : msg,
      ),
    );
    if (result.ok) {
      pushMessage({
        role: "assistant",
        text: `Saved "${playlist.name}" to your Library with ${result.added} song${result.added === 1 ? "" : "s"}.`,
      });
    }
  }, [pushMessage, services]);

  const confirmDelete = useCallback(async (messageId: string, id: string, name: string) => {
    setMessages((prev) =>
      prev.map((msg) => (msg.id === messageId ? { ...msg, pendingDelete: true } : msg)),
    );
    const ok = await confirmDeleteAssistantPlaylist(id, services);
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === messageId ? { ...msg, pendingDelete: false, confirmDelete: undefined } : msg,
      ),
    );
    pushMessage({
      role: "assistant",
      text: ok ? `Deleted playlist "${name}".` : `Could not delete "${name}". Try again from Library.`,
    });
  }, [pushMessage, services]);

  const cancelDelete = useCallback((messageId: string) => {
    setMessages((prev) =>
      prev.map((msg) => (msg.id === messageId ? { ...msg, confirmDelete: undefined } : msg)),
    );
    pushMessage({ role: "assistant", text: "Cancelled. The playlist was not deleted." });
  }, [pushMessage]);

  const stopVoice = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    clearNativeVoiceCallback();
    setVoiceState("idle");
    setInterimText("");
  }, [clearNativeVoiceCallback]);

  const startVoice = useCallback(async () => {
    if (voiceState !== "idle") return;
    setVoiceError(null);

    // Android app: use the device's system speech recognizer through the
    // native bridge. It opens the system voice dialog once and returns text.
    const nativeBridge = (
      window as unknown as {
        ShubhuNative?: { startVoiceInput?: (languageTag: string) => string };
      }
    ).ShubhuNative;
    if (typeof nativeBridge?.startVoiceInput === "function") {
      const w = window as unknown as {
        __shubhuVoiceResult?: (raw: string) => void;
      };
      w.__shubhuVoiceResult = (raw: string) => {
        delete w.__shubhuVoiceResult;
        let parsed: { ok?: boolean; text?: string; error?: string } = {};
        try {
          parsed = JSON.parse(raw) as { ok?: boolean; text?: string; error?: string };
        } catch {
          parsed = {};
        }
        const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
        if (parsed.ok && text) {
          setVoiceState("processing");
          void sendMessage(text).finally(() => setVoiceState("idle"));
          return;
        }
        setVoiceState("idle");
        if (parsed.error && parsed.error !== "cancelled") {
          setVoiceError(voiceErrorMessage(parsed.error));
        }
      };
      try {
        nativeBridge.startVoiceInput(voiceLang);
        setVoiceState("listening");
      } catch {
        delete w.__shubhuVoiceResult;
        setVoiceError("Voice input could not start on this device. Type your command instead.");
      }
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setVoiceError(
        "Voice input is not available on this device or WebView. Type your command instead, or use your keyboard's microphone.",
      );
      return;
    }
    // Ask for microphone permission only on tap, and only for this one command.
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
      }
    } catch {
      setVoiceError("Microphone permission was blocked. Allow microphone access to use voice commands.");
      return;
    }
    try {
      const recognition = new Ctor();
      recognition.lang = voiceLang;
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      let finalText = "";
      recognition.onstart = () => {
        setVoiceState("listening");
        setInterimText("");
      };
      recognition.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex ?? 0; i < event.results.length; i += 1) {
          const result = event.results[i];
          const transcript = result?.[0]?.transcript ?? "";
          if (result?.isFinal) finalText += transcript;
          else interim += transcript;
        }
        setInterimText(`${finalText}${interim}`.trim());
      };
      recognition.onerror = (event) => {
        if (event.error !== "aborted") setVoiceError(voiceErrorMessage(event.error));
        if (event.error !== "aborted") finalText = "";
      };
      recognition.onend = () => {
        recognitionRef.current = null;
        setVoiceState((prev) => (prev === "listening" ? "idle" : prev));
        setInterimText("");
        const text = finalText.trim();
        if (text) {
          setVoiceState("processing");
          void sendMessage(text).finally(() => setVoiceState("idle"));
        }
      };
      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      setVoiceError("Voice input could not start on this device. Type your command instead.");
      setVoiceState("idle");
    }
  }, [clearNativeVoiceCallback, sendMessage, voiceLang, voiceState]);

  const micDisabled = busy || voiceState === "processing";

  if (!mounted || typeof document === "undefined") return null;

  return createPortal(
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className={`fixed inset-0 z-[110] bg-black/65 backdrop-blur-[2px] transition-opacity duration-200 ${
          open ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Shubhu AI Assistant"
        className="pointer-events-none fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-4"
      >
        <div
          data-testid="assistant-dialog-box"
          className={`pointer-events-auto flex max-h-[min(82dvh,720px)] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#0d0d0f] text-white shadow-[0_24px_80px_rgba(0,0,0,0.7)] transition-all duration-300 ease-out ${
            open ? "scale-100 opacity-100" : "pointer-events-none scale-95 opacity-0"
          }`}
        >
          <div className="flex items-center justify-between border-b border-white/8 px-5 py-3.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
                <Music2 className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="truncate text-base font-semibold tracking-tight">Shubhu AI Assistant</h2>
                <p className="text-[11px] text-white/45">Hindi · Hinglish · English</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close assistant"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/5 text-white/70 transition hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

        <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-2">
          {messages.length === 0 && (
            <div className="px-1 py-2">
              <p className="text-sm text-white/70">
                Ask for songs, playlists or playback control. Try one of these:
              </p>
            </div>
          )}
          {messages.map((msg) => (
            <div key={msg.id} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                  msg.role === "user"
                    ? "bg-emerald-500 text-black"
                    : "border border-white/8 bg-white/[0.05] text-white/90"
                }`}
              >
                <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                {msg.playlist && (
                  <PlaylistPreviewCard
                    playlist={msg.playlist}
                    onPlay={() => msg.playlist && void playPlaylist(msg.playlist)}
                    onSave={() => void savePlaylist(msg.id, msg.playlist!)}
                    saved={msg.saved}
                    saveError={msg.saveError}
                  />
                )}
                {msg.confirmDelete && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={msg.pendingDelete}
                      onClick={() => void confirmDelete(msg.id, msg.confirmDelete!.id, msg.confirmDelete!.name)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-red-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-400 disabled:opacity-60"
                    >
                      {msg.pendingDelete ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      Delete playlist
                    </button>
                    <button
                      type="button"
                      onClick={() => cancelDelete(msg.id)}
                      className="rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/10"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {msg.tracks && !msg.playlist && msg.tracks.length > 0 && (
                  <p className="mt-1.5 text-[11px] text-white/45">
                    Queue: {msg.tracks.slice(0, 3).map((track) => track.title).join(", ")}
                    {msg.tracks.length > 3 ? ` +${msg.tracks.length - 3} more` : ""}
                  </p>
                )}
              </div>
            </div>
          ))}
          {messages.length === 0 && (
            <div className="flex flex-wrap gap-2 px-1 pb-1">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  disabled={busy}
                  onClick={() => void sendMessage(suggestion)}
                  className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-white/75 transition hover:border-emerald-400/40 hover:bg-emerald-500/10 hover:text-white disabled:opacity-50"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}
          {(busy || voiceState === "processing") && (
            <div className="flex justify-start">
              <div className="inline-flex items-center gap-2 rounded-2xl border border-white/8 bg-white/[0.05] px-3.5 py-2.5 text-sm text-white/70">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                Thinking…
              </div>
            </div>
          )}
          {voiceState === "listening" && (
            <div className="flex justify-start">
              <div className="flex w-full items-center gap-2 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-200">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-70" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
                </span>
                <span className="min-w-0 flex-1 truncate">{interimText || "Listening…"}</span>
                <button
                  type="button"
                  onClick={stopVoice}
                  className="rounded-full border border-emerald-300/30 px-2.5 py-1 text-xs font-semibold text-emerald-100 hover:bg-emerald-500/20"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {voiceError && (
            <p className="rounded-xl border border-amber-400/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {voiceError}
            </p>
          )}
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void sendMessage(input);
          }}
          className="border-t border-white/8 px-4 pb-4 pt-3"
        >
          <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.05] px-3 py-2 focus-within:border-emerald-400/50">
            <input
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value.slice(0, 500))}
              placeholder="Ask for songs, playlists or controls…"
              aria-label="Message Shubhu AI Assistant"
              disabled={busy}
              className="min-w-0 flex-1 bg-transparent text-sm text-white placeholder:text-white/35 focus:outline-none disabled:opacity-60"
            />
            <button
              type="button"
              onClick={() => {
                if (voiceState === "listening") stopVoice();
                else void startVoice();
              }}
              disabled={micDisabled}
              aria-label={voiceState === "listening" ? "Cancel voice input" : "Voice input"}
              title={
                voiceState === "listening"
                  ? "Cancel voice input"
                  : `Voice input (${voiceLang === "hi-IN" ? "Hindi" : "English / Hinglish"})`
              }
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition disabled:opacity-40 ${
                voiceState === "listening"
                  ? "bg-red-500 text-white"
                  : "bg-white/8 text-white/75 hover:bg-white/15 hover:text-white"
              }`}
            >
              {voiceState === "listening" ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setVoiceLang((lang) => (lang === "en-IN" ? "hi-IN" : "en-IN"))}
              aria-label="Switch voice recognition language"
              className="h-9 shrink-0 rounded-full bg-white/8 px-2 text-[10px] font-semibold text-white/70 transition hover:bg-white/15"
            >
              {voiceLang === "hi-IN" ? "हि" : "EN"}
            </button>
            <button
              type="submit"
              disabled={busy || !input.trim()}
              aria-label="Send command"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-black transition hover:bg-emerald-400 disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </button>
          </div>
          <p className="mt-2 px-1 text-[10px] leading-relaxed text-white/35">
            AI maps your words to music actions. Playback controls and voice need no cloud when offline; voice uses your device or browser speech service.
          </p>
          </form>
        </div>
      </section>
    </>,
    document.body,
  );
}

export default AssistantSheet;
