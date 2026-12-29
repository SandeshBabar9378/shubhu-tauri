"use client";

import React from "react";
import { ArrowDownToLine, MoreVertical, Play } from "lucide-react";
import { Playlist } from "@/lib/types";
import { PlaylistCollage } from "./PlaylistCollage";

interface PlaylistCardProps {
  playlist: Playlist;
  onClick: () => void;
  onPlay?: () => void;
  /** Small visual variant so repeated shelves do not read as identical cards. */
  variant?: number;
  className?: string;
  /** Compact grid card used in the phone Library, where full-size cards are too big. */
  compact?: boolean;
  /** Small tag on the artwork (e.g. "Album") so mixed Library cards stay distinct. */
  badge?: string;
  /** Extra line under the title (e.g. "You can edit this playlist"). */
  note?: string;
  /** Stable id used by the Library drag-reorder / context menu. */
  libraryId?: string;
  /** Shows the pin marker when the card is pinned to the top of the Library. */
  pinned?: boolean;
  downloaded?: boolean;
  /** Adds the grab/dashed affordance while Library reorder mode is active. */
  reorderMode?: boolean;
  /** Library cards: the ⋯ control (desktop) opens the card menu here. */
  onMenu?: (x: number, y: number) => void;
}

export function LibraryDownloadMark() {
  return <span aria-label="Available offline" role="img" className="pointer-events-none absolute right-1.5 top-1.5 z-20 rounded-full bg-black/75 p-1 text-emerald-300">
    <ArrowDownToLine className="h-3 w-3" aria-hidden="true" />
  </span>;
}

export function PlaylistCard({ playlist, onClick, onPlay, variant = 0, className = "", compact = false, badge, note, libraryId, pinned = false, downloaded = false, reorderMode = false, onMenu }: PlaylistCardProps) {
  const getPlaylistTrackCount = (playlistId: string): number => {
    if (typeof window === "undefined") return playlist.tracks?.length ?? playlist.trackCount ?? 0;
    try {
      const stored = localStorage.getItem("shubhu_playlists") || localStorage.getItem("playlists") || "[]";
      const playlists: Playlist[] = JSON.parse(stored);
      const found = playlists.find((p) => p.id === playlistId);
      // Prefer the stored trackCount from the API, then fall back to tracks length
      if (found?.trackCount !== undefined && found.trackCount > 0) return found.trackCount;
      const foundTracksLength = found?.tracks?.length ?? 0;
      if (foundTracksLength > 0) return foundTracksLength;
      if (playlist.trackCount !== undefined && playlist.trackCount > 0) return playlist.trackCount;
      return playlist.tracks?.length ?? 0;
    } catch {
      return playlist.tracks?.length ?? 0;
    }
  };

  const trackCount = playlist.id.includes(":") && downloaded ? playlist.trackCount ?? 0 : getPlaylistTrackCount(playlist.id);

  return (
    <div
      data-library-playlist-id={libraryId}
      draggable={false}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={libraryId ? (e) => e.preventDefault() : undefined}
      onClick={onClick}
      className={`card-variant-${variant % 4} ${className || (compact ? "w-full" : "shubhu-thumb-card w-[160px] sm:w-[172px] md:w-[180px] shrink-0")} group relative flex max-w-none flex-col bg-neutral-900/50 hover:bg-neutral-800/80 ${compact ? "p-2.5 rounded-lg sm:p-3.5 sm:rounded-2xl" : "p-3.5 rounded-2xl"} transition-all duration-300 cursor-pointer border border-white/5 hover:border-[var(--theme-accent)]/20 shadow-md hover:shadow-2xl hover:-translate-y-1.5 select-none ${reorderMode ? "outline outline-1 outline-dashed outline-violet-400/60 cursor-grab" : ""}`}
    >
      <div className={`relative aspect-square w-full overflow-hidden bg-neutral-800 shadow-md ${compact ? "rounded-lg mb-2 sm:rounded-xl sm:mb-3" : "rounded-xl mb-3"}`}>
        <PlaylistCollage
          tracks={playlist.tracks}
          fallbackCoverUrl={playlist.coverUrl}
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
        />
        {downloaded && <LibraryDownloadMark />}

        {badge && (
          <span className="absolute left-1.5 top-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white backdrop-blur-sm">
            {badge}
          </span>
        )}

        {pinned && (
          <span
            className={`absolute top-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[11px] leading-none backdrop-blur-sm ${onMenu ? "right-12" : "right-1.5"}`}
            title="Pinned to top"
            aria-label="Pinned to top"
          >
            📌
          </span>
        )}

        {onMenu && (
          <button
            type="button"
            aria-label="More actions"
            title="More actions"
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              onMenu(rect.left, rect.bottom + 6);
            }}
            className={`absolute ${downloaded ? "right-5" : "right-0.5"} top-0.5 z-10 hidden h-11 w-11 items-center justify-center rounded-full text-white transition-colors hover:bg-black/60 focus-visible:bg-black/60 sm:flex`}
          >
            <MoreVertical className="h-4 w-4" />
          </button>
        )}

        {onPlay && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
            className={`absolute bg-[var(--theme-accent)] rounded-full flex items-center justify-center text-[var(--theme-accent-contrast)] shadow-xl shadow-[0_18px_45px_-20px_rgba(var(--theme-accent-rgb),0.5)] opacity-100 transition-transform duration-300 hover:scale-110 active:scale-95 cursor-pointer ${compact ? "bottom-1.5 right-1.5 w-8 h-8 sm:bottom-2.5 sm:right-2.5 sm:w-10 sm:h-10" : "bottom-2.5 right-2.5 w-10 h-10"}`}
            title="Play Playlist"
          >
            <Play className="w-4 h-4 fill-black ml-0.5" />
          </button>
        )}
      </div>

      <h3 className={`font-semibold text-white truncate mb-0.5 group-hover:text-emerald-400 transition-colors ${compact ? "text-[13px] sm:text-sm" : "text-sm"}`}>
        {playlist.name}
      </h3>
      <p className={`text-neutral-400 truncate ${compact ? "text-[11px] sm:text-xs" : "text-xs"}`}>
        {playlist.description || `${trackCount} songs`}
      </p>
      {note ? (
        <p className={`mt-0.5 truncate text-emerald-300/80 ${compact ? "text-[10px]" : "text-[11px]"}`}>
          {note}
        </p>
      ) : null}
    </div>
  );
}
