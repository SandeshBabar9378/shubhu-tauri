"use client";

/**
 * OG phone mini player: a floating dark pill with round cover, title/artist,
 * an outlined round play/pause button and Next. Uses the same player callbacks
 * as the regular mini bar, so expanding, playing and skipping stay in sync.
 *
 * When the page scrolls down, the dock shrinks and the mini player drops to
 * share its row: the cover and buttons get smaller and the artist line folds
 * away, leaving a single-line title like the classic compact player.
 */

import React from "react";
import { Pause, Play, SkipForward } from "lucide-react";
import { applyStableArtworkFallback } from "@/lib/artwork";
import { useOgChromeCompact } from "@/hooks/useOgScrollChrome";
import { useMiniPlayerSwipe } from "@/hooks/useMiniPlayerSwipe";

interface OgMiniBarProps {
  trackKey: string;
  cover: string;
  title: string;
  artist: string;
  isPlaying: boolean;
  onOpen: () => void;
  onToggle: () => void;
  onNext: () => void;
  onPrevious: () => void;
}

export function OgMiniBar({
  trackKey,
  cover,
  title,
  artist,
  isPlaying,
  onOpen,
  onToggle,
  onNext,
  onPrevious,
}: OgMiniBarProps) {
  const compact = useOgChromeCompact();
  const { metadataRef, surfaceProps } = useMiniPlayerSwipe(trackKey, onNext, onPrevious);

  return (
    <div {...surfaceProps} className={`shubhu-og-minibar ${compact ? "is-compact" : ""}`}>
      <div className="shubhu-mini-swipe-viewport">
        <div ref={metadataRef} className="shubhu-mini-swipe-content">
          <button type="button" onClick={onOpen} className="shrink-0 cursor-pointer" aria-label="Open player">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              key={`og-mini-art-${cover}`}
              src={cover}
              alt=""
              draggable={false}
              crossOrigin="anonymous"
              referrerPolicy="no-referrer"
              loading="lazy"
              decoding="async"
              onError={(event) => applyStableArtworkFallback(event.currentTarget)}
              className="shubhu-og-minibar-cover shubhu-mini-art h-11 w-11 rounded-full object-cover"
              suppressHydrationWarning
            />
          </button>
          <button type="button" onClick={onOpen} className="min-w-0 flex-1 cursor-pointer text-left">
            <p key={`og-mini-title-${title}`} className="shubhu-og-minibar-title shubhu-mini-meta truncate text-[15px] font-semibold leading-tight text-white">{title}</p>
            <p key={`og-mini-artist-${artist}`} className="shubhu-og-minibar-artist shubhu-mini-meta mt-0.5 truncate text-[12px] leading-tight text-neutral-400">{artist}</p>
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={onToggle}
        aria-label={isPlaying ? "Pause" : "Play"}
        className={`shubhu-og-minibar-play ${isPlaying ? "is-playing" : ""} flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full`}
      >
        <span key={isPlaying ? "og-pause" : "og-play"} className="shubhu-mini-playIcon inline-flex items-center justify-center">
          <Pause className={`h-[18px] w-[18px] ${isPlaying ? "" : "hidden"}`} fill="currentColor" strokeWidth={1.4} />
          <Play
            className={`ml-0.5 h-[18px] w-[18px] ${isPlaying ? "hidden" : ""}`}
            fill="currentColor"
            strokeWidth={1.4}
          />
        </span>
      </button>

      <button
        type="button"
        onClick={onNext}
        aria-label="Next"
        className="shubhu-og-minibar-next flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-white active:bg-white/10"
      >
        <SkipForward className="h-[20px] w-[20px]" fill="currentColor" strokeWidth={1.6} />
      </button>
    </div>
  );
}
