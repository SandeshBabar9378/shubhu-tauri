"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "@/lib/appRouter";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Clock,
  Loader2,
  Pause,
  Play,
  Plus,
  Podcast as PodcastIcon,
  RefreshCw,
  UserRound,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { useDetailBack } from "@/hooks/useDetailBack";
import {
  formatEpisodeDuration,
  podcastEpisodeToTrack,
  type PodcasterResponse,
  type PodcastCategory,
  type PodcastCategoryResponse,
  type PodcastEpisodeItem,
  type PodcastEpisodePage,
  type PodcastShow,
} from "@/lib/podcasts";
import { normalizeArtworkUrl } from "@/lib/artwork";
import type { SavedPodcast } from "@/lib/types";

function upstreamFromProxy(url: string): string | null {
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.pathname !== "/api/image") return null;
    const upstream = parsed.searchParams.get("url") || "";
    return /^https?:\/\//i.test(upstream) ? upstream : null;
  } catch {
    return null;
  }
}

function safeDirectImageUrl(url: string): string | null {
  const upstream = upstreamFromProxy(url) || (/^https?:\/\//i.test(url) ? url : null);
  if (!upstream) return null;
  // Signed pl_c / podcasts_artwork covers need the same-origin proxy headers.
  if (upstream.includes("i.ytimg.com/pl_c/") || upstream.includes("i.ytimg.com/podcasts_artwork/")) {
    return null;
  }
  return upstream;
}

function Artwork({
  src,
  alt,
  className = "",
}: {
  src?: string | null;
  alt: string;
  className?: string;
}) {
  const raw = (src || "").trim();
  const usable = raw && !raw.includes("photo-1514525253161-7a46d19cd819") ? normalizeArtworkUrl(raw) : "";
  const [attempt, setAttempt] = useState(0);
  const [loadedSrc, setLoadedSrc] = useState(usable);
  if (usable !== loadedSrc) {
    setLoadedSrc(usable);
    setAttempt(0);
  }
  const direct = usable ? safeDirectImageUrl(usable) : null;
  const retryUrl = usable.startsWith("/api/image")
    ? `${usable}${usable.includes("?") ? "&" : "?"}retry=1`
    : usable;
  const resolved = !usable || attempt >= 2 ? "/placeholder.svg" : attempt === 1 ? direct || retryUrl : usable;
  return (
    <img
      key={`${usable}-${attempt}`}
      src={resolved}
      alt={alt}
      referrerPolicy="no-referrer"
      loading="lazy"
      decoding="async"
      onError={() => {
        if (attempt < 2) setAttempt(attempt + 1);
      }}
      className={className}
    />
  );
}

function BrowsePodcastCard({
  show,
  following,
  onToggleFollow,
}: {
  show: PodcastShow;
  following: boolean;
  onToggleFollow: () => void;
}) {
  return (
    <div className="group relative min-w-0 rounded-2xl border border-white/[0.06] bg-white/[0.03] p-1.5 transition-all duration-200 hover:border-white/[0.14] hover:bg-white/[0.06] sm:p-2">
      <Link href={`/podcast/${show.browseId}`} className="block" title={show.title}>
        <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-neutral-800">
          <Artwork
            src={show.thumbnail}
            alt={show.title}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
          />
          <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-black/5" />
        </div>
        <p className="mt-2 truncate text-[13px] font-semibold leading-tight text-white">{show.title}</p>
        <p className="mt-0.5 truncate text-[11px] text-neutral-400">{show.author || "Podcast"}</p>
      </Link>
      <button
        type="button"
        onClick={onToggleFollow}
        aria-pressed={following}
        aria-label={following ? `Unfollow ${show.title}` : `Follow ${show.title}`}
        title={following ? "Following — tap to unfollow" : "Follow podcast"}
        className={`absolute right-3 top-3 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border backdrop-blur-md transition-all active:scale-95 ${
          following
            ? "border-white/20 bg-black/70 text-[var(--theme-accent)]"
            : "border-white/15 bg-black/55 text-white hover:bg-black/80"
        }`}
      >
        {following ? <Check className="h-4 w-4" strokeWidth={3} /> : <Plus className="h-4 w-4" strokeWidth={2.5} />}
      </button>
    </div>
  );
}

function BrowseShell({
  children,
  eyebrow,
  title,
  subtitle,
}: {
  children: React.ReactNode;
  eyebrow: string;
  title: string;
  subtitle?: string;
}) {
  const { goBack, label } = useDetailBack();
  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-gradient-to-b from-neutral-900 via-neutral-950 to-[var(--background)]">
      <main className="app-scroll-pad flex-1 overflow-y-auto px-4 sm:px-8 py-4 sm:py-6 scrollbar-thin scrollbar-thumb-neutral-800">
        <div className="relative -mx-4 -mt-4 px-4 pb-6 pt-5 sm:-mx-8 sm:-mt-6 sm:px-8 sm:pb-4 sm:pt-7">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-[320px] opacity-70"
            style={{
              background:
                "radial-gradient(ellipse 70% 60% at 12% 0%, rgba(var(--theme-accent-rgb), 0.14), transparent 65%)",
            }}
          />
          <div className="relative mx-auto w-full max-w-[1240px]">
            <button
              type="button"
              onClick={goBack}
              className="mb-3 inline-flex cursor-pointer items-center gap-2 text-sm text-neutral-400 transition-colors hover:text-white"
            >
              <ArrowLeft className="h-4 w-4" />
              {label}
            </button>
            <header>
              {eyebrow ? (
                <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.2em] text-[var(--theme-accent)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--theme-accent)]" aria-hidden="true" />
                  {eyebrow}
                </p>
              ) : null}
              <h1 className="mt-1 font-display text-[30px] font-extrabold leading-[1.05] tracking-[-0.025em] text-white sm:text-[40px]">
                {title}
              </h1>
              {subtitle && (
                <p className="mt-1.5 max-w-[680px] text-[12.5px] leading-relaxed text-neutral-400">
                  {subtitle}
                </p>
              )}
            </header>
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}

// ─── Category page ───────────────────────────────────────────────────────────

export function PodcastCategoryView({ category }: { category: PodcastCategory }) {
  const { savedPodcasts, toggleSavedPodcast } = usePlayer();
  const [shows, setShows] = useState<PodcastShow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const savedIds = useMemo(() => new Set(savedPodcasts.map((entry) => entry.id)), [savedPodcasts]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetch(`/api/podcast?category=${encodeURIComponent(category.slug)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`category_${res.status}`);
        return (await res.json()) as PodcastCategoryResponse;
      })
      .then((data) => {
        if (!cancelled) setShows(Array.isArray(data.shows) ? data.shows : []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError("Couldn't load this category right now.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [category.slug, nonce]);

  const handleToggleFollow = (show: PodcastShow) => {
    const entry: SavedPodcast = {
      id: show.browseId,
      title: show.title,
      author: show.author || "",
      thumbnail: show.thumbnail || "",
      episodeCount: 0,
    };
    toggleSavedPodcast(entry);
  };

  return (
    <BrowseShell eyebrow="Podcast category" title={category.title} subtitle={category.subtitle}>
      <div
        className="mt-4 inline-flex items-center gap-2 rounded-full border border-white/10 px-3 py-1.5 text-[11px] font-semibold text-white"
        style={{ background: `linear-gradient(135deg, ${category.from}, ${category.to})` }}
      >
        <PodcastIcon className="h-3.5 w-3.5" aria-hidden="true" />
        Podcasts in {category.title}
      </div>

      {loading ? (
        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" aria-hidden="true">
          {Array.from({ length: 10 }).map((_, index) => (
            <div key={index} className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-2">
              <div className="aspect-square w-full animate-pulse rounded-xl bg-white/[0.06]" />
              <div className="mt-2.5 h-3 w-4/5 animate-pulse rounded-full bg-white/[0.07]" />
              <div className="mt-1.5 h-2.5 w-3/5 animate-pulse rounded-full bg-white/[0.05]" />
            </div>
          ))}
        </div>
      ) : error ? (
        <div role="alert" className="mt-5 flex flex-col items-center gap-3 rounded-2xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-5 text-center sm:flex-row sm:text-left">
          <AlertTriangle className="h-5 w-5 shrink-0 text-rose-300" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-[12.5px] text-rose-100">{error}</p>
          <button
            type="button"
            onClick={() => setNonce((value) => value + 1)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-4 py-2 text-[12px] font-semibold text-white hover:bg-white/[0.14]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : shows.length === 0 ? (
        <div className="mt-5 rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-10 text-center text-[13px] text-neutral-400">
          No podcasts found in {category.title} right now. Try another category.
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" data-podcast-category-grid={category.slug}>
          {shows.map((show) => (
            <BrowsePodcastCard
              key={show.browseId}
              show={show}
              following={savedIds.has(show.browseId)}
              onToggleFollow={() => handleToggleFollow(show)}
            />
          ))}
        </div>
      )}
    </BrowseShell>
  );
}

// ─── Podcaster detail page ───────────────────────────────────────────────────

export function PodcasterView({ name }: { name: string }) {
  const { savedPodcasts, toggleSavedPodcast, playTrack, togglePlay, currentTrack, isPlaying, podcastHistory } = usePlayer();
  const [data, setData] = useState<PodcasterResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const savedIds = useMemo(() => new Set(savedPodcasts.map((entry) => entry.id)), [savedPodcasts]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetch(`/api/podcast?podcaster=${encodeURIComponent(name)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`podcaster_${res.status}`);
        return (await res.json()) as PodcasterResponse;
      })
      .then((payload) => {
        if (!cancelled) setData(payload);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError("Couldn't load this podcaster right now.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [name, nonce]);

  const displayName = name || data?.name || "Podcaster";
  const avatar = data?.thumbnail || data?.podcasts[0]?.thumbnail || "";
  const podcasts = data?.podcasts ?? [];
  const episodes = data?.episodes ?? [];

  const toggleFollow = (show: PodcastShow) => {
    toggleSavedPodcast({
      id: show.browseId,
      title: show.title,
      author: show.author || displayName,
      thumbnail: show.thumbnail || "",
      episodeCount: 0,
    });
  };

  const handlePlayEpisode = (episode: PodcastEpisodeItem) => {
    const track = podcastEpisodeToTrack(episode);
    if (currentTrack?.id === track.id) {
      togglePlay();
      return;
    }
    const saved = podcastHistory.find((entry) => entry.episode.id === track.id);
    void playTrack(track, undefined, {
      appendSimilar: false,
      startSeconds: saved ? Math.max(0, saved.position) : 0,
      context: "new",
    });
  };

  return (
    <BrowseShell
      eyebrow=""
      title={displayName}
      subtitle={data?.description || "Explore podcasts and episodes from this creator."}
    >
      {loading ? (
        <div className="mt-5 flex items-center gap-4 rounded-[20px] border border-white/10 bg-neutral-900/50 p-4" aria-hidden="true">
          <div className="h-20 w-20 shrink-0 animate-pulse rounded-full bg-white/[0.06] sm:h-28 sm:w-28" />
          <div className="min-w-0 flex-1">
            <div className="h-5 w-48 animate-pulse rounded-full bg-white/[0.07]" />
            <div className="mt-2.5 h-3 w-32 animate-pulse rounded-full bg-white/[0.05]" />
            <div className="mt-2 h-3 w-64 max-w-full animate-pulse rounded-full bg-white/[0.04]" />
          </div>
        </div>
      ) : error ? (
        <div role="alert" className="mt-5 flex flex-col items-center gap-3 rounded-2xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-5 text-center sm:flex-row sm:text-left">
          <AlertTriangle className="h-5 w-5 shrink-0 text-rose-300" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-[12.5px] text-rose-100">{error}</p>
          <button
            type="button"
            onClick={() => setNonce((value) => value + 1)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-4 py-2 text-[12px] font-semibold text-white hover:bg-white/[0.14]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : (
        <>
          <section className="mt-4 flex items-center gap-4 rounded-[20px] border border-white/10 bg-neutral-900/60 p-4">
            <div className="h-20 w-20 shrink-0 overflow-hidden rounded-full border border-white/10 bg-neutral-800 shadow-xl sm:h-24 sm:w-24">
              <Artwork src={avatar} alt={displayName} className="h-full w-full object-cover" />
            </div>
            <div className="min-w-0">
              <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-neutral-500">
                Podcaster
              </span>
              <p className="mt-1 text-[13px] font-semibold text-neutral-200">
                {podcasts.length} podcast{podcasts.length === 1 ? "" : "s"}
                {episodes.length > 0 ? ` · ${episodes.length} recent episodes` : ""}
              </p>
              <p className="mt-1 text-[11.5px] text-neutral-500">
                Tap a show to follow it or play its latest episodes.
              </p>
            </div>
          </section>

          {podcasts.length > 0 && (
            <section aria-label="Podcasts by this creator" className="mt-7" data-podcaster-podcasts="true">
              <div className="mb-2.5 flex items-end justify-between gap-3">
                <h2 className="font-display text-[18px] font-bold leading-tight text-white sm:text-[21px]">
                  Podcasts
                </h2>
                <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-semibold text-neutral-400 sm:inline-flex">
                  <UserRound className="h-3 w-3" aria-hidden="true" />
                  {podcasts.length} shows
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {podcasts.map((show) => (
                  <BrowsePodcastCard
                    key={show.browseId}
                    show={show}
                    following={savedIds.has(show.browseId)}
                    onToggleFollow={() => toggleFollow(show)}
                  />
                ))}
              </div>
            </section>
          )}

          {episodes.length > 0 && (
            <section aria-label="Episodes by this creator" className="mt-7" data-podcaster-episodes="true">
              <div className="mb-2.5 flex items-end justify-between gap-3">
                <h2 className="font-display text-[18px] font-bold leading-tight text-white sm:text-[21px]">
                  Episodes
                </h2>
                <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-semibold text-neutral-400 sm:inline-flex">
                  <PodcastIcon className="h-3 w-3" aria-hidden="true" />
                  Play an episode
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                {episodes.map((episode) => {
                  const showTitle = episode.showTitle || episode.show || displayName;
                  const active = currentTrack?.id === episode.videoId;
                  const playing = active && isPlaying;
                  const durationText = formatEpisodeDuration(episode.duration);
                  return (
                    <button
                      key={episode.videoId}
                      type="button"
                      onClick={() => handlePlayEpisode(episode)}
                      className={`group flex w-full cursor-pointer items-center gap-3 rounded-2xl border p-2.5 text-left transition-all sm:gap-3.5 sm:p-3 ${
                        active
                          ? "border-[color-mix(in_srgb,var(--theme-accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--theme-accent)_10%,rgba(255,255,255,0.03))]"
                          : "border-white/[0.06] bg-white/[0.03] hover:border-white/[0.14] hover:bg-white/[0.06]"
                      }`}
                      aria-label={playing ? `Pause ${episode.title}` : `Play ${episode.title}`}
                    >
                      <div className="h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-neutral-800 ring-1 ring-white/10 sm:h-20 sm:w-20">
                        <Artwork src={episode.thumbnail || episode.showThumbnail} alt={showTitle} className="h-full w-full object-cover" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-[13px] font-semibold leading-snug text-white">{episode.title}</p>
                        <p className="mt-1 truncate text-[11px] text-neutral-400">{showTitle}</p>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[10.5px] text-neutral-500">
                          {durationText && (
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              {durationText}
                            </span>
                          )}
                          {episode.meta && <span className="truncate">{episode.meta}</span>}
                        </div>
                      </div>
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)]">
                        {playing ? (
                          <Pause className="h-4 w-4 fill-current" aria-hidden="true" />
                        ) : (
                          <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {podcasts.length === 0 && episodes.length === 0 && (
            <div className="mt-5 rounded-2xl border border-dashed border-white/10 px-4 py-10 text-center text-[13px] text-neutral-400">
              No podcasts or episodes found for this podcaster right now.
            </div>
          )}
        </>
      )}
    </BrowseShell>
  );
}

// ─── Trending Episodes page (See all) ────────────────────────────────────────

export function TrendingEpisodesView() {
  const { playTrack, togglePlay, currentTrack, isPlaying } = usePlayer();
  const [episodes, setEpisodes] = useState<PodcastEpisodeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetch("/api/podcast?episodes=1&all=1", { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`episodes_${res.status}`);
        return (await res.json()) as PodcastEpisodePage;
      })
      .then((data) => {
        if (!cancelled) setEpisodes(Array.isArray(data.items) ? data.items : []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError("Couldn't load trending episodes right now.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [nonce]);

  const handlePlayEpisode = (episode: PodcastEpisodeItem) => {
    const track = podcastEpisodeToTrack(episode);
    if (currentTrack?.id === track.id) {
      togglePlay();
      return;
    }
    void playTrack(track, undefined, { appendSimilar: false, context: "new" });
  };

  const playAll = () => {
    if (episodes.length === 0) return;
    const tracks = episodes.map(podcastEpisodeToTrack);
    void playTrack(tracks[0], tracks, { appendSimilar: false, context: "new" });
  };

  return (
    <BrowseShell eyebrow="Podcast episodes" title="Trending Episodes">
      {loading ? (
        <div className="mt-4 grid grid-cols-1 gap-2.5" aria-hidden="true">
          {Array.from({ length: 8 }).map((_, index) => (
            <div key={index} className="flex items-center gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.03] p-2.5 sm:p-3">
              <div className="h-16 w-16 shrink-0 animate-pulse rounded-xl bg-white/[0.06] sm:h-20 sm:w-20" />
              <div className="min-w-0 flex-1">
                <div className="h-3.5 w-4/5 animate-pulse rounded-full bg-white/[0.07]" />
                <div className="mt-2 h-2.5 w-2/5 animate-pulse rounded-full bg-white/[0.05]" />
                <div className="mt-2 h-2.5 w-3/5 animate-pulse rounded-full bg-white/[0.04]" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <div role="alert" className="mt-4 flex flex-col items-center gap-3 rounded-2xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-5 text-center sm:flex-row sm:text-left">
          <AlertTriangle className="h-5 w-5 shrink-0 text-rose-300" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-[12.5px] text-rose-100">{error}</p>
          <button
            type="button"
            onClick={() => setNonce((value) => value + 1)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-4 py-2 text-[12px] font-semibold text-white hover:bg-white/[0.14]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : episodes.length === 0 ? (
        <div className="mt-4 rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-10 text-center text-[13px] text-neutral-400">
          No trending episodes found right now.
        </div>
      ) : (
        <>
          <div className="mt-4 flex items-center justify-between gap-3">
            <p className="text-[12px] font-semibold text-neutral-400">{episodes.length} episodes</p>
            <button
              type="button"
              onClick={playAll}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--theme-accent)] px-4 py-2 text-[12px] font-bold text-[var(--theme-accent-contrast)] transition-transform hover:scale-[1.03] active:scale-95"
            >
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              Play all
            </button>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2.5 pb-4" data-trending-episodes-list="true">
            {episodes.map((episode) => {
              const track = podcastEpisodeToTrack(episode);
              const active = currentTrack?.id === track.id;
              const playing = active && isPlaying;
              const showTitle = episode.showTitle || episode.show || "Podcast";
              const durationText = formatEpisodeDuration(episode.duration);
              return (
                <button
                  key={episode.videoId}
                  type="button"
                  onClick={() => handlePlayEpisode(episode)}
                  aria-label={playing ? `Pause ${episode.title}` : `Play ${episode.title}`}
                  title={episode.title}
                  className={`group flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-2xl border p-2.5 text-left transition-all duration-200 sm:gap-3.5 sm:p-3 ${
                    active
                      ? "border-[color-mix(in_srgb,var(--theme-accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--theme-accent)_10%,rgba(255,255,255,0.03))]"
                      : "border-white/[0.06] bg-white/[0.03] hover:border-white/[0.14] hover:bg-white/[0.06]"
                  }`}
                >
                  <div className="h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-neutral-800 ring-1 ring-white/10 sm:h-20 sm:w-20">
                    <Artwork
                      src={episode.thumbnail || episode.showThumbnail}
                      alt={showTitle}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-[13px] font-semibold leading-snug text-white sm:text-[14px]">
                      {episode.title}
                    </p>
                    <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-neutral-300">
                      <UserRound className="h-3 w-3 shrink-0 text-[var(--theme-accent)]" aria-hidden="true" />
                      <span className="truncate">{showTitle}</span>
                      {episode.author && (
                        <>
                          <span className="text-neutral-600">·</span>
                          <span className="truncate text-neutral-400">{episode.author}</span>
                        </>
                      )}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-neutral-400">
                      {durationText && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          {durationText}
                        </span>
                      )}
                      {episode.meta && <span className="truncate">{episode.meta}</span>}
                    </div>
                  </div>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] sm:h-10 sm:w-10">
                    {playing ? (
                      <Pause className="h-4 w-4 fill-current" aria-hidden="true" />
                    ) : (
                      <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </BrowseShell>
  );
}
