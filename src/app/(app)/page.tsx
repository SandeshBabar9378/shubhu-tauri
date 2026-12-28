"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Play,
  Heart,
  Sparkles,
  Music,
  Compass,
  Flame,
  Plus,
  UserPlus,
  MoreVertical,
  Pencil,
  Share2,
  ArrowUpDown,
  ListEnd,
  Trash2,
  Download,
  DownloadCloud,
  History,
  Shuffle,
  ArrowLeft,
  Check,
  GripVertical,
  Folder,
  FolderPlus,
  Disc3,
  Podcast as PodcastIcon,
  ChevronRight,
} from "lucide-react";
import Link from "@/lib/appRouter";
import { useRouter, usePathname } from "@/lib/appRouter";
import { TrackRow } from "@/components/TrackRow";
import { SearchResultRow } from "@/components/home/SearchResultRow";
import { AnimatedShuffle } from "@/components/animations/MotionIcons";
import { LibraryDownloadMark, PlaylistCard } from "@/components/PlaylistCard";
import { Settings as SettingsIcon } from "lucide-react";
import { OfflineCollection, OfflineCollectionCard, useCollectionManifest } from "@/components/OfflineCollection";
import { selectCollectionTracks } from "@/lib/downloadCollections";
import { CreatePlaylistModal } from "@/components/CreatePlaylistModal";
import { useAppShell } from "@/context/AppShellContext";
import { usePlayer } from "@/context/PlayerContext";
import type { Playlist, SavedAlbum, SavedPlaylist, SavedPodcast, SharedWithMePlaylist, Track } from "@/lib/types";
import { FEATURED_PLAYLISTS, CURATED_TRACKS } from "@/lib/musicProvider";
import { useDominantColor } from "@/hooks/useDominantColor";
import { getActiveDataMode, useDataMode } from "@/hooks/useDataMode";
import { useImageQuality } from "@/hooks/useImageQuality";
import { PlaylistCollage } from "@/components/PlaylistCollage";
import { CollectionDownloadButton, DownloadActivity } from "@/components/DownloadIndicator";
import { downloadManager } from "@/lib/downloadManager";
import { MobileDownloadManager } from "@/components/MobileDownloadManager";
import { MobileCollectionView } from "@/components/mobile/MobileCollectionView";
import { MobileHome } from "@/components/home/MobileHome";
import { MobileHomeOld } from "@/components/home/MobileHomeOld";
import { MobileHomeApple } from "@/components/home/MobileHomeApple";
import { MobileHomeOG } from "@/components/home/MobileHomeOG";
import { OgRadioView } from "@/components/mobile/OgRadioView";
import { useTheme } from "@/context/ThemeContext";
import { useHomeMode } from "@/hooks/useHomeMode";
import { usePodcastsEnabled, getActivePodcastsEnabled } from "@/hooks/usePodcastsEnabled";
import { useRadioEnabled, useRadioSearchEnabled } from "@/hooks/useRadioEnabled";
import { StationCard } from "@/components/radio/StationCard";
import { PodcastHubView } from "@/components/podcast/PodcastHubView";
import type { RadioStation } from "@/lib/radio/types";
import { useLibraryPlaylistReorder } from "@/hooks/useLibraryPlaylistReorder";
import { FolderCard } from "@/components/library/FolderCard";
import { FolderSheet } from "@/components/library/FolderSheet";
import { CreateFolderModal } from "@/components/library/CreateFolderModal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { MenuPortal } from "@/components/MenuPortal";
import { SectionCardMenu } from "@/components/library/SectionCardMenu";
import { LibraryArtistsRow } from "@/components/library/LibraryArtistsRow";
import { AddArtistModal, type LibraryArtist } from "@/components/library/AddArtistModal";
import { SharePlaylistDialog } from "@/components/playlist/SharePlaylistDialog";
import { ArtistPageEditor } from "@/components/artist-page/ArtistPageEditor";
import { ARTIST_PAGE_CHANGED_EVENT } from "@/lib/artistPageClient";
import { AuthModal } from "@/components/AuthModal";
import { folderItemKey, type FolderItemType, type LibraryFolder } from "@/lib/libraryFolders";
import { TopSongsCoverflow } from "@/components/home/TopSongsCoverflow";
import { ReplaySection } from "@/components/home/ReplaySection";
import { SPARKLE_EVENT } from "@/lib/sparkle";
import { DOWNLOAD_TEST_NOTE, isDownloadTestTrack } from "@/lib/testDownloadProvider";
import { mixIdFromPlaylist } from "@/lib/localMix";
import { readCachedHomeChart, writeCachedHomeChart } from "@/lib/homeChart";
import { getDefaultArtworkFallbackUrl, getTrackArtworkFallbackUrl, getTrackArtworkUrl, getYouTubeArtworkUrl, normalizeArtworkUrl } from "@/lib/artwork";
import { useConnectivity } from "@/lib/connectivity";
import {
  getLocalTracksFromSnapshot, initLocalMusic, localDedupeKey, openAudioPermissionSettingsNative,
  requestAudioPermissionNative, scanLocalMusicNative, searchLocalTracks, useLocalMusic,
} from "@/lib/localMusic";
import { isBundledShell, resolveAssetUrl } from "@/lib/offlineRuntime";
import { fitArtworkUrlToQuality } from "@/lib/imageQuality";

const LIBRARY_CHIPS = [
  { key: "all", label: "All" },
  { key: "playlists", label: "Playlists" },
  { key: "mixes", label: "Mix" },
  { key: "shared", label: "Shared" },
  { key: "artists", label: "Artists" },
  { key: "albums", label: "Albums" },
  { key: "podcasts", label: "Podcasts" },
  { key: "folders", label: "Folders" },
] as const;

type LibraryFilterKey =
  | "playlists"
  | "mixes"
  | "shared"
  | "artists"
  | "albums"
  | "podcasts"
  | "folders";


type MobileSearchFilterKey =
  | "all"
  | "songs"
  | "artists"
  | "albums"
  | "playlists"
  | "podcasts"
  | "podcasters"
  | "radio";

type MobileTopSearchResult =
  | { kind: "song"; title: string; subtitle: string; image: string; track: Track }
  | {
      kind: "artist" | "album" | "playlist" | "podcast" | "podcaster";
      title: string;
      subtitle: string;
      image: string;
      href: string;
    };

const MOBILE_TOP_KIND_LABELS: Record<MobileTopSearchResult["kind"], string> = {
  song: "Song",
  artist: "Artist",
  album: "Album",
  playlist: "Playlist",
  podcast: "Podcast",
  podcaster: "Podcaster",
};

/** Higher when the query matches the entity name more exactly (0 = no match). */
function searchMatchScore(query: string, value?: string): number {
  const normalizedValue = (value || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!normalizedValue || !query) return 0;
  if (normalizedValue === query) return 3;
  if (query.length >= 3 && normalizedValue.startsWith(query)) return 2;
  if (query.length >= 4 && normalizedValue.includes(query)) return 1;
  if (query.length >= 4 && normalizedValue.length >= 3 && query.includes(normalizedValue)) return 1;
  return 0;
}

function normalizeSearchName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Every query token appears as a whole word in the candidate name. */
function matchesSearchQueryTokens(candidate: string, query: string): boolean {
  const candidateNorm = normalizeSearchName(candidate);
  const queryNorm = normalizeSearchName(query);
  if (!candidateNorm || !queryNorm) return false;
  if (candidateNorm === queryNorm) return true;
  const candidateTokens = new Set(candidateNorm.split(" "));
  return queryNorm.split(" ").every((token) => candidateTokens.has(token));
}

const PODCAST_QUERY_STOP_WORDS = new Set([
  "podcast",
  "podcasts",
  "show",
  "shows",
  "episode",
  "episodes",
]);

/** Match a show against the meaningful words of a podcast search query. */
function matchesSearchPodcastTokens(candidate: string, query: string): boolean {
  const candidateNorm = normalizeSearchName(candidate);
  const queryNorm = normalizeSearchName(query);
  if (!candidateNorm || !queryNorm) return false;
  const queryTokens = queryNorm.split(" ");
  const meaningful = queryTokens.filter((token) => !PODCAST_QUERY_STOP_WORDS.has(token));
  const tokens = meaningful.length > 0 ? meaningful : queryTokens;
  if (tokens.length === 0) return false;
  if (candidateNorm === queryNorm) return true;
  const candidateTokens = new Set(candidateNorm.split(" "));
  return tokens.every((token) => candidateTokens.has(token));
}

/** These Library cards keep their place on every device, in this order. */
const LIBRARY_FIXED_IDS = ["fixed:liked", "fixed:recent", "fixed:downloads"] as const;

/** One reorderable Library card: a special card, user playlist, saved playlist or album. */
type LibraryEntry =
  | { kind: "liked"; id: string; name: string; tracks: Track[]; href: string }
  | { kind: "recent"; id: string; name: string; tracks: Track[]; href: string }
  | { kind: "downloads"; id: string; name: string; tracks: Track[]; href: string }
  | {
      kind: "downloadtest";
      id: string;
      name: string;
      tracks: Track[];
      href: string;
      coverUrl?: string;
    }
  | {
      kind: "playlist";
      id: string;
      name: string;
      playlist: Playlist;
      href: string;
      /** Set when this playlist is a saved personal Mix copy. */
      mixId?: string | null;
    }
  | { kind: "shared"; id: string; name: string; shared: SharedWithMePlaylist; href: string }
  | { kind: "saved"; id: string; name: string; saved: SavedPlaylist; href: string }
  | { kind: "album"; id: string; name: string; album: SavedAlbum; href: string }
  | { kind: "podcast"; id: string; name: string; podcast: SavedPodcast; href: string };

type LibraryApiTrack = {
  videoId?: string;
  title?: string;
  artist?: string;
  album?: string;
  thumbnail?: string;
  duration?: number;
};

/** A Library card's identity inside a folder, or null for the fixed cards. */
function folderItemOfEntry(entry: LibraryEntry): { type: FolderItemType; id: string } | null {
  if (entry.kind === "playlist") return { type: "playlist", id: entry.playlist.id };
  if (entry.kind === "saved") return { type: "playlist", id: entry.saved.id };
  if (entry.kind === "album") return { type: "album", id: entry.album.id };
  if (entry.kind === "podcast") return { type: "podcast", id: entry.podcast.id };
  return null;
}

/** One cover for the folder card's 2×2 collage, or null when it has none. */
function coverOfEntry(entry: LibraryEntry | undefined): string | null {
  if (!entry) return null;
  if (entry.kind === "playlist") return entry.playlist.coverUrl || null;
  if (entry.kind === "shared") return entry.shared.coverUrl || null;
  if (entry.kind === "saved") return entry.saved.thumbnail || null;
  if (entry.kind === "album") return entry.album.thumbnail || null;
  if (entry.kind === "podcast") return entry.podcast.thumbnail || null;
  return null;
}

const LANGUAGE_PLAYLIST_MAP: Record<string, string[]> = {
  Hindi: [
    "Bollywood Butter",
    "Trending Chartbusters",
    "Punjabi 101",
    "Indie India",
    "Lofi Chill & Study",
    "Today's Top Hits",
    "Rap Caviar & Hip Hop",
  ],
  English: [
    "Today's Top Hits",
    "Rap Caviar & Hip Hop",
    "Lofi Chill & Study",
    "Indie India",
    "Bollywood Butter",
  ],
  Marathi: [
    "Marathi Hits",
    "Indie India",
    "Today's Top Hits",
    "Bollywood Butter",
  ],
};

export default function Home() {
  const router = useRouter();
  const { currentView, setCurrentView, goBack, backLabel, searchQuery, setSearchQuery, searchSubmitNonce, submitSearch, openCreatePlaylist, openImportPlaylist } = useAppShell();
  const { downloadJobs, downloadRecords, downloadCollections, deleteCollectionDownloads, user, playlists, sharedWithMe, savedPlaylists, savedAlbums, savedPodcasts, likedSongIds, followedArtists, playTrack, playShuffledQueue, playNext, isShuffle, queue, setAppQueue, deletePlaylist, downloads, downloadTestPlaylist, downloadTestPlaylistVisible, downloadTracks, refreshLibrary } = usePlayer();
  const { mode } = useDataMode();
  useImageQuality();
  const { isOffline } = useConnectivity();
  const { downloadCollections: deviceCollections, offlineIds } = usePlayer();
  const availableCollections = useMemo(() => new Map(deviceCollections.flatMap(collection => {
    const count = selectCollectionTracks(collection, offlineIds).length;
    return count ? [[collection.id, { collection, count }] as const] : [];
  })), [deviceCollections, offlineIds]);
  const localMusic = useLocalMusic();
  const localTracks = useMemo(() => getLocalTracksFromSnapshot(localMusic), [localMusic]);
  const playableTracks = useMemo(() => {
    const storedTracks = downloadRecords.filter(record => offlineIds.has(record.id)).map(record => ({
      id: record.id, title: record.title || record.id, artist: record.artist || "",
      album: record.album || "", duration: record.duration || 0,
      coverUrl: record.coverUrl || "", localArtwork: record.localArtwork,
      youtubeId: record.youtubeId, isPodcast: record.isPodcast,
    }));
    return Array.from(new Map(
      [...localTracks, ...downloads.filter(track => offlineIds.has(track.id)), ...storedTracks]
        .map(track => [localDedupeKey(track), track]),
    ).values());
  }, [downloadRecords, downloads, localTracks, offlineIds]);
  const offlineLikedTracks = useMemo(() => {
    const stored = availableCollections.get("playlist:liked")?.collection;
    const ordered = selectCollectionTracks(stored, offlineIds);
    const byId = new Map(playableTracks.map(track => [track.id, track]));
    return ordered.length ? ordered.map(track => byId.get(track.id) ?? track)
      : playableTracks.filter(track => likedSongIds.has(track.id));
  }, [availableCollections, likedSongIds, offlineIds, playableTracks]);
  const openOfflineCollection = (collection: (typeof deviceCollections)[number]) => {
    if (collection.kind === "songs") setCurrentView("downloads");
    else if (collection.id === "playlist:liked") setCurrentView("liked");
    else {
      const separator = collection.id.indexOf(":");
      const kind = collection.id.slice(0, separator);
      if (isBundledShell() && ["album", "mix", "playlist"].includes(kind)) {
        router.push(`/${kind}/${encodeURIComponent(collection.id.slice(separator + 1))}`);
      } else {
        setCurrentView(`offline:${collection.id}`);
      }
    }
  };
  const { mode: homeMode } = useHomeMode();
  const { theme, ready: themeReady } = useTheme();
  // Podcasts discovery is opt-in (Settings). Off = no podcast fetch and no
  // Podcasts search section; Library/save paths stay untouched either way.
  const { enabled: podcastsEnabled } = usePodcastsEnabled();
  // Laptop: Radio in Search follows the desktop Radio switch (same toggle as
  // the Radio page). Phone: Radio stays in the dock; Search uses its own
  // phone-only switch (Settings -> Radio in search), off by default.
  const { enabled: radioEnabled } = useRadioEnabled();
  const { enabled: radioSearchEnabled } = useRadioSearchEnabled();

  const homeScrollerRef = useRef<HTMLElement | null>(null);
  const shellPathname = usePathname();
  const viewScrollPositions = useRef(new Map<string, number>());
  useEffect(() => {
    const scroller = homeScrollerRef.current;
    if (!scroller || shellPathname !== "/") return;
    const restoreTop = viewScrollPositions.current.get(currentView) ?? 0;
    const frame = requestAnimationFrame(() => { scroller.scrollTop = restoreTop; });
    const remember = () => { if (scroller.getClientRects().length) viewScrollPositions.current.set(currentView, scroller.scrollTop); };
    scroller.addEventListener("scroll", remember, { passive: true });
    return () => { cancelAnimationFrame(frame); scroller.removeEventListener("scroll", remember); };
  }, [currentView, shellPathname]);
  // Low mode turns off the automatic next-track (Smart Queue) prefetch.
  // Memoized so TrackRow props and callbacks stay referentially stable.
  const playOptions = useMemo(
    () => (mode === "low" ? { appendSimilar: false } : undefined),
    [mode],
  );
  // Library "+" menu: create a playlist or import one from a link.
  const [libraryAddOpen, setLibraryAddOpen] = useState(false);
  const libraryAddRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!libraryAddOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (libraryAddRef.current?.contains(event.target as Node)) return;
      setLibraryAddOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [libraryAddOpen]);

  const [isPhone, setIsPhone] = useState<boolean | null>(null);
  const [isDesktopViewport, setIsDesktopViewport] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 639.98px)");
    const sync = () => setIsPhone(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  // Matches the app's desktop breakpoint (lg): laptop Settings uses the
  // desktop Radio switch, smaller screens use the phone Radio-in-search switch.
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsDesktopViewport(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const showRadioInSearch = !isOffline && (isDesktopViewport ? radioEnabled : radioSearchEnabled);

  const [searchResults, setSearchResults] = useState<Track[]>([]);
  const [submittedSearchQuery, setSubmittedSearchQuery] = useState("");
  const [searchArtists, setSearchArtists] = useState<{ name: string; image: string; browseId: string }[]>([]);
  const [searchArtistPages, setSearchArtistPages] = useState<
    { slug: string; displayName: string; coverUrl: string | null }[]
  >([]);
  const [searchAlbums, setSearchAlbums] = useState<{ title: string; artist: string; cover: string; browseId: string }[]>([]);
  const [searchPlaylists, setSearchPlaylists] = useState<{ browseId: string; title: string; author: string; thumbnail: string; isCommunity?: boolean }[]>([]);
  const [searchPodcasts, setSearchPodcasts] = useState<{ browseId: string; title: string; author: string; thumbnail: string }[]>([]);
  const [searchRadioStations, setSearchRadioStations] = useState<RadioStation[]>([]);
  const [searchRadioLoading, setSearchRadioLoading] = useState(false);
  const radioSearchRequestRef = useRef<AbortController | null>(null);
  // Phone search filters: multi-select; an empty list means All.
  const [mobileSearchFilters, setMobileSearchFilters] = useState<MobileSearchFilterKey[]>([]);
  // Phone filter chips: tap only toggles the highlight; chips stay in place.
  const selectMobileSearchFilter = (key: MobileSearchFilterKey) => {
    if (key === "all") {
      if (mobileSearchFilters.length === 0) return;
      setMobileSearchFilters([]);
      return;
    }
    setMobileSearchFilters((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  };

  // Toggling Podcasts off must also drop any podcast results already in
  // state from an earlier enabled search — otherwise the search page keeps
  // showing the old "Podcasts" section until the next query runs.
  useEffect(() => {
    if (!podcastsEnabled) setSearchPodcasts([]);
  }, [podcastsEnabled]);
  const [communityHomePlaylists, setCommunityHomePlaylists] = useState<{ browseId: string; title: string; author: string; thumbnail: string; isCommunity?: boolean }[]>([]);
  const [searchTopResult, setSearchTopResult] = useState<Track | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [searchUnavailable, setSearchUnavailable] = useState(false);
  const searchRequestRef = useRef<AbortController | null>(null);
  const searchRequestIdRef = useRef(0);
  const lastSubmittedSearchRef = useRef<{ query: string; nonce: number; search: (query: string) => void } | null>(null);


  const [homeTracks, setHomeTracks] = useState<Track[]>(CURATED_TRACKS);
  const [recommendations, setRecommendations] = useState<Track[]>([]);
  const [forYou, setForYou] = useState<Track[]>([]);
  const [mostPlayed, setMostPlayed] = useState<Track[]>([]);
  const [likedTracks, setLikedTracks] = useState<Track[]>([]);

  const [isEditPlaylistOpen, setIsEditPlaylistOpen] = useState(false);
  const [playlistMenuOpen, setPlaylistMenuOpen] = useState(false);
  const [playlistSortKey, setPlaylistSortKey] = useState<"default" | "title" | "artist" | "duration">("default");
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);
  const [recentlyPlayed, setRecentlyPlayed] = useState<Track[]>([]);
  const [languagePreference, setLanguagePreference] = useState<string>("Hindi");

  const [mounted, setMounted] = useState(false);
  // Phone Library filters: tapping chips narrows the view; none selected = All.
  const [libraryFilters, setLibraryFilters] = useState<LibraryFilterKey[]>([]);
  const libraryChipsRef = useRef<HTMLDivElement | null>(null);
  const [libraryNotice, setLibraryNotice] = useState<string | null>(null);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  // Library "Artists" row: public artist pages this account added, newest first.
  const [libraryArtists, setLibraryArtists] = useState<LibraryArtist[]>([]);
  const [addArtistOpen, setAddArtistOpen] = useState(false);
  const [artistAuthOpen, setArtistAuthOpen] = useState(false);
  // "+" card opens the same editor used on /u/me; a guest signs in first and
  // then gets the same intent back, so nothing is lost across the modal.
  const [artistEditorOpen, setArtistEditorOpen] = useState(false);
  const [pendingArtistAuth, setPendingArtistAuth] = useState<"create" | "add" | null>(null);
  const hasOwnArtistPage = useMemo(
    () => libraryArtists.some((artist) => artist.isOwner),
    [libraryArtists],
  );

  // ── Library folders (single level) ────────────────────────────────────────
  // The server owns folders and their links; this list is refetched when the
  // Library opens and after every change. Items with a link are hidden at the
  // top level and shown inside their folder instead.
  const [libraryFolders, setLibraryFolders] = useState<LibraryFolder[]>([]);
  const [folderSheetFor, setFolderSheetFor] = useState<{ type: FolderItemType; id: string; name: string } | null>(
    null,
  );
  const [folderBusy, setFolderBusy] = useState(false);
  // "+" -> Create folder dialog (no item needed, unlike the copy sheet).
  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  // Folder marked for deletion; the in-app dialog asks before it is removed.
  const [folderToDelete, setFolderToDelete] = useState<{ id: string; name: string } | null>(null);
  // Folder-card actions menu (3-dot, right-click or the folder header button).
  const [folderCardMenu, setFolderCardMenu] = useState<{ x: number; y: number; folderId: string } | null>(
    null,
  );
  // Artist cards use the same custom menu as playlists: no browser menu.
  const [artistMenu, setArtistMenu] = useState<{ x: number; y: number; name: string; href: string } | null>(
    null,
  );
  const folderItemOwners = useMemo(() => {
    const owners = new Map<string, string>();
    for (const folder of libraryFolders) {
      for (const item of folder.items) owners.set(folderItemKey(item.type, item.id), folder.id);
    }
    return owners;
  }, [libraryFolders]);

  const loadLibraryFolders = useCallback(async () => {
    const userId = user?.id;
    if (!userId) {
      setLibraryFolders([]);
      return;
    }
    try {
      const res = await fetch(`/api/library-folders?userId=${encodeURIComponent(userId)}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { folders?: LibraryFolder[] } | null;
      const folders = data?.folders;
      setLibraryFolders(Array.isArray(folders) ? folders : []);
    } catch {
      /* keep the current list; the next visit retries */
    }
  }, [user?.id]);

  const loadLibraryArtists = useCallback(async (): Promise<LibraryArtist[] | null> => {
    // Guests have no session cookie; the API is account-only, so skip it entirely.
    if (!user?.id || !user?.email) {
      setLibraryArtists([]);
      return [];
    }
    try {
      const res = await fetch("/api/library/artists", { cache: "no-store" });
      if (!res.ok) {
        if (res.status === 403) setLibraryArtists([]);
        return null;
      }
      const data = (await res.json()) as { artists?: LibraryArtist[] } | null;
      const artists = Array.isArray(data?.artists) ? data!.artists : [];
      setLibraryArtists(artists);
      return artists;
    } catch {
      /* keep the current row; the next visit retries */
      return null;
    }
  }, [user?.id, user?.email]);

  useEffect(() => {
    void loadLibraryArtists();
  }, [loadLibraryArtists]);

  // After sign-in, resume whatever the guest clicked: create a page or add one.
  useEffect(() => {
    if (!user?.email || !pendingArtistAuth) return;
    const intent = pendingArtistAuth;
    setPendingArtistAuth(null);
    setArtistAuthOpen(false);
    if (intent === "add") {
      setAddArtistOpen(true);
      return;
    }
    // Create: skip the editor when this account already has a page. The fresh
    // row then shows the page card instead of the "+" card.
    void (async () => {
      const artists = await loadLibraryArtists();
      if (artists?.some((artist) => artist.isOwner)) return;
      setArtistEditorOpen(true);
    })();
  }, [loadLibraryArtists, pendingArtistAuth, user?.email]);

  const postLibraryFolders = async (payload: Record<string, unknown>): Promise<boolean> => {
    try {
      const res = await fetch("/api/library-folders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user?.id, ...payload }),
      });
      if (!res.ok) return false;
      await loadLibraryFolders();
      return true;
    } catch {
      return false;
    }
  };

  const inLibraryOrFolder = currentView === "library" || currentView.startsWith("folder:");
  // Opening the Library (or a page change elsewhere) refreshes the row, so a
  // page made on /u/me replaces the "+" card without a reload.
  useEffect(() => {
    if (!inLibraryOrFolder) return;
    queueMicrotask(() => void loadLibraryArtists());
    const onChange = () => void loadLibraryArtists();
    window.addEventListener(ARTIST_PAGE_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(ARTIST_PAGE_CHANGED_EVENT, onChange);
  }, [inLibraryOrFolder, loadLibraryArtists]);
  useEffect(() => {
    if (!inLibraryOrFolder) return;
    queueMicrotask(() => void loadLibraryFolders());
    // A pull-to-refresh / player write dispatches "storage"; folders follow it.
    const onStorage = () => void loadLibraryFolders();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [inLibraryOrFolder, loadLibraryFolders]);

  // Copy, not move: the card stays in the Library and also shows in the folder.
  const handleCopyToFolder = async (folderId: string) => {
      const target = folderSheetFor;
      if (!target || folderBusy) return;
      setFolderBusy(true);
      const name = libraryFolders.find((folder) => folder.id === folderId)?.name ?? "folder";
      const ok = await postLibraryFolders({
        action: "move_item",
        folderId,
        itemType: target.type,
        itemId: target.id,
      });
      setFolderBusy(false);
      setFolderSheetFor(null);
      setLibraryNotice(ok ? `Copied to ${name}` : "Couldn't copy item");
  };

  const handleCreateFolder = async (name: string) => {
      const target = folderSheetFor;
      if (!target || folderBusy) return;
      setFolderBusy(true);
      const ok = await postLibraryFolders({
        action: "create_folder",
        name,
        item: { type: target.type, id: target.id },
      });
      setFolderBusy(false);
      setFolderSheetFor(null);
      setLibraryNotice(ok ? `Copied to ${name}` : "Couldn't create folder");
  };

  // "New" -> Create folder: an empty folder from the Library header.
  const handleCreateEmptyFolder = async (name: string) => {
    if (folderBusy) return;
    setFolderBusy(true);
    const ok = await postLibraryFolders({ action: "create_folder", name });
    setFolderBusy(false);
    if (ok) setCreateFolderOpen(false);
    setLibraryNotice(ok ? `Folder “${name}” created` : "Couldn't create folder");
  };

  const handleRemoveFromFolder = async () => {
    const target = folderSheetFor;
    if (!target || folderBusy) return;
    setFolderBusy(true);
    const ok = await postLibraryFolders({ action: "remove_item", itemType: target.type, itemId: target.id });
    setFolderBusy(false);
    setFolderSheetFor(null);
    setLibraryNotice(ok ? "Removed from folder" : "Couldn't remove item");
  };

  // The delete itself runs from the in-app confirmation dialog.
  const handleDeleteFolder = (folderId: string) => {
    const folder = libraryFolders.find((item) => item.id === folderId);
    setFolderCardMenu(null);
    setFolderToDelete({ id: folderId, name: folder?.name ?? "this folder" });
  };

  const confirmDeleteFolder = async () => {
    const target = folderToDelete;
    if (!target) return;
    setFolderToDelete(null);
    setFolderBusy(true);
    const ok = await postLibraryFolders({ action: "delete_folder", folderId: target.id });
    setFolderBusy(false);
    setLibraryNotice(ok ? "Folder deleted" : "Couldn't delete folder");
    if (ok && currentView === `folder:${target.id}`) goBack();
  };

  // Library playlist cards: right-click menu, pinning and pointer drag-reorder.
  // Kept local to the Library; Player/queue/audio code is untouched.
  const libraryGridRef = useRef<HTMLDivElement | null>(null);
  const libraryTracksCache = useRef(new Map<string, Track[]>());
  const libraryEntries = useMemo<LibraryEntry[]>(
    () => [
      {
        kind: "liked" as const,
        id: "fixed:liked",
        name: "Liked Songs",
        tracks: likedTracks,
        href: "/?view=liked",
      },
      {
        kind: "recent" as const,
        id: "fixed:recent",
        name: "Recently Played",
        tracks: recentlyPlayed,
        href: "/?view=recent",
      },
      {
        kind: "downloads" as const,
        id: "fixed:downloads",
        name: "Downloads",
        tracks: downloads,
        href: "/?view=downloads",
      },
      ...(downloadTestPlaylistVisible && downloadTestPlaylist
        ? [
            {
              kind: "downloadtest" as const,
              id: `test:${downloadTestPlaylist.id}`,
              name: downloadTestPlaylist.name,
              tracks: downloadTestPlaylist.tracks ?? [],
              href: `/playlist/${downloadTestPlaylist.id}`,
              coverUrl: downloadTestPlaylist.coverUrl,
            },
          ]
        : []),
      ...playlists.map((pl) => {
        const mixId = mixIdFromPlaylist(pl.name, pl.description);
        const mixParts = mixId ? (pl.description || "").split(" · ") : [];
        const displayDescription =
          mixId && mixParts[0] === "Mix"
            ? mixParts.slice(2).join(" · ")
            : pl.description;
        return {
          kind: "playlist" as const,
          id: `p:${pl.id}`,
          name: pl.name,
          playlist: mixId ? { ...pl, description: displayDescription || undefined } : pl,
          href: mixId ? `/mix/${encodeURIComponent(mixId)}` : `/?playlist=${pl.id}`,
          mixId,
        };
      }),
      ...sharedWithMe.map((sp) => ({
        kind: "shared" as const,
        id: `shared:${sp.kind}:${sp.id}`,
        name: sp.name,
        shared: sp,
        href: sp.kind === "reference" && sp.shareToken ? `/p/${sp.shareToken}` : `/?playlist=${sp.id}`,
      })),
      ...savedPlaylists.map((sp) => ({
        kind: "saved" as const,
        id: `s:${sp.id}`,
        name: sp.title,
        saved: sp,
        href: sp.id.startsWith("mix:") ? `/mix/${sp.id.slice(4)}` : `/playlist/${sp.id}`,
      })),
      ...savedAlbums.map((album) => ({
        kind: "album" as const,
        id: `a:${album.id}`,
        name: album.title,
        album,
        href: `/album/${album.id}`,
      })),
      ...savedPodcasts.map((podcast) => ({
        kind: "podcast" as const,
        id: `pod:${podcast.id}`,
        name: podcast.title,
        podcast,
        href: `/podcast/${podcast.id}`,
      })),
    ],
    [
      likedTracks,
      recentlyPlayed,
      downloads,
      downloadTestPlaylist,
      downloadTestPlaylistVisible,
      playlists,
      sharedWithMe,
      savedPlaylists,
      savedAlbums,
      savedPodcasts,
    ],
  );
  // Albums are their own category: they no longer sit inside the playlist grid.
  const albumEntries = useMemo(
    () =>
      libraryEntries.filter(
        (entry): entry is Extract<LibraryEntry, { kind: "album" }> => entry.kind === "album",
      ),
    [libraryEntries],
  );
  const {
    orderedItems: orderedLibraryEntries,
    reorderMode: libraryReorderMode,
    beginReorder: beginLibraryReorder,
    finishReorder: finishLibraryReorder,
    menu: libraryMenu,
    menuRef: libraryMenuRef,
    closeMenu: closeLibraryMenu,
    togglePin: toggleLibraryPin,
    isPinned: isLibraryPinned,
    isLocked: isLibraryLocked,
    openMenuAt: openLibraryMenuAt,
  } = useLibraryPlaylistReorder(libraryEntries, libraryGridRef, LIBRARY_FIXED_IDS, {
    onCardLongPress: (entryId) => {
      const entry = libraryEntries.find((item) => item.id === entryId);
      const target = entry ? folderItemOfEntry(entry) : null;
      if (entry && target) setFolderSheetFor({ ...target, name: entry.name });
    },
  });

  // Folder contents resolve from the same Library payload, so a card is either
  // at the top level or inside exactly one folder — never both.
  const entryByFolderKey = useMemo(() => {
    const map = new Map<string, LibraryEntry>();
    for (const entry of libraryEntries) {
      const target = folderItemOfEntry(entry);
      if (target) map.set(folderItemKey(target.type, target.id), entry);
    }
    return map;
  }, [libraryEntries]);

  const activeFolderId = currentView.startsWith("folder:") ? currentView.slice("folder:".length) : null;
  const activeFolder = activeFolderId
    ? libraryFolders.find((folder) => folder.id === activeFolderId) ?? null
    : null;
  const activeFolderEntries = useMemo(() => {
    if (!activeFolder) return [] as LibraryEntry[];
    return activeFolder.items
      .map((item) => entryByFolderKey.get(folderItemKey(item.type, item.id)))
      .filter((entry): entry is LibraryEntry => Boolean(entry));
  }, [activeFolder, entryByFolderKey]);
  const libraryMenuEntry = libraryMenu
    ? libraryEntries.find((entry) => entry.id === libraryMenu.playlistId) ?? null
    : null;

  // Folder contents get their own reorder mode, order and pins. The scope keeps
  // the saved arrangement apart from the Library and from every other folder.
  const folderGridRef = useRef<HTMLDivElement | null>(null);
  const {
    orderedItems: orderedFolderEntries,
    reorderMode: folderReorderMode,
    beginReorder: beginFolderReorder,
    finishReorder: finishFolderReorder,
    menu: folderMenu,
    menuRef: folderMenuRef,
    closeMenu: closeFolderMenu,
    togglePin: toggleFolderPin,
    isPinned: isFolderPinned,
    openMenuAt: openFolderMenuAt,
  } = useLibraryPlaylistReorder(activeFolderEntries, folderGridRef, [], {
    scope: activeFolderId ? `folder:${activeFolderId}` : "folder:none",
    onCardLongPress: (entryId) => {
      const entry = activeFolderEntries.find((item) => item.id === entryId);
      const target = entry ? folderItemOfEntry(entry) : null;
      if (entry && target) setFolderSheetFor({ ...target, name: entry.name });
    },
  });

  // The Albums section reorders and pins on its own, like a folder.
  const albumGridRef = useRef<HTMLDivElement | null>(null);
  const {
    orderedItems: orderedAlbumEntries,
    reorderMode: albumReorderMode,
    beginReorder: beginAlbumReorder,
    finishReorder: finishAlbumReorder,
    menu: albumMenu,
    menuRef: albumMenuRef,
    closeMenu: closeAlbumMenu,
    togglePin: toggleAlbumPin,
    isPinned: isAlbumPinned,
    openMenuAt: openAlbumMenuAt,
  } = useLibraryPlaylistReorder(albumEntries, albumGridRef, [], { scope: "library:albums" });

  const albumMenuEntry = albumMenu
    ? albumEntries.find((entry) => entry.id === albumMenu.playlistId) ?? null
    : null;

  const folderMenuEntry = folderMenu
    ? activeFolderEntries.find((entry) => entry.id === folderMenu.playlistId) ?? null
    : null;

  // Leaving the Library or a folder ends reorder mode, so the dashed outlines
  // and the Done button never stay on after the person goes back.
  useEffect(() => {
    if (currentView !== "library" && libraryReorderMode) finishLibraryReorder();
  }, [currentView, libraryReorderMode, finishLibraryReorder]);
  useEffect(() => {
    if (!currentView.startsWith("folder:") && folderReorderMode) finishFolderReorder();
  }, [currentView, folderReorderMode, finishFolderReorder]);
  useEffect(() => {
    if (currentView !== "library" && albumReorderMode) finishAlbumReorder();
  }, [currentView, albumReorderMode, finishAlbumReorder]);

  // Close the artist menu on an outside press, Escape or a scroll.
  useEffect(() => {
    if (!artistMenu) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('[role="menu"][data-artist-menu]')) return;
      setArtistMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setArtistMenu(null);
    };
    const onScroll = () => setArtistMenu(null);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [artistMenu]);

  // Close the folder-card menu on an outside press, Escape or a scroll.
  useEffect(() => {
    if (!folderCardMenu) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('[role="menu"][aria-label="Folder actions"]')) return;
      setFolderCardMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFolderCardMenu(null);
    };
    const onScroll = () => setFolderCardMenu(null);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [folderCardMenu]);

  useEffect(() => {
    if (!libraryNotice) return;
    const timer = window.setTimeout(() => setLibraryNotice(null), 1800);
    return () => window.clearTimeout(timer);
  }, [libraryNotice]);

  // Recently played + language preference (SSR-safe, runs only after mount)
  useEffect(() => {
    // Defer first-paint-only state so the hydration effect stays side-effect
    // free for React Compiler while the visible result is unchanged.
    queueMicrotask(() => {
      setMounted(true);
      // Load recently played from localStorage (SSR-safe)
      try {
        const raw = localStorage.getItem("recentlyPlayed");
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            setRecentlyPlayed((parsed as Track[]).filter((track) => !isDownloadTestTrack(track)));
          }
        }
        const lang = localStorage.getItem("languagePreference");
        if (lang) setLanguagePreference(lang);
      } catch {}
    });

    const handleStorage = () => {
      try {
        const lang = localStorage.getItem("languagePreference");
        if (lang) setLanguagePreference(lang);
        const storedLikes = localStorage.getItem("likedSongs") || localStorage.getItem("shubhu_liked_songs");
        if (storedLikes) {
          const parsed = JSON.parse(storedLikes);
          if (Array.isArray(parsed)) {
            setLikedTracks((parsed as Track[]).filter((track) => !isDownloadTestTrack(track)));
          }
        }
        const rec = localStorage.getItem("recentlyPlayed");
        if (rec) {
          const parsed = JSON.parse(rec);
          if (Array.isArray(parsed)) {
            setRecentlyPlayed((parsed as Track[]).filter((track) => !isDownloadTestTrack(track)));
          }
        }
      } catch {}
    };

    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [user?.username]);

  // Home chart: load one slate and keep it for this session. The search
  // endpoint is nondeterministic, so re-running this effect used to reload
  // every cover and visibly reshuffle the desktop carousel. The promise lives
  // in a ref so a StrictMode remount cannot start a second request.
  const homeChartLoadRef = useRef<Promise<void> | null>(null);
  const [homeChartReady, setHomeChartReady] = useState(false);

  useEffect(() => {
    // Phone Home uses its own discovery shelves; avoid the desktop chart fetch on mobile.
    if (isPhone !== false) return;
    if (!homeChartLoadRef.current) {
      // Read the pre-paint store so the very first request already honours Low.
      const activeMode = getActiveDataMode();
      const cached = readCachedHomeChart(activeMode);
      if (cached) {
        // Defer the state update so React's effect-body lint rule and the
        // compiler stay happy; the skeleton still hides the card swap.
        queueMicrotask(() => setHomeTracks(cached));
        homeChartLoadRef.current = Promise.resolve();
      } else {
        const homeLimit = activeMode === "low" ? 25 : 50;
        homeChartLoadRef.current = fetch(`/api/search?q=top+hits+india&limit=${homeLimit}&mode=${activeMode}&tracksOnly=1`)
          .then((res) => res.json())
          .then((data) => {
            type SearchTrackItem = { videoId?: string; id?: string; title: string; artist: string; album?: string; thumbnail?: string; coverUrl?: string; duration?: number; artistId?: string };
            const rawTracks: SearchTrackItem[] = Array.isArray(data) ? data : data.tracks || [];
            const mapped = rawTracks
              .map((item: SearchTrackItem) => {
                const vid = item.videoId || (item.id && /^[A-Za-z0-9_-]{11}$/.test(item.id) ? item.id : undefined);
                // No random ids: an unstable key remounts every card and makes
                // the browser download the same artwork again.
                if (!vid) return null;
                const cover = item.thumbnail || item.coverUrl || getYouTubeArtworkUrl(vid, "hq", activeMode) || getDefaultArtworkFallbackUrl();
                return {
                  id: vid,
                  title: item.title,
                  artist: item.artist,
                  album: item.album || "",
                  coverUrl: cover,
                  duration: item.duration || 180,
                  youtubeId: vid,
                  artistId: item.artistId,
                } as Track;
              })
              .filter((track): track is Track => track !== null);
            if (mapped.length > 0) {
              setHomeTracks(mapped);
              writeCachedHomeChart(mapped, activeMode);
            }
          })
          .catch((e) => console.error(e));
      }
    }
    let active = true;
    void homeChartLoadRef.current.then(() => {
      if (active) setHomeChartReady(true);
    });
    return () => {
      active = false;
    };
  }, [isPhone]);

  // Fetch Community Playlists for Home. Aggregates several recent/liked tracks
  // so one song cannot decide the whole row; falls back to the broad default.
  useEffect(() => {
    if (isPhone !== false) return;
    const activeMode = getActiveDataMode();
    let query = "hindi playlist";
    try {
      const raw = localStorage.getItem("recentlyPlayed");
      const recents: Track[] = raw ? JSON.parse(raw) : [];
      const history = [
        ...(Array.isArray(likedTracks) ? likedTracks : []),
        ...(Array.isArray(recents) ? recents : []),
      ];
      const artistCounts = new Map<string, number>();
      const genreCounts = new Map<string, number>();
      history.forEach((t) => {
        if (t.artist && t.artist !== "Unknown Artist") {
          artistCounts.set(t.artist, (artistCounts.get(t.artist) || 0) + 1);
        }
        if (t.genre) genreCounts.set(t.genre, (genreCounts.get(t.genre) || 0) + 1);
      });
      const topArtist = Array.from(artistCounts.entries()).sort((a, b) => b[1] - a[1])[0];
      const topGenre = Array.from(genreCounts.entries()).sort((a, b) => b[1] - a[1])[0];
      // Two or more tracks pointing at the same artist is a real signal.
      if (topArtist && topArtist[1] >= 2) query = `${topArtist[0]} playlist`;
      else if (topGenre && topGenre[1] >= 2) query = `${topGenre[0]} playlist`;
    } catch {}

    fetch(`/api/search?q=${encodeURIComponent(query)}&limit=${activeMode === "low" ? 10 : 20}&mode=${activeMode}`)
      .then((res) => res.json())
      .then((data) => {
        const playlists = Array.isArray(data?.playlists)
          ? data.playlists.filter(
              (playlist: { browseId?: string; title?: string } | null) =>
                playlist?.browseId !== "download-test-playlist" &&
                playlist?.title !== "Download Test Playlist",
            )
          : [];
        if (playlists.length > 0) {
          setCommunityHomePlaylists(playlists.slice(0, 10));
        }
      })
      .catch(() => {});
  }, [recentlyPlayed, likedTracks, mode, isPhone]);

  // Fetch full liked songs when liked view is opened
  useEffect(() => {
    if (typeof window !== "undefined") {
      queueMicrotask(() => {
        try {
          const stored = localStorage.getItem("likedSongs") || localStorage.getItem("shubhu_liked_songs");
          if (stored) {
            const parsed = JSON.parse(stored);
            if (Array.isArray(parsed) && parsed.length > 0) {
              setLikedTracks((parsed as Track[]).filter((track) => !isDownloadTestTrack(track)));
            }
          }
        } catch {}
      });
    }

    if (currentView === "liked" && user?.id && !isOffline) {
      fetch(`/api/library?userId=${user.id}`)
        .then((res) => res.json())
        .then((data) => {
          if (data.likedSongs && data.likedSongs.length > 0) {
            const cleanLiked = (data.likedSongs as Track[]).filter(
              (track) => !isDownloadTestTrack(track),
            );
            setLikedTracks(cleanLiked);
            try {
              localStorage.setItem("likedSongs", JSON.stringify(cleanLiked));
            } catch {}
          }
        })
        .catch(() => {});
    }
  }, [currentView, user?.id, likedSongIds, isOffline]);

  // Recommended For You. The server ranks a per-user slate when it can; the
  // previous local + /api/next build stays as the exact fallback, and the
  // section's visibility still depends only on `recommendations.length`.
  const recommendSessionRef = useRef<string>("");

  useEffect(() => {
    const activeMode = getActiveDataMode();
    // Stable per page load, so the server can keep one slate for this session.
    if (!recommendSessionRef.current) {
      recommendSessionRef.current = `rec_${Math.random().toString(36).slice(2, 10)}`;
    }

    const seeds: { track: Track; videoId: string }[] = [];
    const seen = new Set<string>();

    [...recentlyPlayed, ...likedTracks].forEach((track) => {
      if (seeds.length >= 3 || !track?.id || seen.has(track.id)) return;
      const videoId =
        track.youtubeId || (/^[A-Za-z0-9_-]{11}$/.test(track.id) ? track.id : "");
      if (!videoId) return;
      seen.add(track.id);
      seeds.push({ track, videoId });
    });

    if (seeds.length === 0) {
      queueMicrotask(() => setRecommendations([]));
      return;
    }

    let cancelled = false;

    const buildFromRadio = () => {
      Promise.all(
        seeds.map(async ({ videoId }) => {
          try {
            const res = await fetch(`/api/next?videoId=${encodeURIComponent(videoId)}&mode=${activeMode}`);
            if (!res.ok) return [];
            const data = await res.json();
            return Array.isArray(data) ? data : [];
          } catch {
            return [];
          }
        }),
      )
        .then((pages) => {
          if (cancelled) return;

          const seedIds = new Set(seeds.map(({ track }) => track.id));
          const merged = new Map<string, Track>();

          for (const page of pages) {
            const items = page as {
              videoId?: string;
              title?: string;
              artist?: string;
              album?: string;
              thumbnail?: string;
              duration?: number;
            }[];

            for (const item of items) {
              if (
                !item?.videoId ||
                !item.title ||
                seedIds.has(item.videoId) ||
                merged.has(item.videoId)
              ) {
                continue;
              }
              merged.set(item.videoId, {
                id: item.videoId,
                title: item.title,
                artist: item.artist || "Unknown Artist",
                album: item.album || "",
                coverUrl:
                  item.thumbnail ||
                  getYouTubeArtworkUrl(item.videoId, "hq", mode) ||
                  getDefaultArtworkFallbackUrl(),
                duration: item.duration || 180,
                youtubeId: item.videoId,
              });
            }
          }

          setRecommendations(
            Array.from(merged.values())
              .filter((track) => !isDownloadTestTrack(track))
              .slice(0, recommendationLimit),
          );
        })
        .catch((e) => console.error("Error building recommendations:", e));
    };

    const userId = user?.id;
    const recommendationLimit = activeMode === "low" ? 10 : 20;
    if (userId) {
      const params = new URLSearchParams({
        userId,
        section: "recommended",
        limit: String(recommendationLimit),
        session: recommendSessionRef.current,
        mode: activeMode,
      });
      fetch(`/api/recommend?${params.toString()}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data: unknown) => {
          if (cancelled) return;
          const payload = data as { recommended?: Track[] } | null;
          const ranked = payload?.recommended;
          const playable = (Array.isArray(ranked) ? ranked : []).filter((track) => {
            if (!track || !track.id || isDownloadTestTrack(track)) return false;
            return Boolean(track.youtubeId && /^[A-Za-z0-9_-]{11}$/.test(track.youtubeId)) ||
              /^[A-Za-z0-9_-]{11}$/.test(track.id);
          });
          if (playable.length === 0) {
            buildFromRadio();
            return;
          }
          setRecommendations(playable.slice(0, recommendationLimit));
        })
        .catch(() => {
          if (!cancelled) buildFromRadio();
        });
    } else {
      buildFromRadio();
    }

    return () => {
      cancelled = true;
    };
  }, [recentlyPlayed, likedTracks, user?.id, mode]);

  // Additional Home sources with a single source of truth each:
  //   most  -> real play counts from song_stats
  //   for-you -> overall-taste slate (no seed-track bias)
  useEffect(() => {
    if (isPhone !== false) return;
    const userId = user?.id;
    const activeMode = getActiveDataMode();
    let cancelled = false;

    const fetchTracks = async (section: "most" | "for-you", limit: number) => {
      const params = new URLSearchParams({
        userId: userId ?? "",
        section,
        limit: String(limit),
        session: recommendSessionRef.current,
        mode: activeMode,
      });
      const res = await fetch(`/api/recommend?${params.toString()}`);
      if (!res.ok) return [] as Track[];
      const data = (await res.json()) as { tracks?: Track[] } | null;
      return Array.isArray(data?.tracks)
        ? data.tracks.filter((track) => !isDownloadTestTrack(track))
        : [];
    };

    const run = async () => {
      if (!userId) {
        if (!cancelled) {
          setForYou([]);
          setMostPlayed([]);
        }
        return;
      }
      const [most, personal] = await Promise.all([
        fetchTracks("most", activeMode === "low" ? 4 : 8),
        fetchTracks("for-you", activeMode === "low" ? 5 : 10),
      ]);
      if (cancelled) return;
      setMostPlayed(most);
      setForYou(personal);
    };

    run().catch((err) => {
      if (!cancelled) console.error("Error loading Home personalisation:", err);
    });

    return () => {
      cancelled = true;
    };
  }, [user?.id, mode, isPhone]);

  useEffect(() => {
    if (!shareNotice) return;
    const timeout = setTimeout(() => setShareNotice(null), 2500);
    return () => clearTimeout(timeout);
  }, [shareNotice]);

  const clearSearchResults = useCallback((clearRadio = true) => {
    searchRequestRef.current?.abort();
    searchRequestRef.current = null;
    setMobileSearchFilters([]);
    setSearchResults([]);
    setSearchArtists([]);
    setSearchArtistPages([]);
    setSearchAlbums([]);
    setSearchPlaylists([]);
    setSearchPodcasts([]);
    setSearchTopResult(null);
    setIsSearching(false);
    setSearchUnavailable(false);
    if (clearRadio) {
      radioSearchRequestRef.current?.abort();
      radioSearchRequestRef.current = null;
      setSearchRadioStations([]);
      setSearchRadioLoading(false);
    }
  }, []);

  useEffect(() => {
    // Initialize MediaStore local music scanner on app startup.
    // This populates the shared snapshot so Search, Library and Downloads
    // can surface pre-existing Android Music Store tracks offline.
    if (typeof window !== "undefined") {
      initLocalMusic().catch((e) => {
        console.error("initLocalMusic failed", e);
      });
    }
  }, []);

  const runRadioSearch = useCallback((rawQuery: string) => {
    radioSearchRequestRef.current?.abort();
    radioSearchRequestRef.current = null;
    const q = rawQuery.trim();
    if (!q || isOffline) {
      setSearchRadioStations([]);
      setSearchRadioLoading(false);
      return;
    }
    const controller = new AbortController();
    radioSearchRequestRef.current = controller;
    setSearchRadioLoading(true);
    fetch(`/api/radio/search?q=${encodeURIComponent(q)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`radio_search_${res.status}`);
        return (await res.json()) as { stations?: RadioStation[] };
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setSearchRadioStations(Array.isArray(data.stations) ? data.stations : []);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        setSearchRadioStations([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setSearchRadioLoading(false);
      });
  }, [isOffline]);

  const runSearch = useCallback((rawQuery: string) => {
    const trimmedQuery = rawQuery.trim();
    if (!trimmedQuery) {
      setSubmittedSearchQuery("");
      clearSearchResults();
      return;
    }

    setSubmittedSearchQuery(trimmedQuery);
    clearSearchResults(false);

    const localResults = searchLocalTracks(
      playableTracks,
      trimmedQuery,
      50,
    );
    if (isOffline) {
      setSearchResults(localResults);
      setSearchTopResult(localResults[0] || null);
      return;
    }

    const controller = new AbortController();
    searchRequestRef.current = controller;
    const requestId = ++searchRequestIdRef.current;
    setMobileSearchFilters([]);
    setIsSearching(true);
    const activeMode = getActiveDataMode();
    const searchLimit = activeMode === "low" ? 25 : 50;

    fetch(`/api/search?q=${encodeURIComponent(trimmedQuery)}&limit=${searchLimit}&mode=${activeMode}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok || !/\bapplication\/json\b/i.test(res.headers.get("content-type") || "")) {
          throw new Error(`Invalid search response (HTTP ${res.status})`);
        }
        const data = await res.json();
        if (controller.signal.aborted || requestId !== searchRequestIdRef.current) return;
        if (!Array.isArray(data) && !Array.isArray(data?.tracks)) throw new Error("Invalid search results");

        const rawTracks: { videoId?: string; id?: string; title: string; artist: string; album?: string; thumbnail?: string; coverUrl?: string; duration?: number; artistId?: string }[] = Array.isArray(data)
          ? data
          : data.tracks || [];
        const hasVideoId = (item: { videoId?: string; id?: string }) =>
          Boolean(item.videoId || (item.id && /^[A-Za-z0-9_-]{11}$/.test(item.id)));
        const toTrack = (item: { videoId?: string; id?: string; title: string; artist: string; album?: string; thumbnail?: string; coverUrl?: string; duration?: number; artistId?: string }): Track => {
          const vid = item.videoId || (item.id && /^[A-Za-z0-9_-]{11}$/.test(item.id) ? item.id : undefined);
          return {
            id: vid || item.id || "",
            title: item.title,
            artist: item.artist,
            album: item.album || "",
            coverUrl: resolveAssetUrl(item.thumbnail || item.coverUrl || getYouTubeArtworkUrl(vid, "hq", activeMode) || getDefaultArtworkFallbackUrl()),
            duration: item.duration || 0,
            youtubeId: vid,
            artistId: item.artistId,
          };
        };
        const mappedTracks = rawTracks.filter(hasVideoId).map(toTrack);
        const onlineIds = new Set(mappedTracks.map(track => track.id));
        const tracks = [...mappedTracks, ...localResults.filter(track => !onlineIds.has(track.id))];
        // Songs / artists / albums / playlists show immediately; the opt-in
        // podcast lookup runs separately below and never delays the results.
        setSearchResults(tracks);
        if (Array.isArray(data)) {
          setSearchArtists([]);
          setSearchArtistPages([]);
          setSearchAlbums([]);
          setSearchPlaylists([]);
          setSearchTopResult(tracks[0] || null);
        } else {          setSearchTopResult(
            data.topResult && hasVideoId(data.topResult) ? toTrack(data.topResult) : tracks[0] || null,
          );
          setSearchArtists(
            (data.artists || []).map((artist: { name: string; thumbnail?: string; browseId?: string }) => ({
              name: artist.name,
              image: artist.thumbnail || "/placeholder.svg",
              browseId: artist.browseId || "",
            })),
          );
          setSearchArtistPages(
            (Array.isArray(data.artistPages) ? data.artistPages : [])
              .map((artist: { slug?: string; displayName?: string; coverUrl?: string | null }) => ({
                slug: artist.slug || "",
                displayName: artist.displayName || "",
                coverUrl: artist.coverUrl || null,
              }))
              .filter((artist: { slug: string }) => artist.slug.length > 0),
          );
          setSearchAlbums(
            (data.albums || []).map((album: { title: string; artist?: string; thumbnail?: string; browseId?: string }) => ({
              title: album.title,
              artist: album.artist || "",
              cover: album.thumbnail || "/placeholder.svg",
              browseId: album.browseId || "",
            })),
          );
          setSearchPlaylists(data.playlists || []);
        }
        setIsSearching(false);

        // Podcasts are opt-in (Settings). Off by default, so don't even fetch;
        // the Library filter and saved shows are never gated by this.
        if (!getActivePodcastsEnabled()) {
          setSearchPodcasts([]);
          return;
        }
        fetch(`/api/podcast?q=${encodeURIComponent(trimmedQuery)}`, { signal: controller.signal })
          .then((podcastRes) => (podcastRes.ok ? podcastRes.json() : { shows: [] }))
          .then((podcastData: { shows?: { browseId: string; title: string; author?: string; thumbnail?: string }[] }) => {
            if (controller.signal.aborted || requestId !== searchRequestIdRef.current) return;
            // If the query names a music artist, only keep podcasts actually
            // authored by that name. YouTube Music's podcast filter otherwise
            // returns random shows that merely mention the artist, which made
            // "mc stan" / "arijit singh" look like podcasters.
            const artistNames: string[] = [];
            if (data && typeof data === "object" && !Array.isArray(data)) {
              const payload = data as {
                artists?: { name?: string }[];
                artistPages?: { displayName?: string }[];
                tracks?: { artist?: string }[];
                topResult?: { artist?: string };
              };
              for (const artist of payload.artists || []) {
                if (artist?.name) artistNames.push(artist.name);
              }
              for (const page of payload.artistPages || []) {
                if (page?.displayName) artistNames.push(page.displayName);
              }
              for (const track of payload.tracks || []) {
                if (track?.artist) artistNames.push(track.artist);
              }
              if (payload.topResult?.artist) artistNames.push(payload.topResult.artist);
            }
            const queryMatchesArtist = artistNames.some((name) =>
              matchesSearchQueryTokens(name, trimmedQuery),
            );
            const shows = Array.isArray(podcastData.shows) ? podcastData.shows : [];
            const relevantShows = shows.filter((show) => {
              const author = show.author || "";
              if (queryMatchesArtist) return matchesSearchPodcastTokens(author, trimmedQuery);
              return (
                matchesSearchPodcastTokens(author, trimmedQuery) ||
                matchesSearchPodcastTokens(show.title, trimmedQuery)
              );
            });
            setSearchPodcasts(
              relevantShows.map((show) => ({
                browseId: show.browseId,
                title: show.title,
                author: show.author || "",
                thumbnail: show.thumbnail || getDefaultArtworkFallbackUrl(),
              })),
            );
          })
          .catch(() => {
            if (!controller.signal.aborted && requestId === searchRequestIdRef.current) {
              setSearchPodcasts([]);
            }
          });
      })
      .catch((error) => {
        if (controller.signal.aborted || requestId !== searchRequestIdRef.current) return;
        console.error("Search failed", error);
        setSearchUnavailable(true);
        setSearchResults(localResults);
        setSearchTopResult(localResults[0] || null);
        setIsSearching(false);
      });
  }, [clearSearchResults, isOffline, playableTracks]);

  // Search only runs on explicit submission (Enter/Go/icon). Typing updates input only.
  useEffect(() => {
    if (currentView !== "search") return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      lastSubmittedSearchRef.current = null;
      queueMicrotask(() => clearSearchResults());
      return;
    }
    if (!isOffline && searchSubmitNonce === 0 && !lastSubmittedSearchRef.current) return;
    const previous = lastSubmittedSearchRef.current;
    if (previous && previous.query === trimmed && previous.nonce === searchSubmitNonce && previous.search === runSearch) return;
    lastSubmittedSearchRef.current = { query: trimmed, nonce: searchSubmitNonce, search: runSearch };
    // Remember taste queries for the Podcasts hub ("Made for you").
    try {
      const stored = JSON.parse(window.localStorage.getItem("shubhu_search_history") || "[]") as string[];
      const next = [trimmed, ...stored.filter((q) => q.toLowerCase() !== trimmed.toLowerCase())].slice(0, 12);
      window.localStorage.setItem("shubhu_search_history", JSON.stringify(next));
    } catch { /* private mode — hub falls back to Indian defaults */ }
    queueMicrotask(() => runSearch(trimmed));
  }, [clearSearchResults, currentView, isOffline, runSearch, searchQuery, searchSubmitNonce]);

  // Radio stations shelf on the Search page. It follows the same submitted
  // query as song search but loads separately, so songs never wait for radio.
  useEffect(() => {
    if (currentView !== "search") return;
    if (!showRadioInSearch) {
      radioSearchRequestRef.current?.abort();
      radioSearchRequestRef.current = null;
      setSearchRadioStations([]);
      setSearchRadioLoading(false);
      return;
    }
    const submitted = lastSubmittedSearchRef.current;
    if (!submitted) {
      radioSearchRequestRef.current?.abort();
      radioSearchRequestRef.current = null;
      setSearchRadioStations([]);
      setSearchRadioLoading(false);
      return;
    }
    runRadioSearch(submitted.query);
  }, [showRadioInSearch, currentView, searchSubmitNonce, runRadioSearch]);

  useEffect(
    () => () => {
      searchRequestRef.current?.abort();
      radioSearchRequestRef.current?.abort();
    },
    [],
  );

  // Resolve custom playlist if in view
  const activeCustomPlaylist = currentView.startsWith("playlist:")
    ? playlists.find((p) => p.id === currentView.replace("playlist:", ""))
    : null;
  useCollectionManifest({
    kind: "playlist", id: `playlist:${activeCustomPlaylist?.id ?? ""}`,
    title: activeCustomPlaylist?.name ?? "Playlist", artworkUrl: activeCustomPlaylist?.coverUrl,
    description: activeCustomPlaylist?.description, author: user?.username,
  }, activeCustomPlaylist?.tracks ?? [], !isOffline && Boolean(activeCustomPlaylist?.tracks));
  useCollectionManifest({ kind: "playlist", id: "playlist:liked", title: "Liked Songs" },
    likedTracks, !isOffline && currentView === "liked" && likedTracks.length > 0);

  // Custom playlist dominant color
  const playlistDominantColor = useDominantColor(activeCustomPlaylist?.coverUrl);

  // Playlist page "Sort by" — display order only, does not rewrite stored order.
  const displayedPlaylistTracks = useMemo(() => {
    const tracks = [...(activeCustomPlaylist?.tracks ?? [])];
    if (playlistSortKey === "title") {
      tracks.sort((a, b) => a.title.localeCompare(b.title));
    } else if (playlistSortKey === "artist") {
      tracks.sort((a, b) => a.artist.localeCompare(b.artist));
    } else if (playlistSortKey === "duration") {
      tracks.sort((a, b) => a.duration - b.duration);
    }
    return tracks;
  }, [activeCustomPlaylist, playlistSortKey]);

  const handleSharePlaylist = () => {
    if (!activeCustomPlaylist) return;
    setPlaylistMenuOpen(false);
    setShareDialogOpen(true);
  };

  const handleAddPlaylistToQueue = () => {
    if (!activeCustomPlaylist?.tracks?.length) return;
    const queueIds = new Set(queue.map((track) => track.id));
    const additions = activeCustomPlaylist.tracks.filter((track) => !queueIds.has(track.id));
    if (additions.length > 0) setAppQueue([...queue, ...additions]);
    setPlaylistMenuOpen(false);
    setShareNotice("Added to queue");
  };



  const handleDeletePlaylist = async () => {
    if (!activeCustomPlaylist) return;
    if (!window.confirm(`Delete "${activeCustomPlaylist.name}"? This cannot be undone.`)) return;
    await deletePlaylist(activeCustomPlaylist.id);
    setPlaylistMenuOpen(false);
    // Return to whatever opened the playlist; the deleted view must not stay
    // on the back stack.
    goBack();
  };

  // ── Library playlist card menu actions (existing playback/download helpers) ──
  // Saved playlists/albums don't keep their tracks in the library payload, so
  // load them from the same endpoint their own pages use (cached per card).
  const loadLibraryEntryTracks = async (entry: LibraryEntry): Promise<Track[]> => {
    if (entry.kind === "playlist") return entry.playlist.tracks ?? [];
    if (entry.kind === "shared") return entry.shared.tracks;
    if (
      entry.kind === "liked" ||
      entry.kind === "recent" ||
      entry.kind === "downloads" ||
      entry.kind === "downloadtest"
    ) {
      return entry.tracks;
    }
    const cached = libraryTracksCache.current.get(entry.id);
    if (cached) return cached;
    const url =
      entry.kind === "saved"
        ? `/api/playlist?id=${encodeURIComponent(entry.saved.id)}`
        : entry.kind === "podcast"
          ? `/api/podcast?id=${encodeURIComponent(entry.podcast.id)}`
          : `/api/album?id=${encodeURIComponent(entry.album.id)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error("Failed to load tracks");
    const data: { tracks?: LibraryApiTrack[]; episodes?: LibraryApiTrack[] } = await res.json();
    const rawItems = entry.kind === "podcast" ? data.episodes ?? [] : data.tracks ?? [];
    const tracks: Track[] = rawItems
      .filter((item): item is LibraryApiTrack & { videoId: string } => Boolean(item.videoId))
      .map((item) => ({
        id: item.videoId,
        title: item.title || "Unknown track",
        artist: item.artist || "Unknown artist",
        album: item.album || "",
        coverUrl:
          item.thumbnail ||
          getYouTubeArtworkUrl(item.videoId, "hq") ||
          getDefaultArtworkFallbackUrl(),
        duration: item.duration || 0,
        youtubeId: item.videoId,
      }));
    libraryTracksCache.current.set(entry.id, tracks);
    return tracks;
  };

  const libraryEntryDownloadGroup = (entry: LibraryEntry, total?: number) => {
    if (entry.kind === "shared") {
      return {
        kind: "playlist" as const,
        id: entry.shared.kind === "reference" && entry.shared.shareToken ? `shared:${entry.shared.shareToken}` : `playlist:${entry.shared.id}`,
        title: entry.name,
        index: 0,
        total,
        artworkUrl: entry.shared.coverUrl || undefined,
        author: entry.shared.ownerName,
      };
    }
    if (entry.kind === "playlist") {
      return {
        kind: "playlist" as const,
        id: entry.mixId ? `mix:${entry.mixId}` : `playlist:${entry.playlist.id}`,
        title: entry.name,
        index: 0,
        total,
        artworkUrl: entry.playlist.coverUrl || undefined,
        author: entry.playlist.userId || undefined,
        description: entry.playlist.description || undefined,
      };
    }
    if (entry.kind === "saved") {
      return {
        kind: "playlist" as const,
        id: `playlist:${entry.saved.id}`,
        title: entry.name,
        index: 0,
        total,
        artworkUrl: entry.saved.thumbnail || undefined,
        author: entry.saved.author || undefined,
      };
    }
    if (entry.kind === "album") {
      return {
        kind: "album" as const,
        id: `album:${entry.album.id}`,
        title: entry.name,
        index: 0,
        total,
        artworkUrl: entry.album.thumbnail || undefined,
        author: entry.album.author || undefined,
      };
    }
    if (entry.kind === "podcast") {
      return {
        kind: "podcast" as const,
        id: `podcast:${entry.podcast.id}`,
        title: entry.name,
        index: 0,
        total,
        artworkUrl: entry.podcast.thumbnail || undefined,
        author: entry.podcast.author || undefined,
      };
    }
    return {
      kind: "playlist" as const,
      id: entry.kind === "liked" ? "playlist:liked" : entry.kind === "downloadtest" ? `playlist:${downloadTestPlaylist.id}` : `playlist:${entry.id}`,
      title: entry.name,
      index: 0,
      total,
      artworkUrl:
        entry.kind === "downloadtest"
          ? entry.coverUrl || undefined
          : entry.tracks[0]?.coverUrl || undefined,
    };
  };

  const handleLibraryPlay = async () => {
    const entry = libraryMenuEntry;
    closeLibraryMenu();
    if (!entry) return;
    try {
      const tracks = await loadLibraryEntryTracks(entry);
      if (!tracks.length) { setLibraryNotice("No songs here"); return; }
      void playTrack(tracks[0], tracks, playOptions);
    } catch {
      setLibraryNotice("Couldn't load playlist");
    }
  };

  const handleLibraryAddToQueue = async () => {
    const entry = libraryMenuEntry;
    closeLibraryMenu();
    if (!entry) return;
    try {
      const tracks = await loadLibraryEntryTracks(entry);
      if (!tracks.length) { setLibraryNotice("No songs here"); return; }
      const ids = new Set(queue.map((track) => track.id));
      const additions = tracks.filter((track) => !ids.has(track.id));
      if (additions.length > 0) setAppQueue([...queue, ...additions]);
      setLibraryNotice(additions.length > 0 ? "Added to queue" : "Already in queue");
    } catch {
      setLibraryNotice("Couldn't load playlist");
    }
  };

  const handleLibraryPlayNext = async () => {
    const entry = libraryMenuEntry;
    closeLibraryMenu();
    if (!entry) return;
    try {
      const tracks = await loadLibraryEntryTracks(entry);
      if (!tracks.length) { setLibraryNotice("No songs here"); return; }
      // playNext inserts one track after the current one; reverse so the order stays.
      [...tracks].reverse().forEach((track) => playNext(track));
      setLibraryNotice("Playing next");
    } catch {
      setLibraryNotice("Couldn't load playlist");
    }
  };

  const handleLibraryCopyLink = async () => {
    const entry = libraryMenuEntry;
    closeLibraryMenu();
    if (!entry) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${entry.href}`);
      setLibraryNotice("Link copied");
    } catch {
      setLibraryNotice("Could not copy link");
    }
  };

  const handleLibraryStopSharing = async () => {
    const entry = libraryMenuEntry;
    closeLibraryMenu();
    if (!entry || entry.kind !== "playlist") return;
    if (
      !window.confirm(
        `Stop sharing "${entry.name}"? Link band ho jayega aur editors ka access hat jayega.`,
      )
    ) {
      return;
    }
    try {
      const res = await fetch(
        `/api/playlists/${encodeURIComponent(entry.playlist.id)}/share`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "stop" }),
        },
      );
      if (!res.ok) throw new Error("Could not stop sharing");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("share-links-changed"));
      }
      await refreshLibrary();
      setLibraryNotice("Sharing stopped");
    } catch {
      setLibraryNotice("Could not stop sharing");
    }
  };


  const handleLibraryPin = () => {
    const entry = libraryMenuEntry;
    if (!entry) return;
    const wasPinned = isLibraryPinned(entry.id);
    toggleLibraryPin(entry.id);
    setLibraryNotice(wasPinned ? "Unpinned" : "Pinned to top");
  };

  // Step 2 & 3: Smart recommendations calculation
  const { topGenres, hasListeningHistory, madeForYouTracks, prioritizedPlaylists } = useMemo(() => {
    const genreCounts: Record<string, number> = {};
    const allHistory = [...likedTracks, ...recentlyPlayed];

    allHistory.forEach((song) => {
      if (song.genre) {
        genreCounts[song.genre] = (genreCounts[song.genre] || 0) + 1;
      }
    });

    const genres = Object.entries(genreCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([genre]) => genre);

    // Combine pool: curated + home tracks + recently played
    const pool = Array.from(
      new Map(
        [...CURATED_TRACKS, ...homeTracks, ...recommendations].map((t) => [t.id, t])
      ).values()
    );

    // Filter "Made For You":
    // a) language match (song.language === preference)
    // b) genre match (song.genre in topGenres)
    // If no listening history -> show "Featured Picks" with curated Hindi/popular songs instead
    let madeForYou: Track[] = [];
    if (allHistory.length > 0 && genres.length > 0) {
      madeForYou = pool.filter((song) => {
        const matchLang = !song.language || song.language.toLowerCase() === languagePreference.toLowerCase();
        const matchGenre = song.genre && genres.includes(song.genre);
        return matchLang || matchGenre;
      });
    }

    // Fallback: if no history or empty madeForYou -> pick curated tracks matching language or top curated
    if (madeForYou.length === 0) {
      madeForYou = CURATED_TRACKS.filter(
        (t) => !t.language || t.language.toLowerCase() === "hindi" || t.language.toLowerCase() === languagePreference.toLowerCase()
      );
      if (madeForYou.length === 0) {
        madeForYou = CURATED_TRACKS;
      }
    }

    // The engine's overall-taste slate (long-term + bounded mood) is a stronger
    // source than local genre matching whenever it has real picks.
    if (forYou.length > 0) madeForYou = forYou;

    // Prioritized playlists based on language
    const preferredNames = LANGUAGE_PLAYLIST_MAP[languagePreference] || LANGUAGE_PLAYLIST_MAP.Hindi;
    const prioritized = [...FEATURED_PLAYLISTS].sort((a, b) => {
      const idxA = preferredNames.indexOf(a.name);
      const idxB = preferredNames.indexOf(b.name);
      const valA = idxA === -1 ? 999 : idxA;
      const valB = idxB === -1 ? 999 : idxB;
      return valA - valB;
    });

    return {
      topGenres: genres,
      hasListeningHistory: allHistory.length > 0,
      madeForYouTracks: madeForYou.slice(0, 10),
      prioritizedPlaylists: prioritized,
    };
  }, [likedTracks, recentlyPlayed, languagePreference, homeTracks, recommendations, forYou]);

  // Home data (the "All" feed — there is no mood filtering anymore).
  const displayHomeTracks = homeTracks;
  const displayPopularTracks = homeTracks.slice(0, 10);
  // Real play counts win over the 6-item localStorage recents list.
  const displayMostPlayed =
    mostPlayed.length > 0
      ? mostPlayed.slice(0, 8)
      : recentlyPlayed.length > 0
        ? recentlyPlayed.slice(0, 8)
        : homeTracks.slice(0, 8);
  const displayPlaylists = communityHomePlaylists;
  const libraryShowAll = libraryFilters.length === 0;
  const showPlaylists = libraryShowAll || libraryFilters.includes("playlists");
  const showMixes = libraryShowAll || libraryFilters.includes("mixes");
  const showShared = libraryShowAll || libraryFilters.includes("shared");
  const showArtists = libraryShowAll || libraryFilters.includes("artists");
  const showAlbums = libraryShowAll || libraryFilters.includes("albums");
  const showPodcasts = libraryShowAll || libraryFilters.includes("podcasts");
  const showFolders = libraryShowAll || libraryFilters.includes("folders");
  const hasMixEntries = libraryEntries.some((entry) => entry.kind === "playlist" && entry.mixId);
  // A folder is a copy: the card keeps its place in the Library while it also
  // shows inside the folder, so nothing is filtered out here.
  const visibleLibraryEntries = orderedLibraryEntries.filter((entry) => {
    // Albums and podcasts render in their own sections below the folders.
    if (entry.kind === "album" || entry.kind === "podcast") return false;
    if (entry.kind === "recent" || entry.kind === "downloads" || entry.kind === "downloadtest") {
      return libraryShowAll;
    }
    if (entry.kind === "shared") return showShared;
    if (entry.kind === "playlist") {
      if (entry.mixId) return showMixes;
      return showPlaylists || (showShared && entry.playlist.shareMode === "two_way");
    }
    return showPlaylists;
  });
  const toggleLibraryFilter = (key: LibraryFilterKey) => {
    setLibraryFilters((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  };
  // Chip order: All first, then the picked filters in the order they were
  // picked, then the rest in their original order. Unpicking a chip lets it
  // drop back to its old place on the right.
  const orderedLibraryChips = useMemo(() => {
    const allChip = LIBRARY_CHIPS[0]!;
    const rest = LIBRARY_CHIPS.filter(
      (chip) => chip.key !== "all" && (chip.key !== "mixes" || hasMixEntries || isOffline),
    );
    const selected = libraryFilters.flatMap((key) => {
      const chip = rest.find((item) => item.key === key);
      return chip ? [chip] : [];
    });
    const selectedKeys = new Set(selected.map((chip) => chip.key));
    const unselected = rest.filter((chip) => !selectedKeys.has(chip.key));
    return [allChip, ...selected, ...unselected];
  }, [libraryFilters, hasMixEntries, isOffline]);
  // When a chip moves next to All, bring the row back to the start so All and
  // the newly picked chip are both visible. Unpicking does the same.
  useEffect(() => {
    const row = libraryChipsRef.current;
    if (!row) return;
    row.scrollTo({ left: 0, behavior: "smooth" });
  }, [libraryFilters]);
  const hasLibraryMatches =
    libraryShowAll ||
    showPlaylists ||
    showMixes ||
    (showShared && sharedWithMe.length > 0) ||
    (showFolders && libraryFolders.length > 0) ||
    (showAlbums && savedAlbums.length > 0) ||
    (showPodcasts && savedPodcasts.length > 0) ||
    (showArtists && (libraryArtists.length > 0 || followedArtists.length > 0));

  const offlineSearchCollections = isOffline && searchQuery.trim()
    ? [...availableCollections.values()].filter(({ collection }) =>
      collection.name.toLowerCase().includes(searchQuery.trim().toLowerCase()))
    : [];
  const visibleLikedTracks = isOffline ? offlineLikedTracks : likedTracks;

  return (
    <>
      {/* Scrollable Viewport */}
      <main ref={homeScrollerRef} className={`wrap app-scroll-pad flex-1 overflow-y-auto px-4 sm:px-8 scrollbar-thin scrollbar-thumb-neutral-800 ${currentView === "downloads" ? "py-0 sm:py-6" : "py-4 sm:py-6"}`}>
          {/* ===================== HOME VIEW ===================== */}
          {currentView === "home" && isOffline && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <h1 className="font-display text-2xl font-semibold">Home</h1>
                <button type="button" className="p-2 sm:hidden" aria-label="Settings" onClick={() => router.push("/settings")}><SettingsIcon size={22} /></button>
              </div>
              {!playableTracks.length && !availableCollections.size && <p className="text-sm text-neutral-400">No music available offline.</p>}
              {availableCollections.size > 0 && (
                <div className="library-grid shubhu-thumb-grid grid grid-cols-3 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-4">
                  {[...availableCollections.values()].map(({ collection, count }) => (
                    <OfflineCollectionCard key={collection.id} collection={collection} count={count} onClick={() => openOfflineCollection(collection)} />
                  ))}
                </div>
              )}
              {[
                { title: "Recently Played", tracks: recentlyPlayed.flatMap(track => {
                  const saved = playableTracks.find(item => item.id === track.id);
                  return saved ? [saved] : [];
                }) },
                { title: "Liked Songs", tracks: offlineLikedTracks },
                { title: "On This Device", tracks: playableTracks },
              ].filter(section => section.tracks.length).map(section => (
                <section key={section.title}>
                  <h2 className="mb-3 font-display text-xl font-semibold">{section.title}</h2>
                  {section.tracks.slice(0, 12).map((track, index) => <TrackRow key={track.id} track={track} index={index} queue={section.tracks} />)}
                </section>
              ))}
            </div>
          )}
          {currentView === "home" && !isOffline && (
            <>
              {/* Phone-only Home: the saved Old/New/Apple preference picks the
                  committed legacy layout, the current rebuild, or the separate
                  Apple-inspired layout. Desktop is unaffected. */}
              <div className="sm:hidden">
                {/* Before the saved theme is read, paint OG (the phone default)
                    rather than the "new" Home, so a fresh load never flashes
                    the wrong layout for a couple of seconds. */}
                {!themeReady || theme === "og" ? (
                  <MobileHomeOG />
                ) : homeMode === "old" ? (
                  <MobileHomeOld />
                ) : homeMode === "apple" ? (
                  <MobileHomeApple />
                ) : (
                  <MobileHome />
                )}
              </div>
              <div className="wrap hidden sm:block space-y-6 sm:space-y-8 animate-in fade-in duration-200">
              {/* Header Greeting */}
              <div>
                <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 mb-4 sm:mb-6">
                  <div className="min-w-0">
                    <h1 className="font-display text-[30px] leading-[1.06] font-semibold tracking-tight text-white sm:text-[46px]">
                      Your music,{" "}
                      <span style={{ color: "var(--theme-accent-strong)" }}>
                        {(user?.username || "Guest").replace(/#.*/, "").trim() || "Guest"}
                      </span>
                    </h1>
                    <p className="mt-2 max-w-xl text-xs leading-relaxed text-neutral-400 sm:text-sm">
                      Your day, set to music. Pick up where you left off or let the queue surprise you.
                    </p>
                  </div>
                  <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
                    <span className="hidden sm:inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3.5 py-1.5 text-[11px] font-medium text-neutral-300">
                      <span className="relative flex h-1.5 w-1.5">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--theme-accent)] opacity-60" />
                        <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[var(--theme-accent)]" />
                      </span>
                      {displayHomeTracks.length} tracks live now
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void playShuffledQueue(
                          displayHomeTracks.length > 0 ? displayHomeTracks : CURATED_TRACKS,
                        )
                      }
                      className="inline-flex h-11 shrink-0 items-center gap-2 rounded-full bg-[var(--theme-accent)] px-5 text-sm font-semibold text-[var(--theme-accent-contrast)] transition-transform hover:scale-[1.02] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-accent)]"
                    >
                      <Shuffle className="h-4 w-4" />
                      Play a mix
                    </button>
                  </div>
                </div>

                {/* Top songs coverflow — desktop only (md and up). It waits for
                    the cached/loaded chart so the same nine cards are painted
                    once instead of a curated set being swapped out later. */}
                {!homeChartReady && (
                  <div
                    aria-hidden="true"
                    className="hidden h-[552px] rounded-[28px] border border-white/[0.06] theme-dark-surface md:block mb-4 sm:mb-8 animate-pulse"
                  />
                )}
                {homeChartReady && displayHomeTracks.length > 0 && (
                  <TopSongsCoverflow tracks={displayHomeTracks.slice(0, 9)} className="mb-4 sm:mb-8" />
                )}

                {/* Popular songs */}
                {displayPopularTracks.length > 0 && (
                  <div className="mb-8">
                    <div className="flex items-center justify-between mb-3">
                      <div>
                        <h2 className="font-display text-2xl font-semibold tracking-tight text-white">Popular music</h2>
                        <p className="text-xs text-neutral-400 mt-0.5">Top trending music right now</p>
                      </div>
                      <span className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[11px] font-medium text-neutral-300">
                        {displayPopularTracks.length} tracks
                      </span>
                    </div>
                    <div
                      id="popular-songs-scroll"
                      data-edge-free
                      className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 scrollbar-hide"
                    >
                      {displayPopularTracks.map((track, i) => (
                        <div
                          key={`pop-${track.id}`}
                          onClick={() => playTrack(track, displayPopularTracks, playOptions)}
                          className={`card-variant-${i % 4} shubhu-thumb-card w-[160px] sm:w-[172px] md:w-[180px] shrink-0 p-2.5 sm:p-3 bg-neutral-900/50 hover:bg-neutral-800/70 rounded-2xl cursor-pointer group transition-all duration-300 border border-white/5 hover:border-white/10 shadow-sm hover:shadow-xl hover:-translate-y-0.5`}
                        >
                          <div className="relative w-full aspect-square rounded-xl overflow-hidden mb-3 bg-neutral-800">
                            <img
                              src={getTrackArtworkUrl(track, "hq", mode)}
                              alt={track.title}
                              crossOrigin="anonymous"
                              referrerPolicy="no-referrer"

                              loading="lazy"

                              decoding="async"
                              onError={(e) => {
                                e.currentTarget.src = getTrackArtworkFallbackUrl(track, "hq", mode);
                              }}
                              className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                            />
                            <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/40 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none" />
                            <div className="absolute bottom-2 right-2 w-9 h-9 bg-[var(--theme-accent)] rounded-full flex items-center justify-center text-[var(--theme-accent-contrast)] shadow-lg opacity-100 transition-transform duration-200 sm:opacity-0 sm:translate-y-2 sm:group-hover:opacity-100 sm:group-hover:translate-y-0 sm:group-focus-within:opacity-100 sm:group-focus-within:translate-y-0">
                              <Play className="w-4 h-4 fill-black ml-0.5" />
                            </div>
                          </div>
                          <p className="text-[13px] font-semibold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors">
                            {track.title}
                          </p>
                          <p className="text-[11px] text-neutral-400 truncate mt-0.5">{track.artist}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* "Your Most Played" Section */}
                {displayMostPlayed.length > 0 && (
                  <div className="mb-8">
                    <div className="flex items-center justify-between mb-3">
                      <div>
                        <h2 className="font-display text-2xl font-semibold text-white flex items-center gap-2">
                          <Sparkles className="w-5 h-5 text-[var(--theme-accent)]" />
                          Your most-played music
                        </h2>
                        <p className="text-xs text-neutral-400">Most replayed tracks by you</p>
                      </div>
                    </div>
                    <div data-edge-free className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 scrollbar-hide">
                      {displayMostPlayed.map((track, idx) => (
                        <div
                          key={`most-played-${track.id}-${idx}`}
                          onClick={() => playTrack(track, displayMostPlayed, playOptions)}
                          className={`card-variant-${idx % 4} shubhu-thumb-card w-[160px] sm:w-[172px] md:w-[180px] shrink-0 p-2.5 sm:p-3 bg-neutral-900/50 hover:bg-neutral-800/70 rounded-2xl cursor-pointer group transition-all duration-300 border border-white/5 hover:border-white/10 shadow-sm hover:shadow-xl hover:-translate-y-0.5`}
                        >
                          <div className="relative w-full aspect-square rounded-xl overflow-hidden mb-3 bg-neutral-800">
                            <img
                              src={getTrackArtworkUrl(track, "hq", mode)}
                              alt={track.title}
                              crossOrigin="anonymous"
                              referrerPolicy="no-referrer"

                              loading="lazy"

                              decoding="async"
                              onError={(e) => {
                                e.currentTarget.src = getTrackArtworkFallbackUrl(track, "hq", mode);
                              }}
                              className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                            />
                            <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/40 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none" />
                            <div className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-black/80 backdrop-blur-md text-[var(--theme-accent)] text-xs font-mono font-bold border border-emerald-500/30">
                              #{idx + 1}
                            </div>
                            <div className="absolute bottom-2 right-2 w-9 h-9 bg-[var(--theme-accent)] rounded-full flex items-center justify-center text-[var(--theme-accent-contrast)] shadow-lg opacity-100 transition-transform duration-200 sm:opacity-0 sm:translate-y-2 sm:group-hover:opacity-100 sm:group-hover:translate-y-0 sm:group-focus-within:opacity-100 sm:group-focus-within:translate-y-0">
                              <Play className="w-4 h-4 fill-black ml-0.5" />
                            </div>
                          </div>
                          <p className="text-[13px] font-semibold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors">
                            {track.title}
                          </p>
                          <p className="text-[11px] text-neutral-400 truncate mt-0.5">{track.artist}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Made For You / Featured Picks Section */}
                {madeForYouTracks.length > 0 && (
                  <div data-edge-free className="mb-8">
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <Sparkles className="w-5 h-5 text-[var(--theme-accent)]" />
                        <h2 className="font-display text-2xl font-semibold tracking-tight text-white">
                          {hasListeningHistory ? "Made-for-you music" : "Featured music picks"}
                        </h2>
                      </div>
                      {hasListeningHistory && topGenres.length > 0 && (
                        <span className="text-xs font-mono text-neutral-400">
                          Based on {topGenres.join(", ")}
                        </span>
                      )}
                    </div>
                    <div data-edge-free className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 scrollbar-hide">
                      {madeForYouTracks.map((track, idx) => (
                        <div
                          key={track.id}
                          onClick={() => playTrack(track, madeForYouTracks, playOptions)}
                          className={`card-variant-${idx % 4} shubhu-thumb-card w-[160px] sm:w-[172px] md:w-[180px] shrink-0 p-2.5 sm:p-3 bg-neutral-900/50 hover:bg-neutral-800/70 rounded-2xl cursor-pointer group transition-all duration-300 border border-white/5 hover:border-white/10 shadow-sm hover:shadow-xl hover:-translate-y-0.5`}
                        >
                          <div className="relative w-full aspect-square rounded-xl overflow-hidden mb-3 bg-neutral-800">
                            <img
                              src={getTrackArtworkUrl(track, "hq", mode)}
                              alt={track.title}
                              crossOrigin="anonymous"
                              referrerPolicy="no-referrer"

                              loading="lazy"

                              decoding="async"
                              onError={(e) => {
                                e.currentTarget.src = getTrackArtworkFallbackUrl(track, "hq", mode);
                              }}
                              className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                            />
                            <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/40 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none" />
                            <div className="absolute bottom-2 right-2 w-9 h-9 bg-[var(--theme-accent)] rounded-full flex items-center justify-center text-[var(--theme-accent-contrast)] shadow-lg opacity-100 transition-transform duration-200 sm:opacity-0 sm:translate-y-2 sm:group-hover:opacity-100 sm:group-hover:translate-y-0 sm:group-focus-within:opacity-100 sm:group-focus-within:translate-y-0">
                              <Play className="w-4 h-4 fill-black ml-0.5" />
                            </div>
                          </div>
                          <p className="text-[13px] font-semibold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors">
                            {track.title}
                          </p>
                          <p className="text-[11px] text-neutral-400 truncate mt-0.5">{track.artist}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div data-edge-free className="shubhu-thumb-grid grid grid-cols-2 md:grid-cols-3 gap-3 sm:gap-4">
                  {prioritizedPlaylists.slice(0, 6).map((item, idx) => (
                    <div
                      key={item.id}
                      onClick={() => router.push(`/playlist/${item.playlistId}`)}
                      className={`card-variant-${idx % 4} group relative flex items-center bg-neutral-900/40 hover:bg-neutral-800/60 rounded-xl overflow-hidden cursor-pointer transition-all duration-300 border border-white/5 hover:border-white/10 shadow-sm hover:shadow-lg`}
                    >
                      <div className="relative w-12 h-12 sm:w-14 sm:h-14 shrink-0 overflow-hidden">
                        <img
                          src={fitArtworkUrlToQuality(item.coverUrl, "list") || "/placeholder.svg"}
                          alt={item.name}
                          crossOrigin="anonymous"
                          referrerPolicy="no-referrer"

                          loading="lazy"

                          decoding="async"
                          onError={(e) => {
                            e.currentTarget.src = getDefaultArtworkFallbackUrl();
                          }}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 shadow-md"
                        />
                        <div className="absolute bottom-1 right-1 w-8 h-8 shrink-0 rounded-full bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] flex items-center justify-center opacity-100 transition-transform duration-200 sm:w-7 sm:h-7 sm:opacity-0 sm:translate-y-1 sm:group-hover:opacity-100 sm:group-hover:translate-y-0 sm:group-focus-within:opacity-100 sm:group-focus-within:translate-y-0 shadow-lg">
                          <Play className="w-3 h-3 fill-black ml-0.5" />
                        </div>
                      </div>
                      <div className="flex-1 min-w-0 px-2.5 sm:px-3 py-2">
                        <span className="line-clamp-2 text-[13px] font-semibold leading-tight text-white group-hover:text-[var(--theme-accent)] transition-colors">
                          {item.name}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Featured Curated Playlists Cards — Prioritized by language */}
              {
                <div data-edge-free>
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <Compass className="w-5 h-5 text-[var(--theme-accent)]" />
                      <h2 className="font-display text-2xl font-semibold tracking-tight text-white">Featured Playlists</h2>
                    </div>
                  </div>

                  <div data-edge-free className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 scrollbar-hide">
                    {prioritizedPlaylists.map((pl, idx) => (
                      <PlaylistCard
                        key={pl.id}
                        playlist={pl}
                        variant={idx}
                        onClick={() => router.push(`/playlist/${pl.playlistId}`)}
                        onPlay={() => router.push(`/playlist/${pl.playlistId}`)}
                      />
                    ))}
                  </div>
                </div>
              }

              {/* Community / Mood Playlists Row (hidden if empty) */}
              {displayPlaylists.length > 0 && (
                <div data-edge-free>
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <Music className="w-5 h-5 text-[var(--theme-accent)]" />
                      <h2 className="font-display text-2xl font-semibold tracking-tight text-white">
                        Community Playlists
                      </h2>
                    </div>
                  </div>

                  <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 scrollbar-hide">
                    {displayPlaylists.map((pl, idx) => (
                      <div
                        key={pl.browseId}
                        onClick={() => router.push(`/playlist/${pl.browseId.replace(/^VL/, "")}`)}
                        title={pl.title}
                        className={`card-variant-${idx % 4} shubhu-thumb-card w-[160px] sm:w-[172px] md:w-[180px] shrink-0 p-2.5 sm:p-3 bg-neutral-900/50 hover:bg-neutral-800/70 rounded-2xl cursor-pointer group transition-all duration-300 border border-white/5 hover:border-white/10 shadow-sm hover:shadow-xl hover:-translate-y-0.5 flex flex-col`}
                      >
                        <div className="relative w-full aspect-square rounded-xl overflow-hidden mb-3 bg-neutral-800">
                          <img
                            src={normalizeArtworkUrl(pl.thumbnail)}
                            alt={pl.title}
                            crossOrigin="anonymous"
                            referrerPolicy="no-referrer"

                            loading="lazy"

                            decoding="async"
                            onError={(e) => {
                              e.currentTarget.src = getDefaultArtworkFallbackUrl();
                            }}
                            className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                          />
                          <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/40 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none" />
                          <div className="absolute bottom-2 right-2 w-9 h-9 bg-[var(--theme-accent)] rounded-full flex items-center justify-center text-[var(--theme-accent-contrast)] shadow-lg opacity-100 transition-transform duration-200 sm:opacity-0 sm:translate-y-2 sm:group-hover:opacity-100 sm:group-hover:translate-y-0 sm:group-focus-within:opacity-100 sm:group-focus-within:translate-y-0">
                            <Play className="w-4 h-4 fill-black ml-0.5" />
                          </div>
                        </div>
                        <p className="text-[13px] font-semibold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors">
                          {pl.title}
                        </p>
                        <p className="text-[11px] text-neutral-400 truncate mt-0.5">
                          {pl.author || "Playlist"}
                        </p>
                        {pl.isCommunity && (
                          <span className="inline-block text-[10px] text-[var(--theme-accent)] font-medium truncate mt-1">
                            Community playlist
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Trending Chartbusters Table */}
              {displayHomeTracks.length > 0 && (
                <div data-edge-free>
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <Flame className="w-5 h-5 text-[var(--theme-accent)]" />
                      <h2 className="font-display text-2xl font-semibold tracking-tight text-white">
                        Trending music chartbusters
                      </h2>
                    </div>
                    <button
                      onClick={() => {
                        setSearchQuery("trending hits 2026");
                        setCurrentView("search");
                      }}
                      className="text-xs font-semibold text-neutral-400 hover:text-white cursor-pointer"
                    >
                      Show all
                    </button>
                  </div>

                  <div className="bg-neutral-950/40 rounded-xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
                    {displayHomeTracks.slice(0, 8).map((track, i) => (
                      <TrackRow key={track.id} track={track} index={i} queue={displayHomeTracks} eagerArtwork variant={i} />
                    ))}
                  </div>
                </div>
              )}

              {/* Made For You / Smart Recommendations */}
              {recommendations.length > 0 && (
                <div>
                  <div className="flex items-center gap-2 mb-4">
                    <Sparkles className="w-5 h-5 text-[var(--theme-accent)]" />
                    <h2 className="font-display text-2xl font-semibold tracking-tight text-white">Recommended For You</h2>
                  </div>

                  <div className="bg-neutral-950/40 rounded-xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
                    {recommendations.slice(0, 6).map((track, i) => (
                      <TrackRow key={track.id} track={track} index={i} queue={recommendations} eagerArtwork variant={i} />
                    ))}
                  </div>
                </div>
              )}

              {/* Replay — calendar week / month / year recaps (signed-in listeners only) */}
              <ReplaySection />
              </div>
            </>
          )}

          {/* ===================== RADIO VIEW (OG phone) ===================== */}
          {currentView === "radio" && (
            <div className="animate-in fade-in duration-200">
              <OgRadioView />
            </div>
          )}

          {/* ===================== SEARCH VIEW ===================== */}
          {currentView === "search" && (
            <div className="space-y-6 animate-in fade-in duration-200">
              {/* Header Title in serif — hidden on phone while results are showing */}
              {!(isPhone === true && searchQuery.trim().length > 0) && (
                <div>
                  <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
                    Search
                  </h1>
                  <p className="text-xs sm:text-sm text-neutral-400 mt-1">
                    Find songs, artists, albums, and curated playlists
                  </p>
                </div>
              )}

              {offlineSearchCollections.length > 0 && (
                <div className="library-grid shubhu-thumb-grid grid grid-cols-3 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-4">
                  {offlineSearchCollections.map(({ collection, count }) => (
                    <OfflineCollectionCard key={collection.id} collection={collection} count={count} onClick={() => openOfflineCollection(collection)} />
                  ))}
                </div>
              )}
              {/* Loading State */}
              {isSearching && (
                <div className="py-12 text-center text-neutral-400">
                  <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                  <p className="text-xs font-mono">Searching millions of songs...</p>
                </div>
              )}

              {/* Results View */}
              {!isSearching &&
                (searchResults.length > 0 ||
                  searchTopResult !== null ||
                  searchPlaylists.length > 0 ||
                  searchPodcasts.length > 0 ||
                  searchArtists.length > 0 ||
                  searchArtistPages.length > 0 ||
                  searchAlbums.length > 0 ||
                  (showRadioInSearch && (searchRadioStations.length > 0 || searchRadioLoading))) &&
                (() => {
                const queryLower = searchQuery.toLowerCase().trim();

                // Compute unique artists and albums matching query (combine API + track results)
                const matchingArtistsMap = new Map<string, { name: string; image: string; browseId: string }>();
                const matchingAlbumsMap = new Map<string, { title: string; artist: string; cover: string; browseId: string }>();

                // Add API results first. Keep the FIRST artist for a name: YouTube
                // returns the most relevant artist first, and later same-name
                // channels are usually unrelated small channels.
                searchArtists.forEach((a) => {
                  const key = a.name.toLowerCase();
                  if (!matchingArtistsMap.has(key)) matchingArtistsMap.set(key, a);
                });
                // Key on title AND artist: several artists can release an album
                // with the same name, and dropping one hid the right album.
                searchAlbums.forEach((a) => {
                  matchingAlbumsMap.set(`${a.title.toLowerCase()}|${a.artist.toLowerCase()}`, a);
                });

                // Add search tracks matching: only an exact artist-name match, so
                // collaboration credits like "Pritam & Arijit Singh" do not show
                // up as extra artists with a random song cover.
                searchResults.forEach((track) => {
                  if (track.artist && queryLower.length > 1 && (isOffline ? track.artist.toLowerCase().includes(queryLower) : track.artist.toLowerCase().trim() === queryLower)) {
                    if (!matchingArtistsMap.has(track.artist.toLowerCase())) {
                      matchingArtistsMap.set(track.artist.toLowerCase(), {
                        name: track.artist,
                        image: track.localArtwork || track.coverUrl,
                        browseId: track.artistId || "",
                      });
                    }
                  }
                  if (track.album && (queryLower.length > 2 && track.album.toLowerCase().includes(queryLower))) {
                    const albumKey = `${track.album.toLowerCase()}|${track.artist.toLowerCase()}`;
                    if (!matchingAlbumsMap.has(albumKey)) {
                      matchingAlbumsMap.set(albumKey, {
                        title: track.album,
                        artist: track.artist,
                        cover: track.coverUrl,
                        browseId: "",
                      });
                    }
                  }
                });

                const matchingArtists = Array.from(matchingArtistsMap.values()).slice(0, 8);
                const matchingAlbums = Array.from(matchingAlbumsMap.values()).slice(0, 8);

                // Podcasters come from the authors of the matched podcast shows.
                // Shown only while Settings -> Podcasts is on (same gate as Podcasts).
                const matchingPodcastersMap = new Map<string, { name: string; cover: string; count: number }>();
                searchPodcasts.forEach((podcast) => {
                  const name = podcast.author.trim();
                  if (!name) return;
                  const key = name.toLowerCase();
                  const existing = matchingPodcastersMap.get(key);
                  if (existing) {
                    existing.count += 1;
                  } else {
                    matchingPodcastersMap.set(key, { name, cover: podcast.thumbnail, count: 1 });
                  }
                });
                const matchingPodcasters = Array.from(matchingPodcastersMap.values()).slice(0, 8);
                const top5Songs = searchResults.slice(0, 5);
                const remainingSongs = searchResults.slice(5);
                const topResult = searchTopResult || searchResults[0] || null;

                // ── Phone search filters: All first, then the picked filter,
                // then the rest — same pattern as the Library chips. ─────────
                const mobileFilterChips: { key: MobileSearchFilterKey; label: string }[] = [
                  { key: "all", label: "All" },
                  ...(searchResults.length > 0 || topResult ? [{ key: "songs" as const, label: "Songs" }] : []),
                  ...(matchingArtists.length > 0 || searchArtistPages.length > 0
                    ? [{ key: "artists" as const, label: "Artists" }]
                    : []),
                  ...(matchingAlbums.length > 0 ? [{ key: "albums" as const, label: "Albums" }] : []),
                  ...(searchPlaylists.length > 0 ? [{ key: "playlists" as const, label: "Playlists" }] : []),
                  ...(podcastsEnabled && searchPodcasts.length > 0
                    ? [{ key: "podcasts" as const, label: "Podcasts" }]
                    : []),
                  ...(podcastsEnabled && matchingPodcasters.length > 0
                    ? [{ key: "podcasters" as const, label: "Podcasters" }]
                    : []),
                  ...(showRadioInSearch && (searchRadioStations.length > 0 || searchRadioLoading)
                    ? [{ key: "radio" as const, label: "Radio" }]
                    : []),
                ];
                const activeMobileFilters = mobileSearchFilters.filter(
                  (key) => key !== "all" && mobileFilterChips.some((chip) => chip.key === key),
                );
                const activeSet = new Set(activeMobileFilters);
                const mobileShowAll = activeMobileFilters.length === 0;

                // Smart Top Result: an artist/album/playlist/podcast search
                // leads with that entity, not a random song. Song stays the
                // fallback when nothing entity-like matches.
                const queryNorm = queryLower.replace(/\s+/g, " ").trim();
                const songTopResult: MobileTopSearchResult | null = topResult
                  ? {
                      kind: "song",
                      title: topResult.title,
                      subtitle: `${topResult.artist || "Unknown artist"}${topResult.album ? ` • ${topResult.album}` : ""}`,
                      image: getTrackArtworkUrl(topResult, "hq", mode),
                      track: topResult,
                    }
                  : null;
                const bestArtist = searchArtists
                  .map((artist) => ({ artist, score: searchMatchScore(queryNorm, artist.name) }))
                  .sort((a, b) => b.score - a.score)[0];
                const bestMatchingArtist = matchingArtists
                  .map((artist) => ({ artist, score: searchMatchScore(queryNorm, artist.name) }))
                  .sort((a, b) => b.score - a.score)[0];
                const bestArtistPage = searchArtistPages
                  .map((artist) => ({ artist, score: searchMatchScore(queryNorm, artist.displayName) }))
                  .sort((a, b) => b.score - a.score)[0];
                const bestAlbumMatch = matchingAlbums
                  .map((album) => ({ album, score: searchMatchScore(queryNorm, album.title) }))
                  .sort((a, b) => b.score - a.score)[0];
                const bestPlaylistMatch = searchPlaylists
                  .map((playlist) => ({ playlist, score: searchMatchScore(queryNorm, playlist.title) }))
                  .sort((a, b) => b.score - a.score)[0];
                const bestPodcastMatch = searchPodcasts
                  .map((podcast) => ({
                    podcast,
                    score: Math.max(
                      searchMatchScore(queryNorm, podcast.title),
                      searchMatchScore(queryNorm, podcast.author),
                    ),
                  }))
                  .sort((a, b) => b.score - a.score)[0];
                const bestPodcasterMatch = matchingPodcasters
                  .map((podcaster) => ({ podcaster, score: searchMatchScore(queryNorm, podcaster.name) }))
                  .sort((a, b) => b.score - a.score)[0];

                const mobileEntityCandidates: {
                  score: number;
                  result: MobileTopSearchResult;
                }[] = [];
                const artistCandidate =
                  bestArtist && bestArtist.score > 0 && bestArtist.artist.browseId
                    ? bestArtist
                    : bestMatchingArtist && bestMatchingArtist.score > 0 && bestMatchingArtist.artist.browseId
                      ? bestMatchingArtist
                      : null;
                if (artistCandidate) {
                  mobileEntityCandidates.push({
                    score: artistCandidate.score,
                    result: {
                      kind: "artist",
                      title: artistCandidate.artist.name,
                      subtitle: "Artist",
                      image: artistCandidate.artist.image,
                      href: `/artist/${artistCandidate.artist.browseId}`,
                    },
                  });
                } else if (bestArtistPage && bestArtistPage.score > 0) {
                  mobileEntityCandidates.push({
                    score: bestArtistPage.score,
                    result: {
                      kind: "artist",
                      title: bestArtistPage.artist.displayName,
                      subtitle: "Artist",
                      image: bestArtistPage.artist.coverUrl || getDefaultArtworkFallbackUrl(),
                      href: `/u/${encodeURIComponent(bestArtistPage.artist.slug)}`,
                    },
                  });
                }
                if (bestAlbumMatch && bestAlbumMatch.score > 0 && bestAlbumMatch.album.browseId) {
                  mobileEntityCandidates.push({
                    score: bestAlbumMatch.score,
                    result: {
                      kind: "album",
                      title: bestAlbumMatch.album.title,
                      subtitle: bestAlbumMatch.album.artist || "Album",
                      image: bestAlbumMatch.album.cover,
                      href: `/album/${bestAlbumMatch.album.browseId}`,
                    },
                  });
                }
                if (bestPlaylistMatch && bestPlaylistMatch.score > 0) {
                  mobileEntityCandidates.push({
                    score: bestPlaylistMatch.score,
                    result: {
                      kind: "playlist",
                      title: bestPlaylistMatch.playlist.title,
                      subtitle: bestPlaylistMatch.playlist.author || "Playlist",
                      image: bestPlaylistMatch.playlist.thumbnail,
                      href: `/playlist/${bestPlaylistMatch.playlist.browseId.replace(/^VL/, "")}`,
                    },
                  });
                }
                if (podcastsEnabled && bestPodcastMatch && bestPodcastMatch.score > 0) {
                  mobileEntityCandidates.push({
                    score: bestPodcastMatch.score,
                    result: {
                      kind: "podcast",
                      title: bestPodcastMatch.podcast.title,
                      subtitle: bestPodcastMatch.podcast.author
                        ? `Podcast • ${bestPodcastMatch.podcast.author}`
                        : "Podcast",
                      image: bestPodcastMatch.podcast.thumbnail,
                      href: `/podcast/${bestPodcastMatch.podcast.browseId}`,
                    },
                  });
                }
                if (podcastsEnabled && bestPodcasterMatch && bestPodcasterMatch.score > 0) {
                  mobileEntityCandidates.push({
                    score: bestPodcasterMatch.score,
                    result: {
                      kind: "podcaster",
                      title: bestPodcasterMatch.podcaster.name,
                      subtitle:
                        bestPodcasterMatch.podcaster.count > 1
                          ? `Podcaster • ${bestPodcasterMatch.podcaster.count} shows`
                          : "Podcaster",
                      image: bestPodcasterMatch.podcaster.cover,
                      href: `/podcast/podcaster/${encodeURIComponent(bestPodcasterMatch.podcaster.name)}`,
                    },
                  });
                }
                const bestEntity = mobileEntityCandidates.sort((a, b) => b.score - a.score)[0];
                const songMatchScore = topResult ? searchMatchScore(queryNorm, topResult.title) : 0;
                // Exact song title beats an entity tie (e.g. searching a song
                // whose album has the same name); a real entity match with a
                // higher score beats the song fallback (e.g. searching an artist).
                const mobileTopResult: MobileTopSearchResult | null =
                  bestEntity && bestEntity.score > songMatchScore
                    ? bestEntity.result
                    : songTopResult || (bestEntity ? bestEntity.result : null);
                const openMobileTopResult = () => {
                  if (!mobileTopResult) return;
                  if (mobileTopResult.kind === "song") {
                    playTrack(mobileTopResult.track, [mobileTopResult.track], playOptions);
                  } else if (isOffline) {
                    submitSearch(mobileTopResult.title);
                  } else {
                    router.push(mobileTopResult.href);
                  }
                };

                return (
                  <div
                    className="shubhu-search-results space-y-7 sm:space-y-8"
                  >
                    {/* Phone search filters — fixed order, tap toggles highlight */}
                    {isPhone === true && mobileFilterChips.length > 1 && (
                      <div
                        className="-mx-4 overflow-x-auto px-4 pb-1 scrollbar-hide"
                        data-search-filters="true"
                      >
                        <div className="flex w-max items-center gap-2">
                          {mobileFilterChips.map((chip) => {
                            const active =
                              chip.key === "all" ? mobileShowAll : activeSet.has(chip.key);
                            return (
                              <button
                                key={chip.key}
                                type="button"
                                onClick={() => selectMobileSearchFilter(chip.key)}
                                aria-pressed={active}
                                className={`shubhu-search-chip shrink-0 cursor-pointer rounded-full px-4 py-1.5 text-[13px] font-semibold transition-colors ${
                                  active
                                    ? "bg-white text-black"
                                    : "border border-white/10 bg-neutral-900 text-neutral-200"
                                }`}
                              >
                                {chip.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Phone Top Result + Songs */}
                    {isPhone === true && mobileShowAll && mobileTopResult && (
                      <div className="space-y-4" data-mobile-search-top="true">
                        <div>
                          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                            Top result
                          </p>
                          <div className="flex items-center gap-3 rounded-2xl border border-white/10 bg-neutral-900/70 p-3">
                            <button
                              type="button"
                              onClick={openMobileTopResult}
                              className="relative h-[74px] w-[74px] shrink-0 overflow-hidden rounded-xl bg-neutral-800"
                              aria-label={`Open ${mobileTopResult.title}`}
                            >
                              <img
                                src={normalizeArtworkUrl(mobileTopResult.image)}
                                alt={mobileTopResult.title}
                                crossOrigin="anonymous"
                                referrerPolicy="no-referrer"
                                loading="lazy"
                                decoding="async"
                                onError={(e) => {
                                  e.currentTarget.src = getDefaultArtworkFallbackUrl();
                                }}
                                className="h-full w-full object-cover"
                              />
                            </button>
                            <button
                              type="button"
                              onClick={openMobileTopResult}
                              className="min-w-0 flex-1 text-left"
                            >
                              <p className="text-[11px] font-medium text-neutral-400">Top result</p>
                              <p className="truncate text-[17px] font-bold leading-tight text-white">
                                {mobileTopResult.title}
                              </p>
                              <p className="mt-0.5 truncate text-[12px] text-neutral-400">
                                {mobileTopResult.subtitle}
                              </p>
                              <span className="mt-1.5 inline-block rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-300">
                                {MOBILE_TOP_KIND_LABELS[mobileTopResult.kind]}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={openMobileTopResult}
                              aria-label={
                                mobileTopResult.kind === "song"
                                  ? `Play ${mobileTopResult.title}`
                                  : `Open ${mobileTopResult.title}`
                              }
                              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] shadow-lg transition-transform active:scale-95"
                            >
                              {mobileTopResult.kind === "song" ? (
                                <Play className="ml-0.5 h-5 w-5 fill-current" />
                              ) : (
                                <ChevronRight className="h-5 w-5" />
                              )}
                            </button>
                          </div>
                        </div>
                        {top5Songs.length > 0 && (
                          <div>
                            <h3 className="mb-2.5 font-display text-lg font-semibold text-white">Songs</h3>
                            <div className="rounded-2xl border border-white/10 bg-neutral-950/40 p-1.5 divide-y divide-white/5">
                              {top5Songs.map((track, i) => (
                                <SearchResultRow
                                  key={track.id}
                                  track={track}
                                  index={i}
                                  playOptions={playOptions}
                                  hideIndexOnMobile
                                />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Top Result + Top 5 songs (laptop) */}
                    {isPhone !== true && topResult && (
                    <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
                      {/* Top Result Card */}
                      <div className="lg:col-span-2 relative bg-neutral-900/40 hover:bg-neutral-900/70 border border-neutral-800/60 hover:border-neutral-700/60 p-6 rounded-2xl flex flex-col justify-between group transition-all duration-300 shadow-sm hover:shadow-xl overflow-hidden">
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 opacity-25 transition-opacity duration-300 group-hover:opacity-40"
                          style={{
                            backgroundImage: `url("${getTrackArtworkUrl(topResult, "hq", mode)}")`,
                            backgroundSize: "cover",
                            backgroundPosition: "center",
                            filter: "blur(44px) saturate(1.25)",
                          }}
                        />
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[var(--background)] via-[var(--background)]/70 to-transparent" />
                        <div className="absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-emerald-500/10 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none" />
                        <div className="relative">
                          <p className="text-xs uppercase font-bold text-neutral-400 tracking-wider mb-4">
                            Top Result
                          </p>
                          <div className="relative w-40 h-40 sm:w-44 sm:h-44 rounded-2xl overflow-hidden shadow-2xl mb-5 bg-neutral-800">
                            <img
                              src={getTrackArtworkUrl(topResult, "hq", mode)}
                              alt={topResult.title}
                              crossOrigin="anonymous"
                              referrerPolicy="no-referrer"

                              loading="lazy"

                              decoding="async"
                              onError={(e) => {
                                e.currentTarget.src = getTrackArtworkFallbackUrl(topResult, "hq", mode);
                              }}
                              className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                            />
                            <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/50 to-transparent" />
                          </div>
                          <h2 className="text-2xl font-bold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors">
                            {topResult.title}
                          </h2>
                          <p className="text-sm text-neutral-400 mt-1.5 truncate">
                            {topResult.artist} • <span className="text-neutral-500">{topResult.album}</span>
                          </p>
                        </div>

                        <div className="relative mt-6 flex items-center justify-between gap-3">
                          <span className="text-xs bg-neutral-950 px-3 py-1 rounded-full text-neutral-400 font-mono border border-white/5">
                            Song
                          </span>
                          <button
                            onClick={() => playTrack(topResult, [topResult], playOptions)}
                            className="w-12 h-12 rounded-full bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] flex items-center justify-center hover:scale-105 active:scale-95 transition-all shadow-xl shadow-[0_18px_45px_-20px_rgba(var(--theme-accent-rgb),0.5)] cursor-pointer"
                          >
                            <Play className="w-5 h-5 fill-black ml-0.5" />
                          </button>
                        </div>
                      </div>

                      {/* Top 5 Songs list: each row plays that song, then its similar tracks */}
                      <div className="lg:col-span-3 bg-neutral-950/40 rounded-2xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
                        <p className="text-xs uppercase font-bold text-neutral-400 tracking-wider px-4 py-2">
                          Songs
                        </p>
                        {top5Songs.map((track, i) => (
                          <SearchResultRow
                            key={track.id}
                            track={track}
                            index={i}
                            playOptions={playOptions}
                          />
                        ))}
                      </div>
                    </div>
                    )}

                    {/* PLAYLISTS Section (hidden when empty) */}
                    {(!isPhone || mobileShowAll || activeSet.has("playlists")) && searchPlaylists.length > 0 && (
                      <div>
                        <div className="mb-4 flex items-center gap-2">
                          <h3 className="font-display text-lg font-semibold text-white">Playlists</h3>
                          <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-semibold text-neutral-400">
                            {searchPlaylists.length}
                          </span>
                        </div>
                        <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-2 scrollbar-hide">
                          {searchPlaylists.map((playlist) => (
                            <button
                              type="button"
                              key={playlist.browseId}
                              onClick={() => router.push(`/playlist/${playlist.browseId.replace(/^VL/, "")}`)}
                              title={playlist.title}
                              className="shrink-0 w-[142px] sm:w-40 p-2.5 sm:p-3 bg-neutral-900/50 hover:bg-neutral-800/70 rounded-2xl cursor-pointer group text-left transition-all duration-300 border border-white/5 hover:border-white/10 shadow-sm hover:shadow-xl hover:-translate-y-0.5"
                            >
                              <div className="relative w-full aspect-square rounded-xl overflow-hidden mb-3 bg-neutral-800">
                                <img
                                  src={normalizeArtworkUrl(playlist.thumbnail)}
                                  alt={playlist.title}
                                  crossOrigin="anonymous"
                                  referrerPolicy="no-referrer"

                                  loading="lazy"

                                  decoding="async"
                                  onError={(e) => {
                                    e.currentTarget.src = getDefaultArtworkFallbackUrl();
                                  }}
                                  className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                                />
                              </div>
                              <p className="text-[13px] font-semibold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors">
                                {playlist.title}
                              </p>
                              <p className="text-[11px] text-neutral-400 truncate mt-0.5">
                                {playlist.author || "Playlist"}
                              </p>
                              {playlist.isCommunity && (
                                <span className="inline-block text-[10px] text-[var(--theme-accent)] font-medium truncate mt-1">
                                  Community playlist
                                </span>
                              )}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* PODCASTS Section — opt-in feature, hidden unless enabled in Settings */}
                    {(!isPhone || mobileShowAll || activeSet.has("podcasts")) && podcastsEnabled && searchPodcasts.length > 0 && (
                      <div>
                        <div className="mb-4 flex items-center gap-2">
                          <h3 className="font-display text-lg font-semibold text-white">Podcasts</h3>
                          <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-semibold text-neutral-400">
                            {searchPodcasts.length}
                          </span>
                        </div>
                        <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-2 scrollbar-hide">
                          {searchPodcasts.map((podcast) => (
                            <button
                              type="button"
                              key={podcast.browseId}
                              onClick={() => router.push(`/podcast/${podcast.browseId}`)}
                              title={podcast.title}
                              className="shrink-0 w-[142px] sm:w-40 p-2.5 sm:p-3 bg-neutral-900/50 hover:bg-neutral-800/70 rounded-2xl cursor-pointer group text-left transition-all duration-300 border border-white/5 hover:border-white/10 shadow-sm hover:shadow-xl hover:-translate-y-0.5"
                            >
                              <div className="relative w-full aspect-square rounded-xl overflow-hidden mb-3 bg-neutral-800">
                                <img
                                  src={normalizeArtworkUrl(podcast.thumbnail)}
                                  alt={podcast.title}
                                  crossOrigin="anonymous"
                                  referrerPolicy="no-referrer"
                                  loading="lazy"
                                  decoding="async"
                                  onError={(e) => {
                                    e.currentTarget.src = getDefaultArtworkFallbackUrl();
                                  }}
                                  className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                                />
                                <span className="absolute left-1.5 top-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white backdrop-blur-sm">
                                  Podcast
                                </span>
                              </div>
                              <p className="text-[13px] font-semibold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors">
                                {podcast.title}
                              </p>
                              <p className="text-[11px] text-neutral-400 truncate mt-0.5">
                                {podcast.author || "Podcast"}
                              </p>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* PODCASTERS Section — authors of the matched shows; same
                        Settings -> Podcasts gate as the Podcasts section */}
                    {(!isPhone || mobileShowAll || activeSet.has("podcasters")) && podcastsEnabled && matchingPodcasters.length > 0 && (
                      <div data-search-podcasters="true">
                        <div className="mb-4 flex items-center gap-2">
                          <h3 className="font-display text-lg font-semibold text-white">Podcasters</h3>
                          <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-semibold text-neutral-400">
                            {matchingPodcasters.length}
                          </span>
                        </div>
                        <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-2 scrollbar-hide">
                          {matchingPodcasters.map((podcaster) => (
                            <button
                              type="button"
                              key={podcaster.name}
                              onClick={() => router.push(`/podcast/podcaster/${encodeURIComponent(podcaster.name)}`)}
                              title={podcaster.name}
                              className="shrink-0 w-[142px] sm:w-40 p-2.5 sm:p-3 bg-neutral-900/50 hover:bg-neutral-800/70 rounded-2xl cursor-pointer group text-left transition-all duration-300 border border-white/5 hover:border-white/10 shadow-sm hover:shadow-xl hover:-translate-y-0.5"
                            >
                              <div className="relative w-28 h-28 sm:w-32 sm:h-32 mx-auto mb-3 rounded-full overflow-hidden bg-neutral-800 ring-1 ring-white/10">
                                <img
                                  src={normalizeArtworkUrl(podcaster.cover)}
                                  alt={podcaster.name}
                                  crossOrigin="anonymous"
                                  referrerPolicy="no-referrer"
                                  loading="lazy"
                                  decoding="async"
                                  onError={(e) => {
                                    e.currentTarget.src = getDefaultArtworkFallbackUrl();
                                  }}
                                  className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                                />
                              </div>
                              <p className="text-[13px] font-semibold text-white truncate text-center group-hover:text-[var(--theme-accent)] transition-colors">
                                {podcaster.name}
                              </p>
                              <p className="text-[11px] text-neutral-400 truncate mt-0.5 text-center">
                                Podcaster{podcaster.count > 1 ? ` • ${podcaster.count} shows` : ""}
                              </p>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* RADIO STATIONS — laptop: follows the Radio switch;
                        phone: follows Settings -> Radio in search (default off) */}
                    {(!isPhone || mobileShowAll || activeSet.has("radio")) && showRadioInSearch && (searchRadioLoading || searchRadioStations.length > 0) && (
                      <div data-search-radio="true">
                        <div className="mb-4 flex items-center gap-2">
                          <h3 className="font-display text-lg font-semibold text-white">Radio stations</h3>
                          {searchRadioStations.length > 0 ? (
                            <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-semibold text-neutral-400">
                              {searchRadioStations.length}
                            </span>
                          ) : null}
                          {searchRadioLoading ? (
                            <span className="text-[11px] text-neutral-500">Searching stations…</span>
                          ) : null}
                        </div>
                        {searchRadioStations.length > 0 ? (
                          <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-2 scrollbar-hide">
                            {searchRadioStations.map((station) => (
                              <StationCard key={station.id} station={station} />
                            ))}
                          </div>
                        ) : null}
                      </div>
                    )}

                    {/* ARTIST PAGES — public /u/ pages from our own DB */}
                    {(!isPhone || mobileShowAll || activeSet.has("artists")) && searchArtistPages.length > 0 && (
                      <div>
                        <h3 className="mb-4 font-display text-lg font-semibold text-white">Artist pages</h3>
                        <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-2 scrollbar-hide">
                          {searchArtistPages.map((artist) => (
                            <button
                              key={artist.slug}
                              type="button"
                              onClick={() => router.push(`/u/${encodeURIComponent(artist.slug)}`)}
                              className="shrink-0 w-[142px] sm:w-40 p-2.5 sm:p-3 bg-neutral-900/50 hover:bg-neutral-800/70 rounded-2xl group transition-all duration-300 text-center border border-white/5 hover:border-white/10 shadow-sm hover:shadow-xl hover:-translate-y-0.5 cursor-pointer"
                              title={artist.displayName}
                            >
                              <img
                                src={
                                  artist.coverUrl
                                    ? fitArtworkUrlToQuality(artist.coverUrl, "list")
                                    : getDefaultArtworkFallbackUrl()
                                }
                                alt={artist.displayName}
                                crossOrigin="anonymous"
                                referrerPolicy="no-referrer"
                                loading="lazy"
                                decoding="async"
                                onError={(event) => {
                                  event.currentTarget.src = getDefaultArtworkFallbackUrl();
                                }}
                                className="w-28 h-28 rounded-full object-cover mx-auto mb-3 shadow-lg group-hover:scale-[1.04] transition-transform duration-300"
                              />
                              <p className="text-[13px] font-semibold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors">
                                {artist.displayName}
                              </p>
                              <p className="text-[11px] text-neutral-400 truncate mt-0.5">/u/{artist.slug}</p>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* ARTISTS Section (horizontal scroll when matching artists) */}
                    {(!isPhone || mobileShowAll || activeSet.has("artists")) && matchingArtists.length > 0 && (
                      <div>
                        <h3 className="mb-4 font-display text-lg font-semibold text-white">Artists</h3>
                        <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-2 scrollbar-hide">
                          {matchingArtists.map((artist, idx) => (
                            <div
                              key={idx}
                              onClick={() => {
                                if (isOffline) submitSearch(artist.name);
                                else if (artist.browseId) router.push(`/artist/${artist.browseId}`);
                              }}
                              className={`shrink-0 w-[142px] sm:w-40 p-2.5 sm:p-3 bg-neutral-900/50 hover:bg-neutral-800/70 rounded-2xl group transition-all duration-300 text-center border border-white/5 hover:border-white/10 shadow-sm hover:shadow-xl hover:-translate-y-0.5 ${artist.browseId ? "cursor-pointer" : "cursor-default"}`}
                              title={artist.name}
                            >
                              <img
                                src={fitArtworkUrlToQuality(artist.image, "list")}
                                alt={artist.name}
                                crossOrigin="anonymous"
                                referrerPolicy="no-referrer"

                                loading="lazy"

                                decoding="async"
                                onError={(e) => {
                                  e.currentTarget.src = getDefaultArtworkFallbackUrl();
                                }}
                                className="w-28 h-28 rounded-full object-cover mx-auto mb-3 shadow-lg group-hover:scale-[1.04] transition-transform duration-300"
                              />
                              <p className="text-[13px] font-semibold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors">
                                {artist.name}
                              </p>
                              <p className="text-[11px] text-neutral-400 mt-0.5">Artist</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* ALBUMS Section (horizontal scroll when matching albums) */}
                    {(!isPhone || mobileShowAll || activeSet.has("albums")) && matchingAlbums.length > 0 && (
                      <div>
                        <h3 className="mb-4 font-display text-lg font-semibold text-white">Albums</h3>
                        <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-2 scrollbar-hide">
                          {matchingAlbums.map((album, idx) => (
                            <div
                              key={idx}
                              onClick={() => {
                                if (isOffline) submitSearch(album.title);
                                else if (album.browseId) router.push(`/album/${album.browseId}`);
                              }}
                              className={`shrink-0 w-[142px] sm:w-40 p-2.5 sm:p-3 bg-neutral-900/50 hover:bg-neutral-800/70 rounded-2xl group transition-all duration-300 border border-white/5 hover:border-white/10 shadow-sm hover:shadow-xl hover:-translate-y-0.5 ${album.browseId ? "cursor-pointer" : "cursor-default"}`}
                              title={album.title}
                            >
                              <div className="relative w-full aspect-square rounded-xl overflow-hidden mb-3 bg-neutral-800">
                                <img
                                  src={fitArtworkUrlToQuality(album.cover, "list")}
                                  alt={album.title}
                                  crossOrigin="anonymous"
                                  referrerPolicy="no-referrer"

                                  loading="lazy"

                                  decoding="async"
                                  onError={(e) => {
                                    e.currentTarget.src = getDefaultArtworkFallbackUrl();
                                  }}
                                  className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                                />
                              </div>
                              <p className="text-[13px] font-semibold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors">
                                {album.title}
                              </p>
                              <p className="text-[11px] text-neutral-400 truncate mt-0.5">{album.artist}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Phone Songs filter: full song result list, no numbers */}
                    {isPhone === true && !mobileShowAll && activeSet.has("songs") && searchResults.length > 0 && (
                      <div data-mobile-search-songs="true">
                        <h3 className="mb-2.5 font-display text-lg font-semibold text-white">Songs</h3>
                        <div className="rounded-2xl border border-white/10 bg-neutral-950/40 p-1.5 divide-y divide-white/5">
                          {searchResults.map((track, i) => (
                            <SearchResultRow
                              key={track.id}
                              track={track}
                              index={i}
                              playOptions={playOptions}
                              hideIndexOnMobile
                            />
                          ))}
                        </div>
                      </div>
                    )}

                    {/* All Results section (laptop): clicking plays song with similar queue */}
                    {isPhone !== true && remainingSongs.length > 0 && (
                      <div>
                        <h3 className="mb-3 font-display text-xl font-semibold text-white">All results</h3>
                        <div className="bg-neutral-950/40 rounded-2xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
                          {remainingSongs.map((track, i) => (
                            <SearchResultRow
                              key={track.id}
                              track={track}
                              index={i}
                              playOptions={playOptions}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Empty state before a search is submitted: Browse by Mood */}
              {!isSearching &&
                (searchQuery.trim().length === 0 || submittedSearchQuery !== searchQuery.trim()) &&
                searchResults.length === 0 &&
                searchTopResult === null &&
                searchArtists.length === 0 &&
                searchArtistPages.length === 0 &&
                searchAlbums.length === 0 &&
                searchPodcasts.length === 0 &&
                searchPlaylists.length === 0 &&
                offlineSearchCollections.length === 0 &&
                !(showRadioInSearch && (searchRadioStations.length > 0 || searchRadioLoading)) && (
                <div className="space-y-7">
                  {/* Browse by mood */}
                  <div>
                    <h2 className="font-display text-xl sm:text-2xl font-bold text-white mb-3 sm:mb-4">
                      Browse by Mood
                    </h2>
                    <div className="-mx-4 sm:mx-0 px-4 sm:px-0 flex gap-3 sm:gap-4 overflow-x-auto snap-x snap-proximity scroll-pl-4 sm:scroll-pl-0 pb-2 sm:pb-3 scrollbar-hide">
                      {[
                        { name: "Chill", query: "chill lofi hits", color: "var(--home-mood-1)" },
                        { name: "Romantic", query: "romantic hindi songs", color: "var(--home-mood-2)" },
                        { name: "Party", query: "party dance club hits", color: "var(--home-mood-3)" },
                        { name: "Workout", query: "high energy workout motivation", color: "var(--home-mood-4)" },
                        { name: "Focus", query: "deep focus instrumental study", color: "var(--home-mood-5)" },
                        { name: "Heartbreak", query: "sad hindi heartbreak songs", color: "var(--home-mood-6)" },
                        { name: "Retro", query: "90s 2000s retro classic bollywood", color: "var(--home-mood-7)" },
                        { name: "English Hits", query: "top english pop hits 2026", color: "var(--home-mood-8)" },
                      ].map((mood) => (
                        <button
                          key={mood.name}
                          onClick={() => submitSearch(mood.query)}
                          style={{ backgroundImage: mood.color }}
                          className="theme-dark-surface group relative shrink-0 snap-start w-[152px] sm:w-[190px] h-[104px] sm:h-[136px] p-3.5 sm:p-5 rounded-2xl text-left cursor-pointer transition-transform duration-300 hover:scale-[1.03] active:scale-95 shadow-lg hover:shadow-xl border border-white/10 overflow-hidden"
                        >
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/10 via-transparent to-black/25"
                          />
                          <span className="absolute inset-0 flex flex-col justify-end p-3.5 sm:p-5">
                            <span className="block font-display font-bold text-[15px] sm:text-lg text-white leading-tight pr-2">
                              {mood.name}
                            </span>
                            <span className="block mt-0.5 sm:mt-1 text-[10.5px] sm:text-xs text-white/65">
                              Tap to explore
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <h2 className="font-display text-xl sm:text-2xl font-bold text-white mb-3 sm:mb-4">Browse All Categories</h2>
                    <div className="-mx-4 sm:mx-0 px-4 sm:px-0 flex gap-3 sm:gap-4 overflow-x-auto snap-x snap-proximity scroll-pl-4 sm:scroll-pl-0 pb-2 sm:pb-3 scrollbar-hide">
                      {FEATURED_PLAYLISTS.map((pl, i) => {
                        const colors = [
                          "var(--home-category-1)",
                          "var(--home-category-2)",
                          "var(--home-category-3)",
                          "var(--home-category-4)",
                          "var(--home-category-5)",
                          "var(--home-category-6)",
                        ];
                        return (
                          <div
                            key={pl.id}
                            onClick={() => router.push(`/playlist/${pl.playlistId}`)}
                            style={{ backgroundImage: colors[i % colors.length] }}
                            className="theme-dark-surface group relative shrink-0 snap-start w-[140px] sm:w-[172px] aspect-square p-3 sm:p-4 rounded-xl cursor-pointer transition-transform duration-300 hover:scale-[1.03] active:scale-95 shadow-lg overflow-hidden"
                          >
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/10 via-transparent to-black/25"
                            />
                            <span className="relative z-10 line-clamp-2 block font-bold text-[13px] sm:text-[15px] text-white leading-snug">
                              {pl.name}
                            </span>
                            <img
                              src={fitArtworkUrlToQuality(pl.coverUrl, "list")}
                              alt={pl.name}
                              crossOrigin="anonymous"
                              referrerPolicy="no-referrer"

                              loading="lazy"

                              decoding="async"
                              onError={(e) => {
                                e.currentTarget.src = getDefaultArtworkFallbackUrl();
                              }}
                              className="absolute -bottom-2 -right-2 w-[58px] h-[58px] sm:w-20 sm:h-20 rounded-md object-cover shadow-2xl rotate-[18deg] group-hover:rotate-0 group-hover:scale-110 transition-all duration-300"
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* Submitted query has no results: show it plainly with a retry. */}
              {!isSearching &&
                searchQuery.trim().length > 0 &&
                submittedSearchQuery === searchQuery.trim() &&
                searchResults.length === 0 &&
                searchTopResult === null &&
                searchArtists.length === 0 &&
                searchArtistPages.length === 0 &&
                searchAlbums.length === 0 &&
                searchPodcasts.length === 0 &&
                searchPlaylists.length === 0 &&
                !(showRadioInSearch && (searchRadioStations.length > 0 || searchRadioLoading)) && (
                <div className="py-16 text-center">
                  <p className="text-base font-semibold text-white">
                    {searchUnavailable ? "Online search is unavailable" : `No results for “${searchQuery.trim()}”`}
                  </p>
                  <p className="mt-1 text-xs text-neutral-400">
                    {searchUnavailable ? "Try again when Shubhu can reach the music service." : "Check the spelling or try a different search."}
                  </p>
                  <button
                    type="button"
                    onClick={() => runSearch(searchQuery)}
                    className="mt-4 rounded-full bg-white px-4 py-2 text-xs font-semibold text-black cursor-pointer"
                  >
                    Try again
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ===================== LIKED SONGS VIEW ===================== */}
          {(currentView.startsWith("offline:") || (isOffline && currentView.startsWith("playlist:"))) && (
            <div className="sm:-mx-0 -mx-4 -mt-4"><OfflineCollection id={currentView.replace(/^offline:/, "")} onBack={goBack} online={!isOffline} /></div>
          )}
          {currentView === "liked" && (
            <>
              <div className="sm:hidden -mx-4 -mt-4 -mb-[calc(var(--mobile-chrome-height)+22px)]">
                <MobileCollectionView
                  title="Liked Songs"
                  downloadGroup={isOffline ? undefined : { kind: "playlist", id: "playlist:liked", title: "Liked Songs" }}
                  icon={<Heart aria-hidden="true" fill="currentColor" />}
                  tracks={visibleLikedTracks}
                  offline={isOffline}
                  emptyTitle="Songs you like will appear here"
                  emptySubtitle="Tap the heart icon on any song to save it."
                  onBack={goBack}
                />
              </div>
              <div className="hidden sm:block space-y-6 animate-in fade-in duration-200">
              {/* Spotify-style large purple gradient banner */}
              <div
                style={{
                  background: `linear-gradient(
                    180deg,
                    var(--theme-accent-strong) 0%,
                    var(--theme-accent) 40%,
                    var(--color-neutral-950) 100%
                  )`,
                }}
                className="theme-dark-surface flex flex-col sm:flex-row items-center sm:items-end gap-6 p-6 sm:p-8 rounded-3xl border border-white/10 shadow-2xl transition-all"
              >
                <div className="w-40 h-40 sm:w-[200px] sm:h-[200px] rounded-lg bg-white/20 backdrop-blur-md shadow-2xl flex items-center justify-center shrink-0 border border-white/20">
                  <Heart className="w-24 h-24 text-white fill-white" />
                </div>

                <div className="text-center sm:text-left flex-1 min-w-0">
                  <p className="text-xs uppercase font-bold tracking-wider text-emerald-200">PLAYLIST</p>
                  <h1 className="text-4xl sm:text-5xl font-black text-white mt-1 mb-3 tracking-tight">Liked Songs</h1>
                  <p className="text-sm text-neutral-300 flex items-center justify-center sm:justify-start gap-2">
                    <span className="font-semibold text-white">{user?.username || "You"}</span>
                    <span>•</span>
                    <span>{visibleLikedTracks.length} songs</span>
                  </p>
                </div>
              </div>

              {/* Action row: Large green Play button (56px circle) */}
              {visibleLikedTracks.length > 0 && (
                <div className="flex items-center gap-4">
                  <button
                    onClick={() => playTrack(visibleLikedTracks[0], visibleLikedTracks, playOptions)}
                    className="w-14 h-14 rounded-full bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] flex items-center justify-center hover:scale-105 active:scale-95 transition-all shadow-xl shadow-[0_18px_45px_-20px_rgba(var(--theme-accent-rgb),0.5)] cursor-pointer"
                    title="Play all liked songs"
                  >
                    <Play className="w-6 h-6 fill-black ml-0.5" />
                  </button>
                  <button
                    onClick={() => void playShuffledQueue(visibleLikedTracks)}
                    aria-pressed={isShuffle}
                    aria-label="Shuffle Liked Songs"
                    className={`w-11 h-11 rounded-full border flex items-center justify-center hover:scale-105 active:scale-95 transition-all cursor-pointer ${
                      isShuffle
                        ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300 shadow-lg shadow-emerald-500/10"
                        : "border-white/10 bg-neutral-900 text-neutral-300 hover:text-white hover:border-white/20"
                    }`}
                    title={isShuffle ? "Shuffle is on" : "Shuffle Liked Songs"}
                  >
                    <AnimatedShuffle active={isShuffle} className="w-5 h-5" />
                  </button>
                  {!isOffline && <CollectionDownloadButton tracks={visibleLikedTracks} group={{ kind: "playlist", id: "playlist:liked", title: "Liked Songs" }} className="w-11 h-11 rounded-full border border-white/10 flex items-center justify-center" />}
                </div>
              )}

              {/* Table of Songs */}
              <div className="bg-neutral-950/40 rounded-2xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
                {visibleLikedTracks.length === 0 ? (
                  <div className="py-20 text-center text-neutral-500">
                    <Heart className="w-20 h-20 mx-auto mb-4 opacity-40 text-neutral-400" />
                    <p className="text-lg font-bold text-white">Songs you like will appear here</p>
                    <p className="text-xs text-neutral-400 mt-1.5">Tap the heart icon on any song to save it.</p>
                  </div>
                ) : (
                  visibleLikedTracks.map((track, i) => (
                    <TrackRow downloadGroup={isOffline ? undefined : { kind: "playlist", id: "playlist:liked", title: "Liked Songs" }} key={track.id} track={track} index={i} queue={visibleLikedTracks} />
                  ))
                )}
              </div>
              </div>
            </>
          )}

          {/* ===================== PODCASTS VIEW (opt-in via Settings) ===================== */}
          {currentView === "podcasts" && podcastsEnabled && (
            <div className="animate-in fade-in duration-200">
              <PodcastHubView />
            </div>
          )}

          {currentView === "local-music" && localMusic.localAvailable && (
            <div className="sm:max-w-4xl sm:mx-auto -mx-4 -mt-4 -mb-[calc(var(--mobile-chrome-height)+22px)]">
              <MobileCollectionView
                title="Local Music"
                metaLabel="On this device"
                icon={<Music aria-hidden="true" />}
                tracks={localTracks}
                loading={!localMusic.ready}
                error={localMusic.lastError}
                emptyTitle={localMusic.granted ? "No local music found" : "Music access is needed"}
                emptySubtitle={localMusic.granted ? "Rescan to find music stored on this device." : "Allow audio access to see the music already on this device."}
                onBack={goBack}
                secondaryAction={{
                  active: localMusic.granted,
                  activeIcon: <Music aria-hidden="true" />,
                  inactiveIcon: <Folder aria-hidden="true" />,
                  activeLabel: "Rescan music",
                  inactiveLabel: "Allow music access",
                  onClick: () => {
                    if (localMusic.granted) {
                      const result = scanLocalMusicNative(true);
                      return result?.ok ? `${result.count ?? result.songs.length} songs found` : result?.error;
                    }
                    if (localMusic.permissionStatus === "permanently_denied") {
                      openAudioPermissionSettingsNative();
                    } else {
                      requestAudioPermissionNative();
                    }
                  },
                }}
              />
            </div>
          )}

          {currentView === "downloads" && <MobileDownloadManager onBack={goBack} />}

          {/* ===================== RECENT PLAYED VIEW ===================== */}
          {currentView === "recent" && (
            <>
              <div className="sm:hidden -mx-4 -mt-4 -mb-[calc(var(--mobile-chrome-height)+22px)]">
                <MobileCollectionView
                  title="Recently Played"
                  icon={<History aria-hidden="true" />}
                  tracks={recentlyPlayed}
                  emptyTitle="Nothing here yet"
                  emptySubtitle="Play a song to see it here."
                  onBack={goBack}
                />
              </div>
              <div className="hidden sm:block space-y-4 sm:space-y-6 animate-in fade-in duration-200">
              {/* Desktop header stays compact */}
              <div className="hidden sm:flex items-center gap-2">
                <History className="w-5 h-5 text-[var(--theme-icon)]" />
                <h1 className="text-2xl font-extrabold text-white tracking-tight">Recent Played</h1>
              </div>

              <div className="bg-neutral-950/40 rounded-2xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
                {recentlyPlayed.length === 0 ? (
                  <div className="py-20 sm:py-16 text-center text-neutral-500">
                    <History className="w-20 h-20 sm:w-12 sm:h-12 mx-auto mb-4 sm:mb-3 opacity-40 sm:opacity-30 text-neutral-400" />
                    <p className="text-lg sm:text-base font-bold sm:font-semibold text-white sm:text-neutral-300">Nothing here yet</p>
                    <p className="text-xs text-neutral-400 sm:text-neutral-500 mt-1.5 sm:mt-1">Play a song to see it here.</p>
                  </div>
                ) : (
                  recentlyPlayed.map((track, i) => (
                    <TrackRow key={track.id} track={track} index={i} queue={recentlyPlayed} />
                  ))
                )}
              </div>
              </div>
            </>
          )}

          {/* ===================== YOUR LIBRARY VIEW ===================== */}
          {currentView === "library" && (
            <div className="shubhu-og-library space-y-6 animate-in fade-in duration-200">
              <div className="flex items-center justify-between">
                <h1 className="text-3xl font-extrabold text-white tracking-tight">Your Library</h1>
                <div className="flex items-center gap-2">
                  {isOffline && <button type="button" className="sm:hidden p-2" aria-label="Settings" onClick={() => router.push("/settings")}><SettingsIcon size={22} /></button>}

                  {libraryReorderMode && (
                    <button
                      onClick={() => {
                        finishLibraryReorder();
                        setLibraryNotice("Reorder complete");
                      }}
                      className="flex items-center gap-2 rounded-full bg-[var(--theme-accent)] px-5 py-2.5 text-sm font-extrabold text-[var(--theme-accent-contrast)] shadow-lg shadow-black/40 ring-2 ring-white/30 transition-all cursor-pointer hover:scale-105 active:scale-95"
                      aria-label="Finish reordering"
                    >
                      <Check className="w-4 h-4" strokeWidth={3} />
                      Done
                    </button>
                  )}
                  {!isOffline && <div className="relative" ref={libraryAddRef}>
                    <button
                      onClick={() => setLibraryAddOpen((open) => !open)}
                      aria-haspopup="menu"
                      aria-expanded={libraryAddOpen}
                      aria-label="Add to library"
                      className="flex items-center gap-2 bg-neutral-900 hover:bg-neutral-800 text-white px-4 py-2 rounded-full text-xs font-semibold border border-neutral-800 transition-colors cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      New
                    </button>
                    {libraryAddOpen && (
                      <div
                        role="menu"
                        className="absolute right-0 top-full z-30 mt-2 w-52 overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-900 p-1 shadow-2xl"
                      >
                        <button
                          role="menuitem"
                          onClick={() => {
                            setLibraryAddOpen(false);
                            openCreatePlaylist(null);
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm text-neutral-200 hover:bg-neutral-800"
                        >
                          <Plus className="w-4 h-4" />
                          Create playlist
                        </button>
                        <button
                          role="menuitem"
                          onClick={() => {
                            setLibraryAddOpen(false);
                            setCreateFolderOpen(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm text-neutral-200 hover:bg-neutral-800"
                        >
                          <FolderPlus className="w-4 h-4" />
                          Create folder
                        </button>
                        <button
                          role="menuitem"
                          onClick={() => {
                            setLibraryAddOpen(false);
                            openImportPlaylist();
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm text-neutral-200 hover:bg-neutral-800"
                        >
                          <Download className="w-4 h-4" />
                          Import playlist
                        </button>
                      </div>
                    )}
                  </div>}
                </div>
              </div>

              {/* Library filters — one scrollable line of pills, multi-select */}
              <div
                ref={libraryChipsRef}
                className="-mx-4 overflow-x-auto px-4 pb-1 scrollbar-hide sm:mx-0 sm:px-0"
              >
                <div className="flex w-max items-center gap-2">
                  {orderedLibraryChips.map((chip) => {
                    const active =
                      chip.key === "all"
                        ? libraryShowAll
                        : !libraryShowAll && libraryFilters.includes(chip.key);
                    return (
                      <button
                        key={chip.key}
                        type="button"
                        onClick={() =>
                          chip.key === "all"
                            ? setLibraryFilters([])
                            : toggleLibraryFilter(chip.key)
                        }
                        aria-pressed={active}
                        className={`shrink-0 cursor-pointer rounded-full px-4 py-1.5 text-[13px] font-semibold transition-colors ${
                          active
                            ? "bg-white text-black"
                            : "border border-white/10 bg-neutral-900 text-neutral-200"
                        }`}
                      >
                        {chip.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {libraryReorderMode && (
                <div className="flex items-center gap-2 rounded-xl border border-violet-400/30 bg-violet-500/10 px-3 py-2 text-xs font-medium text-violet-100">
                  <GripVertical className="h-4 w-4 shrink-0 text-violet-300" />
                  <span>
                    Reorder mode — drag a card to its new place, then tap{" "}
                    <span className="font-bold text-white">Done</span>.
                    <span className="text-violet-200/70"> Pinned cards stay on top.</span>
                  </span>
                </div>
              )}

              <div
                ref={libraryGridRef}
                onContextMenu={(e) => {
                  // React-level guard: even if a child stops propagation, the
                  // native menu never opens for a Library card.
                  if ((e.target as HTMLElement).closest?.("[data-library-playlist-id]")) {
                    e.preventDefault();
                  }
                }}
                className="library-grid shubhu-thumb-grid grid grid-cols-3 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-4"
              >
                {isOffline && [...availableCollections.values()].filter(({ collection }) => {
                  if (collection.id.startsWith("mix:")) return showMixes;
                  if (collection.id.startsWith("shared:")) return showShared;
                  if (collection.kind === "album") return showAlbums;
                  if (collection.kind === "podcast") return showPodcasts;
                  return collection.kind === "songs" ? libraryShowAll : showPlaylists;
                }).map(({ collection, count }) => (
                  <OfflineCollectionCard key={collection.id} collection={collection} count={count}
                    onClick={() => openOfflineCollection(collection)} />
                ))}
                {isOffline && showArtists && [...new Set(playableTracks.map(track => track.artist).filter(Boolean))].map(artist => (
                  <button key={artist} type="button" className="min-w-0 rounded-xl p-2 text-left hover:bg-white/5"
                    onClick={() => { setCurrentView("search"); setSearchQuery(artist); submitSearch(artist); }}>
                    <span className="block truncate text-sm font-semibold">{artist}</span>
                  </button>
                ))}
                {localMusic.localAvailable && libraryShowAll && (
                  <button
                    type="button"
                    onClick={() => setCurrentView("local-music")}
                    className="group min-w-0 rounded-xl p-2 text-left hover:bg-white/5 sm:p-3"
                  >
                    <span className="mb-2 flex aspect-square items-center justify-center rounded-lg bg-gradient-to-br from-blue-700 to-cyan-400">
                      <Music className="h-10 w-10 text-white" aria-hidden="true" />
                    </span>
                    <span className="block truncate text-[13px] font-semibold text-white sm:text-base">Local Music</span>
                    <span className="block truncate text-[11px] text-neutral-400 sm:text-xs">
                      {localMusic.granted ? `${localTracks.length} songs` : "On this device"}
                    </span>
                  </button>
                )}
                {!isOffline && mounted && visibleLibraryEntries.map((entry) => {
                  const pinned = isLibraryPinned(entry.id);
                  const locked = isLibraryLocked(entry.id);
                  const reorderAdj =
                    libraryReorderMode && !locked
                      ? "outline outline-1 outline-dashed outline-violet-400/60 cursor-grab"
                      : "";
                  const pinBadge = pinned ? (
                    <span
                      className="absolute right-1.5 top-1.5 z-10 rounded-md bg-black/75 px-1.5 py-0.5 text-[11px] leading-none backdrop-blur-sm"
                      title="Pinned to top"
                      aria-label="Pinned to top"
                    >
                      📌
                    </span>
                  ) : null;
                  const cardProps = {
                    "data-library-playlist-id": entry.id,
                    draggable: false,
                    onDragStart: (e: React.DragEvent) => e.preventDefault(),
                    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
                  };
                  const specialClass =
                    "group relative bg-neutral-900/60 hover:bg-neutral-800/80 p-2.5 rounded-lg sm:p-4 sm:rounded-xl transition-all duration-200 cursor-pointer flex flex-col border border-neutral-800/40 hover:border-neutral-700/60 shadow-sm hover:shadow-xl hover:scale-105 select-none";

                  if (entry.kind === "liked") {
                    return (
                      <div
                        key={entry.id}
                        {...cardProps}
                        onClick={() => setCurrentView("liked")}
                        className={`${specialClass} ${reorderAdj}`}
                      >
                        <div className="relative aspect-square w-full rounded-lg overflow-hidden mb-2 sm:mb-4 shubhu-home-gradient flex items-center justify-center shadow-md group-hover:scale-105 transition-transform duration-300" style={{ "--home-gradient": "var(--home-category-1)" } as React.CSSProperties}>
                          <Heart className="w-10 h-10 sm:w-16 sm:h-16 text-white fill-white shadow-xl" />
                          {pinBadge}
                          {availableCollections.has("playlist:liked") && <LibraryDownloadMark />}
                        </div>
                        <h3 className="font-semibold text-white text-[13px] sm:text-base truncate mb-0.5 sm:mb-1">
                          Liked Songs
                        </h3>
                        <p className="text-[11px] sm:text-xs text-neutral-400 truncate">
                          {entry.tracks.length} songs
                        </p>
                      </div>
                    );
                  }

                  if (entry.kind === "recent") {
                    return (
                      <div
                        key={entry.id}
                        {...cardProps}
                        onClick={() => setCurrentView("recent")}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setCurrentView("recent");
                          }
                        }}
                        aria-label="Recently Played"
                        className={`${specialClass} sm:hidden ${reorderAdj}`}
                      >
                        <div className="relative aspect-square w-full rounded-lg overflow-hidden mb-2 sm:mb-4 shubhu-home-gradient flex items-center justify-center shadow-md group-hover:scale-105 transition-transform duration-300" style={{ "--home-gradient": "var(--home-category-3)" } as React.CSSProperties}>
                          <History className="w-10 h-10 sm:w-16 sm:h-16 text-white shadow-xl" />
                          {pinBadge}
                        </div>
                        <h3 className="font-semibold text-white text-[13px] sm:text-base truncate mb-0.5 sm:mb-1">
                          Recently Played
                        </h3>
                        <p className="text-[11px] sm:text-xs text-neutral-400 truncate">
                          {entry.tracks.length} songs
                        </p>
                      </div>
                    );
                  }

                  if (entry.kind === "downloads") {
                    return (
                      <div
                        key={entry.id}
                        {...cardProps}
                        onClick={() => setCurrentView("downloads")}
                        className={`${specialClass} sm:hidden ${reorderAdj}`}
                      >
                        <div className="relative aspect-square w-full rounded-lg overflow-hidden mb-2 sm:mb-4 bg-gradient-to-br from-emerald-700 to-teal-400 flex items-center justify-center shadow-md group-hover:scale-105 transition-transform duration-300">
                          <Download className="w-10 h-10 sm:w-16 sm:h-16 text-white shadow-xl" />
                          {pinBadge}
                        </div>
                        <h3 className="font-semibold text-white text-[13px] sm:text-base truncate mb-0.5 sm:mb-1">Downloads</h3>
                        <p className="text-[11px] sm:text-xs text-neutral-400 truncate">{entry.tracks.length} songs</p>
                      </div>
                    );
                  }

                  if (entry.kind === "downloadtest") {
                    return (
                      <div
                        key={entry.id}
                        {...cardProps}
                        onClick={() => router.push(entry.href)}
                        className={`${specialClass} sm:hidden border-amber-400/30 hover:border-amber-300/60 ${reorderAdj}`}
                      >
                        <div className="relative aspect-square w-full rounded-lg overflow-hidden mb-2 sm:mb-4 bg-neutral-800 flex items-center justify-center shadow-md group-hover:scale-105 transition-transform duration-300">
                          <img
                            src={entry.coverUrl || getDefaultArtworkFallbackUrl()}
                            alt={entry.name}
                            loading="lazy"
                            decoding="async"
                            draggable={false}
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute left-2 top-2 rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-black text-black">
                            TEST
                          </span>
                          {pinBadge}
                        </div>
                        <h3 className="font-semibold text-white text-[13px] sm:text-base truncate mb-0.5 sm:mb-1">
                          {entry.name}
                        </h3>
                        <p className="text-[11px] sm:text-xs text-amber-200/80 truncate">
                          Temporary • {entry.tracks.length} songs
                        </p>
                        <p className="sr-only">{DOWNLOAD_TEST_NOTE}</p>
                      </div>
                    );
                  }

                  if (entry.kind === "album") {
                    return (
                      <PlaylistCard
                        key={entry.id}
                        libraryId={entry.id}
                        onMenu={(x, y) => openLibraryMenuAt(x, y, entry.id)}
                        pinned={isLibraryPinned(entry.id)}
                        reorderMode={libraryReorderMode && !locked}
                        playlist={{
                          id: entry.album.id,
                          name: entry.album.title,
                          coverUrl: entry.album.thumbnail,
                          trackCount: entry.album.trackCount,
                          description: entry.album.author,
                        }}
                        onClick={() => router.push(`/album/${entry.album.id}`)}
                        badge="Album"
                        downloaded={availableCollections.has(`album:${entry.album.id}`)}
                        compact
                      />
                    );
                  }
                  if (entry.kind === "podcast") {
                    return (
                      <PlaylistCard
                        key={entry.id}
                        libraryId={entry.id}
                        onMenu={(x, y) => openLibraryMenuAt(x, y, entry.id)}
                        pinned={isLibraryPinned(entry.id)}
                        reorderMode={libraryReorderMode && !locked}
                        playlist={{
                          id: entry.podcast.id,
                          name: entry.podcast.title,
                          coverUrl: entry.podcast.thumbnail,
                          trackCount: entry.podcast.episodeCount,
                          description: entry.podcast.author,
                        }}
                        onClick={() => router.push(`/podcast/${entry.podcast.id}`)}
                        badge="Podcast"
                        downloaded={availableCollections.has(`podcast:${entry.podcast.id}`)}
                        compact
                      />
                    );
                  }
                  if (entry.kind === "shared") {
                    const shared = entry.shared;
                    const isReference = shared.kind === "reference";
                    return (
                      <PlaylistCard
                        key={entry.id}
                        playlist={{
                          id: shared.id,
                          name: shared.name,
                          coverUrl: shared.coverUrl,
                          trackCount: shared.trackCount,
                          tracks: shared.tracks,
                        }}
                        compact
                        badge={isReference ? "Shared · 2-way" : "Saved copy"}
                        downloaded={availableCollections.has(`playlist:${shared.id}`) || availableCollections.has(`shared:${shared.shareToken}`) || shared.tracks.some(track => offlineIds.has(track.id))}
                        note={isReference ? "You can edit this playlist" : undefined}
                        onClick={() => router.push(entry.href)}
                        onPlay={
                          shared.tracks.length > 0
                            ? () => playTrack(shared.tracks[0], shared.tracks, playOptions)
                            : undefined
                        }
                      />
                    );
                  }
                  if (entry.kind === "saved") {
                    return (
                      <PlaylistCard
                        key={entry.id}
                        libraryId={entry.id}
                        onMenu={(x, y) => openLibraryMenuAt(x, y, entry.id)}
                        pinned={isLibraryPinned(entry.id)}
                        reorderMode={libraryReorderMode && !locked}
                        playlist={{
                          id: entry.saved.id,
                          name: entry.saved.title,
                          coverUrl: entry.saved.thumbnail,
                          trackCount: entry.saved.trackCount,
                        }}
                        onClick={() => router.push(`/playlist/${entry.saved.id}`)}
                        downloaded={availableCollections.has(`playlist:${entry.saved.id}`)}
                        compact
                      />
                    );
                  }
                  const pl = entry.playlist;
                  const entryMixId = entry.mixId ?? null;
                  return (
                    <PlaylistCard
                      key={entry.id}
                      libraryId={entry.id}
                      onMenu={(x, y) => openLibraryMenuAt(x, y, entry.id)}
                      pinned={isLibraryPinned(entry.id)}
                      reorderMode={libraryReorderMode && !locked}
                      playlist={pl}
                      downloaded={(entryMixId && availableCollections.has(`mix:${entryMixId}`)) || availableCollections.has(`playlist:${pl.id}`) || pl.tracks?.some(track => offlineIds.has(track.id))}
                      compact
                      badge={
                        entryMixId
                          ? "Mix"
                          : pl.shareMode === "two_way"
                            ? "2-way"
                            : pl.shareMode === "one_way"
                              ? "Shared"
                              : undefined
                      }
                      onClick={() =>
                        entryMixId
                          ? router.push(`/mix/${encodeURIComponent(entryMixId)}`)
                          : setCurrentView(`playlist:${pl.id}`)
                      }
                      onPlay={
                        pl.tracks && pl.tracks.length > 0
                          ? () => playTrack(pl.tracks![0], pl.tracks, playOptions)
                          : undefined
                      }
                    />
                  );
                })}
              </div>

              {/* Folders sit after the albums and before the artists row. */}
              {!isOffline && showFolders && libraryFolders.length > 0 && (
                <div
                  onContextMenu={(event) => {
                    const el = (event.target as HTMLElement).closest?.(
                      "[data-library-folder-id]",
                    ) as HTMLElement | null;
                    const folderId = el?.dataset.libraryFolderId;
                    if (!folderId) return;
                    event.preventDefault();
                    setFolderCardMenu({ x: event.clientX, y: event.clientY, folderId });
                  }}
                >
                  <div className="mb-2 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Folder className="h-4 w-4 text-[var(--theme-accent)]" />
                      <h2 className="text-sm font-extrabold tracking-tight text-white">Folders</h2>
                    </div>
                    <span className="font-mono text-[11px] text-neutral-500">{libraryFolders.length}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-4">
                    {libraryFolders.map((folder) => (
                      <FolderCard
                        key={folder.id}
                        folderId={folder.id}
                        name={folder.name}
                        count={folder.items.length}
                        covers={folder.items
                          .map((item) => coverOfEntry(entryByFolderKey.get(folderItemKey(item.type, item.id))))
                          .filter((url): url is string => Boolean(url))
                          .slice(0, 4)}
                        onOpen={() => setCurrentView(`folder:${folder.id}`)}
                        onMenu={(x, y) => setFolderCardMenu({ x, y, folderId: folder.id })}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Albums: their own category, after Folders and before Artists. */}
              {!isOffline && showAlbums && orderedAlbumEntries.length > 0 && (
                <div>
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Disc3 className="h-4 w-4 text-[var(--theme-accent)]" />
                      <h2 className="text-sm font-extrabold tracking-tight text-white">Albums</h2>
                    </div>
                    <div className="flex items-center gap-2">
                      {albumReorderMode && (
                        <button
                          onClick={() => {
                            finishAlbumReorder();
                            setLibraryNotice("Reorder complete");
                          }}
                          className="flex items-center gap-2 rounded-full bg-[var(--theme-accent)] px-4 py-2 text-xs font-extrabold text-[var(--theme-accent-contrast)] shadow-lg shadow-black/40 ring-2 ring-white/30 transition-all cursor-pointer hover:scale-105 active:scale-95"
                          aria-label="Finish reordering albums"
                        >
                          <Check className="w-4 h-4" strokeWidth={3} />
                          Done
                        </button>
                      )}
                      <span className="font-mono text-[11px] text-neutral-500">{orderedAlbumEntries.length}</span>
                    </div>
                  </div>

                  {albumReorderMode && (
                    <div className="mb-2 flex items-center gap-2 rounded-xl border border-violet-400/30 bg-violet-500/10 px-3 py-2 text-xs font-medium text-violet-100">
                      <GripVertical className="h-4 w-4 shrink-0 text-violet-300" />
                      <span>
                        Reorder mode — drag an album to its new place, then tap{" "}
                        <span className="font-bold text-white">Done</span>.
                      </span>
                    </div>
                  )}

                  <div
                    ref={albumGridRef}
                    onContextMenu={(e) => {
                      if ((e.target as HTMLElement).closest?.("[data-library-playlist-id]")) {
                        e.preventDefault();
                      }
                    }}
                    className="library-grid shubhu-thumb-grid grid grid-cols-3 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-4"
                  >
                    {orderedAlbumEntries.map((entry) => (
                      <PlaylistCard
                        key={entry.id}
                        libraryId={entry.id}
                        onMenu={(x, y) => openAlbumMenuAt(x, y, entry.id)}
                        pinned={isAlbumPinned(entry.id)}
                        reorderMode={albumReorderMode}
                        playlist={{
                          id: entry.album.id,
                          name: entry.album.title,
                          coverUrl: entry.album.thumbnail,
                          trackCount: entry.album.trackCount,
                          description: entry.album.author,
                        }}
                        onClick={() => router.push(`/album/${entry.album.id}`)}
                        badge="Album"
                        downloaded={availableCollections.has(`album:${entry.album.id}`)}
                        compact
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Podcasts: their own category, after Albums and before Artists. */}
              {!isOffline && showPodcasts && savedPodcasts.length > 0 && (
                <div>
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <PodcastIcon className="h-4 w-4 text-[var(--theme-accent)]" />
                    </div>
                    <span className="font-mono text-[11px] text-neutral-500">{savedPodcasts.length}</span>
                  </div>
                  <div className="library-grid shubhu-thumb-grid grid grid-cols-3 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-4">
                    {savedPodcasts.map((podcast) => (
                      <PlaylistCard
                        key={podcast.id}
                        playlist={{
                          id: podcast.id,
                          name: podcast.title,
                          coverUrl: podcast.thumbnail,
                          trackCount: podcast.episodeCount,
                          description: podcast.author,
                        }}
                        onClick={() => router.push(`/podcast/${podcast.id}`)}
                        badge="Podcast"
                        downloaded={availableCollections.has(`podcast:${podcast.id}`)}
                        compact
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Artists added to the Library (public artist pages) */}
              {!isOffline && showArtists && (
                <LibraryArtistsRow
                  artists={libraryArtists}
                  onArtistMenu={(x, y, artist) =>
                    setArtistMenu({
                      x,
                      y,
                      name: artist.displayName,
                      href: `/u/${encodeURIComponent(artist.slug)}`,
                    })
                  }
                  signedIn={Boolean(user?.email)}
                  hasOwnPage={hasOwnArtistPage}
                  onAdd={() => {
                    if (user?.email) setAddArtistOpen(true);
                    else {
                      setPendingArtistAuth("add");
                      setArtistAuthOpen(true);
                    }
                  }}
                  onSignIn={() => {
                    setPendingArtistAuth("create");
                    setArtistAuthOpen(true);
                  }}
                  onCreatePage={() => {
                    if (user?.email) setArtistEditorOpen(true);
                    else {
                      setPendingArtistAuth("create");
                      setArtistAuthOpen(true);
                    }
                  }}
                />
              )}

              {/* Followed Artists (local-only, shown only when the user follows someone) */}
              {!isOffline && showArtists && mounted && followedArtists.length > 0 && (
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <UserPlus className="w-5 h-5 text-[var(--theme-accent)]" />
                      <h2 className="text-lg font-bold text-white">Followed Artists</h2>
                    </div>
                    <span className="text-xs font-mono text-neutral-500">
                      {followedArtists.length}
                    </span>
                  </div>

                  {/* Same shell, padding and typography as a compact Library
                      playlist card, so both artist rails match the grid. */}
                  <div className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain px-4 pb-2 scrollbar-hide sm:mx-0 sm:flex-wrap sm:gap-4 sm:px-0">
                    {followedArtists.map((artist) => (
                      <Link
                        key={artist.browseId}
                        href={`/artist/${artist.browseId}`}
                        title={artist.name}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          setArtistMenu({
                            x: event.clientX,
                            y: event.clientY,
                            name: artist.name,
                            href: `/artist/${artist.browseId}`,
                          });
                        }}
                        className="shubhu-thumb-card group flex w-[148px] shrink-0 snap-start flex-col bg-neutral-900/50 p-2.5 text-center hover:bg-neutral-800/70 sm:w-[160px] sm:p-3.5 rounded-lg sm:rounded-2xl border border-white/5 hover:border-[var(--theme-accent)]/20 shadow-md hover:shadow-2xl hover:-translate-y-1 transition-all duration-300"
                      >
                        <span className="relative mb-2 block aspect-square w-full overflow-hidden rounded-full border border-white/10 shadow-md sm:mb-3">
                          <img
                            src={normalizeArtworkUrl(artist.thumbnail)}
                            alt={artist.name}
                            crossOrigin="anonymous"
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            decoding="async"
                            onError={(e) => {
                              e.currentTarget.src = getDefaultArtworkFallbackUrl();
                            }}
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                          />
                        </span>
                        <p className="mb-0.5 text-[13px] font-semibold text-white truncate group-hover:text-[var(--theme-accent)] transition-colors sm:text-sm">
                          {artist.name}
                        </p>
                        <p className="text-[11px] text-neutral-400 truncate sm:text-xs">Artist</p>
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {!hasLibraryMatches && (
                <p className="rounded-2xl border border-dashed border-white/10 px-4 py-8 text-center text-sm text-neutral-400 sm:hidden">
                  Nothing here yet — save an album or follow an artist to see it here.
                </p>
              )}
            </div>
          )}

          {/* ===================== FOLDER VIEW ===================== */}
          {activeFolder && (
            <div className="space-y-5 animate-in fade-in duration-200">
              <button
                onClick={() => {
                  if (folderReorderMode) finishFolderReorder();
                  goBack();
                }}
                className="inline-flex min-h-11 items-center gap-2 text-sm text-neutral-400 hover:text-white cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                Back to Library
              </button>

              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Folder</p>
                  <h1 className="truncate text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
                    {activeFolder.name}
                  </h1>
                  <p className="mt-1 text-xs text-neutral-400">
                    {activeFolderEntries.length} {activeFolderEntries.length === 1 ? "item" : "items"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {folderReorderMode && (
                    <button
                      onClick={() => {
                        finishFolderReorder();
                        setLibraryNotice("Reorder complete");
                      }}
                      className="flex items-center gap-2 rounded-full bg-[var(--theme-accent)] px-5 py-2.5 text-sm font-extrabold text-[var(--theme-accent-contrast)] shadow-lg shadow-black/40 ring-2 ring-white/30 transition-all cursor-pointer hover:scale-105 active:scale-95"
                      aria-label="Finish reordering"
                    >
                      <Check className="w-4 h-4" strokeWidth={3} />
                      Done
                    </button>
                  )}
                  <button
                    onClick={() => void handleDeleteFolder(activeFolder.id)}
                    className="inline-flex min-h-11 items-center gap-2 rounded-full border border-white/10 bg-neutral-900 px-4 text-xs font-semibold text-rose-300 transition-colors hover:border-rose-400/40 cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete folder
                  </button>
                  <button
                    type="button"
                    aria-label="Folder actions"
                    title="Folder actions"
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      setFolderCardMenu({
                        x: rect.right - 8,
                        y: rect.bottom + 6,
                        folderId: activeFolder.id,
                      });
                    }}
                    className="flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-neutral-900 text-neutral-300 transition-colors hover:text-white hover:border-white/20 cursor-pointer"
                  >
                    <MoreVertical className="h-5 w-5" />
                  </button>
                </div>
              </div>

              {folderReorderMode && (
                <div className="flex items-center gap-2 rounded-xl border border-violet-400/30 bg-violet-500/10 px-3 py-2 text-xs font-medium text-violet-100">
                  <GripVertical className="h-4 w-4 shrink-0 text-violet-300" />
                  <span>
                    Reorder mode — drag a card to its new place, then tap{" "}
                    <span className="font-bold text-white">Done</span>.
                    <span className="text-violet-200/70"> Pinned cards stay on top.</span>
                  </span>
                </div>
              )}

              {activeFolderEntries.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-white/10 px-4 py-10 text-center text-sm text-neutral-400">
                  This folder is empty. Long-press a playlist or album in your Library and choose Copy to folder.
                </p>
              ) : (
                <div
                  ref={folderGridRef}
                  className="library-grid shubhu-thumb-grid grid grid-cols-3 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-4"
                  onContextMenu={(event) => {
                    if ((event.target as HTMLElement).closest?.("[data-library-playlist-id]")) {
                      event.preventDefault();
                    }
                  }}
                >
                  {orderedFolderEntries.map((entry) => {
                    const playlist: Playlist | null =
                      entry.kind === "playlist"
                        ? entry.playlist
                        : entry.kind === "saved"
                          ? {
                              id: entry.saved.id,
                              name: entry.saved.title,
                              coverUrl: entry.saved.thumbnail,
                              trackCount: entry.saved.trackCount,
                            }
                          : entry.kind === "album"
                            ? {
                                id: entry.album.id,
                                name: entry.album.title,
                                coverUrl: entry.album.thumbnail,
                                trackCount: entry.album.trackCount,
                                description: entry.album.author,
                              }
                            : entry.kind === "podcast"
                              ? {
                                  id: entry.podcast.id,
                                  name: entry.podcast.title,
                                  coverUrl: entry.podcast.thumbnail,
                                  trackCount: entry.podcast.episodeCount,
                                  description: entry.podcast.author,
                                }
                              : null;
                    if (!playlist) return null;
                    const openEntry = () => {
                      if (entry.kind === "album") router.push(`/album/${entry.album.id}`);
                      else if (entry.kind === "podcast") router.push(`/podcast/${entry.podcast.id}`);
                      else if (entry.kind === "saved") router.push(`/playlist/${entry.saved.id}`);
                      else if (entry.kind === "playlist") {
                        if (entry.mixId) router.push(`/mix/${encodeURIComponent(entry.mixId)}`);
                        else setCurrentView(`playlist:${entry.playlist.id}`);
                      }
                    };
                    return (
                      <PlaylistCard
                        key={entry.id}
                        libraryId={entry.id}
                        compact
                        badge={
                          entry.kind === "album"
                            ? "Album"
                            : entry.kind === "podcast"
                              ? "Podcast"
                              : entry.kind === "playlist" && entry.mixId
                                ? "Mix"
                                : undefined
                        }
                        playlist={playlist}
                        pinned={isFolderPinned(entry.id)}
                        reorderMode={folderReorderMode}
                        onClick={openEntry}
                        onMenu={(x, y) => openFolderMenuAt(x, y, entry.id)}
                        onPlay={
                          entry.kind === "playlist" && entry.playlist.tracks && entry.playlist.tracks.length > 0
                            ? () => playTrack(entry.playlist.tracks![0], entry.playlist.tracks, playOptions)
                            : undefined
                        }
                      />
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ===================== CUSTOM PLAYLIST VIEW ===================== */}
          {activeCustomPlaylist && !isOffline && (
            <div className="space-y-6 animate-in fade-in duration-200">
              <button
                onClick={() => goBack()}
                className="sm:hidden inline-flex items-center gap-2 text-sm text-neutral-400 hover:text-white cursor-pointer mb-3"
              >
                <ArrowLeft className="w-4 h-4" />
                {backLabel}
              </button>

              {/* Playlist header — same layout as regular playlists and albums. */}
              <div className="relative flex flex-col sm:flex-row items-center sm:items-end gap-4 sm:gap-6 overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-neutral-800/70 to-neutral-950/40 p-4 shadow-2xl sm:rounded-3xl sm:p-8">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 opacity-30"
                  style={{
                    backgroundImage: `url("${activeCustomPlaylist.coverUrl || activeCustomPlaylist.tracks?.[0]?.coverUrl || ""}")`,
                    backgroundSize: "cover",
                    backgroundPosition: "center",
                    filter: "blur(60px) saturate(1.3)",
                  }}
                />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[var(--background)] via-[var(--background)]/55 to-transparent" />
                <div className="relative w-[120px] h-[120px] sm:w-[200px] sm:h-[200px] rounded-lg overflow-hidden shadow-2xl shrink-0 bg-neutral-800">
                  <PlaylistCollage
                    tracks={activeCustomPlaylist.tracks}
                    fallbackCoverUrl={activeCustomPlaylist.coverUrl}
                    className="w-full h-full"
                  />
                </div>

                <div className="relative z-10 min-w-0 flex-1 text-center sm:text-left">
                  <p className="text-[10px] sm:text-xs uppercase font-bold tracking-wider text-emerald-400 font-mono">PLAYLIST</p>
                  <h1 className="font-display text-3xl sm:text-5xl font-bold text-white mt-1 mb-1.5 sm:mb-2 tracking-tight break-words leading-tight line-clamp-2">
                    {activeCustomPlaylist.name}
                  </h1>
                  {activeCustomPlaylist.description && (
                    <p className="text-sm text-neutral-400 mb-1.5">{activeCustomPlaylist.description}</p>
                  )}
                  <p className="text-sm text-neutral-300 flex items-center justify-center sm:justify-start gap-2">
                    <span className="font-semibold text-white">You</span>
                    <span>•</span>
                    <span>{activeCustomPlaylist.tracks?.length || 0} songs</span>
                  </p>
                </div>

                {/* Header three-dot menu (right side) */}
                <div className="absolute right-3 top-3 z-20 sm:right-4 sm:top-4">
                  <button
                    onClick={() => setPlaylistMenuOpen((value) => !value)}
                    className="p-2 rounded-full text-neutral-300 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer"
                    title="More options"
                  >
                    <MoreVertical className="w-5 h-5" />
                  </button>

                  {playlistMenuOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-30"
                        onClick={() => setPlaylistMenuOpen(false)}
                      />
                      <div className="fixed inset-x-0 bottom-0 z-40 flex flex-col rounded-t-2xl border-t border-neutral-800 bg-neutral-950 p-2 pb-[max(12px,env(safe-area-inset-bottom))] text-sm text-neutral-200 shadow-2xl sm:inset-x-auto sm:bottom-auto sm:right-8 sm:top-24 sm:w-56 sm:rounded-xl sm:border sm:p-1 sm:text-xs">
                        <button
                          onClick={() => {
                            setPlaylistMenuOpen(false);
                            setIsEditPlaylistOpen(true);
                          }}
                          className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 cursor-pointer"
                        >
                          <Pencil className="w-4 h-4" />
                          Edit details
                        </button>
                        <button
                          onClick={handleSharePlaylist}
                          className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 cursor-pointer"
                        >
                          <Share2 className="w-4 h-4" />
                          Share
                        </button>
                        <div className="border-t border-neutral-800 mt-1 pt-1">
                          <p className="px-2 py-1 text-[10px] uppercase font-semibold text-neutral-500 flex items-center gap-2">
                            <ArrowUpDown className="w-3.5 h-3.5" />
                            Sort by
                          </p>
                          {(["default", "title", "artist", "duration"] as const).map((key) => (
                            <button
                              key={key}
                              onClick={() => {
                                setPlaylistSortKey(key);
                                setPlaylistMenuOpen(false);
                              }}
                              className={`w-full text-left px-3 py-1.5 rounded hover:bg-neutral-800 capitalize cursor-pointer ${
                                playlistSortKey === key ? "text-[var(--theme-accent)]" : ""
                              }`}
                            >
                              {key === "default" ? "Date added" : key}
                            </button>
                          ))}
                        </div>
                        <button
                          onClick={handleAddPlaylistToQueue}
                          className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 cursor-pointer border-t border-neutral-800 mt-1"
                        >
                          <ListEnd className="w-4 h-4" />
                          Add to queue
                        </button>
                        <button
                          onClick={handleDeletePlaylist}
                          className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                          Delete playlist
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Action row: Play, Shuffle, Download */}
              {activeCustomPlaylist && (
                <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                  {activeCustomPlaylist.tracks && activeCustomPlaylist.tracks.length > 0 && (
                    <>
                      <button
                        onClick={() => playTrack(activeCustomPlaylist.tracks![0], activeCustomPlaylist.tracks, playOptions)}
                        className="w-14 h-14 rounded-full bg-emerald-500 text-black flex items-center justify-center hover:scale-105 active:scale-95 transition-all shadow-xl shadow-emerald-500/20 cursor-pointer"
                        title="Play Playlist"
                        aria-label="Play Playlist"
                      >
                        <Play className="w-6 h-6 fill-black ml-0.5" />
                      </button>
                      <button
                        onClick={() => void playShuffledQueue(activeCustomPlaylist.tracks!)}
                        aria-pressed={isShuffle}
                        aria-label="Shuffle Playlist"
                        className={`w-11 h-11 rounded-full border flex items-center justify-center hover:scale-105 active:scale-95 transition-all cursor-pointer ${
                          isShuffle
                            ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300 shadow-lg shadow-emerald-500/10"
                            : "border-white/10 bg-neutral-900 text-neutral-300 hover:text-white hover:border-white/20"
                        }`}
                        title={isShuffle ? "Shuffle is on" : "Shuffle Playlist"}
                      >
                        <AnimatedShuffle active={isShuffle} className="w-5 h-5" />
                      </button>
                    </>
                  )}

                  {activeCustomPlaylist.tracks && activeCustomPlaylist.tracks.length > 0 && (
                    <CollectionDownloadButton tracks={activeCustomPlaylist.tracks} group={{ kind: "playlist", id: `playlist:${activeCustomPlaylist.id}`, title: activeCustomPlaylist.name, artworkUrl: activeCustomPlaylist.coverUrl }} className="ml-auto flex w-11 h-11 shrink-0 items-center justify-center rounded-full border border-white/15 bg-neutral-900/70 text-neutral-300" onNotice={setDownloadNotice} />
                  )}

                  {downloadNotice && (
                    <span className="sm:hidden text-xs text-emerald-300 font-medium">{downloadNotice}</span>
                  )}

                  {shareNotice && (
                    <span className="text-xs text-[var(--theme-accent)] font-medium">{shareNotice}</span>
                  )}
                </div>
              )}

              {/* Tracks */}
              <div className="bg-neutral-950/40 rounded-2xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
                {!activeCustomPlaylist.tracks || activeCustomPlaylist.tracks.length === 0 ? (
                  <div className="py-16 text-center text-neutral-500">
                    <Music className="w-12 h-12 mx-auto mb-3 opacity-30" />
                    <p className="text-base font-semibold text-neutral-300">This playlist is empty</p>
                    <p className="text-xs text-neutral-500 mt-1">Search for tracks and add them using the + button.</p>
                  </div>
                ) : (
                  displayedPlaylistTracks.map((track, i) => (
                    <TrackRow
                      key={track.id}
                      track={track}
                      index={i}
                      queue={displayedPlaylistTracks}
                      downloadGroup={{ kind: "playlist", id: `playlist:${activeCustomPlaylist.id}`, title: activeCustomPlaylist.name, artworkUrl: activeCustomPlaylist.coverUrl }}
                      playlistId={activeCustomPlaylist.id}
                    />
                  ))
                )}
              </div>
            </div>
          )}
      </main>

      {/* Every fixed menu lives on <body> so the shell can never clip it. */}
      <MenuPortal>
      {/* Library card menu — desktop right-click (all actions), phone long-press (Pin + Reorder). */}
      {libraryMenu && libraryMenuEntry && (
        <div
          ref={libraryMenuRef}
          role="menu"
          aria-label={`${libraryMenuEntry.name} actions`}
          className={`fixed z-[1200] max-h-[calc(100vh-16px)] overflow-y-auto rounded-xl border border-white/10 bg-[#1e1e2a] py-1 text-sm text-white shadow-[0_10px_30px_rgba(0,0,0,0.5)] ${
            libraryMenu.compact ? "w-44" : "w-52"
          }`}
          style={{ left: libraryMenu.x, top: libraryMenu.y }}
        >
          {libraryMenu.compact ? (
            <>
              <p className="truncate px-4 pb-1 pt-1.5 text-[11px] font-semibold text-neutral-400">
                {libraryMenuEntry.name}
              </p>
              <button
                type="button"
                role="menuitem"
                onClick={handleLibraryPin}
                className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
              >
                {isLibraryPinned(libraryMenuEntry.id) ? "📌 Unpin" : "📌 Pin to top"}
              </button>
              {!isLibraryLocked(libraryMenuEntry.id) && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeLibraryMenu();
                    beginLibraryReorder();
                  }}
                  className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
                >
                  ↕ Reorder
                </button>
              )}
              {libraryMenuEntry.kind === "playlist" &&
                Boolean(libraryMenuEntry.playlist.shareMode) && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleLibraryStopSharing()}
                    className="block w-full px-4 py-2.5 text-left text-rose-300 hover:bg-rose-500/10"
                  >
                    Stop sharing
                  </button>
                )}
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={handleLibraryPlay}
                className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
              >
                Play
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={handleLibraryAddToQueue}
                className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
              >
                Add to queue
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={handleLibraryPlayNext}
                className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
              >
                Play next
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={handleLibraryPin}
                className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
              >
                {isLibraryPinned(libraryMenuEntry.id) ? "Unpin" : "Pin to top"}
              </button>
              <CollectionDownloadButton showLabel className="flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-white/10"
                group={libraryEntryDownloadGroup(libraryMenuEntry)}
                loadTracks={() => loadLibraryEntryTracks(libraryMenuEntry)} onNotice={setLibraryNotice} />
              {downloadJobs.some(j => (j.groupId===libraryEntryDownloadGroup(libraryMenuEntry).id || j.groupIds?.includes(libraryEntryDownloadGroup(libraryMenuEntry).id)) && ["queued","downloading","waiting-network","paused"].includes(j.status)) && <button type="button" role="menuitem" className="block w-full px-4 py-2.5 text-left hover:bg-white/10" onClick={() => {downloadManager.cancelGroup(libraryEntryDownloadGroup(libraryMenuEntry).id);closeLibraryMenu()}}>Cancel download</button>}
              {downloadCollections.some(c => c.id===libraryEntryDownloadGroup(libraryMenuEntry).id && c.trackIds.some(id => !c.excludedTrackIds?.includes(id) && downloadRecords.some(r => r.id===id))) && <button type="button" role="menuitem" className="block w-full px-4 py-2.5 text-left hover:bg-white/10" onClick={() => {const gid=libraryEntryDownloadGroup(libraryMenuEntry).id;closeLibraryMenu();if(window.confirm("Delete this collection’s downloaded audio?"))void deleteCollectionDownloads(gid)}}>Delete downloads</button>}
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleLibraryCopyLink()}
                className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
              >
                Copy link
              </button>
              {libraryMenuEntry.kind === "playlist" &&
                Boolean(libraryMenuEntry.playlist.shareMode) && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleLibraryStopSharing()}
                    className="block w-full px-4 py-2.5 text-left text-rose-300 hover:bg-rose-500/10"
                  >
                    Stop sharing
                  </button>
                )}
              {folderItemOfEntry(libraryMenuEntry) && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = folderItemOfEntry(libraryMenuEntry);
                    if (!target) return;
                    closeLibraryMenu();
                    setFolderSheetFor({ ...target, name: libraryMenuEntry.name });
                  }}
                  className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
                >
                  Copy to folder…
                </button>
              )}
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  closeLibraryMenu();
                  beginLibraryReorder();
                }}
                disabled={isLibraryLocked(libraryMenuEntry.id)}
                className="block w-full px-4 py-2.5 text-left hover:bg-white/10 disabled:cursor-not-allowed disabled:text-neutral-500 disabled:hover:bg-transparent"
              >
                Reorder
              </button>
            </>
          )}
        </div>
      )}

      {/* Artist actions: right-click any artist card for the same menu style. */}
      {artistMenu && (
        <>
          <div className="fixed inset-0 z-[1199]" onClick={() => setArtistMenu(null)} />
          <div
            role="menu"
            data-artist-menu="true"
            aria-label={`${artistMenu.name} actions`}
            className="fixed z-[1200] w-52 overflow-hidden rounded-xl border border-white/10 bg-[#1e1e2a] py-1 text-sm text-white shadow-[0_10px_30px_rgba(0,0,0,0.5)]"
            style={{
              left: Math.max(8, Math.min(artistMenu.x, (typeof window === "undefined" ? 0 : window.innerWidth) - 216)),
              top: Math.max(8, Math.min(artistMenu.y, (typeof window === "undefined" ? 0 : window.innerHeight) - 130)),
            }}
          >
            <p className="truncate px-4 pb-1 pt-1.5 text-[11px] font-semibold text-neutral-400">
              {artistMenu.name}
            </p>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const href = artistMenu.href;
                setArtistMenu(null);
                router.push(href);
              }}
              className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
            >
              Open artist
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const href = artistMenu.href;
                setArtistMenu(null);
                void navigator.clipboard
                  ?.writeText(`${window.location.origin}${href}`)
                  .then(() => setLibraryNotice("Link copied"))
                  .catch(() => setLibraryNotice("Couldn't copy link"));
              }}
              className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
            >
              Copy link
            </button>
          </div>
        </>
      )}

      {/* Folder actions: folder-card 3-dot, folder right-click and the folder header button. */}
      {folderCardMenu && (
        <>
          <div className="fixed inset-0 z-[999]" onClick={() => setFolderCardMenu(null)} />
          <div
            role="menu"
            aria-label="Folder actions"
            className="fixed z-[1200] max-h-[calc(100vh-16px)] w-52 overflow-y-auto rounded-xl border border-white/10 bg-[#1e1e2a] py-1 text-sm text-white shadow-[0_10px_30px_rgba(0,0,0,0.5)]"
            style={{
              left: Math.max(8, Math.min(folderCardMenu.x - 208, (typeof window === "undefined" ? 0 : window.innerWidth) - 216)),
              top: Math.max(8, Math.min(folderCardMenu.y, (typeof window === "undefined" ? 0 : window.innerHeight) - 120)),
            }}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const folderId = folderCardMenu.folderId;
                setFolderCardMenu(null);
                setCurrentView(`folder:${folderId}`);
                beginFolderReorder();
              }}
              className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
            >
              ↕ Reorder folder
            </button>
            <div className="my-1 border-t border-white/10" />
            <button
              type="button"
              role="menuitem"
              onClick={() => handleDeleteFolder(folderCardMenu.folderId)}
              className="block w-full px-4 py-2.5 text-left text-rose-300 hover:bg-rose-500/10"
            >
              Delete folder
            </button>
          </div>
        </>
      )}

      {/* Card menu inside a folder: copy, pin and reorder for that folder only. */}
      {folderMenu && folderMenuEntry && (
        <SectionCardMenu
          menuRef={folderMenuRef}
          position={folderMenu}
          name={folderMenuEntry.name}
          pinned={isFolderPinned(folderMenuEntry.id)}
          onCopy={
            folderItemOfEntry(folderMenuEntry)
              ? () => {
                  const target = folderItemOfEntry(folderMenuEntry);
                  if (!target) return;
                  closeFolderMenu();
                  setFolderSheetFor({ ...target, name: folderMenuEntry.name });
                }
              : undefined
          }
          onPin={() => {
            const wasPinned = isFolderPinned(folderMenuEntry.id);
            toggleFolderPin(folderMenuEntry.id);
            setLibraryNotice(wasPinned ? "Unpinned" : "Pinned to top");
          }}
          onReorder={() => {
            closeFolderMenu();
            beginFolderReorder();
          }}
          onClose={closeFolderMenu}
        />
      )}

      {/* Albums section menu: same actions, own order and pins. */}
      {albumMenu && albumMenuEntry && (
        <SectionCardMenu
          menuRef={albumMenuRef}
          position={albumMenu}
          name={albumMenuEntry.name}
          pinned={isAlbumPinned(albumMenuEntry.id)}
          onCopy={
            folderItemOfEntry(albumMenuEntry)
              ? () => {
                  const target = folderItemOfEntry(albumMenuEntry);
                  if (!target) return;
                  closeAlbumMenu();
                  setFolderSheetFor({ ...target, name: albumMenuEntry.name });
                }
              : undefined
          }
          onPin={() => {
            const wasPinned = isAlbumPinned(albumMenuEntry.id);
            toggleAlbumPin(albumMenuEntry.id);
            setLibraryNotice(wasPinned ? "Unpinned" : "Pinned to top");
          }}
          onReorder={() => {
            closeAlbumMenu();
            beginAlbumReorder();
          }}
          onClose={closeAlbumMenu}
        />
      )}

      </MenuPortal>

      <AddArtistModal
        open={addArtistOpen}
        existingSlugs={libraryArtists.map((artist) => artist.slug)}
        onClose={() => setAddArtistOpen(false)}
        onAdded={(artist) => {
          setLibraryArtists((current) => [
            artist,
            ...current.filter((item) => item.slug !== artist.slug),
          ]);
          void loadLibraryArtists();
        }}
      />

      <AuthModal
        isOpen={artistAuthOpen}
        mode="signin"
        onModeChange={(mode) => {
          if (mode === "signup") setArtistAuthOpen(true);
        }}
        onClose={() => {
          setArtistAuthOpen(false);
          setPendingArtistAuth(null);
        }}
      />

      <ArtistPageEditor
        open={artistEditorOpen}
        mode="create"
        initial={{ displayName: user?.username ?? "", bio: "", coverUrl: "" }}
        onClose={() => setArtistEditorOpen(false)}
        onSaved={() => {
          setArtistEditorOpen(false);
          void loadLibraryArtists();
        }}
      />

      <FolderSheet
        open={folderSheetFor !== null}
        itemName={folderSheetFor?.name ?? ""}
        folders={libraryFolders}
        currentFolderId={
          folderSheetFor
            ? folderItemOwners.get(folderItemKey(folderSheetFor.type, folderSheetFor.id)) ?? null
            : null
        }
        busy={folderBusy}
        onClose={() => setFolderSheetFor(null)}
        onMove={(folderId) => void handleCopyToFolder(folderId)}
        onCreate={(name) => void handleCreateFolder(name)}
        onRemove={() => void handleRemoveFromFolder()}
      />

      <CreateFolderModal
        open={createFolderOpen}
        busy={folderBusy}
        onClose={() => setCreateFolderOpen(false)}
        onCreate={(name) => void handleCreateEmptyFolder(name)}
      />

      <ConfirmDialog
        open={folderToDelete !== null}
        title={`Delete “${folderToDelete?.name ?? "folder"}”?`}
        message="The playlists and albums inside stay in your Library. Only the folder is removed."
        confirmLabel="Delete folder"
        busy={folderBusy}
        onConfirm={() => void confirmDeleteFolder()}
        onClose={() => setFolderToDelete(null)}
      />

      {libraryNotice && (
        <div className="fixed bottom-24 left-1/2 z-[1001] -translate-x-1/2 rounded-lg bg-neutral-800 px-4 py-2 text-sm text-white shadow-xl sm:bottom-8">
          {libraryNotice}
        </div>
      )}

      <SharePlaylistDialog
        open={shareDialogOpen}
        playlistId={activeCustomPlaylist?.id ?? ""}
        playlistName={activeCustomPlaylist?.name ?? "Playlist"}
        onClose={() => setShareDialogOpen(false)}
      />

      {/* Playlist edit modal stays with the Home view it belongs to. */}
      <CreatePlaylistModal
        key={`edit-${isEditPlaylistOpen}-${activeCustomPlaylist?.id ?? ""}`}
        isOpen={isEditPlaylistOpen}
        playlist={activeCustomPlaylist}
        onClose={() => setIsEditPlaylistOpen(false)}
        onUpdated={() => setIsEditPlaylistOpen(false)}
      />
    </>
  );
}
