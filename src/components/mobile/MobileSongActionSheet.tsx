"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "@/lib/appRouter";
import {
  EyeOff,
  Heart,
  ListEnd,
  ListMusic,
  ListPlus,
  Share2,
  UserRound,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { getActiveDataMode, useDataMode } from "@/hooks/useDataMode";
import { useDownload } from "@/hooks/useDownload";
import { DownloadControlIcon } from "@/components/DownloadIndicator";
import { AddToPlaylistModal } from "@/components/AddToPlaylistModal";
import { applyStableArtworkFallback, getStableTrackArtworkUrl } from "@/lib/artwork";
import { showSettingSaved } from "@/lib/settingsFeedback";
import { markNotInterested } from "@/lib/songPreferences";
import type { Track } from "@/lib/types";
import "./MobileSongActionSheet.css";

import type { DownloadGroupInfo } from "@/lib/downloadManager";

function ActionSheetDialog({
  track,
  downloadGroup,
  onClose,
  onAddPlaylist,
}: {
  track: Track;
  downloadGroup?: DownloadGroupInfo;
  onClose: () => void;
  onAddPlaylist: () => void;
}) {
  const router = useRouter();
  const { mode } = useDataMode();
  const { likedSongIds, toggleLike, playNext, setAppQueue, queue } = usePlayer();
  const download = useDownload(track, downloadGroup);
  const [expanded, setExpanded] = useState(false);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const [closing, setClosing] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startY: number; startH: number; minH: number; maxH: number } | null>(null);
  const liveHeightRef = useRef<number | null>(null);
  const closingHeightRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const liked = likedSongIds.has(track.id);
  const cover = getStableTrackArtworkUrl(track, "hq", mode);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, [onClose]);

  if (typeof document === "undefined") return null;

  const finish = (message: string) => {
    onClose();
    showSettingSaved(message);
  };

  const handleDragStart = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest("button")) return;
    const panel = panelRef.current;
    if (!panel) return;
    const viewportH = window.innerHeight;
    const minH = Math.round(viewportH * 0.47);
    const topEl = panel.querySelector<HTMLElement>(".shubhu-sheet2-top");
    const listEl = panel.querySelector<HTMLElement>(".shubhu-sheet2-list");
    const contentH =
      (topEl ? topEl.getBoundingClientRect().height : 0) +
      (listEl ? listEl.scrollHeight : 0) +
      2;
    const maxH = Math.min(Math.round(viewportH * 0.8), Math.max(contentH, minH));
    const startH = panel.getBoundingClientRect().height;
    dragRef.current = { startY: event.clientY, startH, minH, maxH };
    liveHeightRef.current = null;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointers have no capture target; dragging still works.
    }
  };

  const handleDragMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dy = event.clientY - drag.startY;
    const next = Math.min(drag.maxH, Math.max(0, drag.startH - dy));
    if (Math.abs(dy) < 3) return;
    liveHeightRef.current = next;
    setDragHeight(next);
  };

  const handleDragEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    const dy = event.clientY - drag.startY;
    const live = liveHeightRef.current;
    const mid = (drag.minH + drag.maxH) / 2;
    // Dragged well below the collapsed size: slide the whole sheet down and close.
    if (live !== null && live <= drag.minH - 100) {
      closingHeightRef.current = live;
      liveHeightRef.current = null;
      setDragHeight(null);
      setClosing(true);
      closeTimerRef.current = window.setTimeout(() => onClose(), 220);
      return;
    }
    if (dy <= -24 || (live !== null && live > mid)) {
      setExpanded(true);
    } else if (dy >= 24 || (live !== null && live < mid)) {
      setExpanded(false);
    }
    liveHeightRef.current = null;
    setDragHeight(null);
  };

  const handleLike = () => {
    void toggleLike(track);
    showSettingSaved(liked ? "Removed from liked songs" : "Added to liked songs");
  };

  const handleDownload = () => {
    void download.toggle().then((message) => {
      if (message) showSettingSaved(message);
    });
  };

  const handleShare = () => {
    onClose();
    const text = `${track.title} — ${track.artist || "Unknown artist"}`;
    const url = typeof window !== "undefined" ? window.location.href : "";
    void (async () => {
      try {
        if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
          await navigator.share({ title: track.title, text, url });
        } else if (typeof navigator !== "undefined" && navigator.clipboard) {
          await navigator.clipboard.writeText(`${text} ${url}`.trim());
          showSettingSaved("Link copied to clipboard");
        } else {
          showSettingSaved("Sharing is not available here");
        }
      } catch {
        // The user closed the native share sheet — no action needed.
      }
    })();
  };

  const handlePlayNext = () => {
    playNext(track);
    finish("Playing next");
  };

  const handleAddQueue = () => {
    setAppQueue([...queue, track]);
    finish("Added to queue");
  };

  const handleViewArtist = () => {
    onClose();
    if (track.artistId) {
      router.push(`/artist/${encodeURIComponent(track.artistId)}`);
      return;
    }
    const name = track.artist?.trim();
    if (!name) {
      showSettingSaved("Artist page not available");
      return;
    }
    void (async () => {
      try {
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(name)}&mode=${getActiveDataMode()}`,
          { cache: "no-store" },
        );
        const data = res.ok ? ((await res.json()) as { artists?: { name?: string; browseId?: string }[] }) : null;
        const artists = Array.isArray(data?.artists) ? data.artists : [];
        const match =
          artists.find((artist) => artist.name?.trim().toLowerCase() === name.toLowerCase()) ?? artists[0];
        if (match?.browseId) {
          router.push(`/artist/${encodeURIComponent(match.browseId)}`);
        } else {
          showSettingSaved("Artist page not available");
        }
      } catch {
        showSettingSaved("Artist page not available");
      }
    })();
  };

  const handleNotInterested = () => {
    if (liked) void toggleLike(track);
    markNotInterested(track);
    finish("Not interested — fewer songs like this");
  };

  const downloadLabel = download.label;

  return createPortal(
    <div className="shubhu-sheet2-layer" role="presentation">
      <button
        type="button"
        className="shubhu-sheet2-scrim"
        aria-label="Close options"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        className={`shubhu-sheet2-panel ${expanded ? "is-expanded" : ""}`}
        style={
          closing
            ? {
                maxHeight: `${closingHeightRef.current ?? 0}px`,
                transform: "translateY(100%)",
                opacity: 0,
                transition:
                  "transform 220ms cubic-bezier(0.4, 0, 1, 1), opacity 200ms ease",
              }
            : dragHeight !== null
              ? { maxHeight: `${dragHeight}px`, transition: "none" }
              : undefined
        }
        role="dialog"
        aria-modal="true"
        aria-label={`Options for ${track.title}`}
      >
        <div
          className="shubhu-sheet2-top"
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={() => {
            dragRef.current = null;
            liveHeightRef.current = null;
            setDragHeight(null);
          }}
        >
          <button
            type="button"
            className="shubhu-sheet2-grab"
            aria-label={expanded ? "Collapse options" : "Expand options"}
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <span aria-hidden="true" />
          </button>
          <div className="shubhu-sheet2-thumb">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={cover}
              alt=""
              crossOrigin="anonymous"
              referrerPolicy="no-referrer"
              draggable={false}
              onError={(event) => applyStableArtworkFallback(event.currentTarget)}
            />
          </div>
          <h2 className="shubhu-sheet2-title">{track.title}</h2>
          <p className="shubhu-sheet2-artist">{track.artist || "Unknown artist"}</p>
          <div className="shubhu-sheet2-actions">
            <button
              type="button"
              className={`shubhu-sheet2-action ${liked ? "is-liked" : ""}`}
              onClick={handleLike}
              aria-pressed={liked}
            >
              <span className="shubhu-sheet2-actionIcon">
                <Heart aria-hidden="true" fill={liked ? "currentColor" : "none"} />
              </span>
              <span className="shubhu-sheet2-actionLabel">Like</span>
            </button>
            <button type="button" className="shubhu-sheet2-action" onClick={handleDownload}>
              <span className="shubhu-sheet2-actionIcon">
                <DownloadControlIcon status={download.status} progress={download.progress} complete={download.offline} failed={download.publicIncomplete || download.status === "failed"} />
              </span>
              <span className="shubhu-sheet2-actionLabel">{downloadLabel}</span>
            </button>
            <button type="button" className="shubhu-sheet2-action" onClick={onAddPlaylist}>
              <span className="shubhu-sheet2-actionIcon">
                <ListPlus aria-hidden="true" />
              </span>
              <span className="shubhu-sheet2-actionLabel">Playlist</span>
            </button>
            <button type="button" className="shubhu-sheet2-action" onClick={handleShare}>
              <span className="shubhu-sheet2-actionIcon">
                <Share2 aria-hidden="true" />
              </span>
              <span className="shubhu-sheet2-actionLabel">Share</span>
            </button>
          </div>
        </div>

        <div className="shubhu-sheet2-list">
          <button type="button" className="shubhu-sheet2-row" onClick={handlePlayNext}>
            <ListEnd aria-hidden="true" />
            <span>Play next</span>
          </button>
          <button type="button" className="shubhu-sheet2-row" onClick={handleAddQueue}>
            <ListMusic aria-hidden="true" />
            <span>Add to queue</span>
          </button>
          <button type="button" className="shubhu-sheet2-row" onClick={handleViewArtist}>
            <UserRound aria-hidden="true" />
            <span>View artist</span>
          </button>
          <button type="button" className="shubhu-sheet2-row" onClick={handleNotInterested}>
            <EyeOff aria-hidden="true" />
            <span>Not interested</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Phone-only menu for a song's 3-dot button: big cover, title and artist with
 * Like / Download / Playlist / Share, plus Play next / Add to queue / View
 * artist / Not interested. Drag the cover area up or tap the grab bar to
 * reveal the full list.
 */
export function MobileSongActionSheet({
  track,
  downloadGroup,
  onClose,
}: {
  track: Track | null;
  downloadGroup?: DownloadGroupInfo;
  onClose: () => void;
}) {
  const [playlistTrack, setPlaylistTrack] = useState<Track | null>(null);
  const sheetVisible = Boolean(track) && !playlistTrack;

  useEffect(() => {
    if (!sheetVisible) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [sheetVisible]);

  if (typeof document === "undefined") return null;
  return (
    <>
      {track && sheetVisible ? (
        <ActionSheetDialog
          key={track.id}
          track={track}
          downloadGroup={downloadGroup}
          onClose={onClose}
          onAddPlaylist={() => {
            setPlaylistTrack(track);
            onClose();
          }}
        />
      ) : null}
      {playlistTrack ? (
        <AddToPlaylistModal
          open
          track={playlistTrack}
          onClose={() => setPlaylistTrack(null)}
        />
      ) : null}
    </>
  );
}

export default MobileSongActionSheet;
