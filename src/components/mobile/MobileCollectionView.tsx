"use client";

import { artworkCrossOrigin } from "@/lib/imageQuality";
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  ListMusic,
  MoreHorizontal,
  Play,
  Search,
  Shuffle,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { CollectionDownloadButton, DownloadIndicator, DownloadActivity } from "@/components/DownloadIndicator";
import type { DownloadGroupInfo } from "@/lib/downloadManager";
import { downloadManager, downloadCompletionLabel } from "@/lib/downloadManager";
import { AppShellContext } from "@/context/AppShellContext";
import { useDataMode } from "@/hooks/useDataMode";
import { useArtistPalette } from "@/hooks/useArtistPalette";
import { Track } from "@/lib/types";
import { applyStableArtworkFallback, getDefaultArtworkFallbackUrl, getStableTrackArtworkUrl } from "@/lib/artwork";
import type { LongPressAnchor } from "@/hooks/useLongPress";
import { MobileSongOptionsSheet } from "@/components/mobile/MobileSongSheet";
import { MobileSongActionSheet } from "@/components/mobile/MobileSongActionSheet";
import { AddToPlaylistModal } from "@/components/AddToPlaylistModal";
import { SwipeableRow } from "@/components/SwipeableRow";
import "./MobileArtistView.css";
import "./MobilePlaylistView.css";

export interface MobileCollectionMenuItem {
  label: string;
  onClick: () => void | string | Promise<void | string>;
}

export interface MobileCollectionSecondaryAction {
  active: boolean;
  activeIcon: React.ReactNode;
  inactiveIcon: React.ReactNode;
  activeLabel: string;
  inactiveLabel: string;
  onClick: () => void | string | Promise<void | string>;
}

export interface MobileCollectionViewProps {
  /** Page title shown in the hero. */
  title: string;
  /** Artist / creator line shown under the title. */
  author?: string | null;
  /** Hero cover image. When missing, `icon` is shown over a palette wash. */
  artwork?: string | null;
  /** Cover used only to pick the page colour (defaults to the first track cover). */
  paletteSource?: string | null;
  /** Large watermark icon for collections without cover art. */
  icon?: React.ReactNode;
  metaLabel?: string;
  /** Word for the item count in the meta line (default: Song/Songs). */
  countLabel?: string;
  tracks: Track[];
  loading?: boolean;
  loadingText?: string;
  error?: string | null;
  errorTitle?: string;
  errorFallback?: string;
  errorIcon?: React.ReactNode;
  /** False when the collection itself could not be found. */
  hasContent?: boolean;
  notice?: string | null;
  emptyTitle?: string;
  emptySubtitle?: string;
  onBack: () => void;
  /** Extra menu rows. When omitted, Play all / Shuffle play are shown. */
  menuItems?: MobileCollectionMenuItem[];
  secondaryAction?: MobileCollectionSecondaryAction;
  /** Closes the menu and sheet when this key changes (for example playlist id). */
  resetKey?: string;
  showDownloadStorage?: boolean;
  /** Owned playlist id: enables swipe to remove from this playlist. */
  playlistId?: string;
  downloadGroup?: DownloadGroupInfo;
  offline?: boolean;
}

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatTotalDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "";
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0) return `${hours} HR ${mins} MIN`;
  return `${totalMinutes} MIN`;
}

/**
 * Shared phone page for playlists and saved collections (Liked Songs,
 * Recently Played, Downloads): cover hero with a colour wash sampled from the
 * artwork, play actions, meta line and the track list with a bottom sheet.
 */
export function MobileCollectionView({
  title,
  author,
  artwork,
  paletteSource,
  icon,
  metaLabel = "Playlist",
  countLabel = "Song",
  tracks,
  loading = false,
  loadingText = "Loading…",
  error = null,
  errorTitle = "Could not load",
  errorFallback = "Not found",
  errorIcon,
  hasContent = true,
  notice,
  emptyTitle = "Nothing here yet",
  emptySubtitle,
  onBack,
  menuItems,
  secondaryAction,
  resetKey,
  showDownloadStorage = false,
  playlistId,
  downloadGroup,
  offline = false,
}: MobileCollectionViewProps) {
  const { playTrack, playShuffledQueue, currentTrack, isPlaying, downloadRecords, downloadJobs, downloadCollections, deleteCollectionDownloads } = usePlayer();
  const { mode } = useDataMode();
  const playOptions = offline || mode === "low" ? { appendSimilar: false } : undefined;
  const storageByTrack = useMemo(
    () => new Map(downloadRecords.map(record => [record.id, record.publicStorage])),
    [downloadRecords],
  );
  const shell = useContext(AppShellContext);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const [sheetTrack, setSheetTrack] = useState<Track | null>(null);
  const [sheetAnchor, setSheetAnchor] = useState<LongPressAnchor | null>(null);
  const [actionSheetTrack, setActionSheetTrack] = useState<Track | null>(null);
  const [addTrack, setAddTrack] = useState<Track | null>(null);
  const [removedTrackIds, setRemovedTrackIds] = useState<Set<string>>(() => new Set());
  const openSongSheet = useCallback((track: Track, anchor: LongPressAnchor) => {
    setSheetTrack(track);
    setSheetAnchor(anchor);
  }, []);
  const closeSongSheet = useCallback(() => {
    setSheetTrack(null);
    setSheetAnchor(null);
  }, []);
  const closeActionSheet = useCallback(() => setActionSheetTrack(null), []);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    setMenuOpen(false);
    setSheetTrack(null);
    setActionSheetTrack(null);
    setAddTrack(null);
    setRemovedTrackIds(new Set());
  }, [resetKey]);

  // Close the three-dot menu when tapping anywhere outside it or its button.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current?.contains(target) || menuButtonRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const visibleTracks = useMemo(
    () => tracks.filter((track) => !removedTrackIds.has(track.id)),
    [tracks, removedTrackIds],
  );

  // Page wash is sampled from the cover, like the artist page: the cover
  // colour fills the hero and flows down behind the song list.
  const palette = useArtistPalette(artwork || paletteSource || tracks[0]?.coverUrl || undefined);
  const accent = palette.accent;

  const totalDurationLabel = useMemo(
    () => formatTotalDuration(visibleTracks.reduce((sum, track) => sum + (track.duration || 0), 0)),
    [visibleTracks],
  );

  const startPlay = useCallback(() => {
    if (visibleTracks.length === 0) return;
    void playTrack(visibleTracks[0], visibleTracks, playOptions);
  }, [playOptions, playTrack, visibleTracks]);

  const startShuffle = useCallback(() => {
    if (visibleTracks.length === 0) return;
    void playShuffledQueue(visibleTracks);
  }, [playShuffledQueue, visibleTracks]);

  const playAt = useCallback(
    (index: number) => {
      const track = visibleTracks[index];
      if (track) void playTrack(track, visibleTracks, playOptions);
    },
    [playOptions, playTrack, visibleTracks],
  );

  const trackCount = visibleTracks.length;
  const resolvedMenuItems: MobileCollectionMenuItem[] = [...(menuItems ?? [
    { label: "Play all", onClick: startPlay },
    { label: "Shuffle play", onClick: startShuffle },
  ] )];
  if (downloadGroup) {
    const id = downloadGroup.id;
    const jobs = downloadJobs.filter(j=>j.groupId===id||j.groupIds?.includes(id));
    const pending = jobs.filter(j=>["queued","downloading","waiting-network","paused"].includes(j.status));
    if (pending.length) {
      if (pending.some(j=>j.status!=="paused")) resolvedMenuItems.push({label:"Pause downloads",onClick:()=>downloadManager.pauseGroup(id)});
      if (pending.some(j=>j.status==="paused")) resolvedMenuItems.push({label:"Resume downloads",onClick:()=>downloadManager.resumeGroup(id)});
      if (!resolvedMenuItems.some(m=>m.label==="Cancel download")) resolvedMenuItems.push({label:"Cancel download",onClick:()=>downloadManager.cancelGroup(id)});
    }
    const collection = downloadCollections.find(c=>c.id===id);
    if (collection?.trackIds.some(t=>!collection.excludedTrackIds?.includes(t)&&downloadRecords.some(r=>r.id===t))&&!resolvedMenuItems.some(m=>m.label==="Delete downloads")) resolvedMenuItems.push({label:"Delete downloads",onClick:()=>{if(window.confirm("Delete downloaded audio for this collection? Shared audio will be kept.")) void deleteCollectionDownloads(id)}});
  }

  const runAction = useCallback(
    (action: () => void | string | Promise<void | string>) => {
      const result = action();
      if (typeof result === "string") {
        showToast(result);
      } else if (result && typeof result.then === "function") {
        void result.then((value) => {
          if (typeof value === "string") showToast(value);
        });
      }
    },
    [showToast],
  );

  return (
    <div
      className="shubhu-map-root shubhu-mpl-root"
      style={
        {
          "--map-bg": palette.bg,
          "--map-bg-top": palette.bgTop,
          "--map-bg-deep": palette.bgDeep,
          "--map-accent": palette.accent,
          "--map-accent-ink": palette.accentInk,
        } as React.CSSProperties
      }
    >
      {loading ? (
        <div className="shubhu-map-state">
          <div className="shubhu-map-spinner" aria-hidden="true" />
          <p>{loadingText}</p>
        </div>
      ) : error || !hasContent ? (
        <div className="shubhu-map-state">
          <button type="button" className="shubhu-map-state-back" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
            Back
          </button>
          {errorIcon ?? <ListMusic className="shubhu-map-state-icon" aria-hidden="true" />}
          <p className="shubhu-map-state-title">{errorTitle}</p>
          <p className="shubhu-map-state-sub">{error || errorFallback}</p>
        </div>
      ) : (
        <div className="shubhu-map-overlay-scroll shubhu-map-ts-scroll">
          <div className="shubhu-map-ts-hero shubhu-mpl-hero">
            <div
              className={`shubhu-map-ts-hero-media ${artwork ? "" : "shubhu-mpl-hero-artless"}`}
              aria-hidden="true"
            >
              {artwork ? (
                <img
                  src={artwork}
                  alt=""
                  crossOrigin={artworkCrossOrigin(artwork || "")}
                  referrerPolicy="no-referrer"
                  decoding="async"
                  onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                />
              ) : (
                <span className="shubhu-mpl-hero-glyph">{icon ?? <ListMusic />}</span>
              )}
            </div>
            <div className="shubhu-map-ts-hero-shade" aria-hidden="true" />
            <div className="shubhu-map-ts-top">
              <button type="button" className="shubhu-map-orb" onClick={onBack} aria-label="Back">
                <ArrowLeft aria-hidden="true" />
              </button>
              <div className="shubhu-map-ts-tools">
                <button
                  type="button"
                  className="shubhu-map-ts-tool"
                  onClick={() => shell?.setCurrentView("search")}
                  aria-label="Search"
                >
                  <Search aria-hidden="true" />
                </button>
                <button
                  ref={menuButtonRef}
                  type="button"
                  className="shubhu-map-ts-tool"
                  onClick={() => setMenuOpen((open) => !open)}
                  aria-label="More options"
                  aria-expanded={menuOpen}
                >
                  <MoreHorizontal aria-hidden="true" />
                </button>
              </div>
            </div>
            {menuOpen ? (
              <div ref={menuRef} className="shubhu-map-ts-menu" role="menu">
                {resolvedMenuItems.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      runAction(item.onClick);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="shubhu-map-ts-hero-body">
              <h1 className="shubhu-map-ts-title shubhu-mpl-title">{title}</h1>
              {author ? <p className="shubhu-mpl-author">{author}</p> : null}
              <div className="shubhu-map-ts-actions">
                <button
                  type="button"
                  className="shubhu-map-ts-play"
                  onClick={startPlay}
                  disabled={visibleTracks.length === 0}
                >
                  <Play aria-hidden="true" fill="currentColor" strokeWidth={0} />
                  Play
                </button>
                <button
                  type="button"
                  className="shubhu-map-ts-round"
                  onClick={startShuffle}
                  disabled={visibleTracks.length === 0}
                  aria-label="Shuffle"
                >
                  <Shuffle aria-hidden="true" />
                </button>
                {downloadGroup && <CollectionDownloadButton tracks={visibleTracks} group={downloadGroup} className="shubhu-map-ts-round" onNotice={showToast}/>}
                {secondaryAction ? (
                  <button
                    type="button"
                    className="shubhu-map-ts-round"
                    onClick={() => runAction(secondaryAction.onClick)}
                    aria-label={secondaryAction.active ? secondaryAction.activeLabel : secondaryAction.inactiveLabel}
                    aria-pressed={secondaryAction.active}
                  >
                    {secondaryAction.active ? secondaryAction.activeIcon : secondaryAction.inactiveIcon}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
          <div className="shubhu-map-ts-body">
            <p className="shubhu-map-ts-meta">
              {metaLabel} · {trackCount}{" "}
              {trackCount === 1 ? countLabel : `${countLabel}s`}
              {totalDurationLabel ? ` · ${totalDurationLabel}` : ""}
            </p>
            {notice ? <p className="shubhu-mpl-notice">{notice}</p> : null}
            {showDownloadStorage && <DownloadActivity />}
            <div className="shubhu-map-ts-list">
              {visibleTracks.length === 0 ? (
                <div className="shubhu-mpl-empty">
                  <p className="shubhu-mpl-empty-title">{emptyTitle}</p>
                  {emptySubtitle ? <p className="shubhu-mpl-empty-sub">{emptySubtitle}</p> : null}
                </div>
              ) : (
                visibleTracks.map((track, index) => {
                  const current = Boolean(currentTrack && currentTrack.id === track.id);
                  return (
                    <SwipeableRow
                      key={`${track.id}-${index}`}
                      track={track}
                      playlistId={playlistId}
                      onHold={(anchor) => openSongSheet(track, anchor)}
                      onAddToPlaylist={(nextTrack) => setAddTrack(nextTrack)}
                      onRemoved={(trackId) =>
                        setRemovedTrackIds((prev) => {
                          const next = new Set(prev);
                          next.add(trackId);
                          return next;
                        })
                      }
                    >
                    <div className={`shubhu-map-row ${current ? "is-current" : ""}`}>
                      <button
                        type="button"
                        className="shubhu-song-press shubhu-map-row-main"
                        onClick={() => playAt(index)}
                        aria-label={`Play ${track.title}`}
                      >
                        <span className="shubhu-map-row-art">
                          <img
                            src={getStableTrackArtworkUrl(track, "hq", mode)}
                            alt=""
                            crossOrigin={offline ? undefined : artworkCrossOrigin(getStableTrackArtworkUrl(track, "hq", mode))}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            decoding="async"
                            onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                          />
                        </span>
                        <span className="shubhu-map-row-text">
                          <span className="shubhu-map-row-title">{track.title}</span>
                          <span className="shubhu-map-row-sub">
                            <span className="shubhu-map-row-artist">{track.artist || "Artist"}</span>
                            {track.duration > 0 ? (
                              <span className="shubhu-map-row-dur">
                                <span aria-hidden="true">•</span> {formatDuration(track.duration)}
                              </span>
                            ) : null}
                            {current && isPlaying ? <span className="shubhu-map-row-now">Playing</span> : null}
                          </span>
                          {showDownloadStorage && storageByTrack.get(track.id) && (
                            <span className="shubhu-map-row-sub" title={storageByTrack.get(track.id)?.path}>
                              {downloadCompletionLabel(storageByTrack.get(track.id))}
                            </span>
                          )}
                        </span>
                      </button>
                      <DownloadIndicator track={track} group={downloadGroup} manifest={tracks} />
                      <button
                        type="button"
                        className="shubhu-map-row-more"
                        data-swipe-ignore="true"
                        onClick={(event) => {
                          event.stopPropagation();
                          setActionSheetTrack(track);
                        }}
                        aria-label={`More options for ${track.title}`}
                      >
                        <MoreHorizontal aria-hidden="true" />
                      </button>
                    </div>
                    </SwipeableRow>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      <MobileSongOptionsSheet downloadGroup={downloadGroup} track={sheetTrack} anchor={sheetAnchor} onClose={closeSongSheet} />
      <MobileSongActionSheet downloadGroup={downloadGroup} track={actionSheetTrack} onClose={closeActionSheet} />
      <AddToPlaylistModal
        open={Boolean(addTrack)}
        track={addTrack}
        onClose={() => setAddTrack(null)}
      />

      {toast && typeof document !== "undefined"
        ? createPortal(
            <div className="shubhu-map-toast" role="status" aria-live="polite">
              {toast}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

export default MobileCollectionView;
