"use client";
import React, { useState } from "react";
import { usePlayer } from "@/context/PlayerContext";
import { useMiniPlayerSwipe } from "@/hooks/useMiniPlayerSwipe";
import { applyStableArtworkFallback, getStableTrackArtworkUrl } from "@/lib/artwork";
import type { Track } from "@/lib/types";

export function MiniSwipeLayout({ cover, title, artist, onOpen, round, children, className, playing, trackKey, onNext, onPrevious }: { cover: string; title: string; artist: string; onOpen: () => void; round?: boolean; children: React.ReactNode; className: string; playing?: boolean; trackKey: string; onNext: () => void; onPrevious: () => void }) {
  const { currentTrack, getMiniSwipeTargets, commitMiniSwipe } = usePlayer();
  const [adjacent, setAdjacent] = useState<{ key: string; prev: Track | null; next: Track | null }>({ key: "", prev: null, next: null });
  const { metadataRef, surfaceProps } = useMiniPlayerSwipe(trackKey, onNext, onPrevious, () => {
    const fromId = currentTrack?.id;
    if (!fromId) return {};
    const { prev, next, native } = getMiniSwipeTargets();
    setAdjacent({ key: trackKey, prev, next });
    return {
      previous: prev ? () => commitMiniSwipe(prev, fromId, "previous", native) : undefined,
      next: next ? () => commitMiniSwipe(next, fromId, "next", native) : undefined,
    };
  });
  const panel = (a: string, t: string, b: string, offset: number, preview = false) => <div aria-hidden={preview || undefined} className="absolute inset-0 flex items-center gap-3 overflow-hidden" style={{ left: offset + "%", right: -offset + "%" }}>
    <img src={a} alt="" onError={e => applyStableArtworkFallback(e.currentTarget)} className={round ? "shubhu-mini-art shubhu-og-minibar-cover h-11 w-11 rounded-full object-cover shrink-0" : "shubhu-mini-art h-[46px] w-[46px] rounded-[11px] object-cover shrink-0"} />
    <div className="shubhu-mini-meta min-w-0 flex-1"><p className={round ? "shubhu-og-minibar-title truncate font-semibold leading-tight text-white" : "truncate text-[13.5px] font-semibold leading-tight text-white"}>{t}</p><p className={round ? "shubhu-og-minibar-artist mt-0.5 truncate text-[12px] text-neutral-400" : "mt-0.5 truncate text-[11px] text-neutral-400"}>{b}</p></div>
  </div>;
  const preview = adjacent.key === trackKey ? adjacent : null;
  return <div className={className} data-playing={playing ? "true" : "false"} {...surfaceProps}>
    <button type="button" onClick={onOpen} aria-label="Open player" className="min-w-0 flex-1 text-left overflow-hidden relative h-[46px] shubhu-mini-swipe-viewport">
      <div ref={metadataRef} className="shubhu-mini-swipe-content relative h-full w-full">
        {panel(cover, title, artist, 0)}
        {preview?.prev && panel(getStableTrackArtworkUrl(preview.prev, "hq"), preview.prev.title, preview.prev.artist, -100, true)}
        {preview?.next && panel(getStableTrackArtworkUrl(preview.next, "hq"), preview.next.title, preview.next.artist, 100, true)}
      </div>
    </button>
    {children}
  </div>;
}
