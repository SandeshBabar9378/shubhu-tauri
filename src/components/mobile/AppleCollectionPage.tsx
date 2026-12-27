"use client";
import type { DownloadGroupInfo } from "@/lib/downloadManager";
import { CollectionDownloadButton, DownloadIndicator } from "@/components/DownloadIndicator";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  Download,
  MoreVertical,
  Play,
  Plus,
  ThumbsDown,
  ListEnd,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { useDataMode } from "@/hooks/useDataMode";
import { useArtworkTint } from "@/hooks/useArtworkTint";
import { AnimatedShuffle } from "@/components/animations/MotionIcons";
import { Track } from "@/lib/types";
import { applyStableArtworkFallback } from "@/lib/artwork";
import "./AppleCollectionPage.css";

interface AppleCollectionPageProps {
  kind: "album" | "playlist";
  title: string;
  author: string;
  artwork: string;
  tracks: Track[];
  /** Small line under the artist, e.g. "Album • 12 songs • 45 min". */
  meta?: string;
  /** Closing credits at the end of the list. */
  footerLines?: string[];
  onBack: () => void;
  /** Optional toast text can be returned to confirm what the action did. */
  onPlus?: () => void | string | Promise<void | string>;
  plusActive?: boolean;
  plusLabel?: string;
  onDownload?: () => void;
  downloadGroup?: DownloadGroupInfo;
  notice?: string | null;
}

type MenuTarget = { type: "page" } | { type: "track"; track: Track } | null;

/**
 * Apple Music style collection page for phones (album + playlist).
 *
 * This is opt-in: it renders only from the album/playlist views when the saved
 * Home layout is "apple", and only under the `sm` breakpoint. The existing
 * desktop layout is untouched. Everything (play, shuffle, queue, download,
 * like) delegates to the shared PlayerContext — there is no second player.
 */
export function AppleCollectionPage({
  kind,
  title,
  author,
  artwork,
  tracks,
  meta,
  footerLines,
  onBack,
  onPlus,
  plusActive = false,
  plusLabel,
  onDownload,
  downloadGroup,
  notice,
}: AppleCollectionPageProps) {
  const { playTrack, playShuffledQueue, playNext, setAppQueue, queue, currentTrack } =
    usePlayer();
  const { mode } = useDataMode();
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;
  const tint = useArtworkTint(artwork);

  const [menu, setMenu] = useState<MenuTarget>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  };

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    };
  }, []);

  const totalSeconds = useMemo(
    () => tracks.reduce((sum, track) => sum + (track.duration || 0), 0),
    [tracks],
  );
  const durationLabel = useMemo(() => {
    const minutes = Math.round(totalSeconds / 60);
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours > 0) return `${hours} hour${hours > 1 ? "s" : ""} ${rest} minutes`;
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }, [totalSeconds]);

  const closeMenu = () => setMenu(null);

  const playCollection = () => {
    if (tracks.length === 0) return;
    playTrack(tracks[0], tracks, playOptions);
    closeMenu();
  };

  const queueCollectionNext = () => {
    if (tracks.length === 0) return;
    const existing = new Set(queue.map((track) => track.id));
    const additions = tracks.filter((track) => !existing.has(track.id));
    const currentIdx = currentTrack ? queue.findIndex((t) => t.id === currentTrack.id) : -1;
    const head =
      currentIdx >= 0
        ? queue.slice(0, currentIdx + 1)
        : currentTrack
          ? [currentTrack]
          : [];
    const tail = currentIdx >= 0 ? queue.slice(currentIdx + 1) : queue;
    setAppQueue([...head, ...additions, ...tail]);
    showToast("Playing next");
    closeMenu();
  };

  // Single-track "Play Next" is the shared player's job; it already handles
  // dedupe, a missing current track and index bookkeeping.
  const playNextFor = (track: Track) => {
    playNext(track);
    showToast(currentTrack ? "Playing next" : "Playing");
    closeMenu();
  };

  /**
   * Safe album action for the header "+": appends the collection to the end
   * of the play queue. It never touches saved/liked data, so it cannot undo
   * anything the listener curated.
   */
  const addCollectionToQueue = () => {
    if (tracks.length === 0) return;
    if (!currentTrack) {
      playTrack(tracks[0], tracks, playOptions);
      showToast("Playing");
      return;
    }
    const base = queue.length > 0 ? queue : [currentTrack];
    const known = new Set(base.map((track) => track.id));
    const additions = tracks.filter((track) => !known.has(track.id));
    if (additions.length === 0) {
      showToast("Already in the queue");
      return;
    }
    setAppQueue([...base, ...additions]);
    showToast("Added to queue");
  };

  const plusHandler = onPlus ?? addCollectionToQueue;
  const isPlusOn = onPlus ? plusActive : false;

  const handlePlus = async () => {
    closeMenu();
    const result = await plusHandler();
    if (typeof result === "string") showToast(result);
  };

  const openPageMenu = () => setMenu({ type: "page" });

  return (
    <div
      className="shubhu-acp"
      style={{ "--acp-tint": tint } as React.CSSProperties}
      data-kind={kind}
    >
      <header className="shubhu-acp-top" ref={headerRef}>
        <button className="shubhu-acp-circle" onClick={onBack} aria-label="Back">
          <ChevronLeft />
        </button>
        <span className="shubhu-acp-topTitle">{title}</span>
        <div className="shubhu-acp-actions">
          <button
            className={`shubhu-acp-action ${isPlusOn ? "shubhu-acp-actionOn" : ""}`}
            onClick={handlePlus}
            aria-label={plusLabel ?? "Add to queue"}
            aria-pressed={isPlusOn}
          >
            {isPlusOn ? <Check /> : <Plus />}
          </button>
          <span className="shubhu-acp-actionDivider" aria-hidden="true" />
          <button
            className="shubhu-acp-action"
            onClick={() => (menu ? closeMenu() : openPageMenu())}
            aria-label="More options"
            aria-expanded={Boolean(menu)}
          >
            <MoreVertical />
          </button>
        </div>
      </header>

      <main className="shubhu-acp-scroll shubhu-mp-noScrollbar">
        <div className="shubhu-acp-art">
          <img
            src={artwork}
            alt={title}
            crossOrigin="anonymous"
            referrerPolicy="no-referrer"
            draggable={false}
            onError={(event) => applyStableArtworkFallback(event.currentTarget)}
          />
        </div>

        <h1 className="shubhu-acp-title">{title}</h1>
        <p className="shubhu-acp-author">{author}</p>
        {meta && <p className="shubhu-acp-meta">{meta}</p>}

        <div className="shubhu-acp-controls">
          <button
            className="shubhu-acp-play"
            onClick={playCollection}
            disabled={tracks.length === 0}
            aria-label="Play"
          >
            <Play />
          </button>
          <button
            className="shubhu-acp-secondary"
            onClick={() => {
              if (tracks.length > 0) void playShuffledQueue(tracks);
            }}
            disabled={tracks.length === 0}
            aria-label="Shuffle"
          >
            <AnimatedShuffle active={false} className="" />
          </button>
          {downloadGroup ? <CollectionDownloadButton tracks={tracks} group={downloadGroup} className="shubhu-acp-secondary shubhu-acp-download" /> : onDownload && (
            <button
              className="shubhu-acp-secondary shubhu-acp-download"
              onClick={onDownload}
              aria-label="Download"
            >
              <Download />
            </button>
          )}
        </div>

        {notice && <p className="shubhu-acp-notice">{notice}</p>}

        <ol className="shubhu-acp-list">
          {tracks.map((track, index) => {
            const isCurrent = currentTrack?.id === track.id;
            return (
              <li key={`${track.id}-${index}`} className="shubhu-acp-row">
                <button
                  className={`shubhu-acp-rowMain ${isCurrent ? "shubhu-acp-rowMainCurrent" : ""}`}
                  onClick={() => playTrack(track, tracks, playOptions)}
                >
                  <span className="shubhu-acp-num">{index + 1}</span>
                  <span className="shubhu-acp-rowTitle">{track.title}</span>
                </button>
                <button
                  className="shubhu-acp-rowMore"
                  onClick={() => setMenu({ type: "track", track })}
                  aria-label={`More options for ${track.title}`}
                >
                  <MoreVertical />
                </button>
              </li>
            );
          })}
        </ol>

        {tracks.length === 0 && (
          <p className="shubhu-acp-empty">Nothing here yet.</p>
        )}

        <footer className="shubhu-acp-footer">
          {(footerLines ?? []).map((line) => (
            <p key={line}>{line}</p>
          ))}
          <p>
            {tracks.length} tracks, {durationLabel}
          </p>
        </footer>
      </main>

      {menu && (
        <>
          <button className="shubhu-acp-overlay" onClick={closeMenu} aria-label="Close menu" />
          <div className="shubhu-acp-menu" role="menu">
            {menu.type === "page" ? (
              <>
                <button
                  role="menuitem"
                  onClick={playCollection}
                  disabled={tracks.length === 0}
                >
                  <Play />
                  <span>Play</span>
                </button>
                <button
                  role="menuitem"
                  onClick={queueCollectionNext}
                  disabled={tracks.length === 0}
                >
                  <ListEnd />
                  <span>Play Next</span>
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    showToast("You'll see fewer suggestions like this");
                  }}
                >
                  <ThumbsDown />
                  <span>Suggest Less</span>
                </button>
              </>
            ) : (
              <>
                <button
                  role="menuitem"
                  onClick={() => {
                    playTrack(menu.track, tracks, playOptions);
                    closeMenu();
                  }}
                >
                  <Play />
                  <span>Play</span>
                </button>
                <button
                  role="menuitem"
                  onClick={() => playNextFor(menu.track)}
                  disabled={currentTrack?.id === menu.track.id}
                >
                  <ListEnd />
                  <span>Play Next</span>
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    showToast("You'll see fewer suggestions like this");
                  }}
                >
                  <ThumbsDown />
                  <span>Suggest Less</span>
                </button>
              </>
            )}
          </div>
        </>
      )}

      {toast && <div className="shubhu-acp-toast">{toast}</div>}
    </div>
  );
}
