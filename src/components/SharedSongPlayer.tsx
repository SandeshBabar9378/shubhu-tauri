"use client";

import { useEffect, useRef } from "react";
import { usePlayer } from "@/context/PlayerContext";
import type { Track } from "@/lib/types";

/**
 * Opens a shared lyric-card link: `/?song=<videoId>&t=<seconds>` starts that
 * song at that second, then the query string is removed so a reload does not
 * play it again.
 */
export function SharedSongPlayer() {
  const { playTrack, currentTrack } = usePlayer();
  const startedRef = useRef(false);
  // Latest player state for the retry loop, without re-running the effect.
  const stateRef = useRef({ currentTrack });
  stateRef.current = { currentTrack };

  useEffect(() => {
    if (startedRef.current || typeof window === "undefined") return;

    const params = new URLSearchParams(window.location.search);
    const videoId = params.get("song");
    if (!videoId) return;
    startedRef.current = true;

    const startSeconds = Math.max(0, Math.floor(Number(params.get("t")) || 0));

    // Clean the URL first: the song is already resolved below.
    const clean = new URL(window.location.href);
    clean.searchParams.delete("song");
    clean.searchParams.delete("t");
    window.history.replaceState(null, "", clean.pathname + clean.search + clean.hash);

    let cancelled = false;

    const start = (track: Track) => {
      // The YouTube iframe needs a moment after mount; a couple of retries are
      // harmless because playTrack keeps only the last request.
      let attempts = 0;
      const tryPlay = () => {
        if (cancelled) return;
        // Never restart a song that already started: a retry that plays again
        // makes the playback jump back to the start over and over.
        if (attempts > 0 && stateRef.current.currentTrack?.id === track.id) return;
        attempts += 1;
        void playTrack(track, [track], { startSeconds });
        if (attempts < 4) window.setTimeout(tryPlay, 1500);
      };
      window.setTimeout(tryPlay, 600);
    };

    fetch(`/api/share-track?videoId=${encodeURIComponent(videoId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Track | null) => {
        if (cancelled || !data?.title) return;
        start({
          ...data,
          id: data.id || videoId,
          youtubeId: data.youtubeId || videoId,
          album: data.album || "",
          // The start offset is skipped for short tracks; keep it valid until
          // the player reports the real duration.
          duration:
            data.duration > startSeconds + 20 ? data.duration : startSeconds + 300,
        });
      })
      .catch(() => {
        // Nothing to play: the library stays as it was.
      });

    return () => {
      cancelled = true;
    };
  }, [playTrack]);

  return null;
}
