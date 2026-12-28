"use client";

import { artworkCrossOrigin } from "@/lib/imageQuality";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useRouter } from "@/lib/appRouter";
import {
  AudioLines,
  Captions,
  Check,
  ChevronDown,
  Globe,
  GripVertical,
  Headphones,
  Infinity as InfinityIcon,
  Languages,
  Laptop,
  ListMusic,
  Loader2,
  MessageSquareMore,
  Monitor,
  Moon,
  MoreVertical,
  Music2,
  Pause,
  Pencil,
  Play,
  Plus,
  Quote,
  Share2,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Smartphone,
  Speaker,
  Tablet,
  ThumbsDown,
  Timer,
  UserRound,
  Video,
  Volume1,
  Volume2,
  X,
} from "lucide-react";
import {
  usePlayer,
  type SleepTimerOption,
} from "@/context/PlayerContext";
import { useConnect } from "@/context/ConnectContext";
import { deviceKindFromName } from "@/lib/connect";
import { useDominantColor } from "@/hooks/useDominantColor";
import { useArtworkTint } from "@/hooks/useArtworkTint";
import { usePlaybackTime } from "@/context/playbackClock";
import { useImageQuality } from "@/hooks/useImageQuality";
import { useDataMode } from "@/hooks/useDataMode";
import { useHomeMode } from "@/hooks/useHomeMode";
import { useTheme } from "@/context/ThemeContext";
import { useVideoAvailability } from "@/hooks/useVideoAvailability";
import {
  useVideoNetworkGate,
  useVideoNetworkPreference,
} from "@/hooks/useVideoNetwork";
import {
  AnimatedHeart,
  AnimatedRepeat,
  AnimatedShuffle,
} from "@/components/animations/MotionIcons";
import { useDownload } from "@/hooks/useDownload";
import { DownloadControlIcon } from "@/components/DownloadIndicator";
import { MobilePlayerDownloadButton } from "@/components/MobilePlayerDownloadButton";
import { RadioFullscreen } from "@/components/radio/RadioFullscreen";
import {
  applyStableArtworkFallback,
  getDefaultArtworkFallbackUrl,
  getStableTrackArtworkUrl,
  getYouTubeArtworkUrl,
} from "@/lib/artwork";
import { isValidVideoId } from "@/lib/videoId";
import { Track } from "@/lib/types";
import { ReorderableList } from "@/components/ReorderableList";
import { LyricCardShare, type LyricCardData } from "@/components/LyricCardShare";
import { parseLRC, type LyricLine } from "@/lib/lyrics";
import { hasNonLatinLetters } from "@/lib/transcript";
import { loadTranscripts } from "@/lib/transcriptClient";
import { useTranscriptEnabled } from "@/lib/transcriptPreference";
import { loadOfflineLyricsForTrack, readSidecarRoman } from "@/lib/lyrics/offlineLyricsClient";
import { sidecarToLyricLines } from "@/lib/lyrics/lyricsSidecar";
import "./MobilePlayer.css";

type MobileView = "player" | "lyrics" | "queue";

// Credit / metadata lines from lyric providers (e.g. "作词 : ...", "作曲 : ...").
const LYRIC_METADATA_LINE = /^(?:作词|作詞|作曲|编曲|編曲|监制|監製|制作人|製作人|词曲|詞曲|词|曲|lyricist|lyrics?\s*by|composer|composed\s*by|producer|arranger|mixed\s*by|mastered\s*by)\s*[:：]/i;
// Provider instrumental markers such as "···Music···" or "♪". Keep their
// timestamp as an empty line so the player shows the animated "music" gap and
// timing stays aligned, but never display the marker text as a lyric.
const INSTRUMENTAL_MARKER_LINE = /^(?:[·•.…♪♫\s*()_-]*(?:music|instrumental|interlude|bgm)[·•.…♪♫\s*()_-]*|[·•.…♪♫\s()-]+)$/i;

function cleanMobileLyricLines(lines: LyricLine[]): LyricLine[] {
  return lines
    .filter((line) => !LYRIC_METADATA_LINE.test(line.text.trim()))
    .map((line) =>
      INSTRUMENTAL_MARKER_LINE.test(line.text.trim()) ? { ...line, text: "" } : line,
    );
}

const ACCENT = "var(--mp-accent-text)";

function formatTime(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

/** Circular arrow with "10" inside: the podcast skip button icon. */
function SkipTenIcon({ direction }: { direction: "back" | "forward" }) {
  const Icon = direction === "back" ? RotateCcw : RotateCw;
  return (
    <span className="shubhu-mp-skipTen">
      <Icon />
      <span>10</span>
    </span>
  );
}

/** Top-centre Audio / Video pill, like YouTube Music's full-screen player. */
function PlayerModeToggle({
  videoMode,
  available,
  unavailableReason,
  onAudio,
  onVideo,
}: {
  videoMode: boolean;
  available: boolean;
  unavailableReason: string;
  onAudio: () => void;
  onVideo: () => void;
}) {
  return (
    <div
      className="shubhu-mp-modeToggle"
      role="group"
      aria-label="Audio or video mode"
      data-video-mode-toggle="true"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className={`shubhu-mp-modeButton ${!videoMode ? "is-active" : ""}`}
        aria-label="Thumbnail mode"
        aria-pressed={!videoMode}
        title="Thumbnail mode"
        onClick={onAudio}
      >
        <Headphones aria-hidden="true" />
      </button>
      <button
        type="button"
        className={`shubhu-mp-modeButton ${videoMode ? "is-active" : ""} ${!available ? "is-unavailable" : ""}`}
        aria-label={available ? "Video mode" : unavailableReason || "Video not available"}
        aria-pressed={videoMode}
        title={available ? "Video mode" : unavailableReason || "Video not available"}
        disabled={!available}
        onClick={onVideo}
        data-video-mode-button="true"
      >
        <Video aria-hidden="true" />
      </button>
    </div>
  );
}

// The full mobile player is deliberately confined to this component. It is
// rendered only inside the `sm:hidden` mobile branch of Player.tsx, so none of
// the desktop components (desktop bar, NowPlayingFullscreen, panels) change.
// Every action below delegates to the shared PlayerContext — there is no
// second playback engine, queue, playlist store or sleep timer.
export function MobilePlayer({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const {
    currentTrack,
    isPlaying,
    seek,
    togglePlay,
    nextTrack,
    prevTrack,
    getMiniSwipeTargets,
    commitMiniSwipe,
    isShuffle,
    toggleShuffle,
    isRepeat,
    repeatMode,
    toggleRepeat,
    isResolving,
    likedSongIds,
    toggleLike,
    playlists,
    addToPlaylist,
    createPlaylist,
    queue,
    setAppQueue,
    currentIndex,
    playTrack,
    sleepEndsAt,
    sleepRemainingSeconds,
    sleepAtEndOfSong,
    selectSleepTimer,
    cancelSleepTimer,
    playbackError,
    clearPlaybackError,
    downloadOnline,
    downloadRecords,
    volume,
    isMuted,
    setVolume,
    toggleMute,
    radioStation,
    offlineIds,
    videoMode,
    setVideoMode,
    attachVideoHost,
  } = usePlayer();
  // Live position is isolated from the player context (see usePlaybackTime).
  const { currentTime, duration } = usePlaybackTime();
  const { mode } = useDataMode();
  // The Apple Home layout opts into the redesigned Now Playing. Old/New keep
  // the committed player untouched (the default is "new").
  const { mode: homeMode } = useHomeMode();
  const { theme } = useTheme();
  // OG always uses the same full-screen player as the Old/New layouts.
  const applePlayer = homeMode === "apple" && theme !== "og";
  // Real device presence + cross-device playback transfer.
  const connect = useConnect();
  // Fullscreen phone artwork uses the large tier.
  useImageQuality();

  // Podcast episode: ±10s skips replace previous/next around play/pause.
  const isPodcastTrack = Boolean(currentTrack?.isPodcast);
  const skipBack10 = () => seek(Math.max(0, currentTime - 10));
  const skipForward10 = () => seek(currentTime + 10);

  const [view, setView] = useState<MobileView>("player");
  const [showMenu, setShowMenu] = useState(false);
  const [showPlaylistSheet, setShowPlaylistSheet] = useState(false);
  const [showSleepSheet, setShowSleepSheet] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [isSeeking, setIsSeeking] = useState(false);
  const [seekVal, setSeekVal] = useState(0);

  // Lyrics (same /api/lyrics source as the existing full-screen lyrics view).
  const [lyricLines, setLyricLines] = useState<LyricLine[]>([]);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [activeLyric, setActiveLyric] = useState(-1);
  const [manualScrollUntil, setManualScrollUntil] = useState(0);
  const lyricsScrollRef = useRef<HTMLDivElement | null>(null);

  // Lyrics sheet expansion (Apple Music style). Compact by default so the
  // standard playback controls stay visible; expanding is a purely visual,
  // mobile-only state and never touches playback or desktop components.
  const [lyricsExpanded, setLyricsExpanded] = useState(false);
  const [lyricsEntering, setLyricsEntering] = useState(false);
  const lyricsEnterTimer = useRef<number | null>(null);
  const pendingLyricsInstantScrollRef = useRef(false);
  const lyricsScrollTopRef = useRef<number | null>(null);
  const lyricsScrollUpRef = useRef(0);
  const lyricsExpandLockRef = useRef(0);

  // Transcript (Roman script) is a real, mobile-only toggle that defaults OFF.
  // The preference is persisted, so minimizing the player or reloading keeps
  // it ON until the user turns it off (or the device stays offline ~15 min).
  // It reuses the same /api/transcribe endpoint, validation and cache key as
  // the laptop lyrics view.
  const { enabled: transcriptEnabled, setEnabled: setTranscriptEnabled } = useTranscriptEnabled();
  const [transcriptions, setTranscriptions] = useState<string[]>([]);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcriptDisabled, setTranscriptDisabled] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);

  // Shareable lyric card, captured when the share menu item is tapped.
  const [shareCard, setShareCard] = useState<LyricCardData | null>(null);

  // Apple-only lyrics tools popover (transcription / translation). Both live
  // in the small floating button above the seek bar and are mutually exclusive.
  const [lyricsToolsOpen, setLyricsToolsOpen] = useState(false);
  const [translationEnabled, setTranslationEnabled] = useState(false);

  // Real output/device picker. The list is read from the browser and the
  // account, so it is never a fixed set of sample device names.
  const [showSourceSheet, setShowSourceSheet] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  // The selected output's pill doubles as its volume slider (see reference):
  // drag horizontally inside the white pill to set the volume. There is no
  // extra slider row, so the device list never shifts.
  const outputVolumeRef = useRef<{
    startX: number;
    startVolume: number;
    width: number;
    moved: boolean;
  } | null>(null);

  // Add-to-playlist sheet state.
  const [selectedPlaylists, setSelectedPlaylists] = useState<string[]>([]);
  const [newPlaylistName, setNewPlaylistName] = useState("");

  // Sleep timer sheet state.
  const [selectedSleepOption, setSelectedSleepOption] = useState<SleepTimerOption | null>(null);
  const [customMinutes, setCustomMinutes] = useState("");

  // ── Drag-to-minimize (main player) ──────────────────────────────────────────
  // Purely presentational: the player sheet follows the finger, then either
  // snaps back or slides off-screen before `onClose()` reveals the mini-player.
  // Playback lives in PlayerContext, so nothing pauses or unmounts early.
  const [minimizeY, setMinimizeY] = useState(0);
  const [minimizePhase, setMinimizePhase] = useState<"idle" | "dragging" | "settling">("idle");
  const minimizeGestureRef = useRef<{
    id: number;
    startY: number;
    startX: number;
    lastY: number;
    lastT: number;
    velocity: number;
    moved: boolean;
  } | null>(null);
  const minimizeTimer = useRef<number | null>(null);
  // After a real drag we swallow the synthetic click that would otherwise
  // activate the button/menu the gesture started on.
  const suppressHeaderClickUntil = useRef(0);

  // ── Shared bottom-sheet drag-to-dismiss ─────────────────────────────────────
  const [sheetDragY, setSheetDragY] = useState(0);
  const [sheetDragPhase, setSheetDragPhase] = useState<"idle" | "dragging" | "settling">("idle");
  const sheetGestureRef = useRef<{
    id: number;
    startY: number;
    lastY: number;
    lastT: number;
    velocity: number;
    moved: boolean;
  } | null>(null);
  const sheetTimer = useRef<number | null>(null);

  // Swipe state (pointer events + `touch-action: pan-y`).
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragXRef = useRef(0);
  const gestureRef = useRef<{
    fromId: string | undefined;
    nativeTargets?: { prev: Track | null; next: Track | null };
    id: number;
    startX: number;
    startY: number;
    axis: "none" | "x" | "y";
    lastY: number;
    lastT: number;
    velocity: number;
  } | null>(null);
  const lastArtworkTapRef = useRef<{ t: number; x: number; y: number } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState(320);

  // Marquee only runs when the song title is wider than its boundary.
  const [titleOverflow, setTitleOverflow] = useState(false);
  const titleWrapRef = useRef<HTMLDivElement | null>(null);
  const titleMeasureRef = useRef<HTMLSpanElement | null>(null);

  const toastTimer = useRef<number | null>(null);
  const cover = getStableTrackArtworkUrl(currentTrack, "hq", mode, "large");
  const dominantColor = useDominantColor(cover);
  // Apple-only backdrop tint. Sampled from a downscaled artwork rather than a
  // single pixel, so the washed background keeps the album's real colour.
  const appleTint = useArtworkTint(cover);
  const isLiked = currentTrack ? likedSongIds.has(currentTrack.id) : false;
  const download = useDownload(currentTrack);
  const effectiveTime = isSeeking ? seekVal : currentTime;
  const seekPercent = duration > 0 ? Math.min(100, Math.max(0, (effectiveTime / duration) * 100)) : 0;

  // ── Phone-only audio / video mode ─────────────────────────────────────────
  // Default is always thumbnail mode. Video availability and the mobile-network
  // rule are checked before enabling the video toggle; the YouTube iframe host
  // only moves into the artwork slot when the listener actually chooses video.
  const videoSlotRef = useRef<HTMLDivElement | null>(null);
  const videoCandidateId =
    currentTrack?.youtubeId || (currentTrack && isValidVideoId(currentTrack.id) ? currentTrack.id : "");
  const videoEligible = Boolean(
    currentTrack &&
      !currentTrack.isPodcast &&
      !currentTrack.isTest &&
      currentTrack.source !== "test" &&
      !offlineIds.has(currentTrack.id) &&
      videoCandidateId &&
      isValidVideoId(videoCandidateId),
  );
  const { available: videoAvailable, checking: videoChecking } = useVideoAvailability(
    currentTrack,
    videoEligible,
  );
  const { preference: videoNetworkPreference } = useVideoNetworkPreference();
  const { allowed: videoNetworkAllowed } = useVideoNetworkGate(videoNetworkPreference);
  const canPlayVideo = videoAvailable && videoNetworkAllowed;
  const videoUnavailableReason = videoChecking
    ? "Checking video…"
    : !videoEligible || !videoAvailable
      ? "Video not available"
      : !videoNetworkAllowed
        ? videoNetworkPreference === "wifi"
          ? "Video is set to Wi-Fi only"
          : videoNetworkPreference === "mobile"
            ? "Video is set to mobile data only"
            : "Video needs an internet connection"
        : "";

  useEffect(() => {
    if (videoMode && !canPlayVideo) setVideoMode(false);
  }, [videoMode, canPlayVideo, setVideoMode]);

  useEffect(() => {
    if (view !== "player" && videoMode) setVideoMode(false);
  }, [view, videoMode, setVideoMode]);

  useLayoutEffect(() => {
    if (!videoMode || view !== "player") return;
    const slot = videoSlotRef.current;
    if (!slot) return;
    attachVideoHost(slot);
    return () => attachVideoHost(null);
  }, [videoMode, view, applePlayer, currentTrack?.id, attachVideoHost]);

  // Closing the player stops video mode and puts the host back offscreen.
  useLayoutEffect(() => () => {
    attachVideoHost(null);
    setVideoMode(false);
  }, [attachVideoHost, setVideoMode]);

  const sleepActive = sleepEndsAt !== null || sleepAtEndOfSong;
  const sleepCountdown = sleepAtEndOfSong ? "END" : formatTime(sleepRemainingSeconds);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  useEffect(() => {
    if (!playbackError) return;
    queueMicrotask(() => showToast(playbackError));
    clearPlaybackError();
  }, [playbackError, clearPlaybackError, showToast]);

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
      if (minimizeTimer.current !== null) window.clearTimeout(minimizeTimer.current);
      if (sheetTimer.current !== null) window.clearTimeout(sheetTimer.current);
      if (lyricsEnterTimer.current !== null) window.clearTimeout(lyricsEnterTimer.current);
    };
  }, []);

  // ── Dynamic artwork background: crossfade the outgoing cover into the new one ──
  const [exitingCover, setExitingCover] = useState<string | null>(null);
  const trackKey = currentTrack?.id ?? "none";
  const previousTrackKeyRef = useRef(trackKey);
  const previousCoverRef = useRef(cover);
  useEffect(() => {
    // Only a different song crossfades. Metadata/URL changes for the same
    // song (online ↔ offline) must never remount or replay the artwork.
    if (previousTrackKeyRef.current === trackKey) {
      previousCoverRef.current = cover;
      return;
    }
    setExitingCover(previousCoverRef.current);
    previousCoverRef.current = cover;
    previousTrackKeyRef.current = trackKey;
    const timeout = window.setTimeout(() => setExitingCover(null), 700);
    return () => window.clearTimeout(timeout);
  }, [trackKey, cover]);

  useLayoutEffect(() => {
    let cancelled = false;
    const measure = () => {
      const wrap = titleWrapRef.current;
      const text = titleMeasureRef.current;
      if (!wrap || !text || cancelled) return;
      setTitleOverflow(text.scrollWidth > wrap.clientWidth + 1);
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (observer && titleWrapRef.current) observer.observe(titleWrapRef.current);
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(measure).catch(() => {});
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [currentTrack?.id, currentTrack?.title]);

  // ── Lyrics: fetch, sync and follow the active line ───────────────────────────
  useEffect(() => {
    if (!currentTrack) return;
    let cancelled = false;
    const trackId = currentTrack.id;
    queueMicrotask(() => {
      if (!cancelled) {
        setLyricsLoading(true);
        setLyricLines([]);
        setActiveLyric(-1);
        setTranscriptions([]);
        setTranscriptDisabled(false);
        setTranscriptError(null);
      }
    });

    const record = downloadRecords.find((entry) => entry.id === trackId);
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    const query = new URLSearchParams({
      title: currentTrack.title,
      artist: currentTrack.artist || "",
      album: currentTrack.album || "",
      duration: String(currentTrack.duration || 0),
    });

    (async () => {
      // Offline sidecar first: works with no network and keeps real line times.
      const sidecar = await loadOfflineLyricsForTrack(trackId, record);
      if (cancelled) return;
      const sidecarLines = sidecar ? cleanMobileLyricLines(sidecarToLyricLines(sidecar)) : [];
      if (sidecarLines.length > 0) {
        setLyricLines(sidecarLines);
        const roman = readSidecarRoman(sidecar!);
        if (roman) setTranscriptions(roman);
        if (offline) {
          setLyricsLoading(false);
          return;
        }
      }
      if (offline) {
        if (sidecarLines.length === 0) setLyricLines([]);
        setLyricsLoading(false);
        return;
      }
      try {
        const res = await fetch(`/api/lyrics?${query.toString()}`);
        const data = res.ok
          ? ((await res.json()) as {
              syncedLyrics?: string | null;
              plainLyrics?: string | null;
              lines?: LyricLine[];
            } | null)
          : null;
        if (cancelled) return;
        if (Array.isArray(data?.lines) && data.lines.length > 0) {
          setLyricLines(cleanMobileLyricLines(data.lines));
        } else if (data?.syncedLyrics) {
          setLyricLines(cleanMobileLyricLines(parseLRC(data.syncedLyrics)));
        } else if (data?.plainLyrics) {
          setLyricLines(
            cleanMobileLyricLines(
              data.plainLyrics
                .split("\n")
                .map((text, i) => ({ time: i * 5, text: text.trim() }))
                .filter((line) => line.text.length > 0),
            ),
          );
        } else if (sidecarLines.length === 0) {
          setLyricLines([]);
        }
        setLyricsLoading(false);
      } catch {
        if (!cancelled) {
          if (sidecarLines.length === 0) setLyricLines([]);
          setLyricsLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, downloadRecords]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let idx = -1;
    for (let i = 0; i < lyricLines.length; i++) {
      if (currentTime >= lyricLines[i].time) idx = i;
      else break;
    }
    queueMicrotask(() => setActiveLyric((prev) => (prev === idx ? prev : idx)));
  }, [currentTime, lyricLines]);

  useEffect(() => {
    if (view !== "lyrics" || activeLyric < 0 || Date.now() < manualScrollUntil) return;
    const container = lyricsScrollRef.current;
    const line = container?.querySelector<HTMLElement>(`[data-line="${activeLyric}"]`);
    if (!container || !line) return;
    const target = line.offsetTop + line.offsetHeight / 2 - container.clientHeight / 2;
    container.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
  }, [activeLyric, view, manualScrollUntil, lyricsExpanded, transcriptEnabled, transcriptions]);

  // Center the active line instantly before the view-transition snapshot, so
  // the tapped single lyric line morphs into the same line in the full view.
  useLayoutEffect(() => {
    if (view !== "lyrics" || !pendingLyricsInstantScrollRef.current) return;
    pendingLyricsInstantScrollRef.current = false;
    const container = lyricsScrollRef.current;
    if (!container || activeLyric < 0) return;
    const line = container.querySelector<HTMLElement>(`[data-line="${activeLyric}"]`);
    if (!line) return;
    const target = line.offsetTop + line.offsetHeight / 2 - container.clientHeight / 2;
    container.scrollTop = Math.max(0, target);
  }, [view, activeLyric, transcriptEnabled, transcriptions, lyricsExpanded]);

  // Only fetch Roman transcripts when the toggle is actually ON. The shared
  // helper uses the laptop view's endpoint, validation and cache.
  useEffect(() => {
    if (!transcriptEnabled || !currentTrack || lyricLines.length === 0) {
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setTranscriptLoading(true);
        setTranscriptDisabled(false);
        setTranscriptError(null);
      }
    });

    loadTranscripts(currentTrack.id, lyricLines.map((line) => line.text)).then(
      (result) => {
        if (cancelled) return;
        if (result.transcriptions) setTranscriptions(result.transcriptions);
        setTranscriptDisabled(result.disabled);
        setTranscriptError(result.errorCode && !result.disabled ? result.errorMessage || "Transcription unavailable" : null);
        setTranscriptLoading(false);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [transcriptEnabled, currentTrack?.id, lyricLines]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Swipe helpers ────────────────────────────────────────────────────────────
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setStageWidth(stage.clientWidth || 320));
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  const swipeThreshold = Math.min(96, Math.max(56, stageWidth * 0.22));

  const playingIndex = useMemo(() => {
    const byId = queue.findIndex((track) => track.id === currentTrack?.id);
    return byId !== -1 ? byId : currentIndex;
  }, [queue, currentTrack?.id, currentIndex]);

  // The queue screen must distinguish the real current track even if it is not
  // part of the current queue (the swipe preview above falls back to
  // `currentIndex` for browsing, which is a different concern).
  const queueCurrentIndex = useMemo(
    () => queue.findIndex((track) => track.id === currentTrack?.id),
    [queue, currentTrack?.id],
  );

  // "Up Next" is the queue minus the track that is playing. Reordering that
  // visible slice maps back onto the same free slots in the full queue, so the
  // current track never shifts position while dragging around it.
  const upNextTracks = useMemo(
    () => queue.filter((_, index) => index !== queueCurrentIndex),
    [queue, queueCurrentIndex],
  );

  // Empty lyric rows are common in LRC files (instrumental gaps). Drawing them
  // as blank lines adds phantom spacing; keep the original index so timestamp
  // syncing and highlighting still line up.
  const visibleLyricLines = useMemo(
    () =>
      lyricLines
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => line.text.trim().length > 0),
    [lyricLines],
  );

  const handleQueueReorder = useCallback(
    (nextUpNext: Track[]) => {
      if (queueCurrentIndex < 0) {
        setAppQueue(nextUpNext);
        return;
      }

      const slots: number[] = [];
      for (let i = 0; i < queue.length; i += 1) {
        if (i !== queueCurrentIndex) slots.push(i);
      }

      const next = [...queue];
      slots.forEach((slot, position) => {
        next[slot] = nextUpNext[position];
      });
      setAppQueue(next);
    },
    [queue, queueCurrentIndex, setAppQueue],
  );

  // A restored session can start with a queue of just the current song (for
  // example after a reload), which leaves the Apple queue screen empty. Fill it
  // with similar tracks so "Playing Next" always has the ~12 rows the reference
  // shows. The shared player then keeps using that same queue, so the next song
  // and the auto-generated tail behave exactly as before.
  const queueFillRef = useRef("");
  // Set when the user taps Clear, so the queue stays empty until another song
  // starts; the normal end-of-track generation keeps working regardless.
  const queueClearedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!applePlayer || view !== "queue" || !currentTrack) return;
    if (queueClearedForRef.current === currentTrack.id) return;
    if (upNextTracks.length >= 8) return;
    const seed = isValidVideoId(currentTrack.youtubeId)
      ? currentTrack.youtubeId
      : isValidVideoId(currentTrack.id)
        ? currentTrack.id
        : null;
    if (!seed) return;
    const fillKey = `${currentTrack.id}:${upNextTracks.length}`;
    if (queueFillRef.current === fillKey) return;
    queueFillRef.current = fillKey;

    let cancelled = false;
    const baseQueue = queue;
    const room = Math.max(0, 12 - upNextTracks.length);
    if (room === 0) return;

    fetch(`/api/next?videoId=${encodeURIComponent(seed)}&mode=${mode}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((rows: unknown) => {
        if (cancelled || !Array.isArray(rows)) return;
        type NextRow = {
          videoId?: string;
          title?: string;
          artist?: string;
          album?: string;
          thumbnail?: string;
          duration?: number;
        };
        const known = new Set(baseQueue.map((track) => track.id));
        const additions = (rows as NextRow[])
          .filter((row) => Boolean(row) && isValidVideoId(row.videoId))
          .map((row) => ({
            id: row.videoId as string,
            title: row.title || "Unknown track",
            artist: row.artist || "Unknown artist",
            album: row.album || "",
            coverUrl:
              row.thumbnail ||
              getYouTubeArtworkUrl(row.videoId, "hq") ||
              getDefaultArtworkFallbackUrl(),
            duration: row.duration || 180,
            youtubeId: row.videoId as string,
            audioUrl: "",
          }))
          .filter((track) => !known.has(track.id) && track.id !== currentTrack.id)
          .slice(0, room);
        if (additions.length > 0) setAppQueue([...baseQueue, ...additions]);
      })
      .catch(() => {
        // Offline or the radio endpoint is unavailable: keep the queue as-is.
      });

    return () => {
      cancelled = true;
    };
  }, [applePlayer, view, currentTrack, upNextTracks.length, queue, mode, setAppQueue]);

  const swipeTargets = getMiniSwipeTargets();
  const nativeTargets = gestureRef.current?.nativeTargets ?? (swipeTargets.native ? swipeTargets : null);
  const previousSong = nativeTargets
    ? nativeTargets.prev
    : queue.length ? queue[(playingIndex - 1 + queue.length) % queue.length] : null;
  const nextSong = nativeTargets
    ? nativeTargets.next
    : queue.length ? queue[(playingIndex + 1) % queue.length] : null;

  // ── Connect: real output + account device picker ───────────────────────────
  // Everything below reads live data: `connect.outputs` are the audio outputs
  // the browser actually exposes, and `connect.devices` are the other devices
  // signed into this account right now. There is no sample device list.
  const selfOutput =
    connect.outputs.find((output) => output.id === connect.outputId) ?? connect.outputs[0];
  const sourceDisplay = connect.activeDeviceName;

  const openSourceSheet = () => {
    setRenaming(false);
    setRenameValue(connect.deviceName);
    setShowSourceSheet(true);
    void connect.refresh();
    void connect.refreshOutputs();
  };

  const deviceIcon = (kind: string) => {
    if (kind === "phone") return <Smartphone />;
    if (kind === "tablet") return <Tablet />;
    if (kind === "laptop") return <Laptop />;
    if (kind === "desktop") return <Monitor />;
    if (kind === "speaker") return <Speaker />;
    return <Headphones />;
  };

  // A removed device name of "HP Victus" should look like a computer, not a
  // pair of headphones: derive the icon from the real name and platform, and
  // fall back to the platform family when the model is unknown.
  const iconKindForDevice = (name: string, platform: string): string => {
    const kind = deviceKindFromName(name, platform);
    if (kind !== "default") return kind;
    if (/ios|android|ipados/i.test(platform)) return "phone";
    if (/windows|macos|linux|chromeos/i.test(platform)) return "desktop";
    return "default";
  };

  const selectOutput = (outputId: string) => {
    const label = connect.outputs.find((output) => output.id === outputId)?.label ?? "this device";
    connect.selectOutput(outputId);
    setShowSourceSheet(false);
    outputVolumeRef.current = null;
    showToast(connect.activeIsSelf ? `Playing on ${label}` : `Moved playback to ${label}`);
  };

  const transferPlayback = async (targetDeviceId: string, name: string) => {
    setShowSourceSheet(false);
    outputVolumeRef.current = null;
    const ok = await connect.transferTo(targetDeviceId);
    showToast(ok ? `Playing on ${name}` : `${name} is offline right now`);
  };

  const submitRename = () => {
    if (!connect.renameDevice(renameValue)) {
      showToast("Device name needs at least 2 characters");
      return;
    }
    setRenaming(false);
    showToast("Device renamed");
  };

  // Dragging across the selected output's pill is its volume slider. The pill
  // starts white and the unplayed part stays pale, exactly like the reference.
  const beginOutputVolume = (event: React.PointerEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    outputVolumeRef.current = {
      startX: event.clientX,
      startVolume: isMuted ? 0 : volume,
      width: rect.width || 1,
      moved: false,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* capture is best-effort */
    }
  };

  const moveOutputVolume = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = outputVolumeRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(dx) < 4) return;
    drag.moved = true;
    setVolume(Math.min(1, Math.max(0, drag.startVolume + dx / drag.width)));
  };

  const endOutputVolume = () => {
    // The click fires after this; handleOutputClick decides drag vs tap.
  };

  const cancelOutputVolume = () => {
    outputVolumeRef.current = null;
  };

  const handleOutputClick = (outputId: string) => {
    const drag = outputVolumeRef.current;
    outputVolumeRef.current = null;
    if (drag?.moved) return;
    selectOutput(outputId);
  };

  // Clear the up-next queue but keep the song that is playing, so the existing
  // auto-generation (similar tracks) keeps working when the song ends.
  const clearQueue = () => {
    if (!currentTrack) return;
    queueClearedForRef.current = currentTrack.id;
    setAppQueue([currentTrack]);
    showToast("Queue cleared");
  };

  // Lyrics tools are mutually exclusive: turning one on turns the other off.
  const toggleTranscriptOption = () => {
    const next = !transcriptEnabled;
    setTranscriptEnabled(next);
    if (next) setTranslationEnabled(false);
    setLyricsToolsOpen(false);
  };
  const toggleTranslationOption = () => {
    const next = !translationEnabled;
    setTranslationEnabled(next);
    setTranscriptEnabled(false);
    setLyricsToolsOpen(false);
    if (next) showToast("Translation is coming soon");
  };

  const onSwipePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (showMenu || showPlaylistSheet || showSleepSheet) return;
    const targets = getMiniSwipeTargets();
    gestureRef.current = {
      fromId: currentTrack?.id,
      nativeTargets: targets.native ? targets : undefined,
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      axis: "none",
      lastY: event.clientY,
      lastT: performance.now(),
      velocity: 0,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* capture is best-effort */
    }
  };

  const setDrag = (value: number) => {
    dragXRef.current = value;
    setDragX(value);
  };

  const onSwipePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;

    if (gesture.axis === "none") {
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) gesture.axis = "x";
      else if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) gesture.axis = "y";
      else return;
    }

    if (gesture.axis === "x") {
      setDragging(true);
      const limit = stageWidth * 0.9;
      setDrag(Math.max(-limit, Math.min(limit, dx)));
      return;
    }

    // Vertical drag on the artwork/cover minimizes the player, same as dragging
    // the top bar. Upward travel is ignored; horizontal swipe and tap still own
    // the x axis and double-tap, so they never conflict with this.
    if (gesture.axis === "y") {
      const now = performance.now();
      const dt = now - gesture.lastT;
      if (dt >= 8) {
        gesture.velocity = Math.max(-4, Math.min(4, (event.clientY - gesture.lastY) / dt));
        gesture.lastY = event.clientY;
        gesture.lastT = now;
      }
      if (dy > 0) {
        if (minimizeTimer.current !== null) {
          window.clearTimeout(minimizeTimer.current);
          minimizeTimer.current = null;
        }
        setMinimizePhase("dragging");
        setMinimizeY(dy);
      }
    }
  };

  const finishSwipe = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    gestureRef.current = null;

    if (gesture.axis === "x") {
      const dx = dragXRef.current;
      setDragging(false);
      if (Math.abs(dx) > swipeThreshold && gesture.fromId === currentTrack?.id) {
        if (gesture.nativeTargets) {
          const target = dx < 0 ? gesture.nativeTargets.next : gesture.nativeTargets.prev;
          if (target && gesture.fromId) {
            commitMiniSwipe(target, gesture.fromId, dx < 0 ? "next" : "previous", true);
          }
        } else if (dx < 0) nextTrack();
        else prevTrack();
      }
      setDrag(0);
      return;
    }

    if (gesture.axis === "y") {
      const dy = Math.max(0, event.clientY - gesture.startY);
      setDragging(false);
      setDrag(0);
      if (dy <= 0) {
        setMinimizePhase("idle");
        setMinimizeY(0);
        return;
      }
      suppressHeaderClickUntil.current = Date.now() + 500;
      const velocity = performance.now() - gesture.lastT > 120 ? 0 : gesture.velocity;
      const shouldMinimize =
        event.type !== "pointercancel" && (dy > 96 || (dy > 36 && velocity > 0.55));
      setMinimizePhase("settling");
      if (minimizeTimer.current !== null) window.clearTimeout(minimizeTimer.current);
      if (shouldMinimize) {
        setMinimizeY(typeof window === "undefined" ? 900 : window.innerHeight);
        minimizeTimer.current = window.setTimeout(() => {
          minimizeTimer.current = null;
          setMinimizePhase("idle");
          setMinimizeY(0);
          onClose();
        }, 320);
      } else {
        setMinimizeY(0);
        minimizeTimer.current = window.setTimeout(() => {
          minimizeTimer.current = null;
          setMinimizePhase("idle");
        }, 360);
      }
      return;
    }

    setDragging(false);
    if (
      event.type === "pointerup" &&
      Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) < 24 &&
      currentTrack
    ) {
      // Double-tap the artwork to like; double-tap again to unlike.
      const now = performance.now();
      const previousTap = lastArtworkTapRef.current;
      if (
        previousTap &&
        now - previousTap.t < 320 &&
        Math.hypot(event.clientX - previousTap.x, event.clientY - previousTap.y) < 36
      ) {
        lastArtworkTapRef.current = null;
        const wasLiked = likedSongIds.has(currentTrack.id);
        toggleLike(currentTrack);
        showToast(wasLiked ? "Removed from Liked Songs" : "Added to Liked Songs");
      } else {
        lastArtworkTapRef.current = { t: now, x: event.clientX, y: event.clientY };
      }
    }
    setDrag(0);
  };

  const swipeProgress = dragging
    ? Math.min(1, Math.abs(dragX) / Math.max(1, swipeThreshold))
    : 0;
  const nextNeighbourUrl = nextSong
    ? getStableTrackArtworkUrl(nextSong, "hq", mode, "large")
    : "";
  const prevNeighbourUrl = previousSong
    ? getStableTrackArtworkUrl(previousSong, "hq", mode, "large")
    : "";

  // ── Menu / sheet handlers ────────────────────────────────────────────────────
  const closeOverlays = () => {
    setShowMenu(false);
    setShowPlaylistSheet(false);
    setShowSleepSheet(false);
    setShowSourceSheet(false);
    setLyricsToolsOpen(false);
    outputVolumeRef.current = null;
  };

  const openPlaylistSheet = () => {
    setSelectedPlaylists([]);
    setNewPlaylistName("");
    setShowMenu(false);
    setShowPlaylistSheet(true);
  };

  const togglePlaylistSelection = (id: string) => {
    const playlist = playlists.find((item) => item.id === id);
    const alreadyAdded = playlist?.tracks?.some((item) => item.id === currentTrack?.id);
    if (alreadyAdded) {
      showToast("This song is already in that playlist");
      return;
    }
    setSelectedPlaylists((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const confirmAddToPlaylists = async () => {
    if (!currentTrack || selectedPlaylists.length === 0) return;
    let added = 0;
    let duplicates = 0;
    for (const id of selectedPlaylists) {
      const result = await addToPlaylist(id, currentTrack);
      if (result === "added") added += 1;
      else if (result === "duplicate") duplicates += 1;
    }
    setShowPlaylistSheet(false);
    setSelectedPlaylists([]);
    if (added > 0) {
      showToast(added === 1 ? "Added successfully" : `Added to ${added} playlists`);
    } else if (duplicates > 0) {
      showToast("This song is already in that playlist");
    }
  };

  const createAndSelectPlaylist = async () => {
    const name = newPlaylistName.trim();
    if (!name) return;
    // Reuse an identically named playlist instead of creating a duplicate.
    const existing = playlists.find(
      (playlist) => playlist.name.trim().toLowerCase() === name.toLowerCase(),
    );
    if (existing) {
      setSelectedPlaylists((prev) =>
        prev.includes(existing.id) ? prev : [...prev, existing.id],
      );
      showToast("Playlist already exists — selected it");
    } else {
      const id = await createPlaylist(name);
      if (id) {
        setSelectedPlaylists((prev) => (prev.includes(id) ? prev : [...prev, id]));
        showToast("Playlist created");
      }
    }
    setNewPlaylistName("");
  };

  const sleepOptions: SleepTimerOption[] = useMemo(
    () => [
      { label: "5 minutes", seconds: 300 },
      { label: "10 minutes", seconds: 600 },
      { label: "15 minutes", seconds: 900 },
      { label: "30 minutes", seconds: 1800 },
      { label: "45 minutes", seconds: 2700 },
      { label: "60 minutes", seconds: 3600 },
    ],
    [],
  );
  const customSleepOption: SleepTimerOption = { label: "Custom Timer", seconds: -1 };
  const endOfTrackOption: SleepTimerOption = { label: "End of Current Track", seconds: null };

  const startSleepTimer = () => {
    if (!selectedSleepOption) {
      showToast("Choose a timer first");
      return;
    }
    let option: SleepTimerOption = selectedSleepOption;
    if (selectedSleepOption.seconds === -1) {
      const minutes = Number(customMinutes);
      if (!isFinite(minutes) || minutes <= 0) {
        showToast("Enter a valid number of minutes");
        return;
      }
      option = { label: `Custom (${minutes} min)`, seconds: Math.round(minutes * 60) };
    }
    // `selectSleepTimer` is the single source of truth and is additive: it
    // extends the existing deadline instead of replacing it. Do NOT cancel
    // first — that would reset a running countdown.
    const hadCountdown = sleepEndsAt !== null;
    selectSleepTimer(option);
    setShowSleepSheet(false);
    showToast(
      hadCountdown ? `Added ${option.label} to timer` : `Timer set · ${option.label}`,
    );
  };

  const cancelTimer = () => {
    cancelSleepTimer();
    setSelectedSleepOption(null);
    showToast("Timer cancelled");
  };

  const shareTrack = async () => {
    if (!currentTrack) return;
    const text = `${currentTrack.title} — ${currentTrack.artist}`;
    const url = typeof window !== "undefined" ? window.location.href : "";
    try {
      if (typeof navigator !== "undefined" && navigator.share) {
        await navigator.share({ title: currentTrack.title, text, url });
      } else if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(`${text} ${url}`);
        showToast("Link copied to clipboard");
      } else {
        showToast("Sharing is not available here");
      }
    } catch {
      // The user cancelled the native share sheet — no action needed.
    }
    setShowMenu(false);
  };

  /** Phone version of the desktop "Share lyric card": freezes the moment and
   * shows the same preview / share / download sheet. */
  const openLyricCardShare = () => {
    if (!currentTrack) return;
    setShowMenu(false);
    // No lyrics is not a reason to hide the card: the sheet falls back to the
    // cover design, which needs only the artwork and the song name.
    const index = activeLyric >= 0 ? activeLyric : 0;
    if (lyricLines.length === 0) {
      setShareCard({
        lines: [],
        title: currentTrack.title || "Unknown song",
        artist: currentTrack.artist || "Unknown artist",
        artworkUrl: cover,
        videoId: currentTrack.youtubeId || currentTrack.id,
        atSeconds: Math.max(0, Math.floor(currentTime)),
      });
      return;
    }
    const start = Math.max(0, Math.min(index - 1, lyricLines.length - 3));
    const picked = lyricLines.slice(start, start + 3).map((line, offset) => {
      if (!hasNonLatinLetters(line.text)) return line.text;
      if (!transcriptEnabled) return line.text;
      return transcriptions[start + offset]?.trim() || line.text;
    });
    setShareCard({
      lines: picked,
      activeIndex: Math.max(0, index - start),
      title: currentTrack.title || "Unknown song",
      artist: currentTrack.artist || "Unknown artist",
      artworkUrl: cover,
      videoId: currentTrack.youtubeId || currentTrack.id,
      atSeconds: Math.max(0, Math.floor(currentTime)),
    });
  };

  const goToArtist = () => {
    const artistId = currentTrack?.artistId;
    setShowMenu(false);
    if (artistId) {
      onClose();
      router.push(`/artist/${artistId}`);
    } else {
      showToast("Artist page not available");
    }
  };

  // Live radio takes over this phone sheet with the shared full-screen radio
  // player. Every hook above has already run, so hook order stays stable.
  if (radioStation) return <RadioFullscreen onClose={onClose} />;

  if (!currentTrack) return null;

  const headerTitle = view === "player" ? "Now Playing" : view === "lyrics" ? "Lyrics" : "Queue";
  // One live lyric line under the artist. The whole line stays visible at 80%
  // opacity; words/letters light up to 100% with a soft glow as the line plays.
  // Empty timed lines (or the intro before the first line) show the animated
  // "music" wave instead.
  const originalActiveLine = activeLyric >= 0 ? (lyricLines[activeLyric]?.text || "").trim() : "";
  // With Transcript ON, the single lyric line in the player uses the Roman
  // transcript instead of the original script.
  const activeLineText = transcriptEnabled
    ? (transcriptions[activeLyric]?.trim() || originalActiveLine)
    : originalActiveLine;
  const isMusicGap = activeLineText.length === 0;
  const lyricWords = isMusicGap ? [] : activeLineText.split(/\s+/).filter(Boolean);
  const lyricLineStart = activeLyric >= 0 ? lyricLines[activeLyric]?.time ?? 0 : 0;
  const lyricNextStart = activeLyric >= 0 ? lyricLines[activeLyric + 1]?.time : undefined;
  const lyricLineEnd =
    lyricNextStart && lyricNextStart > lyricLineStart
      ? lyricNextStart
      : Math.max(duration, lyricLineStart + 4);
  const lyricProgress = isMusicGap
    ? 0
    : Math.min(1, Math.max(0, (currentTime - lyricLineStart) / Math.max(0.8, lyricLineEnd - lyricLineStart)));
  const litUnits = lyricProgress * lyricWords.length;
  const activeWordIndex = lyricWords.length > 0 ? Math.min(lyricWords.length - 1, Math.floor(litUnits)) : -1;
  const activeWordFraction =
    lyricProgress >= 1 ? 1 : Math.min(1, Math.max(0, litUnits - Math.max(0, activeWordIndex)));
  // Long collaboration credits are shortened so the line stays inside the
  // info card instead of running far past the boundary.
  const artistParts = (currentTrack.artist || "")
    .split(/\s*(?:,|&|;|\bfeat\.?\b|\bft\.?\b|\bwith\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
  const artistLabel =
    artistParts.length > 2
      ? `${artistParts.slice(0, 2).join(", ")} +${artistParts.length - 2}`
      : currentTrack.artist || "Unknown artist";

  // ── Lyrics / Transcript sheet expansion ────────────────────────────────────
  // Expanding only changes layout; the compact view keeps the seekbar,
  // transport controls and dock. Scrolling (below) is the primary trigger and
  // the handle remains tappable.
  const toggleLyricsExpanded = () => {
    setLyricsExpanded((expanded) => !expanded);
    setManualScrollUntil(0);
  };

  // Scroll-to-expand: while the user is manually scrolling the lyrics, going
  // further down hides the footer transport and dock; returning to the top of
  // the lyric stream reveals them again. Programmatic auto-scroll is ignored
  // (manualScrollUntil is only set by touch/wheel input), so timestamp syncing
  // can never open or close the sheet on its own.
  const handleLyricsScroll = () => {
    const container = lyricsScrollRef.current;
    if (!container) return;

    const now = Date.now();
    if (view !== "lyrics" || now >= manualScrollUntil) {
      // Keep the baseline fresh for programmatic/auto scrolling so it can
      // never be mistaken for a manual upward gesture.
      lyricsScrollTopRef.current = container.scrollTop;
      lyricsScrollUpRef.current = 0;
      return;
    }

    const top = container.scrollTop;
    const previousTop = lyricsScrollTopRef.current ?? top;
    lyricsScrollTopRef.current = top;
    const delta = top - previousTop;
    if (delta > 0) lyricsScrollUpRef.current = 0;
    else if (delta < 0) lyricsScrollUpRef.current += delta;

    if (!lyricsExpanded) {
      if (top > 36 && delta > 0 && now > lyricsExpandLockRef.current) {
        setLyricsExpanded(true);
        lyricsScrollUpRef.current = 0;
      }
      return;
    }

    if (top <= 12) {
      setLyricsExpanded(false);
      lyricsScrollUpRef.current = 0;
      lyricsExpandLockRef.current = now + 500;
    } else if (lyricsScrollUpRef.current < -60 && now > lyricsExpandLockRef.current) {
      // Scrolling back up anywhere in the stream reveals the controls again.
      setLyricsExpanded(false);
      lyricsScrollUpRef.current = 0;
      lyricsExpandLockRef.current = now + 500;
    }
  };

  // ── Drag-to-minimize (header regions of Player / Lyrics / Queue) ────────────
  // The whole designated header is the gesture area, including its buttons.
  // A tap (no movement) still activates the button; only a real vertical drag
  // turns into a minimize gesture, and its trailing click is swallowed.
  const startPlayerDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (showMenu || showPlaylistSheet || showSleepSheet) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (minimizeGestureRef.current) return;
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [data-player-drag-ignore]")) return;
    // Artwork owns horizontal swipe, double-tap and its own vertical drag.
    if (target.closest(".shubhu-mp-artworkStage")) return;

    if (minimizeTimer.current !== null) {
      window.clearTimeout(minimizeTimer.current);
      minimizeTimer.current = null;
    }
    minimizeGestureRef.current = {
      id: event.pointerId,
      startY: event.clientY,
      startX: event.clientX,
      lastY: event.clientY,
      lastT: performance.now(),
      velocity: 0,
      moved: false,
    };
    setMinimizePhase("dragging");
  };

  const movePlayerDrag = (event: React.PointerEvent<HTMLElement>) => {
    const gesture = minimizeGestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    const dy = event.clientY - gesture.startY;
    const dx = event.clientX - gesture.startX;

    if (!gesture.moved) {
      // A horizontal gesture is not a minimize drag.
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
        minimizeGestureRef.current = null;
        setMinimizePhase("idle");
        setMinimizeY(0);
        return;
      }
      if (Math.abs(dy) < 4) return;
      gesture.moved = true;
      // Capture only once the gesture is definitely a drag, so plain taps on
      // the header buttons keep their normal click target.
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is best-effort.
      }
    }

    const now = performance.now();
    const dt = now - gesture.lastT;
    if (dt >= 8) {
      gesture.velocity = Math.max(-4, Math.min(4, (event.clientY - gesture.lastY) / dt));
      gesture.lastY = event.clientY;
      gesture.lastT = now;
    }

    // Only downward travel minimizes; upward movement simply rests at 0.
    setMinimizeY(Math.max(0, dy));
  };

  const finishPlayerDrag = (event: React.PointerEvent<HTMLElement>) => {
    const gesture = minimizeGestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    minimizeGestureRef.current = null;

    if (!gesture.moved) {
      setMinimizePhase("idle");
      setMinimizeY(0);
      return;
    }

    // The pointerup may still produce a click on the header button.
    suppressHeaderClickUntil.current = Date.now() + 500;

    const dy = Math.max(0, event.clientY - gesture.startY);
    const velocity = performance.now() - gesture.lastT > 120 ? 0 : gesture.velocity;
    const shouldMinimize = dy > 96 || (dy > 36 && velocity > 0.55);

    setMinimizePhase("settling");
    if (shouldMinimize) {
      // Slide the whole sheet down, then reveal the page underneath (which
      // still hosts the mini-player). Playback is never interrupted.
      setMinimizeY(typeof window === "undefined" ? 900 : window.innerHeight);
      minimizeTimer.current = window.setTimeout(() => {
        minimizeTimer.current = null;
        onClose();
      }, 320);
    } else {
      setMinimizeY(0);
      minimizeTimer.current = window.setTimeout(() => {
        minimizeTimer.current = null;
        setMinimizePhase("idle");
      }, 360);
    }
  };

  const cancelPlayerDrag = () => {
    if (!minimizeGestureRef.current) return;
    minimizeGestureRef.current = null;
    setMinimizePhase("settling");
    setMinimizeY(0);
    if (minimizeTimer.current !== null) window.clearTimeout(minimizeTimer.current);
    minimizeTimer.current = window.setTimeout(() => {
      minimizeTimer.current = null;
      setMinimizePhase("idle");
    }, 360);
  };

  const handleHeaderClickCapture = (event: React.MouseEvent<HTMLElement>) => {
    if (Date.now() < suppressHeaderClickUntil.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  // ── Drag-to-dismiss for both bottom sheets (handle + header only) ───────────
  const startSheetDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target as HTMLElement;
    // Buttons, inputs and the scrollable list keep their own gestures.
    if (target.closest("button, input")) return;
    if (!target.closest(".shubhu-mp-sheetHandle, .shubhu-mp-sheetHeader")) return;

    if (sheetTimer.current !== null) {
      window.clearTimeout(sheetTimer.current);
      sheetTimer.current = null;
    }
    sheetGestureRef.current = {
      id: event.pointerId,
      startY: event.clientY,
      lastY: event.clientY,
      lastT: performance.now(),
      velocity: 0,
      moved: false,
    };
    setSheetDragPhase("dragging");
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }
  };

  const moveSheetDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = sheetGestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    const dy = event.clientY - gesture.startY;
    if (!gesture.moved) {
      if (Math.abs(dy) < 3) return;
      gesture.moved = true;
    }

    const now = performance.now();
    const dt = now - gesture.lastT;
    if (dt >= 8) {
      gesture.velocity = Math.max(-4, Math.min(4, (event.clientY - gesture.lastY) / dt));
      gesture.lastY = event.clientY;
      gesture.lastT = now;
    }

    setSheetDragY(Math.max(0, dy));
  };

  const finishSheetDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = sheetGestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    sheetGestureRef.current = null;

    if (!gesture.moved) {
      setSheetDragPhase("idle");
      setSheetDragY(0);
      return;
    }

    const dy = Math.max(0, event.clientY - gesture.startY);
    const velocity = performance.now() - gesture.lastT > 120 ? 0 : gesture.velocity;
    const shouldDismiss = dy > 96 || (dy > 36 && velocity > 0.5);

    setSheetDragPhase("settling");
    if (shouldDismiss) {
      setSheetDragY(typeof window === "undefined" ? 900 : window.innerHeight);
      sheetTimer.current = window.setTimeout(() => {
        sheetTimer.current = null;
        setShowPlaylistSheet(false);
        setShowSleepSheet(false);
        setShowMenu(false);
        setSheetDragY(0);
        setSheetDragPhase("idle");
      }, 280);
    } else {
      // Insufficient travel: spring back without touching any sheet state
      // (selected playlists, timer choice and custom minutes all survive).
      setSheetDragY(0);
      sheetTimer.current = window.setTimeout(() => {
        sheetTimer.current = null;
        setSheetDragPhase("idle");
      }, 320);
    }
  };

  const cancelSheetDrag = () => {
    if (!sheetGestureRef.current) return;
    sheetGestureRef.current = null;
    setSheetDragPhase("settling");
    setSheetDragY(0);
    if (sheetTimer.current !== null) window.clearTimeout(sheetTimer.current);
    sheetTimer.current = window.setTimeout(() => {
      sheetTimer.current = null;
      setSheetDragPhase("idle");
    }, 320);
  };

  const sheetDragStyle =
    sheetDragY !== 0 || sheetDragPhase !== "idle"
      ? { transform: `translateY(${sheetDragY}px)` }
      : undefined;
  const sheetDragClass =
    sheetDragPhase === "dragging"
      ? "shubhu-mp-sheetDragging"
      : sheetDragPhase === "settling"
        ? "shubhu-mp-sheetSnapping"
        : "";


  const runAnimatedViewChange = (update: () => void) => {
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const startViewTransition = (
      document as Document & {
        startViewTransition?: (callback: () => void) => { finished: Promise<void> };
      }
    ).startViewTransition;
    if (!reduceMotion && typeof startViewTransition === "function") {
      startViewTransition.call(document, () => {
        flushSync(update);
      });
      return;
    }
    update();
    if (!reduceMotion) {
      if (lyricsEnterTimer.current !== null) window.clearTimeout(lyricsEnterTimer.current);
      setLyricsEntering(true);
      lyricsEnterTimer.current = window.setTimeout(() => {
        setLyricsEntering(false);
        lyricsEnterTimer.current = null;
      }, 780);
    }
  };

  const openLyricsFromPlayer = () => {
    if (view === "lyrics") return;
    setShowMenu(false);
    setLyricsExpanded(false);
    setManualScrollUntil(0);
    pendingLyricsInstantScrollRef.current = true;
    runAnimatedViewChange(() => setView("lyrics"));
  };

  const closeLyricsToPlayer = () => {
    setShowMenu(false);
    setLyricsExpanded(false);
    setManualScrollUntil(0);
    runAnimatedViewChange(() => setView("player"));
  };

  const toggleTranscript = () => {
    const next = !transcriptEnabled;
    setTranscriptEnabled(next);
    setShowMenu(false);
    if (next) {
      // Transcript now follows the same compact-first flow as Lyrics.
      if (view === "lyrics") {
        setLyricsExpanded(false);
        setManualScrollUntil(0);
      } else {
        openLyricsFromPlayer();
      }
    } else {
      setLyricsExpanded(false);
    }
  };

  // Word-by-word highlight driven by the real playback timestamp. The line's
  // duration is the gap to the next timestamp (or the track duration for the
  // final line) — no invented timers.
  const renderLyricText = (text: string, index: number, isActive: boolean) => {
    if (!isActive) return text || "\u00A0";
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length === 0) return "\u00A0";

    const lineStart = lyricLines[index]?.time ?? 0;
    const nextStart = lyricLines[index + 1]?.time;
    const end = nextStart && nextStart > lineStart ? nextStart : Math.max(duration, lineStart + 4);
    const lineDuration = Math.max(0.4, end - lineStart);
    const progress = Math.min(0.999, Math.max(0, (currentTime - lineStart) / lineDuration));
    const currentWord = Math.floor(progress * words.length);

    return words.map((word, wordIndex) => (
      <span
        key={`${word}-${wordIndex}`}
        className={
          wordIndex === currentWord
            ? "shubhu-mp-lyricWordCurrent"
            : wordIndex < currentWord
              ? "shubhu-mp-lyricWordSung"
              : "shubhu-mp-lyricWordUpcoming"
        }
      >
        {word}
        {wordIndex < words.length - 1 ? " " : ""}
      </span>
    ));
  };

  // Standard phone lyrics view: same sweep as the inline lyric line. The
  // whole line stays at 50% and characters light up to 100% with a soft glow
  // as the line plays. Pass progress < 0 for a non-active line.
  const renderStandardLyricSweep = (text: string, progress: number) => {
    if (progress < 0) return text || "\u00A0";
    const chars = Array.from(text);
    if (chars.length === 0) return "\u00A0";
    const litCount = progress >= 1 ? chars.length : Math.ceil(progress * chars.length);
    return chars.map((ch, charIndex) => (
      <span
        key={charIndex}
        className={`shubhu-mp-lyricSweepChar ${charIndex < litCount ? "is-lit" : ""}`}
      >
        {ch}
      </span>
    ));
  };

  const progressRow = (
    <div className="shubhu-mp-progressRow">
      <span className="shubhu-mp-timeLabel">{formatTime(effectiveTime)}</span>
      <input
        className="shubhu-mp-range"
        type="range"
        min={0}
        max={duration || 100}
        step={0.5}
        value={effectiveTime}
        onChange={(event) => {
          setIsSeeking(true);
          setSeekVal(Number(event.target.value));
        }}
        onPointerUp={() => {
          if (isSeeking) {
            setIsSeeking(false);
            seek(seekVal);
          }
        }}
        onTouchEnd={() => {
          if (isSeeking) {
            setIsSeeking(false);
            seek(seekVal);
          }
        }}
        onMouseUp={() => {
          if (isSeeking) {
            setIsSeeking(false);
            seek(seekVal);
          }
        }}
        style={{
          background: `linear-gradient(to right, ${ACCENT} ${seekPercent}%, rgba(var(--mp-ink-rgb),0.22) ${seekPercent}%)`,
        }}
        aria-label="Playback progress"
      />
      <span className="shubhu-mp-timeLabel">{formatTime(duration)}</span>
    </div>
  );

  const playbackControls = (
    <div className="shubhu-mp-controls">
      <button
        className={`shubhu-mp-controlSmall ${isShuffle ? "shubhu-mp-controlActive" : ""}`}
        onClick={toggleShuffle}
        aria-pressed={isShuffle}
        aria-label="Shuffle"
      >
        <AnimatedShuffle active={isShuffle} className="" />
      </button>
      <button
        className="shubhu-mp-controlSkip"
        onClick={isPodcastTrack ? skipBack10 : prevTrack}
        aria-label={isPodcastTrack ? "Back 10 seconds" : "Previous song"}
      >
        {isPodcastTrack ? (
          <SkipTenIcon direction="back" />
        ) : (
          <SkipBack className="shubhu-mp-skipIcon" />
        )}
      </button>
      <button
        className="shubhu-mp-playButton"
        onClick={togglePlay}
        disabled={isResolving}
        aria-label={isPlaying ? "Pause" : "Play"}
      >
        {isResolving ? (
          <Loader2 className="shubhu-mp-spinner" />
        ) : isPlaying ? (
          <Pause className="shubhu-mp-playIconFilled" />
        ) : (
          <Play className="shubhu-mp-playIcon" />
        )}
      </button>
      <button
        className="shubhu-mp-controlSkip"
        onClick={isPodcastTrack ? skipForward10 : nextTrack}
        aria-label={isPodcastTrack ? "Forward 10 seconds" : "Next song"}
      >
        {isPodcastTrack ? (
          <SkipTenIcon direction="forward" />
        ) : (
          <SkipForward className="shubhu-mp-skipIcon" />
        )}
      </button>
      <button
        className={`shubhu-mp-controlSmall ${isRepeat ? "shubhu-mp-controlActive" : ""}`}
        onClick={toggleRepeat}
        aria-pressed={isRepeat}
        aria-label={repeatMode === "one" ? "Repeat one" : repeatMode === "all" ? "Repeat all" : "Repeat off"}
        title={repeatMode === "one" ? "Repeat one" : repeatMode === "all" ? "Repeat all" : "Repeat off"}
      >
        <AnimatedRepeat active={isRepeat} className="" />
      </button>
    </div>
  );

  // ── Apple-only reusable rows (player, lyrics and queue share these) ────────
  const appleProgressRow = (
    <div className="shubhu-mp-appleProgress">
      <input
        className="shubhu-mp-appleRange"
        type="range"
        min={0}
        max={duration || 100}
        step={0.5}
        value={effectiveTime}
        onChange={(event) => {
          setIsSeeking(true);
          setSeekVal(Number(event.target.value));
        }}
        onPointerUp={() => {
          if (isSeeking) {
            setIsSeeking(false);
            seek(seekVal);
          }
        }}
        onTouchEnd={() => {
          if (isSeeking) {
            setIsSeeking(false);
            seek(seekVal);
          }
        }}
        onMouseUp={() => {
          if (isSeeking) {
            setIsSeeking(false);
            seek(seekVal);
          }
        }}
        style={{
          background: `linear-gradient(to right, rgb(var(--mp-ink-rgb)) ${seekPercent}%, rgba(var(--mp-ink-rgb),0.24) ${seekPercent}%)`,
        }}
        aria-label="Playback progress"
      />
      <div className="shubhu-mp-appleTimes">
        <span>{formatTime(effectiveTime)}</span>
        <span>-{formatTime(Math.max(0, (duration || 0) - effectiveTime))}</span>
      </div>
    </div>
  );

  const appleTransport = (
    <div className="shubhu-mp-appleControls">
      <button
        className="shubhu-mp-appleSkip"
        onClick={isPodcastTrack ? skipBack10 : prevTrack}
        aria-label={isPodcastTrack ? "Back 10 seconds" : "Previous song"}
      >
        {isPodcastTrack ? (
          <SkipTenIcon direction="back" />
        ) : (
          <SkipBack className="shubhu-mp-appleSkipIcon" />
        )}
      </button>
      <button
        className="shubhu-mp-applePlay"
        onClick={togglePlay}
        disabled={isResolving}
        aria-label={isPlaying ? "Pause" : "Play"}
      >
        {isResolving ? (
          <Loader2 className="shubhu-mp-spinner" />
        ) : isPlaying ? (
          <Pause className="shubhu-mp-applePlayIcon" />
        ) : (
          <Play className="shubhu-mp-applePlayIcon shubhu-mp-applePlayGlyph" />
        )}
      </button>
      <button
        className="shubhu-mp-appleSkip"
        onClick={isPodcastTrack ? skipForward10 : nextTrack}
        aria-label={isPodcastTrack ? "Forward 10 seconds" : "Next song"}
      >
        {isPodcastTrack ? (
          <SkipTenIcon direction="forward" />
        ) : (
          <SkipForward className="shubhu-mp-appleSkipIcon" />
        )}
      </button>
    </div>
  );

  const appleVolumeRow = (
    <div className="shubhu-mp-appleVolume">
      <Volume1 className="shubhu-mp-appleVolIcon" aria-hidden="true" />
      <input
        className="shubhu-mp-appleVolRange"
        type="range"
        min={0}
        max={100}
        step={1}
        value={Math.round((isMuted ? 0 : volume) * 100)}
        onChange={(event) => setVolume(Number(event.target.value) / 100)}
        style={{
          background: `linear-gradient(to right, rgb(var(--mp-ink-rgb)) ${Math.round((isMuted ? 0 : volume) * 100)}%, rgba(var(--mp-ink-rgb),0.24) ${Math.round((isMuted ? 0 : volume) * 100)}%)`,
        }}
        aria-label="Volume"
      />
      <button
        className="shubhu-mp-appleVolButton"
        onClick={toggleMute}
        aria-label={isMuted ? "Unmute" : "Mute"}
        aria-pressed={isMuted}
      >
        <Volume2 className="shubhu-mp-appleVolIcon" />
      </button>
    </div>
  );

  const queueItemContent = (track: Track, isCurrent: boolean) => (
    <>
      <img
        src={getStableTrackArtworkUrl(track, "hq", mode)}
        alt=""
        crossOrigin={artworkCrossOrigin(getStableTrackArtworkUrl(track, "hq", mode))}
        referrerPolicy="no-referrer"
        draggable={false}
        onError={(event) => {
          applyStableArtworkFallback(event.currentTarget);
        }}
      />
      <span className="shubhu-mp-queueMeta">
        <span className="shubhu-mp-queueTitle">{track.title}</span>
        <span className="shubhu-mp-queueArtist">{track.artist}</span>
      </span>
      {isCurrent ? (
        <span className="shubhu-mp-equalizer" aria-hidden="true">
          <i /><i /><i />
        </span>
      ) : (
        <GripVertical
          className="shubhu-mp-queueGripIcon shubhu-reorder-handle"
          aria-hidden="true"
        />
      )}
    </>
  );

  return (
    <div
      data-theme-region="legacy-dark"
      className={`shubhu-ui-controls shubhu-mp-root ${applePlayer ? "shubhu-mp-apple" : "shubhu-mp-standard"} ${view === "lyrics" && lyricsExpanded ? "shubhu-mp-rootExpanded" : ""} ${
        minimizePhase === "dragging"
          ? "shubhu-mp-rootDragging"
          : minimizePhase === "settling"
            ? "shubhu-mp-rootSnapping"
            : ""
      }`}
      style={
        minimizeY !== 0 || minimizePhase === "dragging"
          ? {
              transform:
                minimizeY > 0
                  ? `translateY(${minimizeY}px) scale(${Math.max(0.9, 1 - minimizeY / 2600)})`
                  : undefined,
              borderRadius: minimizeY > 0 ? `${Math.min(28, minimizeY * 0.12)}px` : undefined,
              opacity: minimizeY > 0 ? Math.max(0.55, 1 - minimizeY / 1500) : undefined,
            }
          : undefined
      }
      role="dialog"
      aria-modal="true"
      aria-label="Now playing"
    >
      {/* ── Background: Apple tints from the artwork; Old/New keep the artwork ── */}
      <div className="shubhu-mp-background" aria-hidden="true">
        {applePlayer ? (
          <div
            className="shubhu-mp-appleBg"
            style={{ "--apple-tint": appleTint } as React.CSSProperties}
          />
        ) : (
          <>
            {exitingCover && exitingCover !== cover && (
              <div
                key={`bg-out-${trackKey}`}
                className={`shubhu-mp-bgLayer shubhu-mp-bgLayerOut`}
                style={{ backgroundImage: `url("${exitingCover}")` }}
              />
            )}
            <div
              key={`bg-in-${trackKey}`}
              className={`shubhu-mp-bgLayer shubhu-mp-bgLayerIn`}
              style={{ backgroundImage: `url("${cover}")` }}
            />
            <div
              className="shubhu-mp-bgGlow"
              style={{
                background: `radial-gradient(circle at 50% 22%, rgba(${dominantColor}, 0.42) 0%, transparent 62%)`,
              }}
            />
            <div
              className="shubhu-mp-bgVeil"
              style={{
                background: "var(--mp-veil-bg)",
              }}
            />
            <div className="shubhu-mp-bgLavender" />
          </>
        )}
      </div>

      {/* ── Foreground layout ── */}
      <div className="shubhu-mp-content">
        {applePlayer && view !== "player" ? (
          <header
            className={`shubhu-mp-appleTrackHeader shubhu-mp-headerDraggable ${
              view === "lyrics" && lyricsExpanded ? "shubhu-mp-appleTrackHeaderExpanded" : ""
            }`}
            onPointerDown={startPlayerDrag}
            onPointerMove={movePlayerDrag}
            onPointerUp={finishPlayerDrag}
            onPointerCancel={cancelPlayerDrag}
            onClickCapture={handleHeaderClickCapture}
          >
            <span className="shubhu-mp-appleHandle" aria-hidden="true" />
            <div className="shubhu-mp-appleTrackRow">
              <img
                src={cover}
                alt=""
                crossOrigin={artworkCrossOrigin(cover)}
                referrerPolicy="no-referrer"
                onError={(event) => {
                  applyStableArtworkFallback(event.currentTarget);
                }}
              />
              <span className="shubhu-mp-appleTrackMeta">
                <strong>{currentTrack.title}</strong>
                <small>{currentTrack.artist}</small>
              </span>
              <button
                className="shubhu-mp-appleHeartButton shubhu-like-btn"
                onClick={() => toggleLike(currentTrack)}
                aria-label={isLiked ? "Remove from Liked Songs" : "Add to Liked Songs"}
                aria-pressed={isLiked}
              >
                <AnimatedHeart
                  filled={isLiked}
                  className={isLiked ? "shubhu-mp-appleHeartActive" : "shubhu-mp-appleHeart"}
                  burstColor="rgb(var(--mp-like-rgb))"
                />
              </button>
              <button
                className="shubhu-mp-appleMenuButton"
                onClick={() => setShowMenu((open) => !open)}
                aria-label="More options"
                aria-expanded={showMenu}
              >
                <MoreVertical className="shubhu-mp-chevron" />
              </button>
            </div>
          </header>
        ) : view === "lyrics" ? (
          <header
            className="shubhu-mp-lyricsHeader shubhu-mp-headerDraggable"
            onPointerDown={startPlayerDrag}
            onPointerMove={movePlayerDrag}
            onPointerUp={finishPlayerDrag}
            onPointerCancel={cancelPlayerDrag}
            onClickCapture={handleHeaderClickCapture}
          >
            <div className="shubhu-mp-lyricsDragArea">
              <button
                className="shubhu-mp-lyricsHandle"
                aria-label={lyricsExpanded ? "Collapse lyrics" : "Expand lyrics"}
                aria-expanded={lyricsExpanded}
                onClick={toggleLyricsExpanded}
              >
                <span />
              </button>
              <div className="shubhu-mp-lyricsTrackRow">
                <img
                  src={cover}
                  alt=""
                  crossOrigin={artworkCrossOrigin(cover)}
                  referrerPolicy="no-referrer"
                  onError={(event) => {
                    applyStableArtworkFallback(event.currentTarget);
                  }}
                />
                <span className="shubhu-mp-lyricsTrackMeta">
                  <strong>{currentTrack.title}</strong>
                  <small>{currentTrack.artist}</small>
                </span>
                {transcriptEnabled && (
                  <span className="shubhu-mp-transcriptPill">
                    <Captions />
                    Transcript
                  </span>
                )}
              </div>
            </div>
            <button
              className="shubhu-mp-lyricsMenuButton"
              onClick={() => setShowMenu((open) => !open)}
              aria-label="More options"
              aria-expanded={showMenu}
            >
              <MoreVertical className="shubhu-mp-chevron" />
            </button>
          </header>
        ) : view === "player" && applePlayer ? (
          <header
            className="shubhu-mp-topBar shubhu-mp-topBarDraggable shubhu-mp-appleHeader"
            onPointerDown={startPlayerDrag}
            onPointerMove={movePlayerDrag}
            onPointerUp={finishPlayerDrag}
            onPointerCancel={cancelPlayerDrag}
            onClickCapture={handleHeaderClickCapture}
          >
            <span className="shubhu-mp-appleHandle" aria-hidden="true" />
            <button
              className="shubhu-mp-appleCloseButton"
              onClick={onClose}
              aria-label="Minimize player"
            >
              <ChevronDown />
            </button>
            <PlayerModeToggle
              videoMode={videoMode}
              available={canPlayVideo}
              unavailableReason={videoUnavailableReason}
              onAudio={() => setVideoMode(false)}
              onVideo={() => canPlayVideo && setVideoMode(true)}
            />
            <button
              className="shubhu-mp-appleMenuButton"
              onClick={() => setShowMenu((open) => !open)}
              aria-label="More options"
              aria-expanded={showMenu}
            >
              <MoreVertical className="shubhu-mp-chevron" />
            </button>
          </header>
        ) : (
          <header
            className={`shubhu-mp-topBar ${
              view === "player" ? "shubhu-mp-topBarDraggable" : "shubhu-mp-headerDraggable"
            }`}
            onPointerDown={startPlayerDrag}
            onPointerMove={movePlayerDrag}
            onPointerUp={finishPlayerDrag}
            onPointerCancel={cancelPlayerDrag}
            onClickCapture={handleHeaderClickCapture}
          >
            <button
              className="shubhu-mp-iconButton"
              onClick={() => (view === "player" ? onClose() : setView("player"))}
              aria-label={view === "player" ? "Close player" : "Back to player"}
            >
              <ChevronDown className="shubhu-mp-chevron" />
            </button>
            {view === "player" ? (
              <span className="shubhu-mp-headerSpacer" aria-hidden="true" />
            ) : (
              <span className="shubhu-mp-headerTitle">{headerTitle}</span>
            )}
            <button
              className="shubhu-mp-iconButton"
              onClick={() => setShowMenu((open) => !open)}
              aria-label="More options"
              aria-expanded={showMenu}
            >
              <MoreVertical className="shubhu-mp-chevron" />
            </button>
          </header>
        )}

        <main className="shubhu-mp-body">
          {/* ── Apple-style Now Playing (opt-in via Home layout = Apple) ── */}
          {view === "player" && applePlayer && (
            <div
              className="shubhu-mp-applePlayerView"
              onPointerDown={startPlayerDrag}
              onPointerMove={movePlayerDrag}
              onPointerUp={finishPlayerDrag}
              onPointerCancel={cancelPlayerDrag}
              onClickCapture={handleHeaderClickCapture}
            >
              <div
                ref={stageRef}
                className="shubhu-mp-artworkStage shubhu-mp-appleStage"
                onPointerDown={onSwipePointerDown}
                onPointerMove={onSwipePointerMove}
                onPointerUp={finishSwipe}
                onPointerCancel={finishSwipe}
              >
                <div className="shubhu-mp-artworkFrame shubhu-mp-appleFrame">
                  {nextSong && (
                    <div
                      className="shubhu-mp-neighbourArt shubhu-mp-appleArt"
                      style={{
                        opacity: dragging && dragX < 0 ? swipeProgress * 0.96 : 0,
                        transform:
                          dragging && dragX < 0
                            ? `translateX(${dragX * 0.16}px) scale(1.02)`
                            : undefined,
                      }}
                      aria-hidden="true"
                    >
                      <img
                        src={nextNeighbourUrl}
                        alt=""
                        crossOrigin={artworkCrossOrigin(nextNeighbourUrl)}
                        referrerPolicy="no-referrer"
                        draggable={false}
                      />
                    </div>
                  )}
                  {previousSong && (
                    <div
                      className="shubhu-mp-neighbourArt shubhu-mp-appleArt"
                      style={{
                        opacity: dragging && dragX > 0 ? swipeProgress * 0.96 : 0,
                        transform:
                          dragging && dragX > 0
                            ? `translateX(${dragX * 0.16}px) scale(1.02)`
                            : undefined,
                      }}
                      aria-hidden="true"
                    >
                      <img
                        src={prevNeighbourUrl}
                        alt=""
                        crossOrigin={artworkCrossOrigin(prevNeighbourUrl)}
                        referrerPolicy="no-referrer"
                        draggable={false}
                      />
                    </div>
                  )}
                  <div
                    className={`shubhu-mp-currentArt shubhu-mp-appleArt ${dragging ? "shubhu-mp-dragging" : ""}`}
                    style={{
                      transform: dragging
                        ? `translateX(${dragX}px) rotate(${dragX / 34}deg) scale(${1 - swipeProgress * 0.05})`
                        : "translateX(0) rotate(0deg) scale(1)",
                    }}
                  >
                    {videoMode ? (
                      <div
                        ref={videoSlotRef}
                        className="shubhu-mp-videoSurface shubhu-video-surface"
                        data-shubhu-video-slot="true"
                      />
                    ) : (
                      <img
                        src={cover}
                        alt={currentTrack.title}
                        crossOrigin={artworkCrossOrigin(cover)}
                        referrerPolicy="no-referrer"
                        draggable={false}
                        onError={(event) => {
                          applyStableArtworkFallback(event.currentTarget);
                        }}
                      />
                    )}
                  </div>
                </div>
              </div>

              <div className="shubhu-mp-appleSongInfo">
                <div className="shubhu-mp-appleTitleRow">
                  <div className="shubhu-mp-appleTitles">
                    <h1 key={`apple-title-${trackKey}`} className="shubhu-mp-appleSongTitle shubhu-mp-infoIn">{currentTrack.title}</h1>
                    <p key={`apple-artist-${trackKey}`} className="shubhu-mp-appleSongArtist shubhu-mp-infoIn">{currentTrack.artist}</p>
                  </div>
                  <MobilePlayerDownloadButton
                    track={currentTrack}
                    download={download}
                    online={downloadOnline}
                    onNotify={showToast}
                  />
                </div>
              </div>

              <div className="shubhu-mp-appleProgress">
                <input
                  className="shubhu-mp-appleRange"
                  type="range"
                  min={0}
                  max={duration || 100}
                  step={0.5}
                  value={effectiveTime}
                  onChange={(event) => {
                    setIsSeeking(true);
                    setSeekVal(Number(event.target.value));
                  }}
                  onPointerUp={() => {
                    if (isSeeking) {
                      setIsSeeking(false);
                      seek(seekVal);
                    }
                  }}
                  onTouchEnd={() => {
                    if (isSeeking) {
                      setIsSeeking(false);
                      seek(seekVal);
                    }
                  }}
                  onMouseUp={() => {
                    if (isSeeking) {
                      setIsSeeking(false);
                      seek(seekVal);
                    }
                  }}
                  style={{
                    background: `linear-gradient(to right, rgb(var(--mp-ink-rgb)) ${seekPercent}%, rgba(var(--mp-ink-rgb),0.24) ${seekPercent}%)`,
                  }}
                  aria-label="Playback progress"
                />
                <div className="shubhu-mp-appleTimes">
                  <span>{formatTime(effectiveTime)}</span>
                  <span>-{formatTime(Math.max(0, (duration || 0) - effectiveTime))}</span>
                </div>
              </div>

              <div className="shubhu-mp-appleControls">
                <button
                  className="shubhu-mp-appleSkip"
                  onClick={isPodcastTrack ? skipBack10 : prevTrack}
                  aria-label={isPodcastTrack ? "Back 10 seconds" : "Previous song"}
                >
                  {isPodcastTrack ? (
                    <SkipTenIcon direction="back" />
                  ) : (
                    <SkipBack className="shubhu-mp-appleSkipIcon" />
                  )}
                </button>
                <button
                  className="shubhu-mp-applePlay"
                  onClick={togglePlay}
                  disabled={isResolving}
                  aria-label={isPlaying ? "Pause" : "Play"}
                >
                  {isResolving ? (
                    <Loader2 className="shubhu-mp-spinner" />
                  ) : isPlaying ? (
                    <Pause className="shubhu-mp-applePlayIcon" />
                  ) : (
                    <Play className="shubhu-mp-applePlayIcon shubhu-mp-applePlayGlyph" />
                  )}
                </button>
                <button
                  className="shubhu-mp-appleSkip"
                  onClick={isPodcastTrack ? skipForward10 : nextTrack}
                  aria-label={isPodcastTrack ? "Forward 10 seconds" : "Next song"}
                >
                  {isPodcastTrack ? (
                    <SkipTenIcon direction="forward" />
                  ) : (
                    <SkipForward className="shubhu-mp-appleSkipIcon" />
                  )}
                </button>
              </div>

              <div className="shubhu-mp-appleVolume">
                <Volume1 className="shubhu-mp-appleVolIcon" aria-hidden="true" />
                <input
                  className="shubhu-mp-appleVolRange"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round((isMuted ? 0 : volume) * 100)}
                  onChange={(event) => setVolume(Number(event.target.value) / 100)}
                  style={{
                    background: `linear-gradient(to right, rgb(var(--mp-ink-rgb)) ${Math.round((isMuted ? 0 : volume) * 100)}%, rgba(var(--mp-ink-rgb),0.24) ${Math.round((isMuted ? 0 : volume) * 100)}%)`,
                  }}
                  aria-label="Volume"
                />
                <button
                  className="shubhu-mp-appleVolButton"
                  onClick={toggleMute}
                  aria-label={isMuted ? "Unmute" : "Mute"}
                  aria-pressed={isMuted}
                >
                  <Volume2 className="shubhu-mp-appleVolIcon" />
                </button>
              </div>
            </div>
          )}

          {view === "player" && !applePlayer && (
            <div
              className="shubhu-mp-playerView"
              onPointerDown={startPlayerDrag}
              onPointerMove={movePlayerDrag}
              onPointerUp={finishPlayerDrag}
              onPointerCancel={cancelPlayerDrag}
              onClickCapture={handleHeaderClickCapture}
            >
              {/* Swipeable artwork with progressive neighbour preview */}
              <div
                ref={stageRef}
                className="shubhu-mp-artworkStage"
                onPointerDown={onSwipePointerDown}
                onPointerMove={onSwipePointerMove}
                onPointerUp={finishSwipe}
                onPointerCancel={finishSwipe}
              >
                <div className="shubhu-mp-artworkFrame">
                  <span
                    key={`art-glow-${trackKey}`}
                    className="shubhu-mp-artGlow"
                    aria-hidden="true"
                    style={{
                      background: `radial-gradient(circle at 50% 50%, rgba(${dominantColor}, 0.62) 0%, rgba(${dominantColor}, 0.22) 44%, transparent 72%)`,
                    }}
                  />
                  {nextSong && (
                    <div
                      className="shubhu-mp-neighbourArt"
                      style={{
                        opacity: dragging && dragX < 0 ? swipeProgress * 0.96 : 0,
                        transform:
                          dragging && dragX < 0
                            ? `translateX(${dragX * 0.16}px) scale(1.02)`
                            : undefined,
                      }}
                      aria-hidden="true"
                    >
                      <img
                        src={nextNeighbourUrl}
                        alt=""
                        crossOrigin={artworkCrossOrigin(nextNeighbourUrl)}
                        referrerPolicy="no-referrer"
                        draggable={false}
                      />
                    </div>
                  )}
                  {previousSong && (
                    <div
                      className="shubhu-mp-neighbourArt"
                      style={{
                        opacity: dragging && dragX > 0 ? swipeProgress * 0.96 : 0,
                        transform:
                          dragging && dragX > 0
                            ? `translateX(${dragX * 0.16}px) scale(1.02)`
                            : undefined,
                      }}
                      aria-hidden="true"
                    >
                      <img
                        src={prevNeighbourUrl}
                        alt=""
                        crossOrigin={artworkCrossOrigin(prevNeighbourUrl)}
                        referrerPolicy="no-referrer"
                        draggable={false}
                      />
                    </div>
                  )}
                  <div
                    className={`shubhu-mp-currentArt ${dragging ? "shubhu-mp-dragging" : ""}`}
                    style={{
                      transform: dragging
                        ? `translateX(${dragX}px) rotate(${dragX / 34}deg) scale(${1 - swipeProgress * 0.05})`
                        : "translateX(0) rotate(0deg) scale(1)",
                    }}
                  >
                    {videoMode ? (
                      <div
                        ref={videoSlotRef}
                        className="shubhu-mp-videoSurface shubhu-video-surface"
                        data-shubhu-video-slot="true"
                      />
                    ) : (
                      <img
                        src={cover}
                        alt={currentTrack.title}
                        crossOrigin={artworkCrossOrigin(cover)}
                        referrerPolicy="no-referrer"
                        draggable={false}
                        style={
                          dragging
                            ? { transform: `translateX(${-dragX * 0.07}px) scale(1.07)`, transition: "none" }
                            : undefined
                        }
                        onError={(event) => {
                          applyStableArtworkFallback(event.currentTarget);
                        }}
                      />
                    )}
                    <button
                      className={`shubhu-mp-likeFab shubhu-like-btn ${isLiked ? "shubhu-mp-likeFabActive" : ""}`}
                      onClick={() => toggleLike(currentTrack)}
                      onPointerDown={(event) => event.stopPropagation()}
                      aria-label={isLiked ? "Remove from Liked Songs" : "Add to Liked Songs"}
                    >
                      <AnimatedHeart
                        filled={isLiked}
                        className={isLiked ? "shubhu-mp-heartFilled" : "shubhu-mp-heart"}
                        burstColor="rgb(var(--mp-like-rgb))"
                      />
                    </button>
                  </div>
                </div>
              </div>

              <div className="shubhu-mp-songInfo">
                <div className="shubhu-mp-songTitleRow">
                  <div
                    ref={titleWrapRef}
                    className={`shubhu-mp-titleMarquee ${titleOverflow ? "" : "is-static"}`}
                    aria-label={currentTrack.title}
                  >
                    <span
                      ref={titleMeasureRef}
                      className="shubhu-mp-songTitle shubhu-mp-titleMeasure"
                      aria-hidden="true"
                    >
                      {currentTrack.title}
                    </span>
                    {titleOverflow ? (
                      <div
                        key={currentTrack.id}
                        className={`shubhu-mp-titleTrack shubhu-mp-infoIn ${isPlaying ? "" : "is-paused"}`}
                      >
                        <span className="shubhu-mp-titleItem">
                          <h1 className="shubhu-mp-songTitle">{currentTrack.title}</h1>
                          <span className="shubhu-mp-titleDot" aria-hidden="true">
                            •
                          </span>
                        </span>
                        <span className="shubhu-mp-titleItem" aria-hidden="true">
                          <span className="shubhu-mp-songTitle">{currentTrack.title}</span>
                          <span className="shubhu-mp-titleDot">•</span>
                        </span>
                      </div>
                    ) : (
                      <h1 key={`title-${trackKey}`} className="shubhu-mp-songTitle shubhu-mp-titleStatic shubhu-mp-infoIn">{currentTrack.title}</h1>
                    )}
                  </div>
                  <MobilePlayerDownloadButton
                    track={currentTrack}
                    download={download}
                    online={downloadOnline}
                    onNotify={showToast}
                  />
                </div>
                <p key={`artist-${trackKey}`} className="shubhu-mp-songArtist shubhu-mp-infoIn" title={currentTrack.artist}>
                  {artistLabel}
                </p>
                <button
                  type="button"
                  className={`shubhu-mp-songLyric ${isMusicGap ? "is-music" : ""}`}
                  onClick={openLyricsFromPlayer}
                  aria-label={isMusicGap ? "Music playing — open full screen lyrics" : "Open full screen lyrics"}
                >
                  {isMusicGap ? (
                    <span
                      className={`shubhu-mp-songMusic ${isPlaying ? "" : "is-paused"}`}
                      aria-label="Music playing"
                      style={{ viewTransitionName: "shubhu-mp-lyric-morph" }}
                    >
                      <span className="shubhu-mp-songMusicText">music</span>
                      <span className="shubhu-mp-songMusicWave" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                    </span>
                  ) : (
                    <span
                      className="shubhu-mp-songLyricText"
                      style={{ viewTransitionName: "shubhu-mp-lyric-morph" }}
                    >
                      {lyricWords.map((word, wordIndex) => {
                        const chars = Array.from(word);
                        const wordDone = wordIndex < activeWordIndex || lyricProgress >= 1;
                        const wordActive = wordIndex === activeWordIndex && lyricProgress < 1;
                        const litChars = wordDone
                          ? chars.length
                          : wordActive
                            ? Math.ceil(activeWordFraction * chars.length)
                            : 0;
                        return (
                          <span
                            key={`${activeLyric}-${wordIndex}-${word}`}
                            className={`shubhu-mp-songLyricWord ${wordActive ? "is-active" : ""}`}
                          >
                            {chars.map((char, charIndex) => (
                              <span
                                key={charIndex}
                                className={`shubhu-mp-songLyricChar ${charIndex < litChars ? "is-lit" : ""}`}
                              >
                                {char}
                              </span>
                            ))}
                          </span>
                        );
                      })}
                    </span>
                  )}
                </button>
              </div>

              {progressRow}

              {playbackControls}
            </div>
          )}

          {view === "lyrics" && (
            <div
              className={`shubhu-mp-lyricsView ${lyricsExpanded ? "shubhu-mp-lyricsViewExpanded" : ""} ${
                lyricsEntering ? "shubhu-mp-lyricsEntering" : ""
              } ${applePlayer ? "shubhu-mp-appleLyricsView" : ""}`}
            >
              <div
                ref={lyricsScrollRef}
                className="shubhu-mp-lyricsScroll shubhu-mp-noScrollbar"
                onTouchStart={() => setManualScrollUntil(Date.now() + 2600)}
                onWheel={() => setManualScrollUntil(Date.now() + 2600)}
                onScroll={handleLyricsScroll}
                onClick={() => {
                  // In the expanded reading view a simple tap returns to the
                  // compact lyrics layout (reference flow).
                  if (applePlayer && lyricsExpanded) {
                    setLyricsExpanded(false);
                    setManualScrollUntil(0);
                  }
                }}
              >
                {lyricsLoading ? (
                  <div className="shubhu-mp-placeholder">
                    <Loader2 className="shubhu-mp-spinner" />
                    <span>Loading lyrics…</span>
                  </div>
                ) : lyricLines.length === 0 ? (
                  <div className="shubhu-mp-placeholder">
                    <Music2 className="shubhu-mp-placeholderIcon" />
                    <strong>Lyrics not available</strong>
                    <span>Enjoy the music</span>
                  </div>
                ) : (
                  <div className="shubhu-mp-lyricsInner">
                    {transcriptEnabled && (transcriptLoading || transcriptDisabled || transcriptError) && (
                      <p className="shubhu-mp-transcriptStatus">
                        {transcriptError || (transcriptDisabled
                          ? "Transcription unavailable — showing original lyrics"
                          : "Loading transcript…")}
                      </p>
                    )}
                    {visibleLyricLines.map(({ line, index }) => {
                      const isActive = index === activeLyric;
                      const isPast = activeLyric !== -1 && index < activeLyric;
                      const originalIsLatin = !hasNonLatinLetters(line.text);
                      const romanLine = transcriptEnabled
                        ? originalIsLatin
                          ? line.text
                          : transcriptions[index] || line.text
                        : line.text;
                      // Transcript ON: large Romanized line, medium original line
                      // directly underneath. Transcript OFF: original only.
                      const sameAsRoman = romanLine.trim().toLowerCase() === line.text.trim().toLowerCase();
                      const regionalLine =
                        transcriptEnabled && !originalIsLatin && !sameAsRoman ? line.text : "";
                      // Apple Music style: the line starts a little dull and
                      // brightens as it is sung, so the highlight always reads
                      // as a sweep instead of a hard jump.
                      const lineStart = line.time;
                      const nextStart = lyricLines[index + 1]?.time;
                      const lineEnd =
                        nextStart && nextStart > lineStart
                          ? nextStart
                          : Math.max(duration, lineStart + 4);
                      const lineProgress = isActive
                        ? Math.min(
                            1,
                            Math.max(
                              0,
                              (currentTime - lineStart) /
                                Math.max(0.4, lineEnd - lineStart),
                            ),
                          )
                        : 0;

                      return (
                        <button
                          key={`${line.time}-${index}`}
                          data-line={index}
                          className={`shubhu-mp-lyricLine ${
                            isActive
                              ? "shubhu-mp-lyricActive"
                              : isPast
                                ? "shubhu-mp-lyricPast"
                                : "shubhu-mp-lyricUpcoming"
                          }`}
                          onClick={() => {
                            if (applePlayer && lyricsExpanded) {
                              setLyricsExpanded(false);
                              setManualScrollUntil(0);
                              return;
                            }
                            setManualScrollUntil(0);
                            seek(line.time);
                          }}
                        >
                          <span
                            className="shubhu-mp-lyricMain"
                            style={{
                              ...(isActive && !applePlayer
                                ? { viewTransitionName: "shubhu-mp-lyric-morph" }
                                : {}),
                              ...(isActive && applePlayer
                                ? { opacity: 0.8 + 0.2 * lineProgress }
                                : {}),
                            }}
                          >
                            {applePlayer
                              ? renderLyricText(romanLine, index, isActive)
                              : renderStandardLyricSweep(
                                  romanLine,
                                  isActive ? lineProgress : -1,
                                )}
                          </span>
                          {regionalLine && (
                            <span className="shubhu-mp-lyricRegional">
                              {applePlayer
                                ? regionalLine
                                : renderStandardLyricSweep(
                                    regionalLine,
                                    isActive ? lineProgress : -1,
                                  )}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {applePlayer ? (
                <div
                  className={`shubhu-mp-applePlaybackFooter ${
                    lyricsExpanded ? "shubhu-mp-applePlaybackFooterHidden" : ""
                  }`}
                >
                  <div className="shubhu-mp-appleLyricsTools">
                    <button
                      className={`shubhu-mp-appleToolButton ${
                        transcriptEnabled ? "shubhu-mp-appleToolButtonActive" : ""
                      }`}
                      onClick={() => setLyricsToolsOpen((open) => !open)}
                      aria-label="Lyrics options"
                      aria-expanded={lyricsToolsOpen}
                    >
                      <MessageSquareMore />
                    </button>
                    <MobilePlayerDownloadButton
                      track={currentTrack}
                      download={download}
                      online={downloadOnline}
                      onNotify={showToast}
                    />
                    {lyricsToolsOpen && (
                      <>
                        <button
                          className="shubhu-mp-appleToolsOverlay"
                          onClick={() => setLyricsToolsOpen(false)}
                          aria-label="Close lyrics options"
                        />
                        <div className="shubhu-mp-appleToolsMenu" role="menu">
                          <button
                            role="menuitemcheckbox"
                            aria-checked={transcriptEnabled}
                            onClick={toggleTranscriptOption}
                          >
                            <Captions />
                            <span>
                              {transcriptEnabled ? "Hide Transcription" : "Show Transcription"}
                            </span>
                          </button>
                          <button
                            role="menuitemcheckbox"
                            aria-checked={translationEnabled}
                            onClick={toggleTranslationOption}
                          >
                            <Languages />
                            <span>
                              {translationEnabled ? "Hide Translation" : "Show Translation"}
                            </span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                  {appleProgressRow}
                  {appleTransport}
                  {appleVolumeRow}
                </div>
              ) : (
                <div className="shubhu-mp-lyricsFooter">
                  <div className="shubhu-mp-lyricsToolsRow">
                    <button
                      type="button"
                      className={`shubhu-mp-transcriptButton ${transcriptEnabled ? "is-active" : ""}`}
                      onClick={toggleTranscript}
                      aria-pressed={transcriptEnabled}
                      aria-label={transcriptEnabled ? "Turn off transcription" : "Turn on transcription"}
                      title={transcriptEnabled ? "Transcription on" : "Transcription off"}
                    >
                      <Globe aria-hidden="true" />
                    </button>
                  </div>
                  {progressRow}
                  {playbackControls}
                </div>
              )}
            </div>
          )}

          {view === "queue" && (
            <div
              className={`shubhu-mp-queueView ${
                applePlayer ? "shubhu-mp-appleQueueView" : ""
              }`}
            >
              <div className={`shubhu-mp-queueScroll shubhu-mp-noScrollbar`}>
                {applePlayer ? (
                  <>
                    <div className="shubhu-mp-appleQueueControls">
                      <button
                        type="button"
                        className={`shubhu-mp-appleQueueControl ${
                          isShuffle ? "shubhu-mp-appleQueueControlActive" : ""
                        }`}
                        onClick={toggleShuffle}
                        aria-pressed={isShuffle}
                        aria-label="Shuffle queue"
                      >
                        <AnimatedShuffle active={isShuffle} className="" />
                      </button>
                      <button
                        type="button"
                        className={`shubhu-mp-appleQueueControl ${
                          isRepeat ? "shubhu-mp-appleQueueControlActive" : ""
                        }`}
                        onClick={toggleRepeat}
                        aria-pressed={isRepeat}
                        aria-label={repeatMode === "one" ? "Repeat one" : repeatMode === "all" ? "Repeat all" : "Repeat off"}
                      >
                        <AnimatedRepeat active={isRepeat} className="" />
                      </button>
                      <button
                        type="button"
                        className="shubhu-mp-appleQueueControl shubhu-mp-appleQueueControlSmart"
                        onClick={() => showToast("Smart Remix is coming soon")}
                        aria-label="Smart Remix"
                      >
                        <InfinityIcon />
                      </button>
                    </div>

                    <div className="shubhu-mp-appleQueueHead">
                      <div className="shubhu-mp-appleQueueHeadText">
                        <h2>Playing Next</h2>
                        <p>From {currentTrack.album || "your queue"}</p>
                      </div>
                      <button
                        type="button"
                        className="shubhu-mp-appleQueueClear"
                        onClick={clearQueue}
                        disabled={upNextTracks.length === 0}
                      >
                        Clear
                      </button>
                    </div>

                    {upNextTracks.length === 0 ? (
                      <div className="shubhu-mp-placeholder shubhu-mp-appleQueueEmpty">
                        <ListMusic className="shubhu-mp-placeholderIcon" />
                        <strong>Queue is empty</strong>
                        <span>Similar songs will still play when this track ends</span>
                      </div>
                    ) : (
                      <div className="shubhu-mp-queueList">
                        {/* The playing song lives in the header above, exactly
                            like the reference: the list is only what's next. */}
                        {upNextTracks.length > 0 && (
                          <ReorderableList
                            items={upNextTracks}
                            itemKey={(track) => track.id}
                            onReorder={handleQueueReorder}
                            onRowClick={(track) => playTrack(track, queue)}
                            rowClassName={() => "shubhu-mp-queueItem"}
                          >
                            {(track) => queueItemContent(track, false)}
                          </ReorderableList>
                        )}
                      </div>
                    )}
                  </>
                ) : queue.length === 0 ? (
                  <div className="shubhu-mp-placeholder">
                    <ListMusic className="shubhu-mp-placeholderIcon" />
                    <strong>Queue is empty</strong>
                  </div>
                ) : (
                  <>
                    <p className="shubhu-mp-queueHeading">Now Playing</p>
                    <div className="shubhu-mp-queueNowPlaying">
                      {queue[queueCurrentIndex] || currentTrack ? (
                        <button
                          type="button"
                          className="shubhu-mp-queueItem shubhu-mp-queueItemActive"
                          onClick={togglePlay}
                        >
                          {queueItemContent(
                            (queue[queueCurrentIndex] || currentTrack) as Track,
                            true,
                          )}
                        </button>
                      ) : null}
                    </div>

                    <p className="shubhu-mp-queueHeading shubhu-mp-queueHeadingNext">
                      Up Next
                    </p>
                    <div className="shubhu-mp-queueList">
                      <ReorderableList
                        items={upNextTracks}
                        itemKey={(track) => track.id}
                        onReorder={handleQueueReorder}
                        onRowClick={(track) => playTrack(track, queue)}
                        rowClassName={() => "shubhu-mp-queueItem"}
                      >
                        {(track) => queueItemContent(track, false)}
                      </ReorderableList>
                    </div>
                  </>
                )}
              </div>

              {applePlayer && (
                <div className="shubhu-mp-applePlaybackFooter shubhu-mp-appleQueueFooter">
                  {appleProgressRow}
                  {appleTransport}
                  {appleVolumeRow}
                </div>
              )}
            </div>
          )}
        </main>

        {/* ── The same three buttons stay pinned in every view ── */}
        <nav
          className={`shubhu-mp-bottomBar ${applePlayer ? "shubhu-mp-appleBottomBar" : ""} ${view === "lyrics" && lyricsExpanded ? "shubhu-mp-bottomBarHidden" : ""}`}
          aria-label="Player views"
          aria-hidden={view === "lyrics" && lyricsExpanded}
          onPointerDown={startPlayerDrag}
          onPointerMove={movePlayerDrag}
          onPointerUp={finishPlayerDrag}
          onPointerCancel={cancelPlayerDrag}
          onClickCapture={handleHeaderClickCapture}
        >
          {applePlayer ? (
            <>
              <button
                type="button"
                className={`shubhu-mp-appleDockButton ${
                  view === "lyrics" ? "shubhu-mp-appleDockButtonActive" : ""
                }`}
                onClick={() => {
                  setShowMenu(false);
                  setLyricsToolsOpen(false);
                  if (view === "lyrics") closeLyricsToPlayer();
                  else openLyricsFromPlayer();
                }}
                aria-label="Lyrics"
                aria-pressed={view === "lyrics"}
              >
                <MessageSquareMore />
              </button>
              <button
                type="button"
                className="shubhu-mp-appleDockSource"
                onClick={() => {
                  setShowMenu(false);
                  setLyricsToolsOpen(false);
                  openSourceSheet();
                }}
                aria-label={`Audio output: ${sourceDisplay}`}
              >
                <Headphones />
                <span>{sourceDisplay}</span>
              </button>
              <button
                type="button"
                className={`shubhu-mp-appleDockButton ${
                  view === "queue" ? "shubhu-mp-appleDockButtonActive" : ""
                }`}
                onClick={() => {
                  setShowMenu(false);
                  setLyricsToolsOpen(false);
                  setLyricsExpanded(false);
                  setView((current) => (current === "queue" ? "player" : "queue"));
                }}
                aria-label="Queue"
                aria-pressed={view === "queue"}
              >
                <ListMusic />
              </button>
            </>
          ) : (
            <>
              <button
                className={`shubhu-mp-bottomButton ${view === "lyrics" ? "shubhu-mp-bottomButtonActive" : ""}`}
                onClick={() => {
                  setShowMenu(false);
                  if (view === "lyrics") closeLyricsToPlayer();
                  else openLyricsFromPlayer();
                }}
                aria-pressed={view === "lyrics"}
              >
                <Quote className="shubhu-mp-bottomIcon" />
                <span>Lyrics</span>
              </button>
              <button
                className={`shubhu-mp-bottomButton ${isShuffle ? "shubhu-mp-bottomButtonActive" : ""}`}
                onClick={toggleShuffle}
                aria-pressed={isShuffle}
              >
                <AnimatedShuffle active={isShuffle} className="shubhu-mp-bottomIcon" />
                <span>Shuffle</span>
              </button>
              <button
                className={`shubhu-mp-bottomButton ${view === "queue" ? "shubhu-mp-bottomButtonActive" : ""}`}
                onClick={() => {
                  setShowMenu(false);
                  setLyricsExpanded(false);
                  setView((current) => (current === "queue" ? "player" : "queue"));
                }}
                aria-pressed={view === "queue"}
              >
                <ListMusic className="shubhu-mp-bottomIcon" />
                <span>Queue</span>
              </button>
            </>
          )}
        </nav>
      </div>

      {/* ── Three-dot menu ── */}
      {showMenu && (
        <>
          <button className="shubhu-mp-overlay" onClick={closeOverlays} aria-label="Close menu" />
          <div
            className={`shubhu-mp-menu shubhu-mp-menuIn ${view === "lyrics" ? "shubhu-mp-menuLyrics" : ""} ${
              applePlayer ? "shubhu-mp-menuApple" : ""
            }`}
            role="menu"
          >
            <button
              className="shubhu-mp-menuItem shubhu-like-btn"
              onClick={() => {
                toggleLike(currentTrack);
                setShowMenu(false);
              }}
              role="menuitem"
            >
              <AnimatedHeart
                filled={isLiked}
                className={`shubhu-mp-menuIcon ${isLiked ? "shubhu-mp-menuIconActive" : ""}`}
                burstColor="rgb(var(--mp-like-rgb))"
              />
              <span>Like</span>
            </button>
            <button className="shubhu-mp-menuItem" onClick={openPlaylistSheet} role="menuitem">
              <ListMusic className="shubhu-mp-menuIcon" />
              <span>{applePlayer ? "Add to a Playlist..." : "Add to Playlist"}</span>
            </button>
            <button
              className="shubhu-mp-menuItem"
              onClick={() => {
                setShowMenu(false);
                setLyricsToolsOpen(false);
                openSourceSheet();
              }}
              role="menuitem"
            >
              <Headphones className="shubhu-mp-menuIcon" />
              <span>Connect to a device</span>
              <span className="shubhu-mp-menuToggleState">{connect.activeDeviceName}</span>
            </button>
            <button
              className="shubhu-mp-menuItem"
              onClick={() => {
                if (!currentTrack) return;
                void download.toggle().then((message) => message && showToast(message));
              }}
              role="menuitem"
            >
              <DownloadControlIcon status={download.status} progress={download.progress} complete={download.offline} failed={download.publicIncomplete || download.status === "failed"} />
              <span>
                {download.label}
              </span>
            </button>
            {download.error && (
              <div className="shubhu-mp-downloadError">
                <span>{download.error}</span>
                <button onClick={download.clearError} aria-label="Dismiss error">×</button>
              </div>
            )}
            {!applePlayer && (
              <button
                className="shubhu-mp-menuItem"
                onClick={toggleTranscript}
                role="menuitemcheckbox"
                aria-checked={transcriptEnabled}
              >
                <Globe className="shubhu-mp-menuIcon" />
                <span>Transcript</span>
                <span className="shubhu-mp-menuToggleState">
                  {transcriptEnabled ? "On" : "Off"}
                </span>
                <span
                  className={`shubhu-mp-switch ${transcriptEnabled ? "shubhu-mp-switchOn" : ""}`}
                  aria-hidden="true"
                >
                  <i />
                </span>
              </button>
            )}
            <button
              className="shubhu-mp-menuItem"
              onClick={() => {
                setShowMenu(false);
                setShowSleepSheet(true);
              }}
              role="menuitem"
            >
              <Moon className="shubhu-mp-menuIcon" />
              <span>
                Sleep Timer
                {sleepActive && (
                  <span className="shubhu-mp-menuTimerState"> — {sleepCountdown}</span>
                )}
              </span>
            </button>
            {!applePlayer && (
              <button className="shubhu-mp-menuItem" onClick={goToArtist} role="menuitem">
                <UserRound className="shubhu-mp-menuIcon" />
                <span>Go to Artist</span>
              </button>
            )}
            <button className="shubhu-mp-menuItem" onClick={openLyricCardShare} role="menuitem">
              <Share2 className="shubhu-mp-menuIcon" />
              <span>Share</span>
            </button>
            {applePlayer && (
              <button
                className="shubhu-mp-menuItem"
                onClick={() => {
                  setShowMenu(false);
                  showToast("You'll see fewer suggestions like this");
                }}
                role="menuitem"
              >
                <ThumbsDown className="shubhu-mp-menuIcon" />
                <span>Suggest Less</span>
              </button>
            )}
          </div>
        </>
      )}

      {/* ── Add to Playlist bottom sheet ── */}
      {showPlaylistSheet && currentTrack && (
        <>
          <button className="shubhu-mp-overlay" onClick={closeOverlays} aria-label="Close sheet" />
          <div
            className={`shubhu-mp-sheet shubhu-mp-sheetIn ${sheetDragClass}`}
            style={sheetDragStyle}
            role="dialog"
            aria-label="Add to playlist"
            onPointerDown={startSheetDrag}
            onPointerMove={moveSheetDrag}
            onPointerUp={finishSheetDrag}
            onPointerCancel={cancelSheetDrag}
          >
            <div className="shubhu-mp-sheetHandle" />
            <div className="shubhu-mp-sheetHeader">
              <h2>Add to Playlist</h2>
              <button className="shubhu-mp-sheetClose" onClick={closeOverlays} aria-label="Close">
                <X />
              </button>
            </div>

            <div className="shubhu-mp-sheetSong">
              <img
                src={cover}
                alt=""
                crossOrigin={artworkCrossOrigin(cover)}
                referrerPolicy="no-referrer"
                onError={(event) => {
                  applyStableArtworkFallback(event.currentTarget);
                }}
              />
              <span>
                <strong>{currentTrack.title}</strong>
                <small>{currentTrack.artist}</small>
              </span>
            </div>

            <div className={`shubhu-mp-sheetList shubhu-mp-noScrollbar`}>
              <div className="shubhu-mp-createRow">
                <button className="shubhu-mp-createIcon" onClick={createAndSelectPlaylist} aria-label="Create new playlist">
                  <Plus />
                </button>
                <input
                  value={newPlaylistName}
                  onChange={(event) => setNewPlaylistName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") createAndSelectPlaylist();
                  }}
                  placeholder="Create New Playlist"
                  aria-label="New playlist name"
                />
              </div>

              {playlists.length === 0 ? (
                <p className="shubhu-mp-emptyList">No playlists yet — create one above.</p>
              ) : (
                playlists.map((playlist) => {
                  const selected = selectedPlaylists.includes(playlist.id);
                  const alreadyHasTrack = playlist.tracks?.some((track) => track.id === currentTrack.id);
                  return (
                    <button
                      key={playlist.id}
                      className={`shubhu-mp-playlistRow ${selected ? "shubhu-mp-playlistRowSelected" : ""}`}
                      onClick={() => togglePlaylistSelection(playlist.id)}
                    >
                      <span className="shubhu-mp-playlistThumb">
                        {playlist.coverUrl ? (
                          <img src={playlist.coverUrl} alt="" />
                        ) : (
                          <ListMusic />
                        )}
                      </span>
                      <span className="shubhu-mp-playlistInfo">
                        <strong>{playlist.name}</strong>
                        <small>
                          {playlist.tracks?.length ?? playlist.trackCount ?? 0} songs
                          {alreadyHasTrack ? " · already added" : ""}
                        </small>
                      </span>
                      <span className={`shubhu-mp-checkbox ${selected ? "shubhu-mp-checkboxOn" : ""}`}>
                        {selected && <Check />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="shubhu-mp-sheetFooter">
              <button
                className="shubhu-mp-clearButton"
                onClick={closeOverlays}
              >
                Cancel
              </button>
              <button
                className="shubhu-mp-primaryButton"
                onClick={confirmAddToPlaylists}
                disabled={selectedPlaylists.length === 0}
              >
                Add ({selectedPlaylists.length})
              </button>
            </div>
          </div>
        </>
      )}

      {/* ── Sleep Timer bottom sheet ── */}
      {showSleepSheet && (
        <>
          <button className="shubhu-mp-overlay" onClick={closeOverlays} aria-label="Close sheet" />
          <div
            className={`shubhu-mp-sheet shubhu-mp-sheetIn ${sheetDragClass}`}
            style={sheetDragStyle}
            role="dialog"
            aria-label="Sleep timer"
            onPointerDown={startSheetDrag}
            onPointerMove={moveSheetDrag}
            onPointerUp={finishSheetDrag}
            onPointerCancel={cancelSheetDrag}
          >
            <div className="shubhu-mp-sheetHandle" />
            <div className="shubhu-mp-sheetHeader">
              <h2>Sleep Timer</h2>
              <button className="shubhu-mp-sheetClose" onClick={closeOverlays} aria-label="Close">
                <X />
              </button>
            </div>

            {sleepActive && (
              <div className="shubhu-mp-sleepStatus">
                <Moon className="shubhu-mp-sleepStatusIcon" />
                <span>
                  <strong>{sleepAtEndOfSong ? "Stops after current track" : "Playback stops in"}</strong>
                  <small>{sleepCountdown}</small>
                </span>
              </div>
            )}

            <div className="shubhu-mp-sleepGrid">
              {sleepOptions.map((option) => (
                <button
                  key={option.label}
                  className={`shubhu-mp-sleepOption ${selectedSleepOption?.label === option.label ? "shubhu-mp-sleepOptionActive" : ""}`}
                  onClick={() => setSelectedSleepOption(option)}
                >
                  <Timer className="shubhu-mp-sleepOptionIcon" />
                  {option.label}
                </button>
              ))}
              <button
                className={`shubhu-mp-sleepOption shubhu-mp-sleepOptionWide ${selectedSleepOption?.label === "Custom Timer" ? "shubhu-mp-sleepOptionActive" : ""}`}
                onClick={() => setSelectedSleepOption(customSleepOption)}
              >
                <Timer className="shubhu-mp-sleepOptionIcon" />
                Custom Timer
              </button>
              <button
                className={`shubhu-mp-sleepOption shubhu-mp-sleepOptionWide ${selectedSleepOption?.label === "End of Current Track" ? "shubhu-mp-sleepOptionActive" : ""}`}
                onClick={() => setSelectedSleepOption(endOfTrackOption)}
              >
                <Music2 className="shubhu-mp-sleepOptionIcon" />
                End of Current Track
              </button>
            </div>

            {selectedSleepOption?.label === "Custom Timer" && (
              <div className="shubhu-mp-customTimerRow">
                <input
                  type="number"
                  min={1}
                  value={customMinutes}
                  onChange={(event) => setCustomMinutes(event.target.value)}
                  placeholder="Minutes"
                  aria-label="Custom minutes"
                />
                <span>minutes</span>
              </div>
            )}

            <div className="shubhu-mp-sheetFooter">
              <button className="shubhu-mp-clearButton" onClick={cancelTimer} disabled={!sleepActive}>
                Cancel Timer
              </button>
              <button className="shubhu-mp-primaryButton" onClick={startSleepTimer}>
                Start Timer
              </button>
            </div>
          </div>
        </>
      )}

      {/* ── Apple-only audio output picker ── */}
      {showSourceSheet && (
        <>
          <button
            className="shubhu-mp-overlay"
            onClick={() => {
              setShowSourceSheet(false);
              outputVolumeRef.current = null;
            }}
            aria-label="Close audio output"
          />
          <div
            className={`shubhu-mp-appleSourceSheet shubhu-mp-sheetIn ${sheetDragClass}`}
            style={sheetDragStyle}
            role="dialog"
            aria-label="Audio output"
            onPointerDown={startSheetDrag}
            onPointerMove={moveSheetDrag}
            onPointerUp={finishSheetDrag}
            onPointerCancel={cancelSheetDrag}
          >
            <div className="shubhu-mp-sheetHandle" />
            <div className="shubhu-mp-appleSourceTrack">
              <img
                src={cover}
                alt=""
                crossOrigin={artworkCrossOrigin(cover)}
                referrerPolicy="no-referrer"
                onError={(event) => {
                  applyStableArtworkFallback(event.currentTarget);
                }}
              />
              <span>
                <strong>{currentTrack.title}</strong>
                <small>{currentTrack.artist}</small>
              </span>
              <AudioLines className="shubhu-mp-appleSourcePulse" aria-hidden="true" />
            </div>

            <div className="shubhu-mp-appleSourceScroll">
              <div className="shubhu-mp-appleSourceSection">This device</div>
              <div className="shubhu-mp-appleSourceList">
                {connect.outputs.map((output) => {
                  const selected = connect.activeIsSelf && output.id === connect.outputId;
                  return (
                    <button
                      key={output.id}
                      type="button"
                      className={`shubhu-mp-appleSourceItem ${
                        selected ? "shubhu-mp-appleSourceItemActive" : ""
                      }`}
                      style={
                        selected
                          ? ({
                              "--source-volume": `${Math.round((isMuted ? 0 : volume) * 100)}%`,
                            } as React.CSSProperties)
                          : undefined
                      }
                      onPointerDown={selected ? beginOutputVolume : undefined}
                      onPointerMove={selected ? moveOutputVolume : undefined}
                      onPointerUp={selected ? endOutputVolume : undefined}
                      onPointerCancel={selected ? cancelOutputVolume : undefined}
                      onContextMenu={(event) => event.preventDefault()}
                      onClick={() => handleOutputClick(output.id)}
                      aria-pressed={selected}
                      aria-label={
                        selected ? `${output.label} — drag to change volume` : output.label
                      }
                    >
                      <span className="shubhu-mp-appleSourceIcon">{deviceIcon(output.kind)}</span>
                      <span className="shubhu-mp-appleSourceLabel">
                        {output.label}
                        {output.id !== "this-device" && <small>Connected</small>}
                      </span>
                      {selected && <Check className="shubhu-mp-appleSourceCheck" />}
                    </button>
                  );
                })}
              </div>

              {!connect.labelsExposed && (
                <button
                  type="button"
                  className="shubhu-mp-appleSourceHint"
                  onClick={async () => {
                    const ok = await connect.enableDeviceLabels();
                    showToast(
                      ok
                        ? "Earphone and speaker names are now visible"
                        : "Your browser did not share any output names",
                    );
                  }}
                >
                  <Headphones />
                  <span>Show earphone &amp; speaker names</span>
                </button>
              )}

              <div className="shubhu-mp-appleSourceSection">
                Your devices
                {connect.live && <span className="shubhu-mp-appleSourceLive">Live</span>}
              </div>

              {connect.devices.length > 0 ? (
                <div className="shubhu-mp-appleSourceList">
                  {connect.devices.map((device) => {
                    const selected = connect.activeDeviceId === device.deviceId;
                    return (
                      <button
                        key={device.deviceId}
                        type="button"
                        className={`shubhu-mp-appleSourceItem shubhu-mp-appleSourceDevice ${
                          selected ? "shubhu-mp-appleSourceItemActive" : ""
                        }`}
                        style={
                          selected
                            ? ({
                                "--source-volume": "100%",
                              } as React.CSSProperties)
                            : undefined
                        }
                        onClick={() => void transferPlayback(device.deviceId, device.name)}
                        aria-pressed={selected}
                        aria-label={`Play on ${device.name}`}
                      >
                        <span className="shubhu-mp-appleSourceIcon">
                          {deviceIcon(iconKindForDevice(device.name, device.platform))}
                        </span>
                        <span className="shubhu-mp-appleSourceLabel">
                          {device.name}
                          <small>
                            {device.isOnline
                              ? device.isPlaying
                                ? `Playing${device.track ? ` • ${device.track.title}` : ""}`
                                : device.platform || "Online"
                              : "Offline"}
                          </small>
                        </span>
                        {selected && <Check className="shubhu-mp-appleSourceCheck" />}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="shubhu-mp-appleSourceEmpty">
                  {connect.signedIn
                    ? "Open Shubhu on another device with this account. It will show up here automatically."
                    : "Sign in on both devices with the same account to see them here and move playback between them."}
                </p>
              )}

              <div className="shubhu-mp-appleSourceRenameRow">
                {renaming ? (
                  <form
                    className="shubhu-mp-appleSourceRenameForm"
                    onSubmit={(event) => {
                      event.preventDefault();
                      submitRename();
                    }}
                  >
                    <input
                      value={renameValue}
                      onChange={(event) => setRenameValue(event.target.value)}
                      maxLength={40}
                      autoFocus
                      aria-label="Device name"
                    />
                    <button type="submit">Save</button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="shubhu-mp-appleSourceRename"
                    onClick={() => {
                      setRenameValue(connect.deviceName);
                      setRenaming(true);
                    }}
                  >
                    <Pencil />
                    <span>Rename this device</span>
                    <small>{connect.deviceName}</small>
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {shareCard && <LyricCardShare data={shareCard} onClose={() => setShareCard(null)} />}

      {toast && <div className="shubhu-mp-toast">{toast}</div>}
    </div>
  );
}
