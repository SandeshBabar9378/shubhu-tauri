"use client";

/**
 * Phone-only Home screen.
 *
 * The layout follows the approved portrait mockup: a quiet header, a large
 * editorial greeting with the mix pill, one centred featured carousel, the
 * three "Made for you" mixes, then the discovery shelves (Recently Played,
 * On Repeat, Community Playlists, New Releases, Trending Now, Popular Artists).
 * The legacy "Old" layout keeps its own composition; this screen is the new one.
 *
 * Playback still comes from the real player context:
 *  - "Play a mix" shuffles the current listening pool.
 *  - Featured cards and mix cards start real queues.
 *  - Search / Settings open the existing shell views.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { getActiveDataMode, useDataMode } from "@/hooks/useDataMode";
import { useImageQuality } from "@/hooks/useImageQuality";
import { fitArtworkUrlToQuality } from "@/lib/imageQuality";
import { isDownloadTestTrack } from "@/lib/testDownloadProvider";
import { useHomeMode } from "@/hooks/useHomeMode";
import { EqualizerLogo } from "@/components/ui/MotionIcons";
import { MOBILE_HOME_TOKENS } from "@/lib/home-tokens";
import {
  buildFeaturedCards,
  loopCorrection,
  nearestCentredIndex,
  queueFromFeaturedTracks,
  wrapFeaturedIndex,
  type FeaturedCard,
} from "@/lib/featuredCarousel";
import { RecentlyPlayed } from "@/components/home/RecentlyPlayed";
import { OnRepeat } from "@/components/home/OnRepeat";
import { ReplaySection } from "@/components/home/ReplaySection";
import { CommunityPlaylists } from "@/components/home/CommunityPlaylists";
import { NewReleases } from "@/components/home/NewReleases";
import { TrendingNow } from "@/components/home/TrendingNow";
import { PopularArtists } from "@/components/home/PopularArtists";

type Daypart = "Morning" | "Afternoon" | "Evening" | "Night";

function daypartForHour(hour: number): Daypart {
  if (hour >= 5 && hour < 12) return "Morning";
  if (hour >= 12 && hour < 17) return "Afternoon";
  if (hour >= 17 && hour < 21) return "Evening";
  return "Night";
}

/** Time of day nudges every mix toward the kind of songs people play then. */
const DAYPART_KEYWORDS: Record<Daypart, string[]> = {
  Morning: ["acoustic", "soft", "fresh", "morning", "unplugged"],
  Afternoon: ["pop", "dance", "energy", "party", "punjabi"],
  Evening: ["romantic", "soul", "mellow", "love", "chill"],
  Night: ["night", "lofi", "lo-fi", "slow", "sleep", "dream"],
};

interface MixDef {
  id: string;
  title: string;
  subtitle: string;
  keywords: string[];
  gradient: string;
  /** Editorial artwork used for the shelf cover on a fresh session. */
  artwork: string;
}

const MIX_DEFS: MixDef[] = [
  {
    id: "daily",
    title: "Daily Mix",
    subtitle: "Personalized for you",
    keywords: [],
    gradient: "var(--mix-gradient-1)",
    artwork: "https://i.ytimg.com/vi/8cWdLJnf9y8/hqdefault.jpg",
  },
  {
    id: "mood",
    title: "Mood Mix",
    subtitle: "For every mood",
    keywords: [],
    gradient: "var(--mix-gradient-2)",
    artwork: "https://i.ytimg.com/vi/BddP6PYo2gs/hqdefault.jpg",
  },
  {
    id: "chill",
    title: "Chill Mix",
    subtitle: "Relax & Unwind",
    keywords: ["chill", "lofi", "lo-fi", "acoustic", "soft", "relax", "unwind", "slow", "mellow"],
    gradient: "var(--mix-gradient-3)",
    artwork: "https://i.ytimg.com/vi/gJLVTKhTnog/hqdefault.jpg",
  },
];

/** How many real songs the featured strip shows at once. */
const FEATURED_CARD_LIMIT = 5;

function dedupeTracks(tracks: Track[]): Track[] {
  return Array.from(new Map(tracks.filter((t) => t?.id).map((t) => [t.id, t])).values());
}

function keywordScore(track: Track, keywords: string[]): number {
  const haystack = `${track.genre ?? ""} ${track.title} ${track.artist} ${track.album}`.toLowerCase();
  return keywords.reduce((score, keyword) => (haystack.includes(keyword) ? score + 1 : score), 0);
}

/** Deterministic per-mix selection from the real listening history. */
function buildMixTracks(
  def: MixDef,
  index: number,
  pool: Track[],
  artistCounts: Map<string, number>,
  genreCounts: Map<string, number>,
  daypart: Daypart,
): Track[] {
  if (pool.length === 0) return [];
  const keywords = [...def.keywords, ...DAYPART_KEYWORDS[daypart]];
  const scored = pool.map((track) => {
    let score: number;
    if (def.id === "daily") score = artistCounts.get(track.artist) ?? 0;
    else if (def.id === "mood") score = genreCounts.get(track.genre ?? "") ?? 0;
    else score = keywordScore(track, keywords);
    return { track, score };
  });
  const best = scored.reduce((max, entry) => Math.max(max, entry.score), 0);
  if (best === 0) {
    // No signal for this mix yet: rotate the pool so mixes still differ.
    const offset = (index * 3) % pool.length;
    return [...pool.slice(offset), ...pool.slice(0, offset)].slice(0, 12);
  }
  return scored
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track)
    .slice(0, 12);
}

/* ------------------------------------------------------------------ */
/* Featured carousel                                                   */
/* ------------------------------------------------------------------ */

/**
 * Native scroll-snap strip rendered as three identical sets of cards. When a
 * swipe lands in the first or last set we teleport one set forward/back with
 * no animation: the artwork is identical, so the loop has no visible seam.
 */
function FeaturedCarousel({
  cards,
  tracks,
  onPlay,
}: {
  cards: FeaturedCard[];
  tracks: Track[];
  onPlay: (tracks: Track[], start: number) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const frameRef = useRef<number | null>(null);
  const warpTimerRef = useRef<number | null>(null);
  const activeCloneRef = useRef(0);
  const programmaticUntilRef = useRef(0);
  const lastInteractionRef = useRef(0);
  const hoveredRef = useRef(false);
  const interactingRef = useRef(false);
  const total = cards.length;
  const loopCards = useMemo(() => [...cards, ...cards, ...cards], [cards]);
  const initialIndex = total > 0 ? Math.min(Math.floor(total / 2), total - 1) : 0;
  const initialClone = total + initialIndex;
  const [activeIndex, setActiveIndex] = useState(() => wrapFeaturedIndex(initialClone, total));
  const [activeClone, setActiveClone] = useState(initialClone);
  const [reducedMotion, setReducedMotion] = useState(false);

  const publishActive = useCallback(
    (clone: number) => {
      activeCloneRef.current = clone;
      setActiveClone(clone);
      setActiveIndex(wrapFeaturedIndex(clone, total));
    },
    [total],
  );

  const measureStep = useCallback(() => {
    const first = cardRefs.current[0];
    if (!first) return 0;
    const firstRect = first.getBoundingClientRect();
    const second = cardRefs.current[1];
    if (!second) return firstRect.width;
    const secondRect = second.getBoundingClientRect();
    return Math.abs(secondRect.left - firstRect.left) || firstRect.width;
  }, []);

  const centreCard = useCallback((clone: number, behavior: ScrollBehavior = "smooth") => {
    const scroller = scrollerRef.current;
    const card = cardRefs.current[clone];
    if (!scroller || !card) return;
    // offsetLeft is measured from the nearest positioned ancestor, not always
    // the scroller, so derive the card's position from its rect instead.
    const scrollerRect = scroller.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const cardLeft = cardRect.left - scrollerRect.left + scroller.scrollLeft;
    const left = cardLeft - (scroller.clientWidth - card.offsetWidth) / 2;
    programmaticUntilRef.current = behavior === "smooth" ? Date.now() + 800 : 0;
    scroller.scrollTo({ left, behavior });
  }, []);

  const markInteraction = useCallback(() => {
    lastInteractionRef.current = Date.now();
  }, []);

  const beginInteraction = useCallback(() => {
    interactingRef.current = true;
    lastInteractionRef.current = Date.now();
  }, []);

  const endInteraction = useCallback(() => {
    interactingRef.current = false;
    lastInteractionRef.current = Date.now();
  }, []);

  const goToClone = useCallback(
    (logical: number, behavior: ScrollBehavior = "smooth") => {
      if (total === 0) return;
      const target = wrapFeaturedIndex(logical, total);
      let closest = total + target;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let copy = 0; copy < 3; copy += 1) {
        const candidate = copy * total + target;
        const distance = Math.abs(candidate - activeCloneRef.current);
        if (distance < bestDistance) {
          bestDistance = distance;
          closest = candidate;
        }
      }
      programmaticUntilRef.current = 0;
      markInteraction();
      centreCard(closest, behavior);
    },
    [centreCard, markInteraction, total],
  );

  // Start on the middle card of the middle set, matching the composition.
  useEffect(() => {
    if (total === 0) return;
    lastInteractionRef.current = Date.now();
    const frame = window.requestAnimationFrame(() => centreCard(initialClone, "auto"));
    return () => window.cancelAnimationFrame(frame);
  }, [cards, initialClone, centreCard, total]);

  // Track the centred card and silently fold outer copies back into the middle
  // set. The warp only runs after scrolling settles; snap is disabled for the
  // instant jump so the browser never fights it, which keeps the loop seamless.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || total === 0) return;

    const getNearestClone = () => {
      const scrollerRect = scroller.getBoundingClientRect();
      const centre = scrollerRect.left + scroller.clientWidth / 2;
      const centres = cardRefs.current.map((card) => {
        if (!card) return Number.NaN;
        const cardRect = card.getBoundingClientRect();
        return cardRect.left + cardRect.width / 2;
      });
      return nearestCentredIndex(centres, centre);
    };

    const warpToMiddleSet = () => {
      const nearest = getNearestClone();
      const shift = loopCorrection(nearest, total);
      if (shift === 0) {
        publishActive(nearest);
        return;
      }
      const step = measureStep();
      if (step <= 0) {
        publishActive(nearest);
        return;
      }

      // Disable scroll-snap for the invisible jump, otherwise the browser can
      // snap back and create the "glitch" users see at the loop boundary.
      const previousSnapType = scroller.style.scrollSnapType;
      scroller.style.scrollSnapType = "none";
      scroller.scrollLeft += shift * step;
      // Force layout so the snap-type restore applies after the jump.
      scroller.getBoundingClientRect();
      scroller.style.scrollSnapType = previousSnapType;
      publishActive(nearest + shift);
    };

    const onScroll = () => {
      if (frameRef.current === null) {
        frameRef.current = window.requestAnimationFrame(() => {
          frameRef.current = null;
          publishActive(getNearestClone());
        });
      }
      if (warpTimerRef.current !== null) window.clearTimeout(warpTimerRef.current);
      // `scrollend` is the clean signal; this timeout covers browsers without it
      // and smooth programmatic scrolls that outlive their safety window.
      warpTimerRef.current = window.setTimeout(() => {
        warpTimerRef.current = null;
        if (interactingRef.current || Date.now() < programmaticUntilRef.current) return;
        warpToMiddleSet();
      }, 160);
    };

    const onScrollEnd = () => {
      interactingRef.current = false;
      if (warpTimerRef.current !== null) {
        window.clearTimeout(warpTimerRef.current);
        warpTimerRef.current = null;
      }
      if (Date.now() < programmaticUntilRef.current) return;
      warpToMiddleSet();
    };

    let resizeFrame: number | null = null;
    const onResize = () => {
      if (resizeFrame !== null) return;
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = null;
        centreCard(activeCloneRef.current, "auto");
      });
    };

    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("scrollend", onScrollEnd as EventListener);
    window.addEventListener("resize", onResize);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("scrollend", onScrollEnd as EventListener);
      window.removeEventListener("resize", onResize);
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
      if (resizeFrame !== null) window.cancelAnimationFrame(resizeFrame);
      if (warpTimerRef.current !== null) window.clearTimeout(warpTimerRef.current);
    };
  }, [centreCard, measureStep, publishActive, total]);

  // Honour the OS motion setting before turning on gentle auto-advance.
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (total < 2 || reducedMotion) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (hoveredRef.current || interactingRef.current) return;
      if (Date.now() - lastInteractionRef.current < 5000) return;
      goToClone(activeCloneRef.current + 1, "smooth");
    }, 7000);
    return () => window.clearInterval(timer);
  }, [goToClone, reducedMotion, total]);

  return (
    <div
      ref={scrollerRef}
      className="shubhu-feature-scroller flex snap-x snap-mandatory gap-3.5 overflow-x-auto pb-2 pt-1 scrollbar-hide"
      style={{ scrollbarWidth: "none" }}
      aria-label="Featured songs"
      onPointerDown={beginInteraction}
      onPointerUp={endInteraction}
      onPointerCancel={endInteraction}
      onTouchStart={beginInteraction}
      onTouchEnd={endInteraction}
      onTouchCancel={endInteraction}
      onWheel={markInteraction}
      onFocusCapture={markInteraction}
      onMouseEnter={() => {
        hoveredRef.current = true;
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        endInteraction();
      }}
    >
      {loopCards.map((card, cloneIndex) => {
        const logical = wrapFeaturedIndex(cloneIndex, total);
        const isActive = activeIndex === logical;
        const isCentred = activeClone === cloneIndex;
        const start = card.trackIndex;
        return (
          <button
            key={`${card.id}-${cloneIndex}`}
            ref={(element) => {
              cardRefs.current[cloneIndex] = element;
            }}
            type="button"
            aria-current={isCentred ? "true" : undefined}
            aria-label={`${card.title} by ${card.by}`}
            onClick={() => {
              markInteraction();
              if (!isCentred) {
                centreCard(cloneIndex);
                return;
              }
              onPlay(queueFromFeaturedTracks(tracks, start), start);
            }}
            className={`shubhu-feature-card group relative aspect-[0.92] w-[64vw] max-w-[300px] shrink-0 snap-center overflow-hidden rounded-[22px] text-left shubhu-press ${
              isActive ? "opacity-100" : "opacity-55 saturate-[0.72]"
            }`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={fitArtworkUrlToQuality(card.cover, "list")}
              alt=""
              referrerPolicy="no-referrer"
              loading={isCentred ? "eager" : "lazy"}
              decoding="async"
              draggable={false}
              onError={(event) => applyStableArtworkFallback(event.currentTarget)}
              className="absolute inset-0 h-full w-full scale-[1.16] object-cover object-center transition-transform duration-500 group-active:scale-[1.12]"
            />
            {/* Theme-tinted grade keeps every cover inside the active art direction. */}
            <span
              aria-hidden="true"
              className="absolute inset-0 [mix-blend-mode:color]"
              style={{ background: "var(--mobile-feature-grade)" }}
            />
            <span
              aria-hidden="true"
              className="absolute inset-0"
              style={{
                background:
                  "radial-gradient(ellipse 82% 58% at 50% 26%, rgba(var(--theme-accent-rgb),0.2) 0%, transparent 66%)",
              }}
            />
            <span
              aria-hidden="true"
              className="absolute inset-x-0 bottom-0 h-[62%]"
              style={{
                background:
                  "linear-gradient(180deg, rgba(var(--mp-shadow-rgb),0) 0%, rgba(var(--mp-shadow-rgb),0.34) 38%, rgba(var(--mp-shadow-rgb),0.94) 100%)",
              }}
            />
            <span className="absolute inset-x-0 bottom-0 block px-5 pb-5">
              <span
                className="block truncate font-sans text-[19px] font-bold leading-tight tracking-[-0.01em]"
                style={{ color: "var(--mobile-feature-title)" }}
              >
                {card.title}
              </span>
              <span
                className="mt-1 block truncate text-[12.5px] font-medium"
                style={{ color: "var(--mobile-feature-subtitle)" }}
              >
                {card.by}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Screen                                                              */
/* ------------------------------------------------------------------ */

export function MobileHome() {
  const router = useRouter();
  const { setCurrentView } = useAppShell();
  const { user, isPlaying, playTrack, playShuffledQueue } = usePlayer();
  const { mode } = useDataMode();
  useImageQuality();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { mode: homeMode } = useHomeMode();
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;

  const [recents, setRecents] = useState<Track[]>([]);
  const [liked, setLiked] = useState<Track[]>([]);
  const [mostPlayed, setMostPlayed] = useState<Track[]>([]);
  const [forYou, setForYou] = useState<Track[]>([]);
  const [hour, setHour] = useState(19); // SSR-safe default; corrected on mount

  // Same keys the player writes; the player dispatches "storage" after every
  // play/like/sync, so this stays live without any new data plumbing.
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
      } catch {}
      setHour(new Date().getHours());
    };
    load();
    window.addEventListener("storage", load);
    const timer = window.setInterval(() => setHour(new Date().getHours()), 60 * 1000);
    return () => {
      window.removeEventListener("storage", load);
      window.clearInterval(timer);
    };
  }, []);

  // Real play counts live in song_stats and are only available to a signed-in
  // account. Guests keep the local-history ordering in On Repeat / Trending.
  useEffect(() => {
    const userId = user?.id;
    // `effectiveMostPlayed` already hides any stale ranking when signed out.
    if (!userId) return;
    let cancelled = false;
    const activeMode = getActiveDataMode();
    const params = new URLSearchParams({
      userId,
      section: "most",
      limit: activeMode === "low" ? "10" : "20",
      mode: activeMode,
    });
    fetch(`/api/recommend?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (cancelled) return;
        const tracks = (data as { tracks?: unknown } | null)?.tracks;
        if (!Array.isArray(tracks)) {
          setMostPlayed([]);
          return;
        }
        setMostPlayed(
          tracks.filter(
            (track): track is Track =>
              Boolean(track) &&
              typeof track.id === "string" &&
              typeof track.title === "string" &&
              !isDownloadTestTrack(track as Track),
          ),
        );
      })
      .catch(() => {
        if (!cancelled) setMostPlayed([]);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, mode]);

  // The featured strip is built from the account's taste profile, not from a
  // static editorial list. "for-you" ranks candidates from real plays, likes
  // and skips; guests keep their local history plus curated songs below.
  useEffect(() => {
    const userId = user?.id;
    if (!userId) return;
    let cancelled = false;
    const activeMode = getActiveDataMode();
    const params = new URLSearchParams({
      userId,
      section: "for-you",
      limit: activeMode === "low" ? "8" : "10",
      mode: activeMode,
    });
    fetch(`/api/recommend?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (cancelled) return;
        const tracks = (data as { tracks?: unknown } | null)?.tracks;
        setForYou(
          Array.isArray(tracks)
            ? tracks.filter(
                (track): track is Track =>
                  Boolean(track) &&
                  typeof track.id === "string" &&
                  typeof track.title === "string" &&
                  !isDownloadTestTrack(track as Track),
              )
            : [],
        );
      })
      .catch(() => {
        if (!cancelled) setForYou([]);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, mode]);

  const daypart = daypartForHour(hour);
  const history = useMemo(() => dedupeTracks([...recents, ...liked]), [recents, liked]);
  // A signed-out account must never see a previous account's real stats.
  const effectiveMostPlayed = useMemo(() => (user?.id ? mostPlayed : []), [mostPlayed, user?.id]);
  const pool = useMemo(
    () => (history.length >= 7 ? history : dedupeTracks([...history, ...CURATED_TRACKS])),
    [history],
  );

  // Signed-in data leads the strip; a new/guest account still gets real songs
  // (its own history, then curated songs) instead of an empty carousel.
  const featuredTracks = useMemo(() => {
    const personal = user?.id ? [...forYou, ...effectiveMostPlayed] : [];
    return dedupeTracks([...personal, ...history, ...CURATED_TRACKS]).slice(
      0,
      FEATURED_CARD_LIMIT,
    );
  }, [forYou, effectiveMostPlayed, history, user?.id]);

  const featuredCards = useMemo(
    () =>
      buildFeaturedCards(featuredTracks, (track) => {
        const stable = getStableTrackArtworkUrl(track, "hq", mode);
        return /^(https?:\/\/|\/)/.test(stable) ? stable : getTrackArtworkUrl(track, "hq", mode);
      }, FEATURED_CARD_LIMIT),
    [featuredTracks, mode],
  );

  const mixes = useMemo(() => {
    const artistCounts = new Map<string, number>();
    const genreCounts = new Map<string, number>();
    history.forEach((track) => {
      if (track.artist) artistCounts.set(track.artist, (artistCounts.get(track.artist) ?? 0) + 1);
      if (track.genre) genreCounts.set(track.genre, (genreCounts.get(track.genre) ?? 0) + 1);
    });
    return MIX_DEFS.map((def, index) => {
      const tracks = buildMixTracks(def, index, pool, artistCounts, genreCounts, daypart);
      const coverTrack = tracks.find((track) => track.coverUrl || track.youtubeId);
      let coverUrl: string | null = null;
      if (coverTrack) {
        const stable = getStableTrackArtworkUrl(coverTrack, "hq", mode);
        const fetchable = /^(https?:\/\/|\/)/.test(stable);
        coverUrl = fetchable ? stable : getTrackArtworkUrl(coverTrack, "hq", mode);
      }
      return { ...def, tracks, coverUrl: coverUrl ?? def.artwork };
    });
  }, [history, pool, daypart, mode]);

  const handlePlayMix = () => {
    const tracks = pool.length > 0 ? pool : CURATED_TRACKS;
    void playShuffledQueue(tracks);
  };

  return (
    <div
      data-home-mode={homeMode}
      className={`shubhu-mobile-home shubhu-mobile-home-tail relative -mx-4 -mt-4 ${MOBILE_HOME_TOKENS.bottomPadding}`}
    >
      {/* Theme-tinted ambience: one bloom behind the greeting, one at the foot
          of the page so the dock's glow feels connected. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="absolute -left-24 -right-24 -top-40 h-[460px]"
          style={{
            background:
              "radial-gradient(ellipse 62% 54% at 54% 46%, rgba(var(--theme-glow-rgb),0.34) 0%, rgba(var(--theme-secondary-rgb),0.14) 44%, transparent 76%)",
          }}
        />
        <div
          className="absolute -left-20 -right-20 bottom-0 h-[360px]"
          style={{
            background:
              "radial-gradient(ellipse 66% 60% at 50% 100%, rgba(var(--theme-glow-rgb),0.22) 0%, transparent 72%)",
          }}
        />
      </div>

      <div className="relative">
        {/* ── Quiet header ─────────────────────────────────────────────── */}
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
              <Search className="h-[22px] w-[22px]" strokeWidth={1.7} />
            </button>
            <button
              type="button"
              onClick={() => router.push("/settings")}
              className="flex h-11 w-11 items-center justify-center text-white cursor-pointer shubhu-press"
              aria-label="Settings"
            >
              <Settings className="h-[22px] w-[22px]" strokeWidth={1.7} />
            </button>
          </div>
        </header>

        {/* ── Editorial greeting + mix pill ────────────────────────────── */}
        <div className="mt-5 flex items-start justify-between gap-3 px-5">
          <h1 className="min-w-0 font-display text-[38px] font-medium leading-[0.98] tracking-[-0.035em] text-white">
            Your music,
            <br />
            Listener
          </h1>
          <button
            type="button"
            onClick={handlePlayMix}
            className="mt-1 shrink-0 rounded-full px-4 py-2.5 text-[12.5px] font-semibold transition-transform active:scale-95"
            style={{
              background: "var(--theme-accent)",
              color: "var(--theme-accent-contrast)",
              boxShadow: "0 10px 28px -10px rgba(var(--theme-accent-rgb), 0.85)",
            }}
          >
            Play a mix
          </button>
        </div>

        {/* ── Featured carousel ────────────────────────────────────────── */}
        <section className="mt-5" aria-label="Featured">
          <FeaturedCarousel
            key={featuredCards.map((card) => card.id).join("|")}
            cards={featuredCards}
            tracks={featuredTracks}
            onPlay={(tracks, start) => {
              const queue = tracks.length > 0 ? tracks : CURATED_TRACKS;
              const first = queue[start % queue.length] ?? queue[0];
              if (first) void playTrack(first, queue, playOptions);
            }}
          />
        </section>

        {/* ── Made for you ─────────────────────────────────────────────── */}
        <section className="mt-5" aria-labelledby="made-for-you-heading">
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
              id="made-for-you-heading"
              className="font-display text-[21px] font-medium tracking-[-0.025em] text-white"
            >
              Made for you
            </h2>
          </div>

          <div
            className={MOBILE_HOME_TOKENS.horizontalRow}
            style={{ paddingLeft: 20, paddingRight: 20, scrollbarWidth: "none" }}
          >
            {mixes.map((mix) => (
              <button
                key={mix.id}
                type="button"
                onClick={() => {
                  if (mix.tracks.length > 0) void playTrack(mix.tracks[0], mix.tracks, playOptions);
                }}
                className="shubhu-mix-card w-[138px] shrink-0 rounded-[18px] p-2 text-left cursor-pointer shubhu-press"
              >
                <span className="relative block overflow-hidden rounded-[13px]">
                  <span className="block aspect-square w-full">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={fitArtworkUrlToQuality(mix.coverUrl, "list")}
                      alt=""
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                      className="h-full w-full scale-[1.18] object-cover"
                    />
                  </span>
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0"
                    style={{
                      background:
                        "linear-gradient(180deg, rgba(var(--mp-shadow-rgb),0.06) 0%, rgba(var(--mp-shadow-rgb),0) 48%, rgba(var(--mp-shadow-rgb),0.32) 100%)",
                    }}
                  />
                  <span
                    className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full"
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
                  <span
                    className="mt-0.5 block truncate text-[11.5px] leading-snug text-[var(--color-neutral-400)]"
                  >
                    {mix.subtitle}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>

        {/* ── Discovery shelves ───────────────────────────────────────────
            Same real data and player hooks as the legacy phone layout, but
            rendered inside the new lilac Home surface only. The Old layout
            keeps its own composition untouched. */}
        <div className="mt-7">
          <RecentlyPlayed recents={recents} />
          <OnRepeat history={history} recents={recents} mostPlayed={effectiveMostPlayed} />
          <CommunityPlaylists history={history} />
          <NewReleases history={history} />
          <TrendingNow history={history} recents={recents} mostPlayed={effectiveMostPlayed} />
          <PopularArtists history={history} recents={recents} mostPlayed={effectiveMostPlayed} />
          <ReplaySection />
        </div>
      </div>
      <AssistantSheet open={assistantOpen} onClose={() => setAssistantOpen(false)} />
    </div>
  );
}
