"use client";

import React, { useCallback } from "react";
import { TrackRow } from "@/components/TrackRow";
import { usePlayer } from "@/context/PlayerContext";
import type { Track } from "@/lib/types";

/**
 * Search-result row with a stable play handler. Search re-renders on every
 * keystroke; memoizing the row (and its callback) keeps unchanged results from
 * redrawing while the query is being typed.
 */
export const SearchResultRow = React.memo(function SearchResultRow({
  track,
  index,
  playOptions,
  hideIndexOnMobile = false,
}: {
  track: Track;
  index: number;
  playOptions?: { appendSimilar?: boolean };
  hideIndexOnMobile?: boolean;
}) {
  const { playTrack } = usePlayer();
  const handlePlay = useCallback(() => {
    // Search picks the song alone, never the whole result list as a queue.
    // Smart Queue then appends tracks similar to this one.
    playTrack(track, [track], playOptions);
  }, [playTrack, track, playOptions]);

  return (
    <TrackRow
      track={track}
      index={index}
      showSimilarBadge
      wrapText
      hideIndexOnMobile={hideIndexOnMobile}
      onPlayOverride={handlePlay}
    />
  );
});
