"use client";

import React, { useEffect, useState } from "react";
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
import { useAnchoredSheet } from "@/hooks/useAnchoredSheet";
import type { LongPressAnchor } from "@/hooks/useLongPress";
import { useDownload } from "@/hooks/useDownload";
import { DownloadControlIcon } from "@/components/DownloadIndicator";
import { AddToPlaylistModal } from "@/components/AddToPlaylistModal";
import { applyStableArtworkFallback, getStableTrackArtworkUrl } from "@/lib/artwork";
import { showSettingSaved } from "@/lib/settingsFeedback";
import { markNotInterested } from "@/lib/songPreferences";
import type { Track } from "@/lib/types";
import "./MobileSongSheet.css";

import type { DownloadGroupInfo } from "@/lib/downloadManager";

function SongSheetDialog({
  track,
  downloadGroup,
  anchor,
  onClose,
  onAddPlaylist,
}: {
  track: Track;
  downloadGroup?: DownloadGroupInfo;
  anchor: LongPressAnchor | null;
  onClose: () => void;
  onAddPlaylist: () => void;
}) {
  const router = useRouter();
  const { mode } = useDataMode();
  const { likedSongIds, toggleLike, playNext, setAppQueue, queue } = usePlayer();
  const download = useDownload(track, downloadGroup);

  const liked = likedSongIds.has(track.id);
  const cover = getStableTrackArtworkUrl(track, "hq", mode);
  const { wrapRef, style: sheetStyle, placement } = useAnchoredSheet(
    anchor,
    `${track.id}:${liked}:${download.offline}:${download.busy}`,
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (typeof document === "undefined") return null;

  const finish = (message: string) => {
    onClose();
    showSettingSaved(message);
  };

  const handleLike = () => {
    void toggleLike(track);
    finish(liked ? "Removed from liked songs" : "Added to liked songs");
  };

  const handleNotInterested = () => {
    if (liked) void toggleLike(track);
    markNotInterested(track);
    finish("Not interested — fewer songs like this");
  };

  const handleDownload = () => {
    void download.toggle().then((message) => {
      if (message) showSettingSaved(message);
    });
  };

  const handlePlayNext = () => {
    playNext(track);
    finish("Playing next");
  };

  const handleAddQueue = () => {
    setAppQueue([...queue, track]);
    finish("Added to queue");
  };

  const handleOpenArtist = () => {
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

  const downloadLabel = download.label;

  return createPortal(
    <div className="shubhu-song-sheet-layer" role="presentation">
      <button
        type="button"
        className="shubhu-song-sheet-scrim"
        aria-label="Close options"
        onClick={onClose}
      />
      <div
        ref={wrapRef}
        className={`shubhu-song-sheet-wrap${placement === "up" ? " is-up" : ""}`}
        style={sheetStyle}
        role="dialog"
        aria-modal="true"
        aria-label={`Options for ${track.title}`}
      >
        <div className="shubhu-song-sheet-thumb">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={cover}
            alt=""
            crossOrigin="anonymous"
            referrerPolicy="no-referrer"
            draggable={false}
            onError={(event) => applyStableArtworkFallback(event.currentTarget)}
          />
          <span className="shubhu-song-sheet-shade" aria-hidden="true" />
          <span className="shubhu-song-sheet-title">{track.title}</span>
        </div>

        <div className="shubhu-song-sheet-panel">
          <button type="button" className="shubhu-song-sheet-row" onClick={handleLike}>
            <span>Like</span>
            <Heart aria-hidden="true" fill={liked ? "currentColor" : "none"} className={liked ? "is-liked" : ""} />
          </button>
          <button type="button" className="shubhu-song-sheet-row" onClick={handleNotInterested}>
            <span>Not interested</span>
            <EyeOff aria-hidden="true" />
          </button>
          <button type="button" className="shubhu-song-sheet-row" onClick={onAddPlaylist}>
            <span>Add to playlist</span>
            <ListPlus aria-hidden="true" />
          </button>

          <div className="shubhu-song-sheet-divider" aria-hidden="true" />

          <button type="button" className="shubhu-song-sheet-row" onClick={handleDownload}>
            <span>{downloadLabel}</span>
            <DownloadControlIcon status={download.status} progress={download.progress} complete={download.offline} failed={download.publicIncomplete || download.status === "failed"} />
          </button>
          <button type="button" className="shubhu-song-sheet-row" onClick={handlePlayNext}>
            <span>Play next</span>
            <ListEnd aria-hidden="true" />
          </button>
          <button type="button" className="shubhu-song-sheet-row" onClick={handleAddQueue}>
            <span>Add to queue</span>
            <ListMusic aria-hidden="true" />
          </button>
          <button type="button" className="shubhu-song-sheet-row" onClick={handleOpenArtist}>
            <span>Open artist</span>
            <UserRound aria-hidden="true" />
          </button>

          <div className="shubhu-song-sheet-divider" aria-hidden="true" />

          <button type="button" className="shubhu-song-sheet-row" onClick={handleShare}>
            <span>Share</span>
            <Share2 aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Phone-only tap-and-hold menu for any song card: big square cover on top with
 * the song name, then Like / Not interested / Add to playlist / Download song
 * (or Remove download) / Play next / Add to queue / Open artist / Share.
 */
export function MobileSongOptionsSheet({
  track,
  downloadGroup,
  anchor = null,
  onClose,
}: {
  track: Track | null;
  downloadGroup?: DownloadGroupInfo;
  anchor?: LongPressAnchor | null;
  onClose: () => void;
}) {
  // The playlist picker is owned here, so it stays mounted after the song
  // sheet closes and its own scroll lock never fights the sheet's lock.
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
        <SongSheetDialog
          key={track.id}
          track={track}
          downloadGroup={downloadGroup}
          anchor={anchor}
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

export default MobileSongOptionsSheet;
