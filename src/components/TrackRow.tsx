"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Play, Pause, MoreVertical, X, ListPlus, ListEnd, ListStart, Trash2, Download, DownloadCloud, Mic2 } from "lucide-react";
import { AnimatedHeart, AnimatedListPlus } from "@/components/animations/MotionIcons";
import { useRouter } from "@/lib/appRouter";
import { Track } from "@/lib/types";
import { usePlayer } from "@/context/PlayerContext";
import { getTrackArtworkFallbackUrl, getTrackArtworkUrl } from "@/lib/artwork";
import { DownloadIndicator } from "@/components/DownloadIndicator";
import { useDownload } from "@/hooks/useDownload";
import { useDataMode } from "@/hooks/useDataMode";
import { useImageQuality } from "@/hooks/useImageQuality";
import { DOWNLOADS_ENABLED } from "@/lib/features";
import { requestArtistPageAdd } from "@/lib/artistPageClient";
import { AddToPlaylistModal } from "@/components/AddToPlaylistModal";
import { SwipeableRow } from "@/components/SwipeableRow";

interface TrackRowProps {
  track: Track;
  index: number;
  queue?: Track[];
  onPlayOverride?: () => void;
  showSimilarBadge?: boolean;
  playlistId?: string;
  /** Let the song/artist/album text wrap instead of truncating (used by search results). */
  wrapText?: boolean;
  /** Artwork loads eagerly by default: nested app scrollers never fire lazy loading. */
  eagerArtwork?: boolean;
  /** Small variant marker so repeated row shelves do not look machine-copied. */
  variant?: number;
  /** Phone search: hide the leading 1,2,3 number column on small screens. */
  hideIndexOnMobile?: boolean;
}

function formatDuration(seconds: number): string {
  if (!seconds || isNaN(seconds)) return "3:20";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

// Only one desktop row popover (three-dot menu or quick "add to playlist")
// may be open across the whole list. Every row owns local state, so rows
// announce through this module-level channel and the others close themselves.
let openRowMenuId: string | null = null;
const ROW_MENU_EVENT = "shubhu:row-menu-change";

function broadcastRowMenu(id: string | null) {
  openRowMenuId = id;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ROW_MENU_EVENT, { detail: id }));
  }
}

// Only one song-options sheet can be open at a time, but several TrackRows can
// unmount while it is visible (e.g. after a search). Count them so the phone
// chrome is restored even if a different row owns the sheet that was closed.
let openOptionsSheets = 0;

function setOptionsSheetChrome(hidden: boolean) {
  if (typeof document === "undefined") return;
  openOptionsSheets = Math.max(0, openOptionsSheets + (hidden ? 1 : -1));
  if (openOptionsSheets > 0) {
    document.documentElement.dataset.shubhuSheet = "open";
  } else {
    delete document.documentElement.dataset.shubhuSheet;
  }
}

function TrackRowComponent({ track, index, queue, onPlayOverride, showSimilarBadge, playlistId, wrapText = false, eagerArtwork = true, variant = 0, hideIndexOnMobile = false }: TrackRowProps) {
  const router = useRouter();
  const dl = useDownload(track);
  const { mode } = useDataMode();
  // Subscribe to the image-quality store so a settings change rebuilds this
  // row's artwork URL without a reload. `quality` is read by the artwork helper.
  useImageQuality();
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;
  const { currentTrack, isPlaying, playTrack, togglePlay, likedSongIds, toggleLike, queue: appQueue, setAppQueue, playNext, removeFromPlaylist } = usePlayer();
  const [showPlaylistMenu, setShowPlaylistMenu] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showMobilePlaylistMenu, setShowMobilePlaylistMenu] = useState(false);
  const [showDesktopMenu, setShowDesktopMenu] = useState(false);
  const [, setShowMenuPlaylists] = useState(false);
  const [addedSuccess, setAddedSuccess] = useState(false);
  const [bottomSheetOpen, setBottomSheetOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const menuId = React.useId();

  useEffect(() => {
    const id = window.setTimeout(() => setMounted(true), 0);
    return () => window.clearTimeout(id);
  }, []);

  // Another row opened a popover (or cleared it): close both of ours.
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string | null>).detail;
      if (detail === menuId) return;
      setShowDesktopMenu(false);
      setShowPlaylistMenu(false);
      setShowMenuPlaylists(false);
    };
    window.addEventListener(ROW_MENU_EVENT, onChange);
    return () => {
      window.removeEventListener(ROW_MENU_EVENT, onChange);
      if (openRowMenuId === menuId) openRowMenuId = null;
    };
  }, [menuId]);

  // Clicking anywhere outside the open popover - another song, a play button,
  // empty space - closes it, and the click still reaches whatever was clicked.
  useEffect(() => {
    if (!showDesktopMenu && !showPlaylistMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-track-row-menu]')) return;
      setShowDesktopMenu(false);
      setShowPlaylistMenu(false);
      setShowMenuPlaylists(false);
      if (openRowMenuId === menuId) broadcastRowMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setShowDesktopMenu(false);
      setShowPlaylistMenu(false);
      setShowMenuPlaylists(false);
      if (openRowMenuId === menuId) broadcastRowMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showDesktopMenu, showPlaylistMenu, menuId]);

  // The sheet is portalled to <body>; park the mini player and bottom nav
  // while it is up so they cannot sit behind the dimmed scrim.
  useEffect(() => {
    if (!bottomSheetOpen) return;
    setOptionsSheetChrome(true);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setBottomSheetOpen(false);
        setShowMobilePlaylistMenu(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      setOptionsSheetChrome(false);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [bottomSheetOpen]);

  const isCurrent = currentTrack?.id === track.id;
  // likedSongIds is hydrated from localStorage in PlayerContext, so it is
  // empty during SSR and may be populated on the client's first render.
  // Keep the like button identical until after mount, then adopt the real value.
  const isLiked = mounted && likedSongIds.has(track.id);

  const closeMenus = () => {
    setBottomSheetOpen(false);
    setShowDesktopMenu(false);
    setShowPlaylistMenu(false);
    if (openRowMenuId === menuId) broadcastRowMenu(null);
    setShowMobilePlaylistMenu(false);
    setShowMenuPlaylists(false);
  };

  const toggleDesktopMenu = () => {
    if (showDesktopMenu) {
      setShowDesktopMenu(false);
      if (openRowMenuId === menuId) broadcastRowMenu(null);
    } else {
      setShowPlaylistMenu(false);
      setShowMenuPlaylists(false);
      broadcastRowMenu(menuId);
      setShowDesktopMenu(true);
    }
  };

  const handlePlay = () => {
    if (onPlayOverride) {
      onPlayOverride();
    } else if (isCurrent) {
      togglePlay();
    } else {
      playTrack(track, queue, playOptions);
    }
  };

  const openAddToPlaylistModal = () => {
    closeMenus();
    broadcastRowMenu(null);
    setShowAddModal(true);
  };

  const handleAddToQueue = () => {
    if (!appQueue.some((item) => item.id === track.id)) {
      setAppQueue([...appQueue, { ...track, queueSource: "manual" }]);
    }
    closeMenus();
  };

  const handlePlayNext = () => {
    playNext(track);
    closeMenus();
  };

  // One broadcast: the app-level handler signs in / creates a page / posts.
  const handleAddToArtistPage = () => {
    const videoId = track.youtubeId || track.id;
    requestArtistPageAdd({
      section: "picks",
      item: {
        id: videoId,
        youtubeId: videoId,
        title: track.title,
        artist: track.artist,
        coverUrl: track.coverUrl,
        duration: track.duration,
      },
    });
    closeMenus();
  };

  const handleRemoveFromPlaylist = async () => {
    if (!playlistId) return;
    await removeFromPlaylist(playlistId, track.id);
    closeMenus();
  };

  return (
    <>
      <SwipeableRow
        track={track}
        playlistId={playlistId}
        onHold={() => setBottomSheetOpen(true)}
        onAddToPlaylist={openAddToPlaylistModal}
      >
      <div
        onClick={handlePlay}
        onContextMenu={(event) => {
          // Desktop right-click opens the same options menu as the ⋯ button.
          event.preventDefault();
          if (typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches) {
            broadcastRowMenu(menuId);
            setShowDesktopMenu(true);
          } else {
            setBottomSheetOpen(true);
          }
        }}
        style={{ animationDelay: `${Math.min(index, 14) * 26}ms` }}
        className={`card-variant-${variant % 4} group relative flex items-center justify-between px-3 py-2.5 rounded-xl transition-all select-none text-sm cursor-pointer shubhu-row-in ${
          showDesktopMenu || showPlaylistMenu ? "z-50" : ""
        } ${
          isCurrent
            ? "shubhu-row-playing border"
            : "hover:bg-white/5 border border-transparent"
        }`}
      >
        {/* 1. Index & Track Info */}
        <div className={`flex items-center gap-2.5 sm:gap-4 min-w-0 pr-2 ${wrapText ? "flex-[1.6]" : "flex-1"}`}>
          <div className={`${hideIndexOnMobile ? "hidden sm:block" : ""} w-6 text-center text-neutral-400 md:group-hover:hidden text-xs font-mono shrink-0`}>
            {isCurrent ? (
              <Play
                aria-label={isPlaying ? "Now playing" : "Paused"}
                className={`w-3.5 h-3.5 mx-auto fill-[#34d399] text-[#34d399] drop-shadow-[0_0_7px_rgba(52,211,153,0.95)] ${
                  isPlaying ? "animate-pulse" : ""
                }`}
              />
            ) : (
              index + 1
            )}
          </div>

          <button
            onClick={(e) => {
              e.stopPropagation();
              handlePlay();
            }}
            className="w-6 text-center hidden md:group-hover:flex items-center justify-center text-white cursor-pointer shrink-0"
          >
            {isCurrent && isPlaying ? (
              <Pause className="w-4 h-4 fill-white" />
            ) : (
              <Play className="w-4 h-4 fill-white" />
            )}
          </button>

          <img
            src={getTrackArtworkUrl(track, "hq", mode)}
            alt={track.title}
            crossOrigin="anonymous"
            referrerPolicy="no-referrer"
            loading={eagerArtwork ? "eager" : "lazy"}
            decoding="async"
            onError={(e) => {
              e.currentTarget.src = getTrackArtworkFallbackUrl(track, "hq", mode);
            }}
            className="w-10 h-10 rounded object-cover bg-neutral-800 shrink-0"
          />

          <div className="min-w-0 flex-1">
            <p
              title={wrapText ? track.title : undefined}
              className={`flex-1 min-w-0 font-medium ${wrapText ? "line-clamp-2 leading-snug" : "truncate"} hover:underline ${
                isCurrent ? "text-[#34d399]" : "text-white"
              }`}
            >
              {track.title}
            </p>
            <p
              className={`text-xs text-neutral-400 ${wrapText ? "truncate" : "truncate"} hover:text-white ${track.artistId ? "cursor-pointer hover:underline" : ""}`}
              onClick={(e) => {
                if (track.artistId) {
                  e.stopPropagation();
                  router.push(`/artist/${track.artistId}`);
                }
              }}
              title={wrapText ? track.artist : (track.artistId ? "Go to artist page" : undefined)}
            >
              {track.artist}
            </p>
            {showSimilarBadge && (
              <span className="mt-0.5 inline-block text-[10px] bg-neutral-800 text-neutral-400 px-1.5 py-0.5 rounded font-mono" title="Plays similar songs next">
                ~ Similar
              </span>
            )}
          </div>
        </div>

        {/* 2. Album Name */}
        <div
          className={`hidden md:block flex-1 min-w-0 text-neutral-400 text-xs pr-4 ${wrapText ? "break-words" : "truncate"}`}
          title={wrapText ? track.album || "Single" : undefined}
        >
          {track.album || "Single"}
        </div>

        {/* 3. Actions & Duration */}
        <div className="flex items-center gap-2 shrink-0 relative">
          {/* Desktop hover actions: Heart */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              toggleLike(track);
            }}
            className={`hidden md:block shubhu-like-btn p-1.5 transition-colors cursor-pointer opacity-0 pointer-events-none md:group-hover:opacity-100 md:pointer-events-auto ${
              isLiked ? "text-emerald-500" : "text-neutral-500 hover:text-white"
            }`}
            title={isLiked ? "Liked" : "Like"}
          >
            <AnimatedHeart filled={isLiked} className="w-4 h-4" />
          </button>

          {/* Desktop hover actions: Add to Playlist */}
          <div className="relative hidden md:block">
            <div
              className={`shubhu-row-action-hidden ${
                showPlaylistMenu
                  ? "opacity-100 pointer-events-auto"
                  : "opacity-0 pointer-events-none md:group-hover:opacity-100 md:pointer-events-auto"
              }`}
            >
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  openAddToPlaylistModal();
                }}
                data-track-row-menu="true"
                className={`p-1.5 transition-opacity cursor-pointer ${
                  addedSuccess ? "text-emerald-400" : "text-neutral-500 hover:text-white"
                }`}
                title="Add to Playlist"
              >
                <AnimatedListPlus added={addedSuccess} className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Duration: text-sm, text-right, text-neutral-400 */}
          <span className="text-sm text-neutral-400 font-mono w-10 text-right">
            {formatDuration(track.duration)}
          </span>

          {DOWNLOADS_ENABLED && <DownloadIndicator track={track} />}
          {/* Three-dot (MoreVertical) AFTER duration: always visible on mobile, visible on hover desktop */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              if (
                typeof window !== "undefined" &&
                window.matchMedia("(min-width: 768px)").matches
              ) {
                toggleDesktopMenu();
              } else {
                setBottomSheetOpen(true);
              }
            }}
            data-track-row-menu="true"
            data-swipe-ignore="true"
            aria-expanded={showDesktopMenu}
            className={`flex items-center justify-center p-1.5 cursor-pointer transition-opacity ${
              showDesktopMenu
                ? "text-white md:opacity-100"
                : "text-neutral-400 hover:text-white md:opacity-0 md:group-hover:opacity-100"
            }`}
            title="More options"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {/* Desktop three-dot menu */}
          {showDesktopMenu && (
            <div
              onClick={(e) => e.stopPropagation()}
              data-track-row-menu="true"
              className="hidden md:flex absolute right-0 top-9 w-52 bg-neutral-900 border border-neutral-800 rounded-lg shadow-xl p-1 z-40 flex-col text-xs text-neutral-200"
              >
                <button
                  onClick={handlePlayNext}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 cursor-pointer"
                >
                  <ListStart className="w-4 h-4" />
                  Play next
                </button>
                <button
                  onClick={handleAddToQueue}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 cursor-pointer"
                >
                  <ListEnd className="w-4 h-4" />
                  Add to queue
                </button>
                <button
                  onClick={openAddToPlaylistModal}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 cursor-pointer"
                >
                  <ListPlus className="w-4 h-4" />
                  Add to playlist
                </button>
                <button
                  onClick={handleAddToArtistPage}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 cursor-pointer"
                >
                  <Mic2 className="w-4 h-4" />
                  Add to artist page
                </button>
                {playlistId && (
                  <button
                    onClick={handleRemoveFromPlaylist}
                    className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    Remove from this playlist
                  </button>
                )}
                {DOWNLOADS_ENABLED && (
                  <>
                <button
                  onClick={() => {
                    void dl.toggle();
                    if (!dl.error) setTimeout(closeMenus, 0);
                  }}
                  disabled={dl.busy}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-default"
                >
                  {dl.offline ? <DownloadCloud className="w-4 h-4 text-emerald-400" /> : <Download className="w-4 h-4" />}
                  {dl.label}
                </button>
                {dl.inList && !dl.offline && !dl.busy && (
                  <button
                    onClick={() => {
                      void dl.removeFromList();
                      closeMenus();
                    }}
                    className="w-full text-left px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    Remove from downloads
                  </button>
                )}
                  </>
                )}
                <button
                  onClick={() => {
                    toggleLike(track);
                    closeMenus();
                  }}
                  className="w-full text-left shubhu-like-btn px-2 py-1.5 rounded hover:bg-neutral-800 flex items-center gap-2 cursor-pointer border-t border-neutral-800 mt-1"
                >
                  <span className={isLiked ? "text-emerald-500" : ""}>
                    <AnimatedHeart filled={isLiked} className="w-4 h-4" />
                  </span>
                  {isLiked ? "Unlike" : "Like"}
                </button>
            </div>
          )}
        </div>
      </div>
      </SwipeableRow>

      {/* Mobile Bottom Sheet — portalled to <body> so the persistent player and
          bottom nav (root-level siblings of this row's stacking context) cannot
          paint over the options. */}
      {bottomSheetOpen && mounted && typeof document !== "undefined" &&
        createPortal(
          <div
            className="shubhu-track-sheet-backdrop"
            onClick={() => {
              setBottomSheetOpen(false);
              setShowMobilePlaylistMenu(false);
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label={`Options for ${track.title}`}
              className="shubhu-track-sheet"
            >
              <span className="shubhu-track-sheet-handle" aria-hidden="true" />
              <div className="flex items-center gap-3 pb-2 border-b border-neutral-700">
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
                  className="w-12 h-12 rounded object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-sm truncate">{track.title}</p>
                  <p className="text-xs text-neutral-400 truncate">{track.artist}</p>
                </div>
                <button
                  onClick={() => {
                    setBottomSheetOpen(false);
                    setShowMobilePlaylistMenu(false);
                  }}
                  className="p-1 text-neutral-400 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {!showMobilePlaylistMenu && (
                <>
                  <button
                    onClick={handlePlayNext}
                    className="flex items-center gap-3 text-left py-2 px-1 text-sm font-medium hover:text-emerald-400 cursor-pointer"
                  >
                    <ListStart className="w-5 h-5" />
                    <span>Play next</span>
                  </button>
                  <button
                    onClick={handleAddToQueue}
                    className="flex items-center gap-3 text-left py-2 px-1 text-sm font-medium hover:text-emerald-400 cursor-pointer"
                  >
                    <ListEnd className="w-5 h-5" />
                    <span>Add to queue</span>
                  </button>
                  <button
                    onClick={() => {
                      closeMenus();
                      setShowAddModal(true);
                    }}
                    className="flex items-center gap-3 text-left py-2 px-1 text-sm font-medium hover:text-emerald-400 cursor-pointer"
                  >
                    <ListPlus className="w-5 h-5" />
                    <span>Add to Playlist</span>
                  </button>
                  <button
                    onClick={handleAddToArtistPage}
                    className="flex items-center gap-3 text-left py-2 px-1 text-sm font-medium hover:text-emerald-400 cursor-pointer"
                  >
                    <Mic2 className="w-5 h-5" />
                    <span>Add to artist page</span>
                  </button>
                  <div className="sm:hidden space-y-2">
                    <button
                      onClick={() => {
                        void dl.toggle().then((message) => message && closeMenus());
                      }}
                      disabled={dl.busy}
                      className="flex items-center gap-3 text-left py-2 px-1 text-sm font-medium hover:text-emerald-400 cursor-pointer disabled:opacity-60"
                    >
                      {dl.offline ? <DownloadCloud className="w-5 h-5 text-emerald-400" /> : <Download className="w-5 h-5" />}
                      <span>{dl.label}</span>
                    </button>
                    {dl.busy && (
                      <button
                        onClick={() => dl.cancel()}
                        className="flex items-center gap-3 text-left py-2 px-1 text-sm font-medium text-rose-400 hover:text-rose-300 cursor-pointer"
                      >
                        <X className="w-5 h-5" />
                        <span>Cancel download</span>
                      </button>
                    )}
                    {dl.status === "failed" && (
                      <button
                        onClick={() => dl.retry()}
                        className="flex items-center gap-3 text-left py-2 px-1 text-sm font-medium hover:text-emerald-400 cursor-pointer"
                      >
                        <Download className="w-5 h-5" />
                        <span>Retry download</span>
                      </button>
                    )}
                    {dl.inList && !dl.offline && !dl.busy && (
                      <button
                        onClick={() => {
                          void dl.removeFromList();
                          closeMenus();
                        }}
                        className="flex items-center gap-3 text-left py-2 px-1 text-sm font-medium text-rose-400 hover:text-rose-300 cursor-pointer"
                      >
                        <Trash2 className="w-5 h-5" />
                        <span>Remove from downloads</span>
                      </button>
                    )}
                    {dl.error && (
                      <div className="flex items-start gap-2 rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                        <span className="flex-1">{dl.error}</span>
                        <button onClick={dl.clearError} className="p-0.5 cursor-pointer" aria-label="Dismiss error">
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>
                  <button
                    onClick={() => toggleLike(track)}
                    className="flex items-center gap-3 text-left shubhu-like-btn py-2 px-1 text-sm font-medium hover:text-emerald-400 cursor-pointer"
                  >
                    <span className={isLiked ? "text-emerald-500" : ""}>
                      <AnimatedHeart filled={isLiked} className="w-5 h-5" />
                    </span>
                    <span>{isLiked ? "Unlike" : "Like"}</span>
                  </button>
                  {playlistId && (
                    <button
                      onClick={handleRemoveFromPlaylist}
                      className="flex items-center gap-3 text-left py-2 px-1 text-sm font-medium text-rose-400 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="w-5 h-5" />
                      <span>Remove from this playlist</span>
                    </button>
                  )}
                  <button
                    onClick={closeMenus}
                    className="flex items-center gap-3 text-left py-2 px-1 text-sm text-neutral-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                    <span>Close</span>
                  </button>
                </>
              )}
            </div>
          </div>,
          document.body,
        )}

      <AddToPlaylistModal
        open={showAddModal}
        track={track}
        onClose={() => setShowAddModal(false)}
        onAdded={() => {
          setAddedSuccess(true);
          window.setTimeout(() => setAddedSuccess(false), 2000);
        }}
      />
    </>
  );
}

/**
 * Lists render many rows and parents re-render for unrelated reasons (search
 * typing, panel toggles, queue edits). Memoizing the row keeps an unchanged
 * track from redrawing its artwork, buttons and menus.
 */
export const TrackRow = React.memo(TrackRowComponent);
TrackRow.displayName = "TrackRow";
