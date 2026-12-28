"use client";

/**
 * Apple-inspired phone-only Home layout.
 *
 * This is a third, self-contained option next to the committed Old layout
 * (`MobileHomeOld.tsx`) and the current New layout (`MobileHome.tsx`). It never
 * changes either of those code paths: the only shared pieces are the real
 * player context, the saved data-mode/image-quality settings and the existing
 * phone mini player that AppShell already pins above the bottom dock.
 *
 * Composition: a quiet header plus real, tappable section rows (Recently
 * played, Made for you). This screen intentionally does NOT render a
 * "Listen Now" hero, a "Play a mix" button or any player-only element — those
 * belong to the mobile Now Playing redesign in `MobilePlayer.tsx`.
 * Colours come from the active theme variables, so no accent is hardcoded.
 */

import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "@/lib/appRouter";
import { Play, Search, Settings, Star } from "lucide-react";
import { useAppShell } from "@/context/AppShellContext";
import { usePlayer } from "@/context/PlayerContext";
import { AssistantSheet } from "@/components/assistant/AssistantSheet";
import type { Track } from "@/lib/types";
import { CURATED_TRACKS } from "@/lib/musicProvider";
import {
  applyStableArtworkFallback,
  getStableTrackArtworkUrl,
  getTrackArtworkUrl,
} from "@/lib/artwork";
import { useDataMode } from "@/hooks/useDataMode";
import { useImageQuality } from "@/hooks/useImageQuality";
import { fitArtworkUrlToQuality } from "@/lib/imageQuality";
import { isDownloadTestTrack } from "@/lib/testDownloadProvider";
import { EqualizerLogo } from "@/components/ui/MotionIcons";
import { RecentlyPlayed } from "@/components/home/RecentlyPlayed";
import { ReplaySection } from "@/components/home/ReplaySection";
import { MOBILE_HOME_TOKENS } from "@/lib/home-tokens";

interface AppleMix {
  id: string;
  title: string;
  subtitle: string;
  tracks: Track[];
  cover: string;
}

function dedupeTracks(tracks: Track[]): Track[] {
  return Array.from(new Map(tracks.filter((track) => track?.id).map((track) => [track.id, track])).values());
}

export function MobileHomeApple() {
  const router = useRouter();
  const { setCurrentView } = useAppShell();
  const { isPlaying, playTrack } = usePlayer();
  const { mode } = useDataMode();
  useImageQuality();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;

  const [recents, setRecents] = useState<Track[]>([]);
  const [liked, setLiked] = useState<Track[]>([]);

  // Same localStorage keys and "storage" refresh the other phone layouts use,
  // so playing or liking a song updates this screen without new data plumbing.
  useEffect(() => {
    const load = () => {
      try {
        const rawRecents = JSON.parse(localStorage.getItem("recentlyPlayed") || "[]");
        const rawLiked = JSON.parse(
          localStorage.getItem("likedSongs") || localStorage.getItem("shubhu_liked_songs") || "[]",
        );
        setRecents(
          Array.isArray(rawRecents)
            ? (rawRecents as Track[]).filter((track) => !isDownloadTestTrack(track))
            : [],
        );
        setLiked(
          Array.isArray(rawLiked)
            ? (rawLiked as Track[]).filter((track) => !isDownloadTestTrack(track))
            : [],
        );
      } catch {
        // Storage can be unavailable or hold older shapes; keep the last good state.
      }
    };
    load();
    window.addEventListener("storage", load);
    return () => window.removeEventListener("storage", load);
  }, []);

  const history = useMemo(() => dedupeTracks([...recents, ...liked]), [recents, liked]);

  const mixes = useMemo<AppleMix[]>(() => {
    const pool = history.length >= 3 ? history : dedupeTracks([...history, ...CURATED_TRACKS]);
    const rotate = (offset: number) =>
      pool.length === 0 ? [] : [...pool.slice(offset % pool.length), ...pool.slice(0, offset % pool.length)];
    const defs = [
      { id: "daily", title: "Daily Mix", subtitle: "Your rotation", offset: 0 },
      { id: "mood", title: "Mood Mix", subtitle: "For right now", offset: 2 },
      { id: "chill", title: "Chill Mix", subtitle: "Slow down", offset: 4 },
    ];
    return defs.map((def) => {
      const tracks = rotate(def.offset).slice(0, 12);
      const coverTrack = tracks[0];
      let cover = "";
      if (coverTrack) {
        const stable = getStableTrackArtworkUrl(coverTrack, "hq", mode);
        // Offline/downloaded metadata can carry a bare hash instead of a URL;
        // in that case rebuild the normal thumbnail through the shared helper.
        cover = /^(https?:\/\/|\/)/.test(stable) ? stable : getTrackArtworkUrl(coverTrack, "hq", mode);
      }
      return { ...def, tracks, cover };
    });
  }, [history, mode]);

  return (
    <div
      data-home-mode="apple"
      className={`shubhu-mobile-home shubhu-mobile-home-tail relative -mx-4 -mt-4 ${MOBILE_HOME_TOKENS.bottomPadding}`}
    >
      {/* Theme-tinted ambience. Every colour is read from the active theme. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="absolute -left-24 -right-24 -top-36 h-[420px]"
          style={{
            background:
              "radial-gradient(ellipse 62% 58% at 50% 40%, rgba(var(--theme-accent-rgb),0.3) 0%, rgba(var(--theme-secondary-rgb),0.12) 46%, transparent 76%)",
          }}
        />
        <div
          className="absolute inset-x-0 top-0 h-[220px]"
          style={{
            background:
              "linear-gradient(180deg, rgba(var(--theme-accent-rgb),0.12) 0%, transparent 100%)",
          }}
        />
      </div>

      <div className="relative">
        {/* ── Quiet Apple-style header ─────────────────────────────────── */}
        <header className="flex items-center justify-between px-5 pt-[max(16px,env(safe-area-inset-top))]">
          <button
            type="button"
            onClick={() => setAssistantOpen(true)}
            className="flex h-9 cursor-pointer items-center"
            aria-label="Open Shubhu AI Assistant"
          >
            <EqualizerLogo playing={isPlaying} animated={mode !== "low" || isPlaying} />
          </button>
          <div className="-mr-2 flex items-center">
            <button
              type="button"
              onClick={() => setCurrentView("search")}
              className="flex h-11 w-11 items-center justify-center text-white cursor-pointer shubhu-press"
              aria-label="Search"
            >
              <Search className="h-[21px] w-[21px]" strokeWidth={1.7} />
            </button>
            <button
              type="button"
              onClick={() => router.push("/settings")}
              className="flex h-11 w-11 items-center justify-center text-white cursor-pointer shubhu-press"
              aria-label="Settings"
            >
              <Settings className="h-[21px] w-[21px]" strokeWidth={1.7} />
            </button>
          </div>
        </header>

        {/* ── Recently played (real localStorage history) ──────────────── */}
        <div className="mt-6">
          <RecentlyPlayed recents={recents} />
        </div>

        {/* ── Made for you ─────────────────────────────────────────────── */}
        <section className="mt-6" aria-labelledby="apple-made-for-you-heading">
          <div className="mb-3 flex items-center gap-2.5 px-5">
            <span
              className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full border border-[var(--theme-border)]"
              style={{ backgroundColor: "rgba(var(--theme-accent-rgb),0.14)" }}
            >
              <Star
                className="h-[13px] w-[13px]"
                strokeWidth={1.8}
                style={{ color: "var(--theme-accent-strong)" }}
              />
            </span>
            <h2
              id="apple-made-for-you-heading"
              className="font-display text-[21px] font-medium tracking-[-0.025em] text-white"
            >
              Made for you
            </h2>
          </div>

          <div
            className="flex gap-3 overflow-x-auto px-5 pb-2 scrollbar-hide"
            style={{ scrollbarWidth: "none" }}
          >
            {mixes.map((mix) => (
              <button
                key={mix.id}
                type="button"
                onClick={() => {
                  if (mix.tracks.length > 0) void playTrack(mix.tracks[0], mix.tracks, playOptions);
                }}
                className="w-[142px] shrink-0 rounded-[18px] border border-[var(--theme-border)] p-2 text-left cursor-pointer shubhu-press"
                style={{ background: "var(--mobile-mix-bg)" }}
              >
                <span className="relative block overflow-hidden rounded-[13px]">
                  <span className="block aspect-square w-full" style={{ background: "var(--theme-art-placeholder)" }}>
                    {mix.cover ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={fitArtworkUrlToQuality(mix.cover, "list")}
                        alt=""
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                        onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                        className="h-full w-full object-cover"
                      />
                    ) : null}
                  </span>
                  <span
                    className="absolute bottom-2 right-2 grid h-8 w-8 place-items-center rounded-full"
                    style={{
                      background: "var(--theme-accent)",
                      color: "var(--theme-accent-contrast)",
                      boxShadow: "0 6px 16px -4px rgba(var(--theme-accent-rgb), 0.8)",
                    }}
                  >
                    <Play className="ml-0.5 h-3.5 w-3.5 fill-current" strokeWidth={1} />
                  </span>
                </span>
                <span className="block px-1 pb-1 pt-2.5">
                  <span className="block truncate text-[14px] font-bold leading-snug tracking-[-0.01em] text-white">
                    {mix.title}
                  </span>
                  <span className="mt-0.5 block truncate text-[11.5px] leading-snug text-[var(--theme-lavender)]">
                    {mix.subtitle}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>

        {/* Replay — calendar week / month / year recaps (signed-in listeners only) */}
        <ReplaySection />
      </div>
      <AssistantSheet open={assistantOpen} onClose={() => setAssistantOpen(false)} />
    </div>
  );
}
