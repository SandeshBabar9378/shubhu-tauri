"use client";

import React, { createContext, useContext, useEffect, useState, useRef, useCallback, useSyncExternalStore } from "react";
import { Track, Playlist, UserProfile, UserAvatar, SavedPlaylist, SavedAlbum, SavedPodcast, FollowedArtist, SharedWithMePlaylist } from "@/lib/types";
import { CURATED_TRACKS } from "@/lib/musicProvider";
import { getSimilarSongs } from "@/lib/similarity";
import { isJunkItem } from "@/lib/recommender/junkFilter";
import { getDefaultArtworkFallbackUrl, getYouTubeArtworkUrl } from "@/lib/artwork";
import { MOBILE_DOWNLOADS_ENABLED } from "@/lib/features";
import { isJamControlled, shouldForwardToJam, jamBridge } from "@/lib/jamBridge";
import { setPlaybackClock } from "@/context/playbackClock";
import { createRadioEngine, type RadioEngine } from "@/lib/radio/engine";
import { radioClockPause, radioClockReset, radioClockResume } from "@/lib/radio/clock";
import { recordRadioPlayed, setRadioStoreViewer } from "@/lib/radio/clientStore";
import type { RadioEngineStatus, RadioStation } from "@/lib/radio/types";
import { removeArtistPageItem } from "@/lib/artistPageClient";
import { isDesktopViewport, resolveStoredTheme, resolveThemeForViewport } from "@/lib/theme";
import { getActiveDataMode } from "@/lib/dataMode";
import {
  getActiveAudioQuality,
  markAudioQualityHydrated,
  resolveYouTubeQuality,
  subscribeAudioQuality,
} from "@/lib/audioQuality";
import {
  getActiveVideoQuality,
  markVideoQualityHydrated,
  resolveYouTubeVideoQuality,
  subscribeVideoQuality,
} from "@/lib/videoQuality";
import {
  DEFAULT_CROSSFADE_SETTINGS,
  crossfadeFadeInGain,
  crossfadeFadeOutGain,
  djFadeInGain,
  djFadeOutGain,
  getActiveCrossfade,
  getActiveTransition,
  getDjSegmentEnd,
  getDjSegmentStart,
  markCrossfadeHydrated,
  normaliseCrossfadeSeconds,
  normaliseDjSeconds,
  normaliseDjStyle,
  setActiveCrossfade,
  setActiveDjMix,
  setTransitionMode,
  subscribeCrossfade,
  type DjStyle,
  type TransitionMode,
} from "@/lib/crossfade";
import { isValidVideoId } from "@/lib/videoId";
import { getTrackContentUri, isLocalTrack, isLocalTrackId } from "@/lib/localMusic";
import { miniSwipeTargets } from "@/lib/miniSwipe";
import { ensureDownloadPermission } from "@/lib/downloadPermission";
import { resolveAssetUrl } from "@/lib/offlineRuntime";
import {
  createNativeAudioEngine,
  isTauriAndroid,
  type NativeAudioEngine,
} from "@/lib/nativeAudioEngine";
import { dedupeTracks, sanitizePlaylists, trackKey } from "@/lib/playlistIdentity";
import {
  PODCAST_HISTORY_LIMIT,
  mergePodcastState,
  readLocalPodcastHistory,
  readLocalPodcastLast,
  writeLocalPodcastHistory,
  writeLocalPodcastLast,
  type PodcastProgressEntry,
} from "@/lib/podcastState";
import {
  loadQueueState,
  saveQueueState,
  saveQueueStateThrottled,
} from "@/lib/queuePersistence";
import {
  getOfflineAudio,
  clearOfflineAudio,
  listOfflineAudio,
} from "@/lib/offlineAudio";
import { audioStorage } from "@/lib/audioStorage";
import { isConnectivityOffline } from "@/lib/connectivity";
import { offlineQueueCandidates, type OfflineRepeatMode } from "@/lib/offlineQueue";
import {
  downloadManager,
  resolveTrackDownloadSource,
  type DownloadBatch,
  type DownloadCompletedRecord,
  type DownloadGroupInfo,
  type DownloadJob,
  type DownloadRecordMeta,
  type EnqueueResult,
} from "@/lib/downloadManager";
import {
  downloadCollections,
  type DownloadCollectionRecord,
} from "@/lib/downloadCollections";
import {
  DOWNLOAD_TEST_PLAYLIST_HIDE_KEY,
  getDownloadTestPlaylist,
  isDownloadTestTrack,
  isDownloadTestTrackId,
  resolveDownloadSource,
} from "@/lib/testDownloadProvider";

interface YTPlayerInstance {
  loadVideoById: (params: { videoId: string; startSeconds?: number } | string) => void;
  /** Loads a video paused, so a restored queue sits ready without playing. */
  cueVideoById?: (params: { videoId: string; startSeconds?: number } | string) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  /** YouTube iframe only: autoplay guards may start the player muted. */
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
  /** YouTube iframe only: requests a playback level for the audio preference. */
  setPlaybackQuality?: (quality: string) => void;
  getAvailableQualityLevels?: () => string[];
}

export interface SleepTimerOption {
  label: string;
  /** Duration in seconds, or null for "End of song". */
  seconds: number | null;
}

// Temporary test options — switch back to 15/30/45/60 by editing this array.
export const SLEEP_TIMER_OPTIONS: SleepTimerOption[] = [
  { label: "10 sec", seconds: 10 },
  { label: "1 min", seconds: 60 },
  { label: "5 min", seconds: 300 },
  { label: "60 min", seconds: 3600 },
  { label: "End of song", seconds: null },
];

export type ThemeId = "aurora" | "ocean" | "graphite" | "og";

export interface AuthResult {
  ok: boolean;
  error?: string;
  /** The signed-in profile, when the request succeeded. */
  user?: UserProfile;
}

export type AddToPlaylistResult = "added" | "duplicate" | "not-found";

/** Result of a saved-avatar write. `code` explains a rejected save. */
export interface AvatarActionResult {
  ok: boolean;
  error?: string;
  code?: "collection_full" | "duplicate_avatar" | "not_found";
}

/** Ordered, device-local collection reference (audio bytes stay in `audio`). */
export type { DownloadCollectionRecord } from "@/lib/downloadCollections";

export interface DownloadBatchResult {
  total: number;
  queued: number;
  alreadyDownloaded: number;
  unavailable: number;
  errors: { trackId: string; error: string }[];
}

export interface OfflineFileInfo {
  size: number;
  savedAt: number;
}

/** One open play, so end/skip/manual-next can be told apart. Never rendered. */
interface PlayContext {
  songId: string;
  instanceId: string;
  startedAt: number;
  lastPosition: number;
  /** Time actually heard (seeks do not count), used to classify a skip. */
  listenedSeconds: number;
  /** Position at the previous tick, so a seek jump is not mistaken for play time. */
  lastTickPosition: number;
  duration: number;
  seeked: boolean;
  track: Track;
}

/** A listening signal on its way to /api/activity. */
interface ActivityEvent {
  kind: "play" | "complete" | "skip" | "like" | "unlike" | "playlist_add";
  songId: string;
  instanceId?: string;
  positionSeconds?: number;
  durationSeconds?: number;
  replay?: boolean;
  negative?: boolean;
  track?: Track;
}

/** Options for the single existing playback entry point. */
interface PlayTrackOptions {
  localBlob?: Blob;
  originalOrder?: Track[];
  /** Let Smart Queue append recommendations after playback starts. */
  appendSimilar?: boolean;
  /** The supplied queue is already in the active shuffle order. */
  shuffleOrder?: boolean;
  /** Start playback this many seconds in (DJ intro-skip on auto-advance). */
  startSeconds?: number;
  /**
   * "new" (default): the listener chose a different song or list, so the
   * upcoming *automatic* tail is rebuilt seed-first. "continue": auto-advance
   * inside the same context, so the tail is left as-is (only junk is pruned).
   */
  context?: "new" | "continue";
  /** Applied from a listening-party state, so it must not be shared back. */
  remote?: boolean;
}

/** Queue provenance the client may set on items it fetches itself. */
const FALLBACK_TAG = "fallback" as const;
const SEED_TAG = "seed" as const;

/** Only these sources are Smart Queue's own; manual/legacy are never rebuilt. */
function isAutoQueueItem(track: Track): boolean {
  const source = track.queueSource;
  return source === "seed" || source === "bridge" || source === "profile" || source === "fallback";
}

/** Fisher–Yates: a genuinely randomized queue, not a comparison sort. */
function randomizedQueue(tracks: Track[]): Track[] {
  const result = [...tracks];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Wraps an <audio> element in the same interface as the YouTube player, so
 *  downloaded songs play through the exact same transport code. */
function createAudioPlayer(audio: HTMLAudioElement): YTPlayerInstance {
  return {
    loadVideoById: () => {},
    playVideo: () => {
      audio.play().catch(() => {});
    },
    pauseVideo: () => audio.pause(),
    unMute: () => { audio.muted = false; },
    mute: () => { audio.muted = true; },
    seekTo: (seconds) => {
      audio.currentTime = seconds;
    },
    setVolume: (v) => {
      audio.volume = Math.min(1, Math.max(0, v / 100));
    },
    getVolume: () => audio.volume * 100,
    setPlaybackRate: (r) => {
      audio.playbackRate = r;
    },
    getPlaybackRate: () => audio.playbackRate,
    getAvailablePlaybackRates: () => [0.5, 0.75, 1, 1.25, 1.5, 2],
    getCurrentTime: () => audio.currentTime,
    getDuration: () => (Number.isFinite(audio.duration) ? audio.duration : 0),
  };
}

/** Absolute artwork URL for the Android media notification / lock screen. */
function resolveNativeArtworkUrl(track: Track, videoId?: string): string | undefined {
  const candidate =
    track.coverUrl ||
    (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : "");
  if (!candidate) return undefined;
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "https://s-rust-rho.vercel.app";
    return new URL(resolveAssetUrl(candidate), base).href;
  } catch {
    return undefined;
  }
}

interface PlayerContextType {
  currentTrack: Track | null;
  isPlaying: boolean;
  queue: Track[];
  currentIndex: number;
  currentTime: number;
  duration: number;
  volume: number;
  isMuted: boolean;
  isShuffle: boolean;
  isRepeat: boolean;
  repeatMode: OfflineRepeatMode;
  isResolving: boolean;
  user: UserProfile | null;
  likedSongIds: Set<string>;
  playlists: Playlist[];
  /** Library → Shared with me: live two-way references and saved copies. */
  sharedWithMe: SharedWithMePlaylist[];
  savedPlaylists: SavedPlaylist[];
  savedAlbums: SavedAlbum[];
  savedPodcasts: SavedPodcast[];
  /** Last podcast episode only; never changed by normal song playback. */
  lastPlayedPodcast: PodcastProgressEntry | null;
  /** Podcast-only listening history, newest first, without duplicates. */
  podcastHistory: PodcastProgressEntry[];
  followedArtists: FollowedArtist[];
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
  mobileExpanded: boolean;
  /** Phone-only fullscreen video mode; false until the listener taps the video toggle. */
  videoMode: boolean;
  setVideoMode: (enabled: boolean) => void;
  /** Moves the single YouTube host into the phone video surface, or back offscreen. */
  attachVideoHost: (target: HTMLElement | null) => void;
  playbackRate: number;
  availableRates: number[];
  sleepEndsAt: number | null;
  sleepRemainingSeconds: number;
  sleepAtEndOfSong: boolean;
  sleepTimerNotice: string | null;
  crossfade: number | null; // in seconds, null means off
  setCrossfade: (duration: number | null) => void;
  /** Active song-transition mode: only one of off / crossfade / dj at a time. */
  transitionMode: TransitionMode;
  setTransitionMode: (mode: TransitionMode) => void;
  djMixEnabled: boolean;
  setDjMixEnabled: (enabled: boolean) => void;
  djStyle: DjStyle;
  setDjStyle: (style: DjStyle) => void;
  djSeconds: number;
  setDjSeconds: (seconds: number) => void;
  setPlaybackRate: (rate: number) => void;
  setMobileExpanded: (v: boolean) => void;
  setAppQueue: (newQueue: Track[]) => void;
  /** Moves one queue slot to another, keeping the playing song current. */
  moveQueueItem: (from: number, to: number) => void;
  playNext: (track: Track) => void;
  playTrack: (track: Track, newQueue?: Track[], options?: PlayTrackOptions) => Promise<void>;
  /** Starts a playlist from a random track with its queue shuffled in place. */
  playShuffledQueue: (tracks: Track[]) => Promise<void>;
  togglePlay: () => void;
  nextTrack: () => void;
  getMiniSwipeTargets: () => { prev: Track | null; next: Track | null; native?: boolean };
  commitMiniSwipe: (track: Track, fromId: string, direction: "previous" | "next", native?: boolean) => void;
  prevTrack: () => void;
  seek: (seconds: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  toggleRepeat: () => void;
  selectSleepTimer: (option: SleepTimerOption) => void;
  cancelSleepTimer: () => void;
  toggleLike: (track: Track) => Promise<void>;
  updateUser: (username: string, avatar: string) => Promise<void>;
  /** Save one generated avatar to the collection (max six, one per seed). */
  addAvatarToCollection: (avatar: UserAvatar) => Promise<AvatarActionResult>;
  /** Remove one saved avatar; the active one falls back safely. */
  removeAvatarFromCollection: (avatarId: string) => Promise<AvatarActionResult>;
  /** Make a saved avatar the active profile avatar. */
  selectAvatar: (avatarId: string) => Promise<AvatarActionResult>;
  /** Mark the first-time avatar setup as finished. */
  completeAvatarSetup: () => Promise<AvatarActionResult>;
  refreshLibrary: () => Promise<void>;
  createPlaylist: (name: string, description?: string) => Promise<string | null>;
  addToPlaylist: (playlistId: string, track: Track) => Promise<AddToPlaylistResult>;
  updatePlaylist: (playlistId: string, name: string, description?: string) => Promise<void>;
  deletePlaylist: (playlistId: string) => Promise<void>;
  removeFromPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  toggleSavedPlaylist: (playlist: SavedPlaylist) => void;
  /** Save / unsave an album in the Library (local-only). */
  toggleSavedAlbum: (album: SavedAlbum) => void;
  /** Save / unsave a podcast show in the Library (local + synced). */
  toggleSavedPodcast: (podcast: SavedPodcast) => void;
  toggleFollowArtist: (artist: FollowedArtist) => void;
  /** Songs in the account's synced Downloads list (on any device). */
  downloads: Track[];
  /** Track ids whose audio is stored on THIS device and plays offline. */
  offlineIds: Set<string>;
  /** 0..1 while a download is in progress, keyed by track id. */
  downloadProgress: Record<string, number>;
  /** Live central-manager jobs (queued/downloading/failed/…). */
  downloadJobs: DownloadJob[];
  /** Metadata for audio actually stored on this device. */
  downloadRecords: DownloadRecordMeta[];
  /** One card per downloaded playlist/album plus Downloaded Songs. */
  downloadCollections: DownloadCollectionRecord[];
  /** Outcomes of individual download requests (including partial batches). */
  downloadBatches: DownloadBatch[];
  downloadOnline: boolean;
  /** User-visible playback failure (e.g. a missing/corrupt local file). */
  playbackError: string | null;
  clearPlaybackError: () => void;
  /** Dedicated temporary test playlist (never part of the synced library). */
  downloadTestPlaylist: Playlist;
  downloadTestPlaylistVisible: boolean;
  hideDownloadTestPlaylist: () => void;
  downloadTrack: (track: Track, group?: DownloadGroupInfo, manifest?: Track[]) => Promise<AuthResult>;
  downloadTracks: (tracks: Track[], group?: DownloadGroupInfo) => Promise<EnqueueResult>;
  retryDownload: (id: string) => boolean;
  /** Retries a set of eligible ids after one permission check (Retry All / notification). */
  retryDownloads: (ids: string[]) => number;
  cancelDownload: (id: string) => boolean;
  deleteCollectionDownloads: (groupId: string) => Promise<void>;
  clearFinishedDownloads: () => void;
  /** Removes the song from one collection only; stored audio is kept. */
  removeTrackFromDownloadCollection: (collectionId: string, trackId: string) => Promise<void>;
  /** Explicit permanent-delete action (removes the stored audio Blob). */
  deleteDownloadedAudio: (track: Track) => Promise<void>;
  removeDownload: (track: Track) => Promise<void>;
  // ── Live radio (separate engine; songs and radio pause each other) ────────
  radioStation: RadioStation | null;
  radioStatus: RadioEngineStatus;
  radioError: string | null;
  /** Starts a live station (pauses any song first). */
  playRadioStation: (station: RadioStation) => void;
  /** Pauses / resumes the current live station. */
  toggleRadioPlay: () => void;
  /** Retries after an error / reconnect gave up. */
  retryRadio: () => void;
  /** Plays the next nearby live radio station (never a song). */
  playNextRadio: () => void;
  /** Closes radio and returns the transport to idle. */
  stopRadio: () => void;
  signIn: (email: string, pin: string) => Promise<AuthResult>;
  signUp: (email: string, pin: string) => Promise<AuthResult>;
  signOut: () => Promise<void>;
}

const PlayerContext = createContext<PlayerContextType | null>(null);

declare global {
  interface Window {
    onYouTubeIframeAPIReady?: () => void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    YT: any;
  }
}

// ─── SSR-safe localStorage helpers ────────────────────────────────────────────
function lsGet(key: string): string | null {
  if (typeof window === "undefined") return null;
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try { localStorage.setItem(key, value); } catch {}
}
function lsGetJSON<T>(key: string, fallback: T): T {
  const raw = lsGet(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}
/** Writes only when the value differs; returns whether it changed. */
function lsSetIfChanged(key: string, value: string): boolean {
  if (lsGet(key) === value) return false;
  lsSet(key, value);
  return true;
}

// Everything cached from the signed-in library. "[]" rather than removal so
// the home page's storage listener (which ignores missing keys) also clears.
const LIBRARY_CACHE_KEYS = [
  "shubhu_liked_ids",
  "likedSongs",
  "shubhu_liked_songs",
  "shubhu_playlists",
  "playlists",
  "savedPlaylists",
  "savedAlbums",
  "savedPodcasts",
  "shubhu_followed_artists",
  "recentlyPlayed",
  "shubhu_downloads",
  "shubhu_collection_pending",
  "shubhu_download_queue_v2",
];
function clearLibraryCaches() {
  LIBRARY_CACHE_KEYS.forEach((key) => lsSet(key, "[]"));
  if (typeof window !== "undefined") window.dispatchEvent(new Event("storage"));
}

const REFRESH_MIN_GAP_MS = 4000;
const REFRESH_INTERVAL_MS = 45_000;
const RECENT_KEEP = 6;
// Don't prune a just-saved local download before the server list has caught up.

// How often the time tracker polls the engine. 250 ms keeps the progress bar
// smooth; set NEXT_PUBLIC_PLAYBACK_TICK_MS=500 to halve the work without
// changing anything else. The 2 s seek guard below already tolerates both.
const PLAYBACK_TICK_MS = (() => {
  const raw = Number(process.env.NEXT_PUBLIC_PLAYBACK_TICK_MS);
  return Number.isFinite(raw) && raw >= 250 && raw <= 1000 ? raw : 250;
})();

// Time and randomness live outside the component so React Compiler can prove
// renders are pure. Playback bookkeeping still gets real, unique timestamps.
const nowMs = () => Date.now();
const shortRandomId = () => Math.random().toString(36).slice(2, 8);
const createPlayInstanceId = () => `${nowMs().toString(36)}_${shortRandomId()}`;

const DOWNLOAD_TEST_PLAYLIST = getDownloadTestPlaylist();

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  // Start on Aurora Glow so SSR and the first client render match. The
  // pre-paint script in layout.tsx has already put the stored theme on <html>;
  // this effect only re-syncs React state and re-applies it (no flash).
  const [theme, setThemeValue] = useState<ThemeId>("aurora");
  const [themeReady, setThemeReady] = useState(false);

  useEffect(() => {
    // Fresh phones default to OG, desktops to Aurora; stored values resolve per
    // viewport (OG / Graphite stay out of the phone layout colour picker).
    const resolved = resolveStoredTheme(lsGet("shubhu_theme"), isDesktopViewport());
    queueMicrotask(() => {
      setThemeValue(resolved);
      setThemeReady(true);
    });
  }, []);

  useEffect(() => {
    if (!themeReady) return;
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme, themeReady]);

  const setTheme = (next: ThemeId) => {
    const resolved = resolveThemeForViewport(next, isDesktopViewport());
    setThemeValue(resolved);
    lsSet("shubhu_theme", next);
    // Apply immediately; the effect below keeps React state and <html> in sync.
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", resolved);
    }
  };

  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [queue, setQueue] = useState<Track[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(0.8);
  const [isMuted, setIsMuted] = useState(false);
  const [isShuffle, setIsShuffle] = useState(false);
  const [isRepeat, setIsRepeat] = useState(false);
  const [repeatAll, setRepeatAll] = useState(false);
  const [isResolving, setIsResolving] = useState(false);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [videoMode, setVideoModeState] = useState(false);
  const [playbackRate, setPlaybackRateState] = useState(1.0);
  const [availableRates, setAvailableRates] = useState<number[]>([0.5, 0.75, 1.0, 1.25, 1.5, 2.0]);

  // Long-lived callbacks (gesture unlock, player onReady) read the current
  // volume and mute state without being re-bound on every render.
  const volumeRef = useRef(volume);
  const isMutedRef = useRef(isMuted);
  const isPlayingRef = useRef(isPlaying);
  useEffect(() => {
    volumeRef.current = volume;
    isMutedRef.current = isMuted;
    isPlayingRef.current = isPlaying;
  }, [volume, isMuted, isPlaying]);

  // Mute/unmute and keyboard ramps ease the level instead of snapping: the
  // running animation frame id, plus the last audible level so unmute can
  // return where the listener was rather than a fixed 80%.
  const volumeFadeRef = useRef<number | null>(null);
  const lastAudibleVolumeRef = useRef(0.8);

  const [user, setUser] = useState<UserProfile | null>(null);
  const [savedPosition, setSavedPosition] = useState(0);

  // ── Sleep timer (in-memory only; survives page navigation via provider) ──
  const [sleepEndsAt, setSleepEndsAt] = useState<number | null>(null);
  const [sleepRemainingSeconds, setSleepRemainingSeconds] = useState(0);
  const [sleepAtEndOfSong, setSleepAtEndOfSong] = useState(false);
  const [sleepTimerNotice, setSleepTimerNotice] = useState<string | null>(null);

  // Crossfade settings, backed by the shared store in `lib/crossfade` (the
  // Settings page writes the same store). `crossfade` keeps its long-standing
  // shape for existing consumers: seconds when on, null when off.
  const crossfadeSettings = useSyncExternalStore(
    subscribeCrossfade,
    getActiveCrossfade,
    () => DEFAULT_CROSSFADE_SETTINGS,
  );
  useEffect(() => {
    markCrossfadeHydrated();
  }, []);
  const crossfadeRef = useRef(crossfadeSettings);
  useEffect(() => {
    crossfadeRef.current = crossfadeSettings;
  }, [crossfadeSettings]);
  const crossfade: number | null =
    crossfadeSettings.mode === "crossfade" ? crossfadeSettings.seconds : null;
  const setCrossfade = useCallback((duration: number | null) => {
    if (duration === null) {
      setActiveCrossfade({ enabled: false });
    } else {
      setActiveCrossfade({ enabled: true, seconds: normaliseCrossfadeSeconds(duration) });
    }
  }, []);
  const transitionMode: TransitionMode = crossfadeSettings.mode;
  const setTransitionModeCb = useCallback((mode: TransitionMode) => {
    setTransitionMode(mode);
  }, []);
  const setDjMixEnabled = useCallback((enabled: boolean) => {
    setActiveDjMix({ enabled });
  }, []);
  const setDjStyle = useCallback((style: DjStyle) => {
    setActiveDjMix({ style: normaliseDjStyle(style) });
  }, []);
  const setDjSeconds = useCallback((seconds: number) => {
    setActiveDjMix({ seconds: normaliseDjSeconds(seconds) });
  }, []);

  // Initialise liked songs from localStorage immediately (SSR-safe lazy init)
  const [likedSongIds, setLikedSongIds] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set<string>();
    try {
      const ids: string[] = lsGetJSON<string[]>("shubhu_liked_ids", []);
      return new Set(ids);
    } catch { return new Set<string>(); }
  });

  // Initialise playlists from localStorage immediately (SSR-safe lazy init)
  const [playlists, setPlaylistsState] = useState<Playlist[]>(() => {
    if (typeof window === "undefined") return [];
    return sanitizePlaylists(lsGetJSON<Playlist[]>("shubhu_playlists", []));
  });
  // `playlistsRef` always holds the newest list, so async handlers (create then
  // add, double clicks) never append onto a stale render's copy.
  const playlistsRef = useRef<Playlist[]>(playlists);
  const setPlaylists = useCallback((next: Playlist[]) => {
    const clean = sanitizePlaylists(next);
    playlistsRef.current = clean;
    setPlaylistsState(clean);
  }, []);
  // Writes go through `setPlaylists`, which updates the ref first; this effect
  // only keeps the ref in step if the state is ever replaced from elsewhere.
  useEffect(() => {
    playlistsRef.current = playlists;
  }, [playlists]);

  // Shared with me: server-owned list, refreshed with the Library.
  const [sharedWithMe, setSharedWithMe] = useState<SharedWithMePlaylist[]>([]);

  // Saved YouTube playlists (keyed by playlist id, stored under "savedPlaylists")
  const [savedPlaylists, setSavedPlaylists] = useState<SavedPlaylist[]>(() => {
    if (typeof window === "undefined") return [];
    const stored = lsGetJSON<SavedPlaylist[]>("savedPlaylists", []);
    return Array.isArray(stored) ? stored : [];
  });

  // Saved albums (local-only, same storage approach as saved playlists)
  const [savedAlbums, setSavedAlbums] = useState<SavedAlbum[]>(() => {
    if (typeof window === "undefined") return [];
    const stored = lsGetJSON<SavedAlbum[]>("savedAlbums", []);
    return Array.isArray(stored) ? stored : [];
  });

  // Saved podcast shows (local first, then synced via /api/library)
  const [savedPodcasts, setSavedPodcasts] = useState<SavedPodcast[]>(() => {
    if (typeof window === "undefined") return [];
    const stored = lsGetJSON<SavedPodcast[]>("savedPodcasts", []);
    return Array.isArray(stored) ? stored : [];
  });

  // Followed artists (local-only, same storage approach as playlists/likes)
  const [followedArtists, setFollowedArtists] = useState<FollowedArtist[]>(() => {
    if (typeof window === "undefined") return [];
    const stored = lsGetJSON<FollowedArtist[]>("shubhu_followed_artists", []);
    return Array.isArray(stored) ? stored : [];
  });

  // Synced Downloads list (any device) and which of those are on this device.
  const [downloads, setDownloads] = useState<Track[]>(() => {
    if (typeof window === "undefined") return [];
    const stored = lsGetJSON<Track[]>("shubhu_downloads", []);
    return Array.isArray(stored) ? stored : [];
  });
  const [offlineIds, setOfflineIds] = useState<Set<string>>(new Set());
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [downloadJobs, setDownloadJobs] = useState<DownloadJob[]>(
    () => downloadManager.getSnapshot().jobs,
  );
  const [downloadRecords, setDownloadRecords] = useState<DownloadRecordMeta[]>(
    () => downloadManager.getSnapshot().records,
  );
  const displayDownloads = React.useMemo(() => {
    const records = new Map(downloadRecords.map(row => [row.id, row]));
    let changed = false;
    const tracks = downloads.map(track => {
      const record = records.get(track.id);
      const duration = record?.durationMeasured ? record.duration ?? track.duration : track.duration;
      if (duration === track.duration && !record?.localArtwork) return track;
      changed = true;
      return { ...track, duration, localArtwork: record?.localArtwork };
    });
    return changed ? tracks : downloads;
  }, [downloads, downloadRecords]);
  const [downloadCollectionsState, setDownloadCollectionsState] = useState<DownloadCollectionRecord[]>(
    () => downloadCollections.getSnapshot(),
  );
  const [downloadBatches, setDownloadBatches] = useState<DownloadBatch[]>(
    () => downloadManager.getSnapshot().batches,
  );
  const [downloadOnline, setDownloadOnline] = useState<boolean>(
    () => downloadManager.getSnapshot().online,
  );
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [downloadTestPlaylistVisible, setDownloadTestPlaylistVisible] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return lsGet(DOWNLOAD_TEST_PLAYLIST_HIDE_KEY) !== "1";
  });
  const offlineIdsRef = useRef<Set<string>>(new Set());
  const downloadsRef = useRef<Track[]>(downloads);

  // Library sync bookkeeping.
  const refreshSeqRef = useRef(0);         // newest request wins; stale responses are dropped
  const lastRefreshAtRef = useRef(0);
  const pendingWritesRef = useRef(0);      // in-flight local changes the server hasn't seen yet
  const userIdRef = useRef<string | null>(null);

  // ── Live radio slice (separate engine, never mixed with song state) ───────
  const [radioStation, setRadioStation] = useState<RadioStation | null>(null);
  const [radioStatus, setRadioStatus] = useState<RadioEngineStatus>("idle");
  const [radioError, setRadioError] = useState<string | null>(null);
  const radioEngineRef = useRef<RadioEngine | null>(null);
  const radioStationRef = useRef<RadioStation | null>(null);
  const radioStatusRef = useRef<RadioEngineStatus>("idle");

  // ── Podcast listening slice (separate from song history and radio) ───────
  const [lastPlayedPodcast, setLastPlayedPodcast] = useState<PodcastProgressEntry | null>(() =>
    typeof window === "undefined" ? null : readLocalPodcastLast(),
  );
  const [podcastHistory, setPodcastHistory] = useState<PodcastProgressEntry[]>(() =>
    typeof window === "undefined" ? [] : readLocalPodcastHistory(),
  );
  const lastPlayedPodcastRef = useRef<PodcastProgressEntry | null>(lastPlayedPodcast);
  const podcastHistoryRef = useRef<PodcastProgressEntry[]>(podcastHistory);
  const podcastProgressSavedAtRef = useRef(0);
  const savePodcastProgressRef = useRef<(episode: Track, position: number, syncServer?: boolean) => void>(() => {});

  useEffect(() => {
    const engine = createRadioEngine({
      onStatus: (status, error) => {
        radioStatusRef.current = status;
        setRadioStatus(status);
        setRadioError(error);
        if (status === "playing") radioClockResume();
        else if (status === "idle") radioClockReset();
        else radioClockPause();
      },
      onPlaying: (station) => {
        // Only ever fires once audio actually started: records Recently Played
        // and Last Played Radio, never on a failed connect.
        void recordRadioPlayed(station);
      },
    });
    radioEngineRef.current = engine;
    engine.setVolume(volumeRef.current);
    engine.setMuted(isMutedRef.current);
    // Warm the HLS loader so tapping a station keeps the tap's user activation.
    void import("hls.js").catch(() => {});
    return () => {
      engine.destroy();
      if (radioEngineRef.current === engine) radioEngineRef.current = null;
      radioStatusRef.current = "idle";
      radioClockReset();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one engine per provider; volume/mute synced below
  }, []);

  useEffect(() => {
    radioEngineRef.current?.setVolume(volume);
    radioEngineRef.current?.setMuted(isMuted);
  }, [volume, isMuted]);

  // ── Recommendation signals ────────────────────────────────────────────────
  // Handlers below record what happened; nothing here renders, and playback /
  // queue state stays exactly as it is above. Sends are best-effort.
  const playCtxRef = useRef<PlayContext | null>(null);
  /** Set below; lets the pagehide listener save without a render-time cycle. */
  const persistQueueForUnloadRef = useRef<(immediate?: boolean) => void>(() => {});
  const closePlayRef = useRef<(kind: "complete" | "skip", negative?: boolean) => void>(() => {});
  const sessionIdRef = useRef<string>("");
  const sessionPlayedRef = useRef<Set<string>>(new Set());
  /** Most recent plays (newest first, max 3); drives the profile refill gate. */
  const recentPlayIdsRef = useRef<string[]>([]);
  const activityBufferRef = useRef<ActivityEvent[]>([]);
  const activityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // YouTube player reference. `ytPlayerRef` is the ACTIVE engine: either the
  // real YouTube player or the <audio> adapter used for downloaded songs.
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const ytRealRef = useRef<YTPlayerInstance | null>(null);
  const nativeEngineRef = useRef<NativeAudioEngine | null>(null);
  const [nativeSwipe, setNativeSwipe] = useState<{ from?: string; prev?: string; next?: string } | null>(null);
  const nativeDownloadIdRef = useRef<string | null>(null);
  /** Let native notification / headset next-prev call the live queue handlers. */
  const nativeNextRef = useRef<() => void>(() => {});
  const nativePrevRef = useRef<() => void>(() => {});
  const prevVideoModeRef = useRef(false);
  const hiddenHostRef = useRef<HTMLDivElement | null>(null);
  const videoHostRef = useRef<HTMLDivElement | null>(null);
  const videoModeRef = useRef(false);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioPlayerRef = useRef<YTPlayerInstance | null>(null);
  const audioObjectUrlRef = useRef<string | null>(null);
  const handleSongEndRef = useRef<() => void>(() => {});
  const timeUpdateInterval = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── Crossfade gain ─────────────────────────────────────────────────────────
  // One engine plays at a time (YouTube iframe or the local <audio>), so a
  // crossfade is a smooth equal-power style fade: the outgoing song eases
  // down over its last N seconds and the incoming one eases up over its
  // first N. `gainRef` is the live multiplier (1 = untouched) that every
  // volume call goes through, so the user's volume slider and mute keep
  // working mid-fade.
  const gainRef = useRef(1);
  const fadeInRef = useRef<{ startedAt: number; durMs: number } | null>(null);
  /** Set by the natural-end handler so the next `playTrack` knows it is an
   *  automatic advance (fade in) rather than a manual skip (instant). */
  const autoAdvanceRef = useRef(false);
  const gainLoopRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** DJ Mode famous-part window for the current track (null when DJ is off). */
  const djSegmentRef = useRef<{ trackId: string; start: number; end: number } | null>(null);

  const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

  const applyGain = (gain: number) => {
    const clamped = clamp01(gain);
    gainRef.current = clamped;
    const player = ytPlayerRef.current;
    if (!player?.setVolume) return;
    try {
      const base = isMutedRef.current ? 0 : volumeRef.current;
      player.setVolume(Math.round(base * 100 * clamped));
    } catch { /* player state transition */ }
  };

  const stopGainLoop = () => {
    if (gainLoopRef.current) {
      clearInterval(gainLoopRef.current);
      gainLoopRef.current = null;
    }
  };

  const tickGainLoop = () => {
    const player = ytPlayerRef.current;
    if (!player) {
      stopGainLoop();
      return;
    }
    const settings = crossfadeRef.current;
    const transition = getActiveTransition(settings);

    // Fade-in of a freshly auto-advanced track.
    if (fadeInRef.current && transition) {
      const progress = clamp01(
        (performance.now() - fadeInRef.current.startedAt) / fadeInRef.current.durMs,
      );
      applyGain(
        transition.kind === "dj"
          ? djFadeInGain(transition.style, progress)
          : crossfadeFadeInGain(progress),
      );
      if (progress >= 1) {
        fadeInRef.current = null;
        applyGain(1);
        stopGainLoop();
      }
      return;
    }

    if (!transition) {
      fadeInRef.current = null;
      if (gainRef.current < 1) applyGain(1);
      stopGainLoop();
      return;
    }

    // Fade-out in the last N seconds. Derived from the player's own clock,
    // so it stays correct in background tabs and after seeks. In DJ mode the
    // window/curve come from the chosen style (party-cut holds full volume
    // and crashes at the end; seamless/club-blend melt out over the mix).
    let remaining = -1;
    try {
      const time = player.getCurrentTime() || 0;
      const dur = player.getDuration() || currentTrackRef.current?.duration || 0;
      // DJ Mode fades at the end of the famous-part segment, not the track.
      const seg = djSegmentRef.current;
      const effectiveEnd =
        transition.kind === "dj" && seg && seg.trackId === currentTrackRef.current?.id
          ? seg.end
          : dur;
      if (effectiveEnd > transition.fadeOutSeconds + 4) remaining = effectiveEnd - time;
      else if (dur > transition.fadeOutSeconds + 4) remaining = dur - time;
    } catch { /* player state transition */ }
    if (remaining >= 0 && remaining <= transition.fadeOutSeconds) {
      const fraction = remaining / transition.fadeOutSeconds;
      applyGain(
        transition.kind === "dj"
          ? djFadeOutGain(transition.style, fraction)
          : crossfadeFadeOutGain(fraction),
      );
      return;
    }
    if (gainRef.current < 1) applyGain(1);
    stopGainLoop();
  };

  const ensureGainLoop = () => {
    if (gainLoopRef.current) return;
    gainLoopRef.current = setInterval(tickGainLoop, 50);
  };

  /** Starts the fade-in for a track that began via automatic advance. */
  const beginFadeIn = () => {
    const transition = getActiveTransition(crossfadeRef.current);
    if (!transition) return;
    fadeInRef.current = {
      startedAt: performance.now(),
      durMs: Math.max(150, transition.fadeInSeconds * 1000),
    };
    applyGain(0);
    ensureGainLoop();
  };

  /** Cancels any fade and puts the engine back to the user's volume. */
  const cancelCrossfadeFade = () => {
    fadeInRef.current = null;
    stopGainLoop();
    if (gainRef.current < 1) applyGain(1);
    else gainRef.current = 1;
  };

  // Turning the transition off mid-song must restore full volume at once.
  useEffect(() => {
    if (crossfadeSettings.mode === "off") cancelCrossfadeFade();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cancelCrossfadeFade only touches refs, stable across renders
  }, [crossfadeSettings.mode]);

  /**
   * Asks the YouTube iframe for the level that matches the saved audio
   * preference. Downloading/offline playback already used the chosen bitrate,
   * so only the streaming engine needs this.
   */
  const applyAudioQuality = () => {
    const player = ytRealRef.current;
    if (!player?.setPlaybackQuality) return;
    try {
      const available = player.getAvailableQualityLevels?.() ?? [];
      const level = videoModeRef.current
        ? resolveYouTubeVideoQuality(getActiveVideoQuality(), available)
        : resolveYouTubeQuality(getActiveAudioQuality(), available);
      player.setPlaybackQuality(level);
    } catch {
      // Some embeds refuse quality changes; playback continues unaffected.
    }
  };

  const setVideoMode = useCallback((enabled: boolean) => {
    videoModeRef.current = enabled;
    setVideoModeState(enabled);
  }, []);

  const attachVideoHost = useCallback((target: HTMLElement | null) => {
    const host = videoHostRef.current;
    if (!host) return;
    if (target) {
      host.style.cssText = "width:100%;height:100%;";
      if (host.parentElement !== target) target.appendChild(host);
    } else if (hiddenHostRef.current) {
      host.style.cssText = "width:100%;height:100%;";
      if (host.parentElement !== hiddenHostRef.current) {
        hiddenHostRef.current.appendChild(host);
      }
    }
    const iframe = host.querySelector("iframe");
    if (iframe) {
      iframe.style.width = "100%";
      iframe.style.height = "100%";
      iframe.style.border = "0";
    }
  }, []);

  // Apply a changed preference to the live player without restarting the song.
  useEffect(() => {
    markAudioQualityHydrated();
    markVideoQualityHydrated();
    const unsubAudio = subscribeAudioQuality(() => applyAudioQuality());
    const unsubVideo = subscribeVideoQuality(() => applyAudioQuality());
    return () => {
      unsubAudio();
      unsubVideo();
    };
  }, []);

  // Changing audio/video mode re-requests the matching quality on the same video.
  useEffect(() => {
    applyAudioQuality();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- applies to the live engine only
  }, [videoMode]);

  // Sleep timer deadline lives in a ref so the interval can read it without restarting.
  const sleepEndsAtRef = useRef<number | null>(null);
  const sleepAtEndOfSongRef = useRef(false);

  const resetLibraryState = () => {
    refreshSeqRef.current++; // drop any response still in flight
    clearLibraryCaches();
    setLikedSongIds(new Set());
    setPlaylists([]);
    setSavedPlaylists([]);
    setSavedAlbums([]);
    setSavedPodcasts([]);
    setFollowedArtists([]);
    setDownloads([]);
    // A fresh guest identity starts with no imported snapshot, so data saved
    // locally after a sign-out is uploaded on the next sign-in.
    lsSet("shubhu_imported_for", "");
    lastPlayedPodcastRef.current = null;
    podcastHistoryRef.current = [];
    setLastPlayedPodcast(null);
    setPodcastHistory([]);
    writeLocalPodcastLast(null);
    writeLocalPodcastHistory([]);
  };

  // ── 1. Initialize User & Device ID on mount ──────────────────────────────
  useEffect(() => {
    let deviceId = lsGet("shubhu_device_id");
    if (!deviceId) {
      deviceId = "device_" + Math.random().toString(36).substring(2, 10);
      lsSet("shubhu_device_id", deviceId);
    }

    // Restore user profile and last playback position after the hydration
    // commit so React Compiler does not cascade renders from this effect.
    const cachedUser = lsGetJSON<UserProfile | null>("shubhu_user", null);
    queueMicrotask(() => {
      if (cachedUser) setUser(cachedUser);

      try {
        // Queue first: it carries the same song *and* the list around it, so
        // next/previous keep working after a reload.
        const savedQueue = loadQueueState();
        if (savedQueue) {
          const index = savedQueue.currentIndex;
          const track = savedQueue.queue[index];
          queueRef.current = savedQueue.queue;
          currentIndexRef.current = index;
          setQueue(savedQueue.queue);
          setCurrentIndex(index);
          setCurrentTrack(track);
          setDuration(track.duration || 0);
          setCurrentTime(savedQueue.currentTime);
          playheadRef.current = savedQueue.currentTime;
          setSavedPosition(savedQueue.currentTime);
          setPlaybackClock({
            currentTime: savedQueue.currentTime,
            duration: track.duration || 0,
          });
          setIsPlaying(false);
          cueRestoredTrack(track, savedQueue.currentTime);
          return;
        }

        const last = lsGetJSON<{ song: Track; position: number; timestamp: number } | null>(
          "lastPlayedSong",
          null
        );
        if (last?.song) {
          setCurrentTrack(last.song);
          setDuration(last.song.duration || 0);
          setCurrentTime(last.position || 0);
          setSavedPosition(last.position || 0);
          // Seed the live clock too, so a subscriber's first render matches.
          setPlaybackClock({
            currentTime: last.position || 0,
            duration: last.song.duration || 0,
          });
          setIsPlaying(false);
        }
      } catch {}
    });

    // Which downloaded songs are stored on this device.
    listOfflineAudio()
      .then((rows) => {
        const ids = new Set(rows.map((r) => r.id));
        offlineIdsRef.current = ids;
        setOfflineIds(ids);
      })
      .catch(() => {});

    // Then ask the server who we are: the signed-in account if the session
    // cookie is valid, otherwise this device's guest profile (best-effort).
    fetch(`/api/user?id=${deviceId}`)
      .then((res) => res.json())
      .then((data) => {
        if (!data.user) return;
        // Signed in before, but the session is gone (expired or revoked): the
        // cached library belongs to that account, so don't show it to a guest.
        if (cachedUser?.email && !data.user.email) resetLibraryState();
        setUser(data.user);
        lsSet("shubhu_user", JSON.stringify(data.user));
      })
      .catch((err) => console.error("Error fetching user:", err));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only restore; cueRestoredTrack reads refs
  }, []);

  // ── 2. Library sync ────────────────────────────────────────────────────────
  // The server is the source of truth. We pull on login, when the tab regains
  // focus, when the network returns, and every 45 s while visible, so changes
  // made on another device show up here.

  /** POST to /api/library as the current identity; tracks in-flight writes. */
  const postLibrary = async (body: Record<string, unknown>): Promise<boolean> => {
    // MediaStore URIs are only meaningful on the device that scanned them.
    if (isLocalTrack(body.track as Track | undefined) || isLocalTrackId(body.trackId as string | undefined)) return true;
    pendingWritesRef.current++;
    try {
      const res = await fetch("/api/library", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: userIdRef.current, ...body }),
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      pendingWritesRef.current--;
    }
  };

  const postLibraryRef = useRef(postLibrary);
  useEffect(() => {
    postLibraryRef.current = postLibrary;
  });

  // ── Podcast state (Continue Listening + podcast history) ──────────────────
  const postPodcastState = async (
    body: Record<string, unknown>,
    explicitUserId?: string | null,
  ): Promise<void> => {
    const userId = explicitUserId ?? userIdRef.current;
    if (!userId) return;
    try {
      await fetch("/api/podcast/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, ...body }),
      });
    } catch {
      // Local state already saved; the next sync catches up.
    }
  };

  const persistPodcastState = (
    last: PodcastProgressEntry | null,
    history: PodcastProgressEntry[],
  ) => {
    lastPlayedPodcastRef.current = last;
    podcastHistoryRef.current = history;
    setLastPlayedPodcast(last);
    setPodcastHistory(history);
    writeLocalPodcastLast(last);
    writeLocalPodcastHistory(history);
  };

  /** Called only when a podcast episode actually starts playing. */
  const recordPodcastPlayed = (episode: Track, startSeconds: number) => {
    const now = Date.now();
    const position = Math.max(0, Math.round(startSeconds || 0));
    const entry: PodcastProgressEntry = { episode, position, playedAt: now };
    const history = [
      entry,
      ...podcastHistoryRef.current.filter((item) => item.episode.id !== episode.id),
    ].slice(0, PODCAST_HISTORY_LIMIT);
    persistPodcastState(entry, history);
    void postPodcastState({ action: "record_play", episode, position, playedAt: now });
  };

  /** Saves the current episode position; never changes the current episode. */
  const savePodcastProgress = (episode: Track, position: number, syncServer = true) => {
    const last = lastPlayedPodcastRef.current;
    if (!last || last.episode.id !== episode.id) return;
    const now = Date.now();
    const safePosition = Math.max(0, Math.round(position || 0));
    const updatedLast: PodcastProgressEntry = {
      episode: { ...last.episode, ...episode, isPodcast: true },
      position: safePosition,
      playedAt: now,
    };
    const history = podcastHistoryRef.current.map((item) =>
      item.episode.id === episode.id
        ? { ...item, episode: { ...item.episode, ...episode, isPodcast: true }, position: safePosition, playedAt: now }
        : item,
    );
    persistPodcastState(updatedLast, history);
    if (syncServer) {
      void postPodcastState({ action: "progress", episodeId: episode.id, position: safePosition, playedAt: now });
    }
  };

  useEffect(() => {
    savePodcastProgressRef.current = savePodcastProgress;
  });

  const syncPodcastState = async (userId: string) => {
    try {
      const res = await fetch(`/api/podcast/state?userId=${encodeURIComponent(userId)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        lastPlayed?: PodcastProgressEntry | null;
        history?: PodcastProgressEntry[];
      };
      const serverLast = data.lastPlayed ?? null;
      const serverHistory = Array.isArray(data.history) ? data.history : [];
      const merged = mergePodcastState(
        lastPlayedPodcastRef.current,
        podcastHistoryRef.current,
        serverLast,
        serverHistory,
      );
      persistPodcastState(merged.last, merged.history);
      if (merged.last || merged.history.length > 0) {
        await postPodcastState(
          { action: "sync", lastPlayed: merged.last, history: merged.history },
          userId,
        );
      }
    } catch {
      // Keep the local copy; the next focus or launch will retry.
    }
  };

  useEffect(() => {
    const userId = user?.id;
    if (!userId) return;
    void syncPodcastState(userId);
    const onVisible = () => {
      if (document.visibilityState === "visible") void syncPodcastState(userId);
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sync reads refs; run per identity
  }, [user?.id]);

  useEffect(() => {
    downloadsRef.current = downloads;
  }, [downloads]);

  // Mirror the singleton download manager into React state. All progress comes
  // from real streamed bytes; this subscription never writes fake progress.
  useEffect(() => {
    const unsubscribe = downloadManager.subscribe(() => {
      const snapshot = downloadManager.getSnapshot();
      setDownloadJobs(snapshot.jobs);
      setDownloadRecords(snapshot.records);
      const ids = new Set(snapshot.records.filter(record => record.playable !== false).map(record => record.id));
      if (ids.size !== offlineIdsRef.current.size || [...ids].some(id => !offlineIdsRef.current.has(id))) {
        offlineIdsRef.current = ids;
        setOfflineIds(ids);
      }
      setDownloadBatches(snapshot.batches);
      setDownloadOnline(snapshot.online);
      const progress: Record<string, number> = {};
      for (const job of snapshot.jobs) {
        if (job.status === "downloading" && job.total > 0) {
          progress[job.id] = Math.min(0.99, job.loaded / job.total);
        }
      }
      setDownloadProgress(progress);
    });
    void downloadManager.hydrate();
    const refresh = () => {
      if (document.visibilityState === "visible") void downloadManager.refreshFromStorage();
    };
    document.addEventListener("visibilitychange", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      unsubscribe();
    };
  }, []);

  // Mirror the collection registry. It only stores ordered references, never
  // audio bytes, and is hydrated from existing records for backward compatibility.
  useEffect(() => {
    let cancelled = false;
    const unsubscribe = downloadCollections.subscribe(() => {
      setDownloadCollectionsState(downloadCollections.getSnapshot());
    });
    void (async () => {
      await downloadManager.hydrate();
      if (!cancelled) {
        await downloadCollections.hydrate(downloadManager.getSnapshot().records);
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  // Completion/removal persistence. The manager owns the Blob; this context
  // owns the account's Downloads list and the local id set used by playback.
  useEffect(() => {
    const handleCompleted = async (record: DownloadCompletedRecord) => {
      badLocalIds.current.delete(record.id);
      const existing = downloadsRef.current.find((track) => track.id === record.id);
      const track: Track = existing
        ? {
            ...existing,
            duration: record.duration ?? existing.duration,
            youtubeId: existing.youtubeId ?? record.youtubeId,
            isPodcast: existing.isPodcast || record.isPodcast,
            coverUrl: existing.coverUrl || record.coverUrl || getDefaultArtworkFallbackUrl(),
          }
        : {
            id: record.id,
            title: record.title ?? record.id,
            artist: record.artist ?? "Unknown artist",
            album: record.album ?? "Downloads",
            coverUrl: record.coverUrl ?? getDefaultArtworkFallbackUrl(),
            duration: record.duration ?? 0,
            youtubeId: record.youtubeId,
            isPodcast: record.isPodcast,
          };
      offlineIdsRef.current = new Set(offlineIdsRef.current).add(track.id);
      setOfflineIds(new Set(offlineIdsRef.current));
      // Collection membership is a reference only; the Blob stays in audioStorage.
      await downloadCollections.addCompleted(record);
      const collection = downloadCollections.getSnapshot().find(c => c.id === record.groupId);
      if (collection && !isDownloadTestTrackId(record.id) && collection.kind !== "songs") {
        const rawId = collection.id.slice(collection.id.indexOf(":") + 1);
        const id = collection.id.startsWith("mix:") ? collection.id : rawId;
        const entry = { id, title: collection.name, author: collection.author || "", thumbnail: collection.artworkUrl || track.coverUrl, trackCount: collection.trackIds.length, episodeCount: collection.trackIds.length };
        if (!collection.id.startsWith("playlist:fixed:") && collection.id !== "playlist:liked" && collection.id !== "playlist:liked-songs" && !playlistsRef.current.some(p => p.id === id)) {
          const key = collection.kind === "album" ? "savedAlbums" : collection.kind === "podcast" ? "savedPodcasts" : "savedPlaylists";
          const stored = lsGetJSON<typeof entry[]>(key, []);
          if (!stored.some(p => p.id === id)) {
            const updated = [...stored, entry];
            lsSet(key, JSON.stringify(updated));
            if (collection.kind === "album") setSavedAlbums(updated);
            else if (collection.kind === "podcast") setSavedPodcasts(updated);
            else setSavedPlaylists(updated);
            const action = collection.kind === "album" ? "save_album" : collection.kind === "podcast" ? "save_podcast" : "save_playlist";
            const field = collection.kind === "album" ? "savedAlbum" : collection.kind === "podcast" ? "savedPodcast" : "savedPlaylist";
            const update = { action, [field]: entry };
            const pending = lsGetJSON<Record<string, unknown>[]>("shubhu_collection_pending", []);
            lsSet("shubhu_collection_pending", JSON.stringify([...pending, update]));
            if (await postLibraryRef.current(update)) {
              const latest = lsGetJSON<Record<string, unknown>[]>("shubhu_collection_pending", []);
              lsSet("shubhu_collection_pending", JSON.stringify(latest.filter(x=>JSON.stringify(x)!==JSON.stringify(update))));
            }
          }
        }
      }

      // Temporary test fixtures stay on this device only. They must never
      // enter the account's synced Downloads library.
      if (isDownloadTestTrackId(record.id)) return;

      const next = [track, ...downloadsRef.current.filter((item) => item.id !== track.id)];
      downloadsRef.current = next;
      setDownloads(next);
      lsSet("shubhu_downloads", JSON.stringify(next));
      if (!(await postLibraryRef.current({ action: "add_download", track }))) {
        const pending = lsGetJSON<Track[]>("shubhu_download_pending", []);
        lsSet("shubhu_download_pending", JSON.stringify([track, ...pending.filter((t) => t.id !== track.id)]));
      }
    };

    const handleRemoved = async (id: string) => {
      const track = downloadsRef.current.find((item) => item.id === id);
      offlineIdsRef.current = new Set([...offlineIdsRef.current].filter((item) => item !== id));
      setOfflineIds(new Set(offlineIdsRef.current));
      void downloadCollections.purgeTrack(id);

      // Stop a removed file immediately; the persisted blob is already deleted
      // by the manager. Queue/index/currentTrack are left untouched.
      const audio = audioElRef.current;
      if (currentTrackRef.current?.id === id && audio) {
        ytPlayerRef.current?.pauseVideo();
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        if (audioObjectUrlRef.current) {
          URL.revokeObjectURL(audioObjectUrlRef.current);
          audioObjectUrlRef.current = null;
        }
        if (nativeEngineRef.current) ytPlayerRef.current = nativeEngineRef.current;
        else if (ytRealRef.current) ytPlayerRef.current = ytRealRef.current;
        setIsPlaying(false);
      }

      if (isDownloadTestTrackId(id)) return;
      const next = downloadsRef.current.filter((item) => item.id !== id);
      downloadsRef.current = next;
      setDownloads(next);
      lsSet("shubhu_downloads", JSON.stringify(next));
      const pending = lsGetJSON<Track[]>("shubhu_download_pending", []);
      lsSet("shubhu_download_pending", JSON.stringify(pending.filter((item) => item.id !== id)));
      if (track) await postLibraryRef.current({ action: "remove_download", trackId: id });
    };

    const offGroupCancelled=downloadManager.onGroupCancelled((groupId,ids)=>{void downloadCollections.releaseCollection(groupId,ids)});
    const offCompleted = downloadManager.onCompleted(handleCompleted);
    const offRemoved = downloadManager.onRemoved(handleRemoved);
    return () => {
      offCompleted();
      offRemoved();
      offGroupCancelled();
    };
  }, []);

  /** Sends buffered listening signals. Never throws, never blocks playback. */
  const flushActivity = () => {
    if (activityTimerRef.current) {
      clearTimeout(activityTimerRef.current);
      activityTimerRef.current = null;
    }
    const events = activityBufferRef.current;
    if (events.length === 0) return;
    activityBufferRef.current = [];
    const userId = userIdRef.current;
    if (!userId) return;
    fetch("/api/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, sessionId: sessionIdRef.current, events }),
      keepalive: true,
    })
      .then((res) => {
        if (res.ok && typeof window !== "undefined") {
          window.dispatchEvent(new Event("shubhu:activity-flushed"));
        }
      })
      .catch(() => {});
  };

  const queueActivity = (event: ActivityEvent) => {
    // Test fixtures must never reach listening stats or recommendations.
    if (isDownloadTestTrackId(event.songId) || isLocalTrackId(event.songId)) return;
    if (!userIdRef.current) return;
    activityBufferRef.current.push(event);
    if (activityBufferRef.current.length >= 20) {
      flushActivity();
      return;
    }
    if (activityTimerRef.current) return;
    activityTimerRef.current = setTimeout(flushActivity, 1500);
  };

  /** Opens a play instance. Resuming the same song keeps the open instance. */
  const startPlayContext = (track: Track) => {
    // Podcasts keep their own history and never feed song recommendations.
    const open = playCtxRef.current;
    if (open && open.songId === track.id) return;
    if (open) closePlay("skip");
    if (isDownloadTestTrack(track) || track.isPodcast || isLocalTrack(track)) return;

    const instanceId = createPlayInstanceId();
    const replay = sessionPlayedRef.current.has(track.id);
    sessionPlayedRef.current.add(track.id);
    playCtxRef.current = {
      songId: track.id,
      instanceId,
      startedAt: nowMs(),
      lastPosition: 0,
      listenedSeconds: 0,
      lastTickPosition: 0,
      duration: track.duration || 0,
      seeked: false,
      track,
    };
    queueActivity({
      kind: "play",
      songId: track.id,
      instanceId,
      positionSeconds: 0,
      durationSeconds: track.duration || 0,
      replay,
      track,
    });
  };

  /** Closes the open play exactly once; a completed or skipped play. */
  const closePlay = (kind: "complete" | "skip", negative = false) => {
    const ctx = playCtxRef.current;
    if (!ctx) return;
    playCtxRef.current = null;
    // A skip is classified by how much was genuinely heard, so seeking to the
    // end does not turn an early bail-out into a "late" (positive) skip.
    const heard =
      kind === "skip"
        ? Math.max(0, Math.min(ctx.duration || Number.POSITIVE_INFINITY, ctx.listenedSeconds))
        : ctx.lastPosition;
    queueActivity({
      kind,
      songId: ctx.songId,
      instanceId: ctx.instanceId,
      positionSeconds: Math.round(heard),
      durationSeconds: ctx.duration || ctx.track.duration || 0,
      negative,
      track: ctx.track,
    });
  };

  // Per-tab session id, used to dedupe instances and to keep Home stable.
  useEffect(() => {
    closePlayRef.current = closePlay;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    let sessionId: string | null = null;
    try {
      sessionId = sessionStorage.getItem("shubhu_session_id");
    } catch {
      sessionId = null;
    }
    if (!sessionId) {
      sessionId = `s_${Math.random().toString(36).slice(2, 10)}`;
      try {
        sessionStorage.setItem("shubhu_session_id", sessionId);
      } catch {}
    }
    sessionIdRef.current = sessionId;

    const flush = () => flushActivity();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    // Leaving the page ends the open play: record what was heard instead of
    // dropping the signal, then flush in one keepalive request.
    const onPageHide = () => {
      if (playCtxRef.current) closePlayRef.current("skip");
      // Closing the app: keep the exact queue and playhead for next time.
      persistQueueForUnloadRef.current(true);
      flush();
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, []);

  // Keep the identity ref in step with the resolved user (guests included).
  useEffect(() => {
    userIdRef.current = user?.id ?? null;
  }, [user?.id]);

  // Radio store follows the resolved identity: account state for members,
  // device-local state for guests. Re-hydrates when signing in or out.
  useEffect(() => {
    setRadioStoreViewer(user?.id ?? null);
  }, [user?.id]);

  /** Uploads data that only ever lived in this browser, once per identity. */
  const importLocalOnce = async (userId: string): Promise<boolean> => {
    if (lsGet("shubhu_imported_for") === userId) return true;
    const primaryPlaylists = lsGetJSON<Playlist[]>("shubhu_playlists", []);
    const fallbackPlaylists = primaryPlaylists.length === 0 ? lsGetJSON<Playlist[]>("playlists", []) : [];
    const localPlaylists = [...primaryPlaylists, ...fallbackPlaylists]
      .filter((p) => p && typeof p.id === "string" && typeof p.name === "string")
      .map((p) => ({
        ...p,
        tracks: Array.isArray(p.tracks) ? p.tracks.slice(0, 200) : [],
      }));
    const primaryLiked = lsGetJSON<Track[]>("likedSongs", []);
    const localLiked = primaryLiked.length === 0 ? lsGetJSON<Track[]>("shubhu_liked_songs", []) : primaryLiked;
    const payload = {
      savedPlaylists: lsGetJSON<SavedPlaylist[]>("savedPlaylists", []),
      savedAlbums: lsGetJSON<SavedAlbum[]>("savedAlbums", []),
      savedPodcasts: lsGetJSON<SavedPodcast[]>("savedPodcasts", []),
      followedArtists: lsGetJSON<FollowedArtist[]>("shubhu_followed_artists", []),
      recentlyPlayed: lsGetJSON<Track[]>("recentlyPlayed", []),
      likedSongs: localLiked,
      playlists: localPlaylists,
    };
    const hasData = Object.values(payload).some((v) => Array.isArray(v) && v.length > 0);
    if (hasData && !(await postLibrary({ action: "import_local", ...payload }))) return false;
    lsSet("shubhu_imported_for", userId);
    return true;
  };

  /** Re-sends downloads whose server write failed (e.g. while offline). */
  const flushPendingDownloads = async () => {
    const pending = lsGetJSON<Track[]>("shubhu_download_pending", []);
    if (!Array.isArray(pending) || pending.length === 0) return;
    const stillPending: Track[] = [];
    for (const track of pending) {
      if (!(await postLibrary({ action: "add_download", track }))) stillPending.push(track);
    }
    lsSet("shubhu_download_pending", JSON.stringify(stillPending));
  };

  const pullLibrary = async (force: boolean) => {
    const userId = user?.id;
    if (!userId) return;
    if (!force) {
      if (pendingWritesRef.current > 0) return;
      if (nowMs() - lastRefreshAtRef.current < REFRESH_MIN_GAP_MS) return;
    }
    lastRefreshAtRef.current = nowMs();
    userIdRef.current = userId;

    try {
      // Never overwrite local-only data with the server's copy before it has
      // been uploaded; if the upload fails, keep the local copy and retry later.
      if (!(await importLocalOnce(userId))) return;
      await flushPendingDownloads();
      const collections = lsGetJSON<Record<string, unknown>[]>("shubhu_collection_pending", []);
      for (const update of collections) { if (!(await postLibrary(update))) return; }
      if (collections.length) { const latest = lsGetJSON<Record<string,unknown>[]>("shubhu_collection_pending", []); lsSet("shubhu_collection_pending",JSON.stringify(latest.filter(v=>!collections.some(c=>JSON.stringify(c)===JSON.stringify(v))))); }

      const seq = ++refreshSeqRef.current;
      const res = await fetch(`/api/library?userId=${encodeURIComponent(userId)}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      // Superseded by a newer request, a sign-out/in, or a local change that
      // happened while we were waiting: skip, the next pull will converge.
      if (seq !== refreshSeqRef.current || userIdRef.current !== userId) return;
      if (!force && pendingWritesRef.current > 0) return;

      applyLibrary(data);
    } catch (err) {
      console.error("Error refreshing library (API):", err);
    }
  };

  const applyLibrary = (data: {
    likedSongs?: Track[];
    playlists?: Playlist[];
    recentlyPlayed?: Track[];
    savedPlaylists?: SavedPlaylist[];
    savedAlbums?: SavedAlbum[];
    savedPodcasts?: SavedPodcast[];
    followedArtists?: FollowedArtist[];
    downloads?: Track[];
    sharedWithMe?: SharedWithMePlaylist[];
  }) => {
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    let notifyHome = false;

    if (data.likedSongs) {
      const ids = data.likedSongs.map((s) => s.id);
      setLikedSongIds((prev) =>
        prev.size === ids.length && ids.every((id) => prev.has(id)) ? prev : new Set(ids),
      );
      lsSetIfChanged("shubhu_liked_ids", JSON.stringify(ids));
      const json = JSON.stringify(data.likedSongs);
      if (lsSetIfChanged("likedSongs", json)) notifyHome = true;
      lsSetIfChanged("shubhu_liked_songs", json);
      void downloadCollections.registerGroup({ kind: "playlist", id: "playlist:liked", title: "Liked Songs" }, data.likedSongs);
    }

    if (data.playlists) {
      const next = sanitizePlaylists(data.playlists);
      setPlaylists(next);
      const json = JSON.stringify(next);
      lsSetIfChanged("shubhu_playlists", json);
      lsSetIfChanged("playlists", json);
      for (const playlist of next) {
        if (!playlist.tracks || (playlist.trackCount ?? 0) > playlist.tracks.length) continue;
        void downloadCollections.registerGroup({
          kind: "playlist", id: `playlist:${playlist.id}`, title: playlist.name,
          artworkUrl: playlist.coverUrl, author: user?.username, description: playlist.description,
        }, playlist.tracks);
      }
    }

    if (data.recentlyPlayed && pendingWritesRef.current === 0) {
      // Recently played drives the home page's recommendations; it listens for
      // "storage" events, so only fire one when it actually changed.
      const recents = data.recentlyPlayed.slice(0, RECENT_KEEP);
      if (lsSetIfChanged("recentlyPlayed", JSON.stringify(recents))) notifyHome = true;
    }

    if (data.sharedWithMe) {
      const next = data.sharedWithMe;
      setSharedWithMe((prev) => (same(prev, next) ? prev : next));
      for (const playlist of next) {
        if (playlist.trackCount > playlist.tracks.length) continue;
        const id = playlist.kind === "reference" && playlist.shareToken ? `shared:${playlist.shareToken}` : `playlist:${playlist.id}`;
        void downloadCollections.registerGroup({
          kind: "playlist", id, title: playlist.name, artworkUrl: playlist.coverUrl, author: playlist.ownerName,
        }, playlist.tracks);
      }
    }

    if (data.savedPlaylists) {
      const next = data.savedPlaylists;
      setSavedPlaylists((prev) => (same(prev, next) ? prev : next));
      lsSetIfChanged("savedPlaylists", JSON.stringify(next));
    }

    if (data.savedAlbums) {
      const next = data.savedAlbums;
      setSavedAlbums((prev) => (same(prev, next) ? prev : next));
      lsSetIfChanged("savedAlbums", JSON.stringify(next));
    }

    if (data.savedPodcasts) {
      const next = data.savedPodcasts;
      setSavedPodcasts((prev) => (same(prev, next) ? prev : next));
      lsSetIfChanged("savedPodcasts", JSON.stringify(next));
    }

    if (data.followedArtists) {
      const next = data.followedArtists;
      setFollowedArtists((prev) => (same(prev, next) ? prev : next));
      lsSetIfChanged("shubhu_followed_artists", JSON.stringify(next));
    }

    if (data.downloads) {
      const next = data.downloads;
      setDownloads((prev) => (same(prev, next) ? prev : next));
      lsSetIfChanged("shubhu_downloads", JSON.stringify(next));

      // A remote history snapshot does not control ownership of device files.
    }

    if (notifyHome && typeof window !== "undefined") window.dispatchEvent(new Event("storage"));
  };

  // Public API: a forced pull (used right after local writes).
  const refreshLibrary = () => pullLibrary(true);

  // Always call the freshest pullLibrary from long-lived listeners.
  const pullRef = useRef(pullLibrary);
  useEffect(() => {
    pullRef.current = pullLibrary;
  });

  useEffect(() => {
    userIdRef.current = user?.id ?? null;
    if (!user?.id) return;

    pullRef.current(true);

    const poll = () => {
      if (document.visibilityState === "visible") pullRef.current(false);
    };
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("focus", poll);
    window.addEventListener("online", poll);
    const interval = setInterval(poll, REFRESH_INTERVAL_MS);
    return () => {
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("focus", poll);
      window.removeEventListener("online", poll);
      clearInterval(interval);
    };
  }, [user?.id]);

  // ── 3. Load YouTube IFrame API ─────────────────────────────────────────────
  const isRepeatRef = useRef(isRepeat);
  const repeatAllRef = useRef(repeatAll);
  const localQueueRef = useRef(false);
  const offlineOrderRef = useRef<Track[]>([]);
  const playRequestRef = useRef(0);
  const offlineAdvanceRef = useRef<number | null>(null);
  const offlineEndedRef = useRef<number | null>(null);
  const badLocalIds = useRef(new Set<string>());
  const offlineRepeat = (): OfflineRepeatMode => repeatAllRef.current ? "all" : isRepeatRef.current ? "one" : "off";

  useEffect(() => { repeatAllRef.current = repeatAll; }, [repeatAll]);
  const isShuffleRef = useRef(isShuffle);
  const queueRef = useRef(queue);
  const currentIndexRef = useRef(currentIndex);
  const currentTrackRef = useRef(currentTrack);
  /** Last playhead seen by the ticker (or restored); the save fallback. */
  const playheadRef = useRef(0);
  /** Song id successfully cued (loaded paused) by the restore path. */
  const cuedTrackIdRef = useRef<string | null>(null);
  /** True only when the active queue itself was randomized by Shuffle Play. */
  const shuffleQueueRef = useRef(false);

  useEffect(() => {
    isRepeatRef.current = isRepeat;
  }, [isRepeat]);

  useEffect(() => {
    isShuffleRef.current = isShuffle;
  }, [isShuffle]);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

  useEffect(() => {
    queueMicrotask(() => {
      currentTrackRef.current = currentTrack;
    });
  }, [currentTrack]);

  /**
   * Saves the queue, the current index and the playhead. `immediate` writes
   * right away (queue change, pause, page hide); otherwise the shared 5 s
   * throttle coalesces the while-playing ticks.
   */
  const persistQueueState = (immediate = true) => {
    const tracks = queueRef.current;
    if (tracks.length === 0) return;
    let time = playheadRef.current;
    try {
      const live = ytPlayerRef.current?.getCurrentTime?.();
      if (typeof live === "number" && Number.isFinite(live) && live > 0) time = live;
    } catch {
      /* engine not ready yet */
    }
    const snapshot = { queue: tracks, currentIndex: currentIndexRef.current, currentTime: time };
    if (immediate) saveQueueState(snapshot);
    else saveQueueStateThrottled(snapshot);
  };

  const persistQueueRef = useRef(persistQueueState);
  useEffect(() => {
    persistQueueRef.current = persistQueueState;
    persistQueueForUnloadRef.current = persistQueueState;
  });

  // Any queue or index change is persisted at once (add/remove, playlist
  // switch, manual song pick), so the list is never a tick behind.
  useEffect(() => {
    persistQueueRef.current(true);
  }, [queue, currentIndex]);

  /**
   * Puts a restored song on the streaming engine paused at `position`. The
   * iframe is not ready immediately after a reload, so this retries briefly.
   * Nothing is played: the user presses play to resume.
   */
  const cueRestoredTrack = (track: Track, position: number, attempt = 0, generation = playRequestRef.current, checkedLocal = false) => {
    if (playRequestRef.current !== generation || isConnectivityOffline() || offlineIdsRef.current.has(track.id) || downloadManager.hasCompleted(track.id)) return;
    if (!checkedLocal) {
      void getOfflineAudio(track.id).then(blob => {
        if (!blob) cueRestoredTrack(track, position, attempt, generation, true);
      }).catch(() => {});
      return;
    }
    const videoId = isValidVideoId(track.youtubeId)
      ? track.youtubeId
      : isValidVideoId(track.id)
        ? track.id
        : null;
    if (!videoId) return;

    // Android native engine: preload the paused track through ExoPlayer so the
    // notification/lock-screen controls are ready as soon as play is pressed.
    const native = nativeEngineRef.current;
    if (native && !videoModeRef.current) {
      const offline =
        isDownloadTestTrack(track) ||
        offlineIdsRef.current.has(track.id) ||
        downloadManager.hasCompleted(track.id);
      if (!offline) {
        try {
          ytPlayerRef.current = native;
          native.loadNativeTrack({
            videoId,
            startSeconds: position,
            autoplay: false,
            title: track.title,
            artist: track.artist,
            album: track.album,
            artworkUrl: resolveNativeArtworkUrl(track, videoId),
            quality: getActiveAudioQuality(),
          });
          cuedTrackIdRef.current = track.id;
        } catch {
          /* player not ready; the play button still re-resolves the stream */
        }
      }
      return;
    }

    const player = ytRealRef.current;
    if (player?.cueVideoById) {
      try {
        ytPlayerRef.current = player;
        player.cueVideoById({ videoId, startSeconds: position });
        cuedTrackIdRef.current = track.id;
      } catch {
        /* player not ready; the play button still re-resolves the stream */
      }
      return;
    }
    if (attempt >= 40) return; // ~20 s, then playback re-resolves on play
    setTimeout(() => cueRestoredTrack(track, position, attempt + 1, generation, true), 500);
  };

  // Helper to find similar tracks from /api/next and local scoring
  const fetchSimilarTracks = async (track: Track, limit = 12): Promise<Track[]> => {
    if (isLocalTrack(track) || isConnectivityOffline()) return [];
    const existingIds = new Set(queueRef.current.map((t) => t.id));
    existingIds.add(track.id);

    const targetVideoId = isValidVideoId(track.youtubeId)
      ? track.youtubeId
      : isValidVideoId(track.id)
      ? track.id
      : null;

    // Accepts a server/client track, drops junk and duplicates, and guarantees
    // a provenance tag so the queue can be rebuilt without guessing.
    const accept = (item: Track, tag: Track["queueSource"], seen: Set<string>): Track | null => {
      if (!item || isJunkItem(item)) return null;
      if (!isValidVideoId(item.youtubeId) && !isValidVideoId(item.id)) return null;
      if (existingIds.has(item.id) || seen.has(item.id)) return null;
      seen.add(item.id);
      return { ...item, queueSource: item.queueSource ?? tag };
    };

    const seen = new Set<string>();
    const ordered: Track[] = [];

    // 1) Server-authoritative, already in slot order (seed → bridge → profile).
    const recommendUserId = userIdRef.current;
    if (recommendUserId && targetVideoId) {
      try {
        const queueIds = queueRef.current
          .map((t) => t.id)
          .filter(isValidVideoId)
          .slice(0, 40)
          .join(",");
        const params = new URLSearchParams({
          userId: recommendUserId,
          section: "queue",
          limit: String(limit),
          seedVideoId: targetVideoId,
          session: sessionIdRef.current,
          queueIds,
          mode: getActiveDataMode(),
        });
        if (track.title) params.set("seedTitle", track.title);
        if (track.artist) params.set("seedArtist", track.artist);
        if (track.genre) params.set("seedGenre", track.genre);
        if (track.language) params.set("seedLanguage", track.language);
        const res = await fetch(`/api/recommend?${params.toString()}`);
        if (res.ok) {
          const data = (await res.json()) as { queueSeeds?: Track[] };
          if (Array.isArray(data?.queueSeeds)) {
            for (const item of data.queueSeeds) {
              const accepted = accept(item, SEED_TAG, seen);
              if (accepted) ordered.push(accepted);
            }
          }
        }
      } catch {
        /* fall through to /api/next */
      }
    }

    // 2) Append the song radio only at the end; never reorder the server list.
    if (ordered.length < limit && targetVideoId) {
      try {
        const res = await fetch(
          `/api/next?videoId=${encodeURIComponent(targetVideoId)}&mode=${getActiveDataMode()}`,
        );
        if (res.ok) {
          const apiNext = await res.json();
          if (Array.isArray(apiNext)) {
            for (const item of apiNext as {
              videoId?: string;
              title: string;
              artist: string;
              album?: string;
              thumbnail?: string;
              duration?: number;
            }[]) {
              if (!isValidVideoId(item.videoId) || item.videoId === targetVideoId) continue;
              const accepted = accept(
                {
                  id: item.videoId,
                  title: item.title,
                  artist: item.artist,
                  album: item.album || "",
                  coverUrl:
                    item.thumbnail ||
                    getYouTubeArtworkUrl(item.videoId, "hq") ||
                    getDefaultArtworkFallbackUrl(),
                  duration: item.duration || 180,
                  youtubeId: item.videoId,
                  audioUrl: "",
                } as Track,
                SEED_TAG,
                seen,
              );
              if (accepted) ordered.push(accepted);
              if (ordered.length >= limit) break;
            }
          }
        }
      } catch (err) {
        console.error("Error fetching /api/next:", err);
      }
    }

    // 3) Local similarity, then curated as the very last fallback.
    if (ordered.length < limit) {
      for (const candidate of getSimilarSongs(track, CURATED_TRACKS)) {
        const accepted = accept(candidate, SEED_TAG, seen);
        if (accepted) ordered.push(accepted);
        if (ordered.length >= limit) break;
      }
    }
    if (ordered.length === 0) {
      for (const candidate of CURATED_TRACKS) {
        if (candidate.id === track.id) continue;
        const accepted = accept(candidate, FALLBACK_TAG, seen);
        if (accepted) ordered.push(accepted);
        if (ordered.length >= limit) break;
      }
    }

    return ordered;
  };

  /**
   * Background profile refill. Never awaited and never surfaced: if the gate
   * says "no shift" or the network fails, the current queue simply keeps
   * playing. Only `profile` items are replaced; seed/bridge/manual stay put.
   */
  const requestProfileRefill = (track: Track) => {
    const recommendUserId = userIdRef.current;
    const targetVideoId = isValidVideoId(track.youtubeId)
      ? track.youtubeId
      : isValidVideoId(track.id)
      ? track.id
      : null;
    if (!recommendUserId || !targetVideoId) return;
    const recent = recentPlayIdsRef.current.slice(0, 3).join(",");
    if (!recent) return;

    void (async () => {
      try {
        const queueIds = queueRef.current
          .map((t) => t.id)
          .filter(isValidVideoId)
          .slice(0, 40)
          .join(",");
        const params = new URLSearchParams({
          userId: recommendUserId,
          section: "queue",
          refill: "1",
          seedVideoId: targetVideoId,
          recent,
          limit: "12",
          session: sessionIdRef.current,
          queueIds,
          mode: getActiveDataMode(),
        });
        const res = await fetch(`/api/recommend?${params.toString()}`);
        if (!res.ok) return;
        const data = (await res.json()) as {
          queueSeeds?: Track[];
          refreshProfile?: boolean;
        };
        if (!data?.refreshProfile || !Array.isArray(data.queueSeeds)) return;

        const fresh = data.queueSeeds
          .filter((item) => item && !isJunkItem(item))
          .map((item) => ({ ...item, queueSource: "profile" as const }));
        if (fresh.length === 0) return;

        setQueue((prev) => {
          const playingId = currentTrackRef.current?.id;
          const playIdx = playingId ? prev.findIndex((t) => t.id === playingId) : -1;
          const freshIds = new Set(fresh.map((t) => t.id));
          // Keep everything up to and including the current song verbatim.
          const head = playIdx >= 0 ? prev.slice(0, playIdx + 1) : [...prev];
          const tail = playIdx >= 0 ? prev.slice(playIdx + 1) : [];

          const keptTail = tail.filter(
            (t) => t.queueSource !== "profile" && !freshIds.has(t.id),
          );
          // Already-queued non-profile items (manual, bridge, seed) survive.
          const nextQueue = [...head, ...keptTail, ...fresh];
          return nextQueue;
        });
      } catch {
        /* silent: the current queue is already good enough */
      }
    })();
  };

  // `playTrack` is declared later; this ref lets the completion handler call
  // the current implementation without creating a render-time circular binding.
  const playTrackRef = useRef<
    (track: Track, newQueue?: Track[], options?: PlayTrackOptions) => Promise<void>
  >(async () => {});

  const advanceOffline = async (direction: 1 | -1, automatic: boolean, skipCurrent = false) => {
    const generation = playRequestRef.current;
    if (offlineAdvanceRef.current === generation) return;
    offlineAdvanceRef.current = generation;
    try {
      const currentId = currentTrackRef.current?.id;
      const candidates = offlineQueueCandidates(queueRef.current, currentId, direction, offlineRepeat(), automatic);
      for (const track of candidates) {
        if ((skipCurrent && track.id === currentId) || badLocalIds.current.has(track.id)) continue;
        const blob = isLocalTrack(track) ? null : await getOfflineAudio(track.id).catch(() => null);
        if (playRequestRef.current !== generation) return;
        if (!blob && !getTrackContentUri(track)) {
          if (offlineIdsRef.current.has(track.id)) void downloadManager.refreshFromStorage();
          continue;
        }
        await playTrackRef.current(track, undefined, { appendSimilar: false, context: "continue", localBlob: blob ?? undefined });
        return;
      }
      if (automatic && playRequestRef.current === generation) setIsPlaying(false);
    } finally {
      if (offlineAdvanceRef.current === generation) offlineAdvanceRef.current = null;
    }
  };
  const advanceOfflineRef = useRef(advanceOffline);
  useEffect(() => { advanceOfflineRef.current = advanceOffline; });

  const handleSongEnd = async () => {
    const local = localQueueRef.current || isConnectivityOffline();
    if (local) {
      if (offlineEndedRef.current === playRequestRef.current) return;
      offlineEndedRef.current = playRequestRef.current;
    }
    // A DJ segment cut also routes here: the famous part is done.
    djSegmentRef.current = null;
    // The track genuinely finished: this is a completion, not a skip.
    closePlay("complete");

    // In a listening party the room advances as one. This client reports the
    // ending and waits for the committed state; it never picks the next song.
    if (!local && isJamControlled()) {
      const endedTrackId = currentTrackRef.current?.id;
      if (endedTrackId) jamBridge.ended?.(endedTrackId);
      return;
    }

    // Sleep timer: "End of song" pauses here and never advances the queue.
    if (sleepAtEndOfSongRef.current) {
      sleepAtEndOfSongRef.current = false;
      setSleepAtEndOfSong(false);
      try {
        ytPlayerRef.current?.pauseVideo();
      } catch { /* player not ready */ }
      cancelCrossfadeFade();
      setIsPlaying(false);
      setSleepTimerNotice("Sleep timer ended");
      return;
    }

    if (local) {
      if (!nativeEngineRef.current?.ownsLocalQueue() || ytPlayerRef.current !== nativeEngineRef.current) {
        await advanceOffline(1, true);
      }
      return;
    }

    // Every path below is an automatic advance: the incoming song fades in
    // (when crossfade is on) instead of starting at full volume.
    autoAdvanceRef.current = true;

    if (isRepeatRef.current) {
      // DJ Mode repeat = replay the famous part, not the whole track.
      if (getActiveTransition(crossfadeRef.current)?.kind === "dj" && currentTrackRef.current) {
        playTrackRef.current(currentTrackRef.current);
        return;
      }
      if (ytPlayerRef.current?.seekTo && ytPlayerRef.current?.playVideo) {
        try {
          ytPlayerRef.current.seekTo(0, true);
          ytPlayerRef.current.playVideo();
          setIsPlaying(true);
          autoAdvanceRef.current = false;
          beginFadeIn();
        } catch {
          if (currentTrackRef.current) playTrackRef.current(currentTrackRef.current);
        }
      } else if (currentTrackRef.current) {
        playTrackRef.current(currentTrackRef.current);
      }
      return;
    }

    const currentQueue = queueRef.current;
    if (currentQueue.length === 0) return;

    if (isShuffleRef.current) {
      let nextIndex: number;
      if (shuffleQueueRef.current) {
        // Shuffle Play already randomized the queue, so advance through that
        // order (wrapping at the end) instead of picking again at random.
        const queuedIndex = currentIndexRef.current;
        const fallbackIndex = currentQueue.findIndex(
          (song) => song.id === currentTrackRef.current?.id,
        );
        const startIndex =
          queuedIndex >= 0 && queuedIndex < currentQueue.length
            ? queuedIndex
            : Math.max(0, fallbackIndex);
        nextIndex = (startIndex + 1) % currentQueue.length;
      } else {
        nextIndex = Math.floor(Math.random() * currentQueue.length);
      }
      currentIndexRef.current = nextIndex;
      setCurrentIndex(nextIndex);
      playTrackRef.current(
        currentQueue[nextIndex],
        undefined,
        shuffleQueueRef.current
          ? { appendSimilar: false, context: "continue" }
          : { context: "continue" },
      );
      return;
    }

    const currentSong = currentTrackRef.current;
    const currentIdx = currentQueue.findIndex((s) => s.id === currentSong?.id);

    // DJ Mix: like a real DJ picking the next record, pull the track that
    // best matches the current one (same artist/album/genre/language) to
    // the front of the remaining queue instead of blindly taking the next.
    const activeTransition = getActiveTransition(crossfadeRef.current);
    const djIntroSkip =
      activeTransition?.kind === "dj" ? activeTransition.introSkipSeconds : 0;
    let effectiveQueue = currentQueue;
    if (activeTransition?.kind === "dj" && currentSong && currentIdx >= 0) {
      const remaining = currentQueue.slice(currentIdx + 1);
      if (remaining.length > 1) {
        const best = getSimilarSongs(currentSong, remaining)[0];
        if (best && best.id !== remaining[0]?.id) {
          effectiveQueue = [
            ...currentQueue.slice(0, currentIdx + 1),
            best,
            ...remaining.filter((t) => t.id !== best.id),
          ];
          queueRef.current = effectiveQueue;
          setQueue(effectiveQueue);
        }
      }
    }
    const nextSong = effectiveQueue[currentIdx + 1];

    if (nextSong) {
      setCurrentIndex(currentIdx + 1);
      playTrackRef.current(nextSong, undefined, {
        startSeconds: djIntroSkip > 0 ? djIntroSkip : undefined,
        // Natural advance: same context, so the upcoming tail is untouched.
        context: "continue",
      });
    } else if (currentSong) {
      // Data saver keeps the queue finite; only loop what the user already has.
      const similar = getActiveDataMode() === "low" ? [] : await fetchSimilarTracks(currentSong);
      if (similar.length > 0) {
        const extendedQueue = [...currentQueue, ...similar];
        setQueue(extendedQueue);
        setCurrentIndex(currentQueue.length);
        playTrackRef.current(similar[0], undefined, {
          startSeconds: djIntroSkip > 0 ? djIntroSkip : undefined,
          // The queue was just extended, so do not fetch again.
          appendSimilar: false,
          context: "continue",
        });
      } else {
        // Reshuffle current queue as infinite fallback
        const reshuffled = [...currentQueue].sort(() => Math.random() - 0.5);
        setQueue(reshuffled);
        setCurrentIndex(0);
        playTrackRef.current(reshuffled[0], undefined, { context: "continue" });
      }
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!videoHostRef.current && hiddenHostRef.current) {
      const host = document.createElement("div");
      host.id = "yt-audio-player-host";
      host.style.cssText = "width:100%;height:100%;";
      hiddenHostRef.current.appendChild(host);
      videoHostRef.current = host;
    }

    const initPlayer = () => {
      if (!window.YT || !window.YT.Player) return;
      if (ytRealRef.current) return;

      try {
        const created = new window.YT.Player("yt-audio-player-host", {
          height: "100",
          width: "100",
          playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            modestbranding: 1,
            playsinline: 1,
            origin: typeof window !== "undefined" ? window.location.origin : "",
          },
          events: {
            onReady: () => {
              try {
                if (ytRealRef.current) {
                  ytRealRef.current.setVolume(Math.round(volumeRef.current * 100 * gainRef.current));
                  if (isMutedRef.current) ytRealRef.current.mute?.();
                  const rates = ytRealRef.current.getAvailablePlaybackRates();
                  if (Array.isArray(rates) && rates.length > 0) {
                    setAvailableRates(rates);
                  }
                  applyAudioQuality();
                }
              } catch {}
            },
            onStateChange: (event: { data: number }) => {
              // Ignore the iframe's events while a downloaded song plays through <audio>.
              if (ytPlayerRef.current !== ytRealRef.current) return;
              // YT.PlayerState: -1 = unstarted, 0 = ended, 1 = playing, 2 = paused, 3 = buffering, 5 = cued
              if (event.data === 1) {
                setIsPlaying(true);
              } else if (event.data === 2) {
                setIsPlaying(false);
              } else if (event.data === 0) {
                setIsPlaying(false);
                handleSongEndRef.current();
              }
            },
          },
        });
        ytRealRef.current = created;
        // Don't steal the active engine if a downloaded song or the native
        // Android player is already playing.
        if (
          ytPlayerRef.current !== audioPlayerRef.current &&
          ytPlayerRef.current !== nativeEngineRef.current
        ) {
          ytPlayerRef.current = created;
        }
      } catch (e) {
        console.error("Error creating YT Player:", e);
      }
    };

    if (window.YT && window.YT.Player) {
      initPlayer();
    } else {
      window.onYouTubeIframeAPIReady = initPlayer;
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const tag = document.createElement("script");
        tag.src = "https://www.youtube.com/iframe_api";
        const first = document.getElementsByTagName("script")[0];
        first.parentNode?.insertBefore(tag, first);
      }
    }

    return () => {
      if (timeUpdateInterval.current) {
        clearInterval(timeUpdateInterval.current);
        timeUpdateInterval.current = null;
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the latest handleSongEnd reachable from long-lived listeners.
  useEffect(() => {
    handleSongEndRef.current = handleSongEnd;
  });

  // <audio> engine for downloaded songs (works with no network at all).
  useEffect(() => {
    const audio = new Audio();
    audio.preload = "auto";
    audioElRef.current = audio;
    audioPlayerRef.current = createAudioPlayer(audio);

    const active = () => ytPlayerRef.current === audioPlayerRef.current;
    const onPlay = () => active() && setIsPlaying(true);
    const onPause = () => active() && !audio.ended && setIsPlaying(false);
    const onEnded = () => {
      if (!active()) return;
      setIsPlaying(false);
      handleSongEndRef.current();
    };
    const onError = () => {
      if (!active()) return;
      setIsPlaying(false);
      if (localQueueRef.current || isConnectivityOffline()) {
        const id = currentTrackRef.current?.id;
        if (id) {
          badLocalIds.current.add(id);
          downloadManager.reportUnreadable(id);
        }
        void advanceOfflineRef.current(1, true, true);
      }
      setPlaybackError("This downloaded file can't be played. Remove it and download again.");
    };
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    return () => {
      audio.pause();
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      if (audioObjectUrlRef.current) URL.revokeObjectURL(audioObjectUrlRef.current);
    };
  }, []);

  // Android Tauri shell: native Media3 foreground playback engine. The hidden
  // YouTube iframe remains available as video-mode/fallback engine, while
  // streaming audio goes through ExoPlayer so it survives backgrounding and
  // exposes working notification/lock-screen controls.
  useEffect(() => {
    if (!isTauriAndroid()) return;
    const engine = createNativeAudioEngine({
      onState: (state) => {
        if (ytPlayerRef.current !== engine) return;
        setNativeSwipe(previous => {
          if (!state.localQueue) return null;
          if (previous && previous.from === state.localTrackId &&
              previous.prev === state.localPreviousId && previous.next === state.localNextId) return previous;
          return { from: state.localTrackId, prev: state.localPreviousId, next: state.localNextId };
        });
        for (const id of state.failedLocalIds ?? []) {
          badLocalIds.current.add(id);
          downloadManager.reportUnreadable(id);
        }
        if (state.localTrackId && state.localTrackId !== currentTrackRef.current?.id) {
          const index = queueRef.current.findIndex(track => track.id === state.localTrackId);
          if (index >= 0) {
            const track = queueRef.current[index];
            // Media3's AUTO transition (1) marks a completed item, even when
            // the WebView only sees the update after returning to foreground.
            closePlay(state.localTransitionReason === 1 ? "complete" : "skip");
            currentIndexRef.current = index;
            currentTrackRef.current = track;
            nativeDownloadIdRef.current = isLocalTrack(track) ? null : track.id;
            setCurrentTrack(track);
            setCurrentIndex(index);
            setCurrentTime(state.currentTime);
            setDuration(state.duration || track.duration || 0);
            playheadRef.current = state.currentTime;
            startPlayContext(track);
          }
        }
        setIsPlaying(state.isPlaying);
        if (Number.isFinite(state.currentTime) && state.currentTime >= 0) {
          if (state.duration > 0) {
            setDuration(state.duration);
            setPlaybackClock({ currentTime: state.currentTime, duration: state.duration });
            const id = nativeDownloadIdRef.current;
            if (id && id === currentTrackRef.current?.id && state.status !== "loading") {
              downloadManager.notePlaybackDuration(id, state.duration);
            }
          } else {
            setPlaybackClock({ currentTime: state.currentTime });
          }
        }
      },
      onEnded: () => {
        if (ytPlayerRef.current !== engine) return;
        setIsPlaying(false);
        handleSongEndRef.current();
      },
      onNext: () => {
        nativeNextRef.current?.();
      },
      onPrevious: () => {
        nativePrevRef.current?.();
      },
      onError: (message) => {
        if (ytPlayerRef.current !== engine) return;
        if (localQueueRef.current || isConnectivityOffline()) {
          const id = currentTrackRef.current?.id;
          if (id && !engine.ownsLocalQueue()) {
            badLocalIds.current.add(id);
            downloadManager.reportUnreadable(id);
          }
          setIsPlaying(false);
          setPlaybackError(message || "A local file could not be played.");
          if (!engine.ownsLocalQueue()) void advanceOfflineRef.current(1, true, true);
          return;
        }
        // Graceful fallback: if the native stream cannot start (for example a
        // transient network failure or an older APK without the native
        // plugins), keep the song playable through the existing YouTube iframe
        // path instead of leaving the player dead.
        const track = currentTrackRef.current;
        const videoId = track
          ? isValidVideoId(track.youtubeId)
            ? track.youtubeId
            : isValidVideoId(track.id)
              ? track.id
              : null
          : null;
        const yt = ytRealRef.current;
        if (track && videoId && yt?.loadVideoById) {
          try {
            const position = engine.getCurrentTime() || playheadRef.current || 0;
            engine.pauseVideo();
            ytPlayerRef.current = yt;
            yt.loadVideoById({ videoId, startSeconds: position });
            if (!isMutedRef.current) {
              yt.unMute?.();
              yt.setVolume?.(Math.round(volumeRef.current * 100 * gainRef.current));
            } else {
              yt.mute?.();
            }
            yt.playVideo();
            // Keep a short visible note so a failed background player is never
            // silent. The in-app player still plays the song.
            setPlaybackError(`Background player failed: ${message || "unknown error"}`);
            setIsPlaying(true);
            console.warn("[NativeAudio] Falling back to YouTube iframe:", message);
            return;
          } catch {
            /* fall through to the visible error */
          }
        }
        setIsPlaying(false);
        setPlaybackError(message || "Native playback failed. Please retry.");
      },
    });
    nativeEngineRef.current = engine;
    if (!ytPlayerRef.current || ytPlayerRef.current === ytRealRef.current) {
      ytPlayerRef.current = engine;
    }
    return () => {
      engine.destroy();
      if (nativeEngineRef.current === engine) nativeEngineRef.current = null;
      if (ytPlayerRef.current === engine) ytPlayerRef.current = null;
    };
  }, []);

  // Switching video mode on Android hands the current song between ExoPlayer
  // (audio only) and the visible YouTube iframe (video), keeping the playhead.
  useEffect(() => {
    const wasVideoMode = prevVideoModeRef.current;
    prevVideoModeRef.current = videoMode;
    if (wasVideoMode === videoMode) return;
    const native = nativeEngineRef.current;
    const yt = ytRealRef.current;
    const track = currentTrackRef.current;
    if (!native || !yt || !track) return;
    const videoId = isValidVideoId(track.youtubeId)
      ? track.youtubeId
      : isValidVideoId(track.id)
        ? track.id
        : null;
    if (!videoId) return;
    const offline =
      isDownloadTestTrack(track) ||
      offlineIdsRef.current.has(track.id) ||
      downloadManager.hasCompleted(track.id);
    if (offline) return;

    if (videoMode && ytPlayerRef.current === native) {
      const position = native.getCurrentTime() || playheadRef.current || 0;
      const wasPlaying = isPlayingRef.current;
      native.pauseVideo();
      ytPlayerRef.current = yt;
      try {
        yt.loadVideoById({ videoId, startSeconds: position });
        if (wasPlaying) {
          yt.unMute?.();
          yt.setVolume?.(Math.round(volumeRef.current * 100 * gainRef.current));
          yt.playVideo();
        }
      } catch {
        /* iframe not ready */
      }
    } else if (!videoMode && ytPlayerRef.current === yt) {
      const position = yt.getCurrentTime() || playheadRef.current || 0;
      const wasPlaying = isPlayingRef.current;
      try {
        yt.pauseVideo();
      } catch {
        /* iframe not ready */
      }
      ytPlayerRef.current = native;
      native.loadNativeTrack({
        videoId,
        startSeconds: position,
        autoplay: wasPlaying,
        title: track.title,
        artist: track.artist,
        album: track.album,
        artworkUrl: resolveNativeArtworkUrl(track, videoId),
        quality: getActiveAudioQuality(),
      });
    }
  }, [videoMode]);

  // ── 4. Time tracker (poll getCurrentTime() every 250ms only while playing) ──
  useEffect(() => {
    if (isPlaying) {
      timeUpdateInterval.current = setInterval(() => {
        if (ytPlayerRef.current?.getCurrentTime) {
          try {
            const time = ytPlayerRef.current.getCurrentTime() || 0;
            const dur = ytPlayerRef.current.getDuration() || currentTrackRef.current?.duration || 0;
            // Live values live in the external clock: only components that
            // actually draw progress re-render on this tick.
            setPlaybackClock({ currentTime: time, duration: dur });

            // Position the play instance will be closed with.
            if (playCtxRef.current) {
              const ctx = playCtxRef.current;
              const delta = time - ctx.lastTickPosition;
              // A normal 250ms tick advances by a fraction of a second; a seek
              // (or a resumed tab) produces a jump that must not count as time
              // genuinely listened to.
              if (delta > 0 && delta < 2) ctx.listenedSeconds += delta;
              ctx.lastTickPosition = time;
              ctx.lastPosition = time;
              if (dur > 0) ctx.duration = dur;
            }

            playheadRef.current = time;

            // Podcast episodes save their own progress, separate from songs.
            const podcastTrack = currentTrackRef.current;
            if (
              podcastTrack?.isPodcast &&
              Date.now() - podcastProgressSavedAtRef.current >= 4000
            ) {
              podcastProgressSavedAtRef.current = Date.now();
              savePodcastProgressRef.current(podcastTrack, time, true);
            }

            // DJ Mode: famous-part segment. Lazily create it if DJ was turned
            // on mid-song, then at the segment end jump to the next track
            // (the 3s fade-out has just finished, next fades in over 3s).
            const transition = getActiveTransition(crossfadeRef.current);
            if (transition?.kind === "dj" && currentTrackRef.current) {
              if (djSegmentRef.current?.trackId !== currentTrackRef.current.id) {
                const start = Math.max(0, time);
                djSegmentRef.current = {
                  trackId: currentTrackRef.current.id,
                  start,
                  end: getDjSegmentEnd(dur || 0, start),
                };
              }
              const seg = djSegmentRef.current;
              // Only a real mid-track cut; a segment ending at the track end
              // lets the natural ended event drive the transition.
              if (seg && dur > 0 && seg.end < dur - 5 && time >= seg.end - 0.3) {
                djSegmentRef.current = null;
                handleSongEndRef.current();
                return;
              }
            } else if (transition?.kind !== "dj") {
              djSegmentRef.current = null;
            }

            // Transition: enter the fade-out zone — the 50 ms gain loop takes
            // over the volume from here until the track/segment ends.
            if (transition) {
              const seg = djSegmentRef.current;
              const effectiveEnd =
                transition.kind === "dj" && seg ? seg.end : dur;
              if (
                dur > transition.fadeOutSeconds + 4 &&
                effectiveEnd - time <= transition.fadeOutSeconds &&
                effectiveEnd - time >= -1
              ) {
                ensureGainLoop();
              }
            }

            // Queue + position: throttled to one write per ~5 s while playing.
            persistQueueRef.current(false);

            // Persist position every 5s while playing
            if (currentTrackRef.current && typeof window !== "undefined") {
              lsSet(
                "lastPlayedSong",
                JSON.stringify({
                  song: currentTrackRef.current,
                  position: time,
                  timestamp: Date.now(),
                })
              );
            }
          } catch { /* player state transition */ }
        }
      }, PLAYBACK_TICK_MS);
    } else {
      if (timeUpdateInterval.current) {
        clearInterval(timeUpdateInterval.current);
        timeUpdateInterval.current = null;
      }
    }
    return () => {
      if (timeUpdateInterval.current) {
        clearInterval(timeUpdateInterval.current);
        timeUpdateInterval.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ensureGainLoop only touches refs
  }, [isPlaying]);

  // ── Sleep timer: single 1-second interval, deadline read from ref ──────────
  const sleepTimerActive = sleepEndsAt !== null;

  useEffect(() => {
    if (!sleepTimerActive) return;

    const tick = () => {
      const deadline = sleepEndsAtRef.current;
      if (deadline === null) return;
      const remainingMs = deadline - Date.now();

      if (remainingMs <= 0) {
        sleepEndsAtRef.current = null;
        setSleepEndsAt(null);
        setSleepRemainingSeconds(0);
        try {
          ytPlayerRef.current?.pauseVideo();
        } catch { /* player not ready */ }
        cancelCrossfadeFade();
        setIsPlaying(false);
        setSleepTimerNotice("Sleep timer ended");
        return;
      }

      setSleepRemainingSeconds(Math.ceil(remainingMs / 1000));
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cancelCrossfadeFade only touches refs
  }, [sleepTimerActive]);

  // Auto-hide the "Sleep timer ended" notice after a few seconds.
  useEffect(() => {
    if (!sleepTimerNotice) return;
    const timeout = setTimeout(() => setSleepTimerNotice(null), 4000);
    return () => clearTimeout(timeout);
  }, [sleepTimerNotice]);

  const selectSleepTimer = (option: SleepTimerOption) => {
    setSleepTimerNotice(null);

    if (option.seconds === null) {
      // End of song is mutually exclusive with the timed countdown.
      sleepEndsAtRef.current = null;
      setSleepEndsAt(null);
      setSleepRemainingSeconds(0);
      sleepAtEndOfSongRef.current = true;
      setSleepAtEndOfSong(true);
      return;
    }

    const now = Date.now();
    const current = sleepEndsAtRef.current;
    const base = current !== null && current > now ? current : now;
    const next = base + option.seconds * 1000;

    sleepEndsAtRef.current = next;
    setSleepEndsAt(next);
    setSleepRemainingSeconds(Math.ceil((next - now) / 1000));
    sleepAtEndOfSongRef.current = false;
    setSleepAtEndOfSong(false);
  };

  const cancelSleepTimer = () => {
    sleepEndsAtRef.current = null;
    sleepAtEndOfSongRef.current = false;
    setSleepEndsAt(null);
    setSleepAtEndOfSong(false);
    setSleepRemainingSeconds(0);
    setSleepTimerNotice(null);
  };

  // ── Playback actions ───────────────────────────────────────────────────────
  // ── Live radio actions ───────────────────────────────────────────────────
  // Song and radio are mutually exclusive transports: starting radio pauses
  // the song engine, and starting a song closes radio. Nothing else about the
  // song transport changes.
  const haltRadioForSong = () => {
    if (!radioStationRef.current && radioStatusRef.current === "idle") return;
    radioEngineRef.current?.stop();
    radioStationRef.current = null;
    radioStatusRef.current = "idle";
    setRadioStation(null);
    setRadioStatus("idle");
    setRadioError(null);
    radioClockReset();
  };

  const playRadioStation = (station: RadioStation) => {
    const ytPlayer = ytPlayerRef.current;
    if (ytPlayer) {
      try {
        ytPlayer.pauseVideo();
      } catch {
        /* player not ready */
      }
    }
    cancelCrossfadeFade();
    stopGainLoop();
    gainRef.current = 1;
    setIsPlaying(false);
    setPlaybackError(null);

    const engine = radioEngineRef.current;
    const status = radioStatusRef.current;
    const sameActive =
      radioStationRef.current?.id === station.id &&
      (status === "playing" || status === "connecting" || status === "reconnecting" || status === "paused");
    if (!sameActive) {
      radioClockReset();
      radioStationRef.current = station;
      radioStatusRef.current = "connecting";
      setRadioStation(station);
      setRadioStatus("connecting");
      setRadioError(null);
    }
    if (engine) engine.play(station);
  };

  const toggleRadioPlay = () => {
    const engine = radioEngineRef.current;
    if (!engine || !radioStationRef.current) return;
    const status = radioStatusRef.current;
    if (status === "playing" || status === "connecting" || status === "reconnecting") {
      engine.pause();
    } else {
      // paused, error, ... -> start / resume the same station
      engine.resume();
    }
  };

  const retryRadio = () => {
    radioEngineRef.current?.retry();
  };

  const stopRadio = () => {
    haltRadioForSong();
  };

  // Next for live radio: play a neighbouring station (same country / language
  // from the radio pool). It never starts a song.
  const nextRadioBusyRef = useRef(false);
  const playNextRadio = () => {
    const current = radioStationRef.current;
    if (!current || nextRadioBusyRef.current) return;
    nextRadioBusyRef.current = true;
    void import("@/lib/radio/nextStation")
      .then(({ findNextRadioStation }) => findNextRadioStation(current))
      .then((next) => {
        if (!next) return;
        if (radioStationRef.current?.id !== current.id) return;
        playRadioStation(next);
      })
      .catch(() => {})
      .finally(() => {
        nextRadioBusyRef.current = false;
      });
  };

  // Chrome, Brave and Safari only start audio inside a user gesture. Every
  // start that comes from a tap goes through here, so the iframe is unmuted
  // and told to play in the same task as the tap.
  const startFromGesture = () => {
    const player = ytPlayerRef.current;
    if (!player) return;
    try {
      if (!isMutedRef.current) {
        player.unMute?.();
        // Respect an in-progress crossfade gain (0 during a fade-in).
        player.setVolume?.(Math.round(volumeRef.current * 100 * gainRef.current));
      } else {
        player.mute?.();
      }
      player.playVideo();
    } catch { /* player not ready */ }
  };

  const playTrack = async (
    track: Track,
    newQueue?: Track[],
    options?: PlayTrackOptions,
  ) => {
    const request = ++playRequestRef.current;
    const offline = isConnectivityOffline();
    let localOnly = offline || (options?.context === "continue" && localQueueRef.current) ||
      (options?.appendSimilar === false && (newQueue ?? queueRef.current).length > 0 &&
        (newQueue ?? queueRef.current).every(item => offlineIdsRef.current.has(item.id) || isLocalTrack(item)));
    // Starting a song always closes live radio first (radio is a separate
    // transport and its history never mixes with song history).
    haltRadioForSong();
    // Picking a song while in a party shares it with everyone, not just this
    // device. The local play still runs so the tap feels immediate.
    const mediaStoreTrack = isLocalTrack(track);
    const contentUri = getTrackContentUri(track);
    if (!localOnly && shouldForwardToJam() && !mediaStoreTrack && !options?.remote && jamBridge.selectTrack) {
      jamBridge.selectTrack(track);
    }
    if (mediaStoreTrack && (!contentUri || !nativeEngineRef.current)) {
      setPlaybackError("This local song is unavailable. Check music access and rescan Local Music.");
      return;
    }
    const isTestTrack = isDownloadTestTrack(track);
    // Automatic advances (natural track end) fade in; manual plays/skips
    // start instantly at the user's volume and cancel any running fade.
    const isAutoAdvance = autoAdvanceRef.current;
    autoAdvanceRef.current = false;
    if (!isAutoAdvance) {
      fadeInRef.current = null;
      stopGainLoop();
      gainRef.current = 1;
    }
    const localRecord = offlineIdsRef.current.has(track.id) || downloadManager.hasCompleted(track.id);
    let audioSrc: string | null = null;
    let audioSrcIsObjectUrl = false;
    let localBlob: Blob | null = null;

    // Prefer real stored bytes. This read works with no network at all.
    if (!contentUri && (localRecord || localOnly || !downloadManager.isReady())) {
      try {
        const blob = options?.localBlob ?? await getOfflineAudio(track.id);
        if (playRequestRef.current !== request) return;
        if (blob) {
          localBlob = blob;
          audioSrc = URL.createObjectURL(blob);
          audioSrcIsObjectUrl = true;
        }
      } catch {
        audioSrc = null;
      }
    }
    if (playRequestRef.current !== request) return;
    localOnly ||= isConnectivityOffline();

    // Bundled test tracks can stream from their local file before download.
    if (!audioSrc && isTestTrack && !localOnly) {
      const source = resolveDownloadSource(track);
      if (source && (typeof navigator === "undefined" || navigator.onLine !== false)) {
        audioSrc = source.url;
      }
    }

    if (!audioSrc && !contentUri && (isTestTrack || localRecord || localOnly)) {
      setIsPlaying(false);
      setPlaybackError(
        localOnly
          ? "You are offline and this song is not downloaded. Reconnect or download it first."
          : "This download is missing or unreadable. Remove it and download again.",
      );
      return;
    }

    // A streaming videoId is only needed when there is no local audio file.
    const candidateId = track.youtubeId || (isValidVideoId(track.id) ? track.id : undefined);
    if (!contentUri && !audioSrc && !isValidVideoId(candidateId)) {
      console.warn(`[Player] Invalid or missing videoId for song "${track.title}" (id: ${track.id}, youtubeId: ${track.youtubeId}).`);
      setIsPlaying(false);
      setPlaybackError("This song has no playable audio source.");
      return;
    }
    nativeDownloadIdRef.current = null;
    localQueueRef.current = localOnly;
    setPlaybackError(null);

    // Keep richer metadata for the same song. Downloads views can reconstruct a
    // reduced Track from IndexedDB; merging prevents artwork from switching
    // between a YouTube thumbnail and coverUrl for the same playing song.
    const previous = currentTrackRef.current;
    const playbackTrack: Track =
      previous?.id === track.id
        ? {
            ...previous,
            ...track,
            youtubeId: track.youtubeId ?? previous.youtubeId,
            coverUrl: track.coverUrl || previous.coverUrl,
            artistId: track.artistId ?? previous.artistId,
            isPodcast: track.isPodcast ?? previous.isPodcast,
            podcastShowId: track.podcastShowId ?? previous.podcastShowId,
            podcastShowTitle: track.podcastShowTitle ?? previous.podcastShowTitle,
            podcastShowThumbnail: track.podcastShowThumbnail ?? previous.podcastShowThumbnail,
            podcastAuthor: track.podcastAuthor ?? previous.podcastAuthor,
            podcastMeta: track.podcastMeta ?? previous.podcastMeta,
          }
        : track;

    // Every new song starts in thumbnail mode; video is opt-in from the player.
    if (previous?.id !== playbackTrack.id) setVideoMode(false);

    // Signal bookkeeping only: closing the previous play and opening this one
    // changes no playback or queue state.
    startPlayContext(playbackTrack);

    // DJ Mode: every track starts at its famous part (hook), unless the
    // caller asked for a specific offset. Other modes start from the top.
    const djActive = getActiveTransition(crossfadeRef.current)?.kind === "dj";
    const startOffset = Math.max(
      0,
      options?.startSeconds !== undefined
        ? options.startSeconds
        : djActive
          ? getDjSegmentStart(playbackTrack.duration || 0)
          : 0,
    );
    // Never skip past most of a very short track.
    const safeStartOffset =
      playbackTrack.duration > 20 ? Math.min(startOffset, playbackTrack.duration - 10) : 0;
    djSegmentRef.current = djActive
      ? {
          trackId: playbackTrack.id,
          start: safeStartOffset,
          end: getDjSegmentEnd(playbackTrack.duration || 0, safeStartOffset),
        }
      : null;

    currentTrackRef.current = playbackTrack;
    setCurrentTrack(playbackTrack);
    setCurrentTime(safeStartOffset);
    playheadRef.current = safeStartOffset;
    cuedTrackIdRef.current = null;
    setDuration(playbackTrack.duration || 0);
    setPlaybackClock({
      currentTime: safeStartOffset,
      duration: playbackTrack.duration || 0,
    });

    let activeQueue = newQueue ? [...newQueue] : queueRef.current;
    if (localOnly) {
      activeQueue = activeQueue.filter(item => offlineIdsRef.current.has(item.id) || isLocalTrack(item));
      if (!activeQueue.some(item => item.id === track.id)) activeQueue = [playbackTrack, ...activeQueue];
      if (newQueue && isShuffleRef.current && !options?.shuffleOrder && !nativeEngineRef.current) {
        activeQueue = [playbackTrack, ...randomizedQueue(activeQueue.filter(item => item.id !== track.id))];
      }
      if (options?.context !== "continue") {
        const members = new Set(activeQueue.map(item => item.id));
        offlineOrderRef.current = (options?.originalOrder ?? newQueue ?? activeQueue).filter(item => members.has(item.id));
      }
      newQueue = activeQueue;
    }
    if (newQueue) {
      const idx = newQueue.findIndex((t) => t.id === track.id);
      currentIndexRef.current = idx !== -1 ? idx : 0;
      setCurrentIndex(currentIndexRef.current);
      // Mirror the new queue immediately so Smart Queue sees the new context
      // instead of the queue that is about to be replaced.
      queueRef.current = activeQueue;
      setQueue(activeQueue);
      // A plain queue replacement disables the "queue is shuffled" mode;
      // Shuffle Play opts back in explicitly via shuffleOrder.
      if (!options?.shuffleOrder) shuffleQueueRef.current = false;
    } else if (queueRef.current[currentIndexRef.current]?.id !== playbackTrack.id) {
      // Same queue, different song (e.g. picked from a list): move the index so
      // next/previous follow the list, not the song that used to play.
      const existingIdx = queueRef.current.findIndex((t) => t.id === playbackTrack.id);
      if (existingIdx !== -1) {
        currentIndexRef.current = existingIdx;
        setCurrentIndex(existingIdx);
      }
    }

    // Feed the profile refill gate: newest play first, capped at three.
    recentPlayIdsRef.current = [
      playbackTrack.id,
      ...recentPlayIdsRef.current.filter((id) => id !== playbackTrack.id),
    ].slice(0, 3);

    // Test fixtures stay isolated from recommendations and repair queues.
    const canUseSmartQueue =
      options?.appendSimilar !== false &&
      !localOnly &&
      getActiveDataMode() !== "low" &&
      // A Shuffle Play queue stays exactly the randomized playlist; incidental
      // plays must not append Smart Queue recommendations to it.
      !shuffleQueueRef.current &&
      !isTestTrack &&
      !mediaStoreTrack &&
      !playbackTrack.isPodcast &&
      typeof navigator !== "undefined" &&
      navigator.onLine !== false;

    if (canUseSmartQueue) {
      const context = options?.context ?? "new";

      if (context === "continue") {
        // Same context: never rewrite the upcoming automatic tail, only prune
        // junk already sitting in it. No network call is needed for that.
        setQueue((prevQueue) => {
          const playIdx = prevQueue.findIndex((t) => t.id === playbackTrack.id);
          if (playIdx < 0) return prevQueue;
          const head = prevQueue.slice(0, playIdx + 1);
          const tail = prevQueue.slice(playIdx + 1);
          const cleaned = tail.filter((item) => !isAutoQueueItem(item) || !isJunkItem(item));
          return cleaned.length === tail.length ? prevQueue : [...head, ...cleaned];
        });
        requestProfileRefill(track);
      } else {
        // New context: rebuild the automatic tail seed-first, but keep manual
        // and legacy items (the listener's own queue) untouched.
        void fetchSimilarTracks(track).then((ordered) => {
          if (ordered.length > 0) {
            setQueue((prevQueue) => {
              const playIdx = prevQueue.findIndex((t) => t.id === playbackTrack.id);
              const inQueue = playIdx >= 0;
              const head = inQueue ? prevQueue.slice(0, playIdx + 1) : [...prevQueue];
              const tail = inQueue ? prevQueue.slice(playIdx + 1) : [];
              const kept = tail.filter((item) => !isAutoQueueItem(item));
              const keptIds = new Set(kept.map((item) => item.id));
              const fresh = ordered.filter((item) => !keptIds.has(item.id));
              return [...head, ...kept, ...fresh];
            });
          }
          // Refill after the list is in place so it is not immediately undone.
          requestProfileRefill(track);
        });
      }
    }

    setIsResolving(true);
    try {
      // Downloaded on this device? Play the stored audio, no network needed.
      const audioEl = audioElRef.current;
      const nativeForLocal = nativeEngineRef.current;
      if (nativeForLocal && (contentUri || (audioSrc && localBlob && nativeForLocal.supportsLocalBlobs() && (localOnly || !videoModeRef.current)))) {
        // Android shell: downloaded songs also go through ExoPlayer from a
        // local file, so offline playback keeps working in the background and
        // gets the same media notification/lock-screen controls.
        try {
          ytRealRef.current?.pauseVideo();
        } catch { /* iframe not ready */ }
        try {
          audioEl?.pause();
        } catch { /* audio not ready */ }
        ytPlayerRef.current = nativeForLocal;
        nativeDownloadIdRef.current = localBlob && !contentUri ? track.id : null;
        if (audioSrc && audioSrcIsObjectUrl) URL.revokeObjectURL(audioSrc);
        nativeForLocal.loadNativeTrack({
          videoId: candidateId || track.id,
          startSeconds: safeStartOffset,
          autoplay: true,
          title: playbackTrack.title,
          artist: playbackTrack.artist,
          album: playbackTrack.album,
          artworkUrl: resolveNativeArtworkUrl(playbackTrack, candidateId),
          quality: getActiveAudioQuality(),
          localBlob: localBlob ?? undefined,
          localKey: track.id,
          contentUri: contentUri ?? undefined,
          localQueue: localOnly ? {
            selected: track.id,
            options: { shuffle: isShuffleRef.current && !options?.shuffleOrder, repeat: offlineRepeat(), sleep: sleepAtEndOfSongRef.current },
            items: activeQueue.map(item => ({
              id: item.id, title: item.title, artist: item.artist, album: item.album,
              uri: getTrackContentUri(item) ?? undefined,
              artworkUri: item.coverUrl.startsWith("content://") ? item.coverUrl : undefined,
              audio: async () => {
                const record = await audioStorage.get(item.id);
                if (!record) return null;
                const copy = record.publicStorage;
                return {
                  blob: record.blob, artwork: record.localArtwork, key: `${item.id}:${record.savedAt}:${record.blob.size}`,
                  published: copy?.status === "published" && copy.uri && copy.bytes ? { uri: copy.uri, bytes: copy.bytes } : undefined,
                };
              },
            })),
          } : undefined,
        });
        setIsPlaying(true);
        if (isAutoAdvance) beginFadeIn();
      } else if (audioSrc && audioEl && audioPlayerRef.current) {
        try {
          ytRealRef.current?.pauseVideo();
        } catch { /* iframe not ready */ }
        if (ytPlayerRef.current === nativeEngineRef.current) {
          nativeEngineRef.current?.pauseVideo();
        }
        ytPlayerRef.current = audioPlayerRef.current;
        if (audioObjectUrlRef.current) URL.revokeObjectURL(audioObjectUrlRef.current);
        audioObjectUrlRef.current = audioSrcIsObjectUrl ? audioSrc : null;
        audioEl.src = audioSrc;
        if (safeStartOffset > 0) {
          try { audioEl.currentTime = safeStartOffset; } catch { /* metadata not ready */ }
        }
        audioEl.volume = isMuted ? 0 : volume;
        audioEl.playbackRate = playbackRate;
        audioPlayerRef.current.playVideo();
        setIsPlaying(true);
        if (isAutoAdvance) beginFadeIn();
      } else {
        // Hand control back to the YouTube player (stop any offline audio first).
        if (audioEl && ytPlayerRef.current === audioPlayerRef.current) {
          ytPlayerRef.current = ytRealRef.current ?? audioPlayerRef.current;
          audioEl.pause();
          audioEl.removeAttribute("src");
          audioEl.load();
          if (audioObjectUrlRef.current) {
            URL.revokeObjectURL(audioObjectUrlRef.current);
            audioObjectUrlRef.current = null;
          }
        }
        const native = nativeEngineRef.current;
        if (native && !videoModeRef.current) {
          // Android Tauri shell: stream through native Media3 ExoPlayer so audio
          // survives minimizing/locking and system notification controls work.
          try {
            ytRealRef.current?.pauseVideo();
          } catch { /* iframe not ready */ }
          ytPlayerRef.current = native;
          native.loadNativeTrack({
            videoId: candidateId as string,
            startSeconds: safeStartOffset,
            autoplay: true,
            title: playbackTrack.title,
            artist: playbackTrack.artist,
            album: playbackTrack.album,
            artworkUrl: resolveNativeArtworkUrl(playbackTrack, candidateId),
            quality: getActiveAudioQuality(),
          });
          setIsPlaying(true);
          if (isAutoAdvance) beginFadeIn();
        } else {
          if (native && ytPlayerRef.current === native) native.pauseVideo();
          const player =
            native && ytPlayerRef.current === native ? ytRealRef.current : ytPlayerRef.current;
          if (player?.loadVideoById) {
            ytPlayerRef.current = player;
            player.loadVideoById({ videoId: candidateId as string, startSeconds: safeStartOffset });
            startFromGesture();
            // A new load can reset the level, so re-request the saved preference.
            applyAudioQuality();
            setIsPlaying(true);
            if (isAutoAdvance) beginFadeIn();
          } else {
            setPlaybackError("The player is still loading. Try again in a moment.");
          }
        }
      }

      if (!isTestTrack && playbackTrack.isPodcast) {
        // Podcast episodes update ONLY the podcast Continue Listening card and
        // podcast history. Song history and radio state stay untouched.
        recordPodcastPlayed(playbackTrack, safeStartOffset);
        podcastProgressSavedAtRef.current = Date.now();
      } else {
        // Test fixtures never pollute listening history or recommendations.
        if (!localOnly && !isTestTrack && !mediaStoreTrack && user?.id) {
          void postLibrary({ action: "record_history", track: playbackTrack });
        }

        // Update recentlyPlayed in localStorage (zero login / local storage safe)
        if (!isTestTrack && typeof window !== "undefined") {
          try {
            const recent: Track[] = JSON.parse(
              localStorage.getItem("recentlyPlayed") || "[]"
            );
            const updated = [playbackTrack, ...recent.filter((s) => s.id !== playbackTrack.id)].slice(0, 6);
            localStorage.setItem("recentlyPlayed", JSON.stringify(updated));
            // Let the home page refresh its recommendation seeds in the same tab.
            window.dispatchEvent(new Event("storage"));
          } catch {}
        }
      }
    } catch (err) {
      console.error("Playback error:", err);
      setIsPlaying(false);
      setPlaybackError(err instanceof Error ? err.message : "Playback failed. Please retry.");
    } finally {
      setIsResolving(false);
    }
  };

  // Sync the latest playTrack into its ref every render. playTrack is a plain
  // function (not memoised), so it must not be a dependency — no dep array
  // means this runs after every render and the ref always holds the newest
  // closure for callbacks that call through playTrackRef.
  useEffect(() => {
    queueMicrotask(() => {
      playTrackRef.current = playTrack;
    });
  });

  // The playlist Shuffle action goes through the same playTrack/queue path as
  // Play. It only randomizes the queue first and enables the shared shuffle
  // state so every player control sees the same order.
  const playShuffledQueue = async (tracks: Track[]) => {
    if (tracks.length === 0) return;
    const shuffled = randomizedQueue(tracks);
    currentIndexRef.current = 0;
    shuffleQueueRef.current = true;
    isShuffleRef.current = true;
    setIsShuffle(true);
    await playTrack(shuffled[0], shuffled, {
      appendSimilar: false,
      shuffleOrder: true,
      originalOrder: tracks,
    });
  };

  // Native notification / headset next-prev buttons call these live handlers.
  useEffect(() => {
    nativeNextRef.current = () => {
      void nextTrack();
    };
    nativePrevRef.current = () => {
      prevTrack();
    };
  });

  const togglePlay = () => {
    // While live radio is on, the play/pause intent belongs to the stream.
    if (radioStationRef.current) {
      toggleRadioPlay();
      return;
    }
    if (!currentTrack) return;
    if (isLocalTrack(currentTrack) && (
      ytPlayerRef.current !== nativeEngineRef.current || !nativeEngineRef.current?.hasLoadedSource()
    )) {
      void playTrack(currentTrack, undefined, { startSeconds: savedPosition || playheadRef.current || 0 });
      return;
    }
    // A party shares one transport: report the same intent every member sees.
    if (shouldForwardToJam() && !isLocalTrack(currentTrack)) {
      jamBridge.intent?.({ type: isPlaying ? "pause" : "play" });
    }
    const player = ytPlayerRef.current;
    if (player) {
      if (isPlaying) {
        player.pauseVideo();
        cancelCrossfadeFade();
        setIsPlaying(false);
        // Pausing is a save point, including the exact playhead.
        persistQueueRef.current(true);
        if (currentTrack.isPodcast) {
          savePodcastProgressRef.current(currentTrack, playheadRef.current, true);
        }
      } else {
        const offlineCopy =
          offlineIdsRef.current.has(currentTrack.id) || downloadManager.hasCompleted(currentTrack.id);
        const nativeActive =
          !!nativeEngineRef.current && ytPlayerRef.current === nativeEngineRef.current;
        // Restored in the native shell but no source was cued yet (for example
        // restored from lastPlayedSong or a downloaded song): route through
        // playTrack so ExoPlayer gets a real source instead of a no-op play().
        if (nativeActive && !nativeEngineRef.current?.hasLoadedSource()) {
          void playTrack(currentTrack, undefined, {
            startSeconds: savedPosition > 0 ? savedPosition : playheadRef.current || 0,
          }).then(() => setSavedPosition(0));
          return;
        }
        if (savedPosition > 0) {
          if (
            !offlineCopy &&
            cuedTrackIdRef.current === currentTrack.id &&
            player?.seekTo
          ) {
            // Restored song is already cued: resume at the saved playhead.
            player.seekTo(savedPosition, true);
            startFromGesture();
            setCurrentTime(savedPosition);
            setPlaybackClock({ currentTime: savedPosition });
            setSavedPosition(0);
            playheadRef.current = savedPosition;
            setIsPlaying(true);
          } else {
            playTrack(currentTrack).then(() => {
              setTimeout(() => {
                const active = ytPlayerRef.current;
                if (active?.seekTo) {
                  active.seekTo(savedPosition, true);
                  setSavedPosition(0);
                }
              }, 500);
            });
          }
        } else if (offlineCopy && !(nativeActive && nativeDownloadIdRef.current === currentTrack.id) &&
          !(player === audioPlayerRef.current && audioObjectUrlRef.current)) {
          // A downloaded song that was restored but is not loaded in any engine.
          void playTrack(currentTrack, undefined, {
            startSeconds: savedPosition > 0 ? savedPosition : playheadRef.current || 0,
          }).then(() => setSavedPosition(0));
        } else {
          startFromGesture();
          setIsPlaying(true);
        }
      }
    } else if (!isPlaying && currentTrack) {
      playTrack(currentTrack);
    }
  };

  const getMiniSwipeTargets = () => {
    if (radioStationRef.current || shouldForwardToJam()) return {prev:null,next:null};
    const q = queueRef.current;
    const currentId = currentTrackRef.current?.id;
    const engine = nativeEngineRef.current;
    if (ytPlayerRef.current === engine && engine?.ownsLocalQueue()) {
      const neighbors = nativeSwipe?.from === currentId ? nativeSwipe : null;
      return {
        native: true,
        prev: neighbors?.prev ? q.find(track => track.id === neighbors.prev) ?? null : null,
        next: neighbors?.next ? q.find(track => track.id === neighbors.next) ?? null : null,
      };
    }
    const index = q[currentIndexRef.current]?.id === currentId ? currentIndexRef.current : q.findIndex(track => track.id === currentId);
    return miniSwipeTargets(q,index,isConnectivityOffline() || localQueueRef.current,new Set(q.filter(t => offlineIdsRef.current.has(t.id) || isLocalTrack(t)).map(t => t.id)),isShuffleRef.current,shuffleQueueRef.current,isRepeat);
  };
  const commitMiniSwipe = (track: Track, fromId: string, direction: "previous" | "next", capturedNative = false) => {
    if (currentTrackRef.current?.id !== fromId || shouldForwardToJam() || radioStationRef.current) return;
    const engine = nativeEngineRef.current;
    if (ytPlayerRef.current === engine && engine?.ownsLocalQueue()) {
      engine.swipeLocalQueue(direction === "next", fromId, track.id);
      return;
    }
    if (capturedNative) return;
    const index = queueRef.current.findIndex(t=>t.id===track.id);
    if(index<0 || ((isConnectivityOffline() || localQueueRef.current) && !offlineIdsRef.current.has(track.id) && !isLocalTrack(track))) return;
    closePlay("skip"); currentIndexRef.current=index;setCurrentIndex(index);
    void playTrack(queueRef.current[index],undefined,{context:"continue",appendSimilar:false});
  };
  const nextTrack = async () => {
    // Live radio has no track queue: next is disabled while radio is active.
    if (radioStationRef.current) return;
    if (localQueueRef.current || isConnectivityOffline()) {
      if (ytPlayerRef.current === nativeEngineRef.current && nativeEngineRef.current?.stepLocalQueue(true)) return;
      closePlay("skip");
      await advanceOffline(1, false);
      return;
    }
    // Advancing while a track is open is a skip (the player decides otherwise
    // on a natural end, which routes through handleSongEnd instead).
    if (shouldForwardToJam()) {
      jamBridge.intent?.({ type: "next" });
    }
    closePlay("skip");
    const currentQueue = queueRef.current;
    if (currentQueue.length === 0) return;
    const shuffleActive = isShuffleRef.current;

    if (shuffleActive && shuffleQueueRef.current) {
      // Follow the shuffled playlist order rather than re-rolling each press.
      const queuedIndex = currentIndexRef.current;
      const fallbackIndex = currentQueue.findIndex(
        (song) => song.id === currentTrackRef.current?.id,
      );
      const startIndex =
        queuedIndex >= 0 && queuedIndex < currentQueue.length
          ? queuedIndex
          : Math.max(0, fallbackIndex);
      const nextIndex = (startIndex + 1) % currentQueue.length;
      currentIndexRef.current = nextIndex;
      setCurrentIndex(nextIndex);
      playTrack(currentQueue[nextIndex], undefined, {
        appendSimilar: false,
        context: "continue",
      });
      return;
    }

    let nextIdx = shuffleActive
      ? Math.floor(Math.random() * currentQueue.length)
      : currentIndexRef.current + 1;

    if (!shuffleActive && nextIdx >= currentQueue.length) {
      if (isRepeat) {
        nextIdx = 0;
      } else {
        // Queue exhausted -> auto-fetch similar tracks and keep playing.
        // Data saver skips that fetch and simply loops the current queue.
        const currentSong = currentTrackRef.current;
        if (currentSong && getActiveDataMode() !== "low") {
          const similar = await fetchSimilarTracks(currentSong);
          if (similar.length > 0) {
            const extendedQueue = [...queueRef.current, ...similar];
            setQueue(extendedQueue);
            currentIndexRef.current = queueRef.current.length;
            setCurrentIndex(currentIndexRef.current);
            playTrack(similar[0], undefined, { appendSimilar: false, context: "continue" });
            return;
          }
        }
        nextIdx = 0; // loop back if completely exhausted
      }
    }
    currentIndexRef.current = nextIdx;
    setCurrentIndex(nextIdx);
    // Manual Next inside the same context: the automatic tail stays as-is.
    playTrack(currentQueue[nextIdx], undefined, { context: "continue" });
  };

  const prevTrack = () => {
    // Live streams have no previous track; station changes go through radio UI.
    if (radioStationRef.current) return;
    if (localQueueRef.current || isConnectivityOffline()) {
      if (ytPlayerRef.current === nativeEngineRef.current && nativeEngineRef.current?.stepLocalQueue(false)) return;
      closePlay("skip", true);
      void advanceOffline(-1, false);
      return;
    }
    // Going back is both a skip and an explicit negative signal.
    if (shouldForwardToJam()) {
      jamBridge.intent?.({ type: "prev" });
    }
    closePlay("skip", true);
    const currentQueue = queueRef.current;
    if (currentQueue.length === 0) return;
    const previousIndex = currentIndexRef.current;
    if (previousIndex <= 0) {
      // Already on the first song: restart it from the top, keep the queue.
      const first = currentQueue[0];
      if (!first) return;
      currentIndexRef.current = 0;
      setCurrentIndex(0);
      if (currentTrackRef.current?.id !== first.id) {
        playTrack(first, undefined, { context: "continue" });
      } else {
        cancelCrossfadeFade();
        ytPlayerRef.current?.seekTo?.(0, true);
        setCurrentTime(0);
        playheadRef.current = 0;
        ytPlayerRef.current?.playVideo?.();
        setIsPlaying(true);
      }
      persistQueueRef.current(true);
      return;
    }
    const prevIdx = previousIndex - 1;
    currentIndexRef.current = prevIdx;
    setCurrentIndex(prevIdx);
    playTrack(currentQueue[prevIdx], undefined, { context: "continue" });
  };

  const seek = (seconds: number) => {
    // Live radio has no seekable timeline; the seekbar is locked.
    if (radioStationRef.current) return;
    if (shouldForwardToJam()) {
      jamBridge.intent?.({ type: "seek", position: seconds });
    }
    const player = ytPlayerRef.current;
    if (player?.seekTo) {
      // A seek cancels any fade; the ticker re-enters the fade-out zone on
      // its own if the new position is near the end. In DJ Mode the segment
      // restarts from the seek position on the next tick.
      cancelCrossfadeFade();
      djSegmentRef.current = null;
      player.seekTo(seconds, true);
      setCurrentTime(seconds);
      playheadRef.current = seconds;
      setPlaybackClock({ currentTime: seconds });
      if (currentTrackRef.current?.isPodcast) {
        savePodcastProgressRef.current(currentTrackRef.current, seconds, true);
      }
      if (playCtxRef.current) {
        playCtxRef.current.lastPosition = seconds;
        // Do not credit the jump as listening time.
        playCtxRef.current.lastTickPosition = seconds;
        playCtxRef.current.seeked = true;
      }
    }
  };

  const applyVolume = (vol: number) => {
    setVolumeState(vol);
    setIsMuted(vol === 0);
    // Remember the level so unmuting returns to it.
    if (vol > 0) lastAudibleVolumeRef.current = vol;
    const player = ytPlayerRef.current;
    if (player?.setVolume) {
      // Mid-crossfade the engine volume is the user's volume × fade gain.
      player.setVolume(Math.round(vol * 100 * gainRef.current));
    }
  };

  /** Halts a mute/unmute fade; a direct volume change always wins. */
  const cancelVolumeFade = () => {
    if (volumeFadeRef.current !== null) {
      cancelAnimationFrame(volumeFadeRef.current);
      volumeFadeRef.current = null;
    }
  };

  const setVolume = (vol: number) => {
    cancelVolumeFade();
    applyVolume(vol);
  };

  /** Eases the level to `target` so mute and unmute glide instead of jumping. */
  const fadeVolumeTo = (target: number, durationMs = 220) => {
    cancelVolumeFade();
    const start = isMutedRef.current ? 0 : volumeRef.current;
    if (Math.abs(start - target) < 0.001) {
      applyVolume(target);
      return;
    }
    const startedAt = performance.now();
    const step = (now: number) => {
      const progress = clamp01((now - startedAt) / durationMs);
      // Smoothstep: soft at both ends, so the speakers never click.
      const eased = progress * progress * (3 - 2 * progress);
      applyVolume(start + (target - start) * eased);
      volumeFadeRef.current = progress < 1 ? requestAnimationFrame(step) : null;
    };
    volumeFadeRef.current = requestAnimationFrame(step);
  };

  const toggleMute = () => {
    if (isMuted) {
      fadeVolumeTo(lastAudibleVolumeRef.current || 0.8);
    } else {
      fadeVolumeTo(0);
    }
  };

  const setPlaybackRate = (rate: number) => {
    const player = ytPlayerRef.current;
    if (player?.setPlaybackRate) {
      const allowedRates = player.getAvailablePlaybackRates() || availableRates;
      if (allowedRates.includes(rate)) {
        player.setPlaybackRate(rate);
        setPlaybackRateState(rate);
      } else {
        console.warn(`[Player] Requested playback rate ${rate} not in available rates:`, allowedRates);
      }
    }
  };

  const toggleShuffle = () => {
    const next = !isShuffleRef.current;
    isShuffleRef.current = next;
    // The header/player toggle keeps the classic random-next behaviour; only
    // the playlist Shuffle action marks the queue itself as shuffled.
    shuffleQueueRef.current = false;
    if (localQueueRef.current) {
      const active = queueRef.current;
      const current = currentTrackRef.current;
      const native = ytPlayerRef.current === nativeEngineRef.current ? nativeEngineRef.current : null;
      let reordered = active;
      if (!next && offlineOrderRef.current.length) {
        const activeById = new Map(active.map(track => [track.id, track]));
        const originalIds = new Set(offlineOrderRef.current.map(track => track.id));
        reordered = offlineOrderRef.current.flatMap(track => activeById.get(track.id) ?? []);
        reordered.push(...active.filter(track => !originalIds.has(track.id)));
        native?.orderLocalQueue(reordered.map(track => track.id));
      } else if (next && !native?.ownsLocalQueue() && current) {
        const currentIndex = active.findIndex(track => track.id === current.id);
        reordered = [...active.slice(0, currentIndex + 1), ...randomizedQueue(active.slice(currentIndex + 1))];
      }
      if (reordered !== active) {
        queueRef.current = reordered;
        currentIndexRef.current = Math.max(0, reordered.findIndex(track => track.id === current?.id));
        setQueue(reordered);
        setCurrentIndex(currentIndexRef.current);
      }
    }
    setIsShuffle(next);
  };
  const toggleRepeat = () => {
    if (localQueueRef.current || isConnectivityOffline()) {
      const current = offlineRepeat();
      setIsRepeat(current === "off");
      setRepeatAll(current === "one");
    } else {
      setRepeatAll(false);
      setIsRepeat(v => !v);
    }
  };

  useEffect(() => {
    if (ytPlayerRef.current === nativeEngineRef.current && localQueueRef.current) {
      nativeEngineRef.current?.setLocalQueueOptions({
        shuffle: isShuffle && !shuffleQueueRef.current,
        repeat: repeatAll ? "all" : isRepeat ? "one" : "off",
        sleep: sleepAtEndOfSong,
      });
    }
  }, [isShuffle, isRepeat, repeatAll, sleepAtEndOfSong]);

  // ── Like / Unlike ──────────────────────────────────────────────────────────
  const toggleLike = async (track: Track) => {
    const isLiked = likedSongIds.has(track.id);
    const newLikes = new Set(likedSongIds);
    if (isLiked) newLikes.delete(track.id); else newLikes.add(track.id);

    // Optimistic UI
    setLikedSongIds(newLikes);
    lsSet("shubhu_liked_ids", JSON.stringify([...newLikes]));
    // An unlike is a negative signal; a like is a strong positive one.
    queueActivity({ kind: isLiked ? "unlike" : "like", songId: track.id, track });

    // Sync full liked songs array to localStorage
    if (typeof window !== "undefined") {
      try {
        const stored: Track[] = JSON.parse(
          localStorage.getItem("likedSongs") || localStorage.getItem("shubhu_liked_songs") || "[]"
        );
        let updated: Track[];
        if (isLiked) {
          updated = stored.filter((s) => s.id !== track.id);
        } else {
          updated = [track, ...stored.filter((s) => s.id !== track.id)];
        }
        localStorage.setItem("likedSongs", JSON.stringify(updated));
        localStorage.setItem("shubhu_liked_songs", JSON.stringify(updated));
        window.dispatchEvent(new Event("storage"));
      } catch {}
    }

    if (!isLiked && lsGet("shubhu_auto_download_likes") === "1" && !downloadManager.getSnapshot().jobs.some(j=>j.id===track.id && (j.status==="paused"||j.status==="cancelled"))) {
      const group: DownloadGroupInfo = { kind: "playlist", id: "playlist:liked", title: "Liked Songs" };
      void downloadTrack(track, group);
    }
    // Sync to API (best-effort)
    if (user?.id) {
      try {
        await fetch("/api/library", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: isLiked ? "unlike" : "like",
            userId: user.id,
            track,
          }),
        });
        refreshLibrary();
      } catch (e) {
        console.error("Like toggle API failed (kept localStorage):", e);
      }
    }
  };

  // ── Update profile ─────────────────────────────────────────────────────────
  const updateUser = async (username: string, avatar: string) => {
    if (!user?.id) return;
    const updated: UserProfile = { id: user.id, username, avatar };
    setUser(updated);
    lsSet("shubhu_user", JSON.stringify(updated));
    try {
      await fetch("/api/user", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updated),
      });
    } catch {}
  };

  // ── Create playlist ────────────────────────────────────────────────────────
  const createPlaylist = async (name: string, description?: string): Promise<string | null> => {
    const id = "pl_" + Math.random().toString(36).substring(2, 10);
    const newPl: Playlist = { id, name, description, tracks: [], userId: user?.id ?? "" };

    const updated = [...playlistsRef.current, newPl];
    setPlaylists(updated);
    lsSet("shubhu_playlists", JSON.stringify(updated));
    lsSet("playlists", JSON.stringify(updated));

    if (user?.id) {
      try {
        const res = await fetch("/api/library", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "create_playlist",
            userId: user.id,
            playlistName: name,
            playlistDescription: description,
          }),
        });
        const data = await res.json();
        const serverId: string = data.id || id;
        if (serverId !== id) {
          // Swap the temporary id for the server id so a track added right
          // after creation lands in the playlist that actually exists.
          const migrated = playlistsRef.current.map((pl) =>
            pl.id === id ? { ...pl, id: serverId, userId: user.id } : pl,
          );
          setPlaylists(migrated);
          lsSet("shubhu_playlists", JSON.stringify(migrated));
          lsSet("playlists", JSON.stringify(migrated));
        }
        refreshLibrary();
        return serverId;
      } catch (e) {
        console.error("Create playlist API failed (kept localStorage):", e);
      }
    }
    return id;
  };

  // ── Add track to playlist ──────────────────────────────────────────────────
  const addToPlaylist = async (
    playlistId: string,
    track: Track,
  ): Promise<AddToPlaylistResult> => {
    const key = trackKey(track);
    const current = playlistsRef.current;
    const target = current.find((pl) => pl.id === playlistId);
    if (!target) return "not-found";

    // One song, one row. A different id for the same YouTube video counts as
    // the same song, so a repeat add is refused instead of duplicated.
    const alreadyAdded = (target.tracks ?? []).some((t) => trackKey(t) === key);
    if (alreadyAdded) return "duplicate";

    const updated = current.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const tracks = [...dedupeTracks(pl.tracks).filter((t) => trackKey(t) !== key), track];
      return { ...pl, tracks, trackCount: tracks.length };
    });
    setPlaylists(updated);
    lsSet("shubhu_playlists", JSON.stringify(updated));
    lsSet("playlists", JSON.stringify(updated));
    queueActivity({ kind: "playlist_add", songId: track.id, track });

    if (user?.id) {
      try {
        await fetch("/api/library", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "add_to_playlist",
            userId: user.id,
            playlistId,
            track,
          }),
        });
        refreshLibrary();
      } catch (e) {
        console.error("Add to playlist API failed (kept localStorage):", e);
      }
    }
    return "added";
  };

  // ── Update playlist details ────────────────────────────────────────────────
  const updatePlaylist = async (
    playlistId: string,
    name: string,
    description?: string,
  ) => {
    const updated = playlistsRef.current.map((pl) =>
      pl.id === playlistId ? { ...pl, name, description } : pl,
    );
    setPlaylists(updated);
    lsSet("shubhu_playlists", JSON.stringify(updated));
    lsSet("playlists", JSON.stringify(updated));

    if (user?.id) {
      try {
        const res = await fetch("/api/library", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "update_playlist",
            userId: user.id,
            playlistId,
            playlistName: name,
            playlistDescription: description,
          }),
        });
        if (res.ok) refreshLibrary();
      } catch (e) {
        console.error("Update playlist API failed (kept localStorage):", e);
      }
    }
  };

  // ── Delete playlist ────────────────────────────────────────────────────────
  const deletePlaylist = async (playlistId: string) => {
    const updated = playlistsRef.current.filter((pl) => pl.id !== playlistId);
    setPlaylists(updated);
    lsSet("shubhu_playlists", JSON.stringify(updated));
    lsSet("playlists", JSON.stringify(updated));

    if (user?.id) {
      try {
        const res = await fetch("/api/library", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "delete_playlist",
            userId: user.id,
            playlistId,
          }),
        });
        if (res.ok) refreshLibrary();
      } catch (e) {
        console.error("Delete playlist API failed (kept localStorage):", e);
      }
    }
  };

  // ── Remove one track from a playlist ───────────────────────────────────────
  const removeFromPlaylist = async (playlistId: string, trackId: string) => {
    const key = trackKey({ id: trackId });
    const updated = playlistsRef.current.map((pl) =>
      pl.id === playlistId
        ? {
            ...pl,
            tracks: (pl.tracks ?? []).filter(
              (t) => t.id !== trackId && trackKey(t) !== key,
            ),
          }
        : pl,
    );
    setPlaylists(updated);
    lsSet("shubhu_playlists", JSON.stringify(updated));
    lsSet("playlists", JSON.stringify(updated));

    if (user?.id) {
      try {
        const res = await fetch("/api/library", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "remove_from_playlist",
            userId: user.id,
            playlistId,
            trackId,
          }),
        });
        if (res.ok) refreshLibrary();
      } catch (e) {
        console.error("Remove from playlist API failed (kept localStorage):", e);
      }
    }
  };

  // ── Save / unsave a YouTube playlist (keyed by id, no duplicates) ─────────
  const toggleSavedPlaylist = (playlist: SavedPlaylist) => {
    const exists = savedPlaylists.some((p) => p.id === playlist.id);
    const entry: SavedPlaylist = {
      id: playlist.id,
      title: playlist.title,
      author: playlist.author,
      thumbnail: playlist.thumbnail,
      trackCount: playlist.trackCount,
    };
    const updated = exists ? savedPlaylists.filter((p) => p.id !== playlist.id) : [...savedPlaylists, entry];
    setSavedPlaylists(updated);
    lsSet("savedPlaylists", JSON.stringify(updated));

    void postLibrary(
      exists
        ? { action: "unsave_playlist", savedPlaylistId: playlist.id }
        : { action: "save_playlist", savedPlaylist: entry },
    );
  };

  // ── Save / unsave an album (de-duplicated by album id) ───────────────────
  const toggleSavedAlbum = (album: SavedAlbum) => {
    const exists = savedAlbums.some((a) => a.id === album.id);
    const entry: SavedAlbum = {
      id: album.id,
      title: album.title,
      author: album.author,
      thumbnail: album.thumbnail,
      trackCount: album.trackCount,
    };
    const updated = exists
      ? savedAlbums.filter((a) => a.id !== album.id)
      : [...savedAlbums, entry];
    setSavedAlbums(updated);
    lsSet("savedAlbums", JSON.stringify(updated));
    void postLibrary(
      exists
        ? { action: "unsave_album", savedAlbumId: album.id }
        : { action: "save_album", savedAlbum: entry },
    );
    // Removing an album from the Library also drops the snapshot card from the
    // owner's public artist page, so no visitor lands on a dead album link.
    // Best effort: guests and accounts without a page simply get a 403/404.
    if (exists) void removeArtistPageItem("albums", album.id);
  };

  // ── Save / unsave a podcast show (de-duplicated by show id) ───────────────
  const toggleSavedPodcast = (podcast: SavedPodcast) => {
    const exists = savedPodcasts.some((p) => p.id === podcast.id);
    const entry: SavedPodcast = {
      id: podcast.id,
      title: podcast.title,
      author: podcast.author,
      thumbnail: podcast.thumbnail,
      episodeCount: podcast.episodeCount,
    };
    const updated = exists ? savedPodcasts.filter((p) => p.id !== podcast.id) : [...savedPodcasts, entry];
    setSavedPodcasts(updated);
    lsSet("savedPodcasts", JSON.stringify(updated));

    void postLibrary(
      exists
        ? { action: "unsave_podcast", savedPodcastId: podcast.id }
        : { action: "save_podcast", savedPodcast: entry },
    );
  };

  // ── Follow / unfollow an artist (de-duplicated by browseId) ───────────────
  const toggleFollowArtist = (artist: FollowedArtist) => {
    if (!artist.browseId) return;
    const exists = followedArtists.some((a) => a.browseId === artist.browseId);
    const entry: FollowedArtist = { browseId: artist.browseId, name: artist.name, thumbnail: artist.thumbnail };
    const updated = exists
      ? followedArtists.filter((a) => a.browseId !== artist.browseId)
      : [...followedArtists, entry];
    setFollowedArtists(updated);
    lsSet("shubhu_followed_artists", JSON.stringify(updated));

    void postLibrary(
      exists
        ? { action: "unfollow_artist", browseId: artist.browseId }
        : { action: "follow_artist", artist: entry },
    );
  };

  // ── Downloads (mobile only) ───────────────────────────────────────────────
  // The manager streams and stores real bytes; this context keeps the synced
  // Downloads list in step with whatever is actually on this device.
  const downloadsAvailable = () => MOBILE_DOWNLOADS_ENABLED;

  const downloadTracks = async (
    tracks: Track[],
    group?: DownloadGroupInfo,
  ): Promise<EnqueueResult> => {
    if (!downloadsAvailable()) {
      return {
        added: [],
        duplicates: [],
        unavailable: tracks.map((track) => track.id),
        batchId: "mobile-only",
      };
    }
    await downloadManager.hydrate();
    if (group) { const { confirmBulkDownload } = await import("@/lib/bulkDownloadSummary"); if (!(await confirmBulkDownload(tracks, group, downloadManager.getSnapshot()))) return { added: [], duplicates: [], unavailable: [], batchId: "cancelled" }; }
    // Android 8/9 only: ask for storage permission when a download starts.
    // Android 10+ publishes through MediaStore and never asks here.
    const permission = await ensureDownloadPermission();
    if (!permission.ok) {
      return {
        added: [],
        duplicates: [],
        unavailable: tracks.map((track) => track.id),
        batchId: "permission-denied",
      };
    }
    if (group) {
      await downloadCollections.registerGroup(group, tracks, false, true);
    }
    return downloadManager.enqueue(tracks, group);
  };

  const downloadTrack = async (track: Track, group?: DownloadGroupInfo, manifest?: Track[]): Promise<AuthResult> => {
    if (!downloadsAvailable()) {
      return { ok: false, error: "Downloads are available in the mobile app only." };
    }
    if (!downloadManager.hasCompleted(track.id) && !resolveTrackDownloadSource(track)) {
      return { ok: false, error: "This song has no playable audio source to download." };
    }
    const permission = await ensureDownloadPermission();
    if (!permission.ok) {
      return { ok: false, error: permission.error || "Storage permission not granted." };
    }
    if (group) {
      if (manifest?.length) await downloadCollections.registerGroup(group, manifest);
      await downloadCollections.registerGroup(group, [track], true, true);
    }
    const result = await downloadManager.enqueue([track], group);
    if (result.unavailable.length > 0) {
      return { ok: false, error: "This song has no playable audio source to download." };
    }
    return { ok: true };
  };

  const retryDownload = (id: string) => {
    if (!downloadManager.canRetry(id)) return false;
    void ensureDownloadPermission().then(permission => { if (permission.ok) downloadManager.retry(id); });
    return true;
  };
  const retryDownloads = (ids: string[]) => {
    const eligible = ids.filter(id => downloadManager.canRetry(id));
    if (!eligible.length) return 0;
    void ensureDownloadPermission().then(permission => { if (permission.ok) for (const id of eligible) downloadManager.retry(id); });
    return eligible.length;
  };
  const cancelDownload = (id: string) => downloadManager.cancel(id);
  const clearFinishedDownloads = () => downloadManager.clearFinished();
  const clearPlaybackError = () => setPlaybackError(null);
  const hideDownloadTestPlaylist = () => {
    lsSet(DOWNLOAD_TEST_PLAYLIST_HIDE_KEY, "1");
    setDownloadTestPlaylistVisible(false);
  };

  const removeDownload = async (track: Track) => {
    const id = track.id;
    try {
      await downloadManager.remove(id);
      return;
    } catch {
      // Keep verified records visible when public-file deletion fails.
      return;
    }
    await downloadCollections.purgeTrack(id);
    offlineIdsRef.current = new Set([...offlineIdsRef.current].filter((item) => item !== id));
    setOfflineIds(new Set(offlineIdsRef.current));
    const next = downloadsRef.current.filter((item) => item.id !== id);
    downloadsRef.current = next;
    setDownloads(next);
    lsSet("shubhu_downloads", JSON.stringify(next));
    const pending = lsGetJSON<Track[]>("shubhu_download_pending", []);
    lsSet("shubhu_download_pending", JSON.stringify(pending.filter((item) => item.id !== id)));
    await postLibrary({ action: "remove_download", trackId: id });
  };

  /** Remove a reference only. The shared Blob stays available to other collections. */
  const removeTrackFromDownloadCollection = async (collectionId: string, trackId: string) => {
    await downloadCollections.removeFromCollection(collectionId, trackId);
  };

  /** Explicit permanent delete; kept separate from membership removal. */
  const deleteCollectionDownloads = async (groupId: string) => {
    downloadManager.cancelGroup(groupId);
    const collection = downloadCollections.getSnapshot().find(c => c.id === groupId);
    if (!collection) return;
    const ids = collection.trackIds.filter(id => downloadManager.hasCompleted(id) && !collection.excludedTrackIds?.includes(id));
    const unshared = await downloadCollections.releaseCollection(groupId, ids);
    for (const id of ids) { if (unshared.includes(id)) await downloadManager.remove(id); else await downloadManager.removeGroupCopy(id,groupId); }
  };
  const deleteDownloadedAudio = async (track: Track) => {
    await removeDownload(track);
  };

  // ── Accounts (email + 4-digit PIN) ─────────────────────────────────────────
  const authRequest = async (action: "signup" | "signin", email: string, pin: string): Promise<AuthResult> => {
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, email, pin, guestId: lsGet("shubhu_device_id") }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.user) return { ok: false, error: data.error || "Could not sign in. Please try again." };
      // The user.id change triggers a pull, which first uploads this device's
      // local-only data to the account, then loads the account's library.
      setUser(data.user);
      lsSet("shubhu_user", JSON.stringify(data.user));
      return { ok: true, user: data.user as UserProfile };
    } catch {
      return { ok: false, error: "Can't reach the server. Check your connection." };
    }
  };

  // ── Avatar collection ───────────────────────────────────────────────────────
  // The server owns the collection and returns the updated profile, so two tabs
  // (or two devices) converge instead of overwriting each other.
  const avatarRequest = async (
    action: "avatar_add" | "avatar_remove" | "avatar_select" | "avatar_setup_done",
    payload: Record<string, unknown> = {},
  ): Promise<AvatarActionResult> => {
    if (!user?.id) return { ok: false, error: "Sign in to save avatars." };
    try {
      const res = await fetch("/api/user", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: user.id, action, ...payload }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.user) {
        return {
          ok: false,
          error: data.error || "Could not save. Please try again.",
          code: data.code,
        };
      }
      setUser(data.user as UserProfile);
      lsSet("shubhu_user", JSON.stringify(data.user));
      return { ok: true };
    } catch {
      return { ok: false, error: "Can't reach the server. Check your connection." };
    }
  };

  const addAvatarToCollection = (avatar: UserAvatar) => avatarRequest("avatar_add", { avatar });
  const removeAvatarFromCollection = (avatarId: string) =>
    avatarRequest("avatar_remove", { avatarId });
  const selectAvatar = (avatarId: string) => avatarRequest("avatar_select", { avatarId });
  const completeAvatarSetup = () => avatarRequest("avatar_setup_done");

  const signIn = (email: string, pin: string) => authRequest("signin", email, pin);
  const signUp = (email: string, pin: string) => authRequest("signup", email, pin);

  const signOut = async () => {
    try {
      await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "signout" }),
      });
    } catch {}

    // Leave nothing of the account on this device: library caches, downloaded
    // audio, and the identity itself. A fresh guest id starts clean.
    resetLibraryState();
    await clearOfflineAudio().catch(() => {});
    await downloadCollections.clear();
    downloadManager.reset();
    offlineIdsRef.current = new Set();
    setOfflineIds(new Set());
    lsSet("shubhu_download_pending", "[]");
    lsSet("shubhu_user", "null");

    const guestId = "device_" + Math.random().toString(36).substring(2, 10);
    lsSet("shubhu_device_id", guestId);
    setUser(null);
    userIdRef.current = null;
    try {
      const data = await (await fetch(`/api/user?id=${guestId}`)).json();
      if (data.user) {
        setUser(data.user);
        lsSet("shubhu_user", JSON.stringify(data.user));
      }
    } catch {}
  };

  const playNext = (track: Track) => {
    // In a party, "Add to queue" is a shared action.
    if (shouldForwardToJam()) jamBridge.enqueue?.(track);
    const playing = currentTrackRef.current;
    if (!playing) {
      playTrack(track);
      return;
    }
    if (playing.id === track.id) return;

    // The listener put this here; it is never treated as an auto slot.
    const manualTrack: Track = { ...track, queueSource: "manual" };
    const base = queueRef.current.filter((t) => t.id !== track.id);
    const currentIdx = base.findIndex((t) => t.id === playing.id);
    let nextQueue: Track[];
    let nextIndex: number;

    if (currentIdx === -1) {
      // Current track is not in the queue (e.g. a one-off play): keep it first.
      nextQueue = [playing, manualTrack, ...base];
      nextIndex = 0;
    } else {
      nextQueue = [...base];
      nextQueue.splice(currentIdx + 1, 0, manualTrack);
      nextIndex = currentIdx;
    }

    setQueue(nextQueue);
    setCurrentIndex(nextIndex);
  };

  const moveQueueItem = (from: number, to: number) => {
    if (shouldForwardToJam()) jamBridge.moveQueue?.(from, to);
    const current = queueRef.current;
    if (
      from === to ||
      from < 0 ||
      to < 0 ||
      from >= current.length ||
      to >= current.length
    ) {
      return;
    }

    const nextQueue = [...current];
    const [moved] = nextQueue.splice(from, 1);
    nextQueue.splice(to, 0, moved);

    // Keep the index on the same song so Next/Previous follow the new order.
    let nextIndex = currentIndexRef.current;
    if (from === nextIndex) nextIndex = to;
    else if (from < nextIndex && to >= nextIndex) nextIndex -= 1;
    else if (from > nextIndex && to <= nextIndex) nextIndex += 1;

    queueRef.current = nextQueue;
    currentIndexRef.current = nextIndex;
    setQueue(nextQueue);
    setCurrentIndex(nextIndex);
  };

  const setAppQueue = (newQueue: Track[]) => {
    // Keep normal YouTube tracks plus anything playable from this device.
    const validTracks = newQueue.filter((t) => {
      const valid =
        isValidVideoId(t.youtubeId) ||
        isValidVideoId(t.id) ||
        isDownloadTestTrack(t) ||
        downloadManager.hasCompleted(t.id);
      if (!valid) {
        console.warn(`[Queue] Skipping invalid track "${t.title}" (id: ${t.id}, youtubeId: ${t.youtubeId})`);
      }
      return valid;
    });
    shuffleQueueRef.current = false;
    setQueue(validTracks);

    // Reordering the queue must not silently change which track is "current".
    // Keep the index pointing at the playing track so Next/Previous stay sane.
    if (currentTrack) {
      const playingIndex = validTracks.findIndex((track) => track.id === currentTrack.id);
      if (playingIndex !== -1 && playingIndex !== currentIndexRef.current) {
        currentIndexRef.current = playingIndex;
        setCurrentIndex(playingIndex);
      }
    }
  };

  // ── Lock screen / notification / headset controls (Media Session API) ─────
  // Handlers are registered once and call the latest actions through a ref.
  const mediaActionsRef = useRef({ isPlaying, togglePlay, nextTrack, prevTrack, seek });
  useEffect(() => {
    mediaActionsRef.current = { isPlaying, togglePlay, nextTrack, prevTrack, seek };
  });

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => !mediaActionsRef.current.isPlaying && mediaActionsRef.current.togglePlay()],
      ["pause", () => mediaActionsRef.current.isPlaying && mediaActionsRef.current.togglePlay()],
      ["previoustrack", () => mediaActionsRef.current.prevTrack()],
      ["nexttrack", () => mediaActionsRef.current.nextTrack()],
      ["seekto", (details) => typeof details.seekTime === "number" && mediaActionsRef.current.seek(details.seekTime)],
    ];
    for (const [action, handler] of handlers) {
      try {
        session.setActionHandler(action, handler);
      } catch {
        /* action not supported on this browser */
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          session.setActionHandler(action, null);
        } catch {}
      }
    };
  }, []);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (nativeEngineRef.current && ytPlayerRef.current === nativeEngineRef.current) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = "none";
      return;
    }
    navigator.mediaSession.metadata = currentTrack
      ? new MediaMetadata({
          title: currentTrack.title,
          artist: currentTrack.artist,
          album: currentTrack.album || "",
          // Always give the lock screen an image; a missing cover used the
          // app's default artwork in the UI, so the OS gets the same one.
          artwork: [
            {
              src: currentTrack.coverUrl || getDefaultArtworkFallbackUrl(),
              sizes: "512x512",
              type: "image/png",
            },
          ],
        })
      : null;
  }, [currentTrack]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (nativeEngineRef.current && ytPlayerRef.current === nativeEngineRef.current) return;
    navigator.mediaSession.playbackState = currentTrack ? (isPlaying ? "playing" : "paused") : "none";
  }, [isPlaying, currentTrack]);

  const currentArtwork = downloadRecords.find(record => record.id === currentTrack?.id)?.localArtwork;
  const displayCurrentTrack = currentTrack && currentArtwork ? { ...currentTrack, localArtwork: currentArtwork } : currentTrack;
  return (
    <PlayerContext.Provider
      value={{
        currentTrack: displayCurrentTrack, isPlaying, queue, currentIndex,
        currentTime, duration, volume, isMuted,
        isShuffle, isRepeat: isRepeat || repeatAll, repeatMode: repeatAll ? "all" : isRepeat ? "one" : "off", isResolving,
        user, likedSongIds, playlists, savedPlaylists, savedAlbums, savedPodcasts,
        lastPlayedPodcast, podcastHistory,
        followedArtists, theme, mobileExpanded, playbackRate, availableRates,
        sleepEndsAt, sleepRemainingSeconds, sleepAtEndOfSong, sleepTimerNotice,
        crossfade, setCrossfade,
        transitionMode, setTransitionMode: setTransitionModeCb,
        djMixEnabled: transitionMode === "dj", setDjMixEnabled,
        djStyle: crossfadeSettings.djStyle, setDjStyle,
        djSeconds: crossfadeSettings.djSeconds, setDjSeconds,
        setPlaybackRate, setMobileExpanded, videoMode, setVideoMode, attachVideoHost, setAppQueue, moveQueueItem, playNext,
        playTrack, playShuffledQueue, togglePlay, nextTrack, prevTrack, getMiniSwipeTargets, commitMiniSwipe,
        seek, setVolume, toggleMute, toggleShuffle, toggleRepeat,
        selectSleepTimer, cancelSleepTimer,
        toggleLike, updateUser, addAvatarToCollection, removeAvatarFromCollection,
        selectAvatar, completeAvatarSetup,
        refreshLibrary, sharedWithMe, createPlaylist, addToPlaylist,
        updatePlaylist, deletePlaylist, removeFromPlaylist, toggleSavedPlaylist,
        toggleSavedAlbum, toggleSavedPodcast, toggleFollowArtist, setTheme,
        downloads: displayDownloads,
        offlineIds, downloadProgress, downloadJobs, downloadRecords,
        downloadCollections: downloadCollectionsState,
        downloadBatches, downloadOnline, playbackError, clearPlaybackError,
        downloadTestPlaylist: DOWNLOAD_TEST_PLAYLIST,
        downloadTestPlaylistVisible, hideDownloadTestPlaylist,
        downloadTrack, downloadTracks, retryDownload, retryDownloads, cancelDownload,
        clearFinishedDownloads, removeTrackFromDownloadCollection,
        deleteDownloadedAudio, deleteCollectionDownloads, removeDownload,
        radioStation, radioStatus, radioError,
        playRadioStation, toggleRadioPlay, retryRadio, stopRadio, playNextRadio,
        signIn, signUp, signOut,
      }}
    >
      {children}
      {/* Hidden offscreen YouTube host iframe container. The host div is created
          once by the init effect so it can move into the phone video surface
          without remounting the YouTube player. */}
      <div
        ref={hiddenHostRef}
        style={{ position: "fixed", top: -9999, left: -9999, width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
      />
    </PlayerContext.Provider>
  );
}

export function usePlayer() {
  const context = useContext(PlayerContext);
  if (!context) throw new Error("usePlayer must be used within PlayerProvider");
  return context;
}
