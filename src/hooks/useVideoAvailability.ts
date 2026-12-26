"use client";

import { useEffect, useState } from "react";
import type { Track } from "@/lib/types";
import { isValidVideoId } from "@/lib/videoId";

/**
 * Checks whether the track's YouTube video can be embedded in the player.
 * Uses YouTube's public oEmbed endpoint: a 200 means the video exists and is
 * embeddable. If the check cannot run (offline / blocked), the video button
 * stays unavailable instead of guessing.
 */
export function useVideoAvailability(
  track: Track | null,
  enabled: boolean,
): { available: boolean; checking: boolean } {
  const candidate = track?.youtubeId || (track && isValidVideoId(track.id) ? track.id : "");
  const videoId = enabled && isValidVideoId(candidate) ? candidate : "";

  const [state, setState] = useState<{ videoId: string; available: boolean; checking: boolean }>({
    videoId: "",
    available: false,
    checking: false,
  });

  useEffect(() => {
    if (!videoId) return;
    const controller = new AbortController();
    let cancelled = false;

    fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${videoId}`,
      )}&format=json`,
      { signal: controller.signal },
    )
      .then((response) => {
        if (cancelled) return;
        setState({ videoId, available: response.ok, checking: false });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        setState({ videoId, available: false, checking: false });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [videoId]);

  if (!videoId) return { available: false, checking: false };
  if (state.videoId !== videoId) return { available: false, checking: true };
  return { available: state.available, checking: state.checking };
}
