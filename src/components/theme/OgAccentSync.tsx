"use client";

import { useEffect } from "react";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import { useOgAccent } from "@/hooks/useOgAccent";
import { getActiveDataMode } from "@/lib/dataMode";
import { getStableTrackArtworkUrl } from "@/lib/artwork";
import {
  OG_ACCENT_ATTR,
  applyOgDynamicPalette,
  clearOgDynamicPalette,
  extractOgDynamicPalette,
} from "@/lib/ogAccent";

/**
 * Keeps `<html data-og-accent>` in sync with the saved OG colour and, while
 * the "dynamic" accent is chosen, recolours the OG accent tokens from the
 * artwork of the track that is playing. Renders nothing.
 */
export function OgAccentSync() {
  const { theme } = useTheme();
  const { accent } = useOgAccent();
  const { currentTrack } = usePlayer();

  useEffect(() => {
    document.documentElement.setAttribute(OG_ACCENT_ATTR, accent);
    if (accent !== "dynamic") clearOgDynamicPalette();
  }, [accent]);

  useEffect(() => {
    if (theme !== "og" || accent !== "dynamic") {
      clearOgDynamicPalette();
      return;
    }
    if (!currentTrack) {
      clearOgDynamicPalette();
      return;
    }
    let cancelled = false;
    const artwork = getStableTrackArtworkUrl(currentTrack, "hq", getActiveDataMode());
    extractOgDynamicPalette(artwork).then((palette) => {
      if (cancelled) return;
      if (palette) applyOgDynamicPalette(palette);
      else clearOgDynamicPalette();
    });
    return () => {
      cancelled = true;
    };
  }, [theme, accent, currentTrack]);

  return null;
}
