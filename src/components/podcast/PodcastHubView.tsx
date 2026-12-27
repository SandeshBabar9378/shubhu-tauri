"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnectivity } from "@/lib/connectivity";
import Link from "@/lib/appRouter";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Briefcase,
  CalendarDays,
  Check,
  Clock,
  Cpu,
  Eye,
  Film,
  Flame,
  GraduationCap,
  Hash,
  Headphones,
  Heart,
  Landmark,
  Loader2,
  Newspaper,
  Pause,
  Play,
  Plus,
  Podcast as PodcastIcon,
  RefreshCw,
  Smile,
  Sparkles,
  TrendingUp,
  UserRound,
  Zap,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import type { SavedPodcast, Track } from "@/lib/types";
import {
  PODCAST_CATEGORIES,
  episodeNumberFrom,
  formatEpisodeDuration,
  podcastEpisodeToTrack,
  progressLabel,
  progressRatio,
  type PodcastCategoryIcon,
  type PodcastDiscoveryResponse,
  type PodcastEpisodeItem,
  type PodcastEpisodePage,
  type PodcasterSummary,
  type PodcastShow,
} from "@/lib/podcasts";
import { normalizeArtworkUrl } from "@/lib/artwork";
import type { PodcastProgressEntry } from "@/lib/podcastState";

// ─── Shared small building blocks (same rhythm as the Radio page) ────────────

function SectionHeader({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
}) {
  return (
    <div className="mb-2.5 flex items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="font-display text-[18px] font-bold leading-tight tracking-[-0.01em] text-white sm:text-[21px]">
          {title}
        </h2>
        {subtitle && (
          <p className="mt-0.5 line-clamp-2 max-w-[680px] text-[11.5px] leading-snug text-neutral-400">
            {subtitle}
          </p>
        )}
      </div>
      {right}
    </div>
  );
}

function Shelf({ children }: { children: React.ReactNode }) {
  return (
    <div className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-1 pt-0.5 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden sm:gap-3">
      {children}
    </div>
  );
}

function ShelfSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="flex gap-3 overflow-hidden" aria-hidden="true">
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="w-[136px] shrink-0 sm:w-[168px]">
          <div className="aspect-square w-full animate-pulse rounded-2xl bg-white/[0.05]" />
          <div className="mt-2.5 h-3 w-4/5 animate-pulse rounded-full bg-white/[0.06]" />
          <div className="mt-1.5 h-2.5 w-3/5 animate-pulse rounded-full bg-white/[0.04]" />
        </div>
      ))}
    </div>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-5 text-[12.5px] leading-relaxed text-neutral-400">
      {children}
    </div>
  );
}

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

function PodcastThumb({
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

function isDateLikeMeta(meta?: string): boolean {
  if (!meta) return false;
  return /\b(ago|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b|20\d{2}|\d{1,2}\/\d{1,2}/i.test(meta);
}

// ─── 1. Continue Listening (top rectangular card) ────────────────────────────

function ContinueListeningCard({
  entry,
  onResume,
}: {
  entry: PodcastProgressEntry;
  onResume: () => void;
}) {
  const { currentTrack, isPlaying, isResolving } = usePlayer();
  const episode = entry.episode;
  const active = currentTrack?.id === episode.id;
  const playing = active && isPlaying;
  const loading = active && isResolving;
  const ratio = progressRatio(entry.position, episode.duration);
  const durationText = formatEpisodeDuration(episode.duration);
  const showTitle = episode.podcastShowTitle || episode.album || episode.artist || "Podcast";

  return (
    <section
      aria-label="Continue Listening"
      className="mt-5"
      data-podcast-continue="true"
      data-podcast-continue-id={episode.id}
    >
      <div className="relative overflow-hidden rounded-[20px] border border-white/10 bg-neutral-900/60 p-3 shadow-[0_28px_70px_-36px_rgba(0,0,0,0.7)] sm:p-4">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "linear-gradient(115deg, rgba(var(--theme-accent-rgb), 0.26) 0%, rgba(var(--theme-accent-rgb), 0.06) 46%, transparent 78%)",
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full opacity-40 blur-3xl"
          style={{ background: "rgba(var(--theme-accent-rgb), 0.35)" }}
        />
        <div className="relative flex items-center gap-3.5 sm:gap-4">
          <button
            type="button"
            onClick={onResume}
            aria-label={playing ? `Pause ${episode.title}` : `Resume ${episode.title}`}
            className="relative shrink-0 cursor-pointer transition-transform hover:scale-[1.02] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)]"
          >
            <div className="h-16 w-16 overflow-hidden rounded-xl shadow-[0_18px_40px_rgba(0,0,0,0.45)] ring-1 ring-white/15 sm:h-20 sm:w-20 sm:rounded-2xl">
              <PodcastThumb
                src={episode.coverUrl || episode.podcastShowThumbnail}
                alt={showTitle}
                className="h-full w-full object-cover"
              />
            </div>
            {playing && (
              <span className="absolute -bottom-1.5 -right-1.5 flex h-6 w-6 items-center justify-center rounded-full border border-black/40 bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] shadow-lg">
                <span className="radio-eq" data-on="true" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              </span>
            )}
          </button>

          <div className="min-w-0 flex-1">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/20 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.16em] text-[var(--theme-accent)]">
              <Headphones className="h-2.5 w-2.5" aria-hidden="true" />
              Continue Listening
            </span>
            <h2
              className="mt-1.5 truncate font-display text-[19px] font-extrabold leading-tight tracking-[-0.02em] text-white sm:text-[24px]"
              title={showTitle}
            >
              {showTitle}
            </h2>
            <p
              className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-neutral-300 sm:text-[12.5px]"
              title={episode.title}
            >
              {episode.title}
            </p>

            <div className="mt-2 flex items-center gap-2.5">
              <div
                className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-white/10"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(ratio * 100)}
                aria-label="Podcast listening progress"
              >
                <span
                  className="block h-full rounded-full bg-[var(--theme-accent)] transition-[width] duration-500"
                  style={{ width: `${Math.max(2, Math.round(ratio * 100))}%` }}
                />
              </div>
              <span className="shrink-0 text-[10.5px] font-semibold text-neutral-400">
                {progressLabel(entry.position, episode.duration) || "Saved episode"}
              </span>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onResume}
                data-podcast-continue-play="true"
                className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[var(--theme-accent)] px-4 py-1.5 text-[12px] font-bold text-[var(--theme-accent-contrast)] shadow-[0_10px_28px_rgba(var(--theme-accent-rgb),0.3)] transition-transform hover:scale-[1.03] active:scale-95 sm:px-5 sm:py-2 sm:text-[13px]"
              >
                {loading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : playing ? (
                  <Pause className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                )}
                {playing ? "Pause" : entry.position > 0 ? "Resume" : "Play episode"}
              </button>
              {durationText && (
                <span className="inline-flex items-center gap-1 text-[11px] text-neutral-400">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  {durationText}
                </span>
              )}
              {episode.podcastShowId && (
                <Link
                  href={`/podcast/${episode.podcastShowId}`}
                  className="ml-auto hidden items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-semibold text-neutral-300 transition-colors hover:bg-white/[0.09] hover:text-white sm:inline-flex"
                >
                  {episode.podcastAuthor || "View podcast"}
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ─── 2. Your Podcasts (followed shows; hide when empty) ──────────────────────

function YourPodcastsShelf({
  podcasts,
  onToggleFollow,
}: {
  podcasts: SavedPodcast[];
  onToggleFollow: (podcast: SavedPodcast) => void;
}) {
  return (
    <section aria-label="Your Podcasts" className="mt-7" data-podcast-followed="true">
      <SectionHeader
        title="Your Podcasts"
        subtitle="Shows you follow. Open any show to see its episodes."
        right={
          <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-semibold text-neutral-400 sm:inline-flex">
            <Heart className="h-3 w-3" aria-hidden="true" />
            {podcasts.length} following
          </span>
        }
      />
      <Shelf>
        {podcasts.map((podcast) => (
          <div
            key={podcast.id}
            className="group relative w-[136px] shrink-0 snap-start rounded-2xl border border-white/[0.06] bg-white/[0.03] p-1.5 transition-all duration-200 hover:border-white/[0.14] hover:bg-white/[0.06] sm:w-[168px] sm:p-2"
          >
            <Link
              href={`/podcast/${podcast.id}`}
              className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)]"
              title={podcast.title}
            >
              <div className="relative aspect-square w-full overflow-hidden rounded-[11px] bg-neutral-800 sm:rounded-xl">
                <PodcastThumb
                  src={podcast.thumbnail}
                  alt={podcast.title}
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                />
                <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/5 opacity-80" />
                <span className="pointer-events-none absolute bottom-2 right-2 flex h-9 w-9 translate-y-1 items-center justify-center rounded-full bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] opacity-0 shadow-lg transition-all group-hover:translate-y-0 group-hover:opacity-100">
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </span>
              </div>
              <div className="min-w-0 px-0.5 pt-1.5">
                <p className="truncate text-[12.5px] font-semibold leading-tight text-white sm:text-[13.5px]">
                  {podcast.title}
                </p>
                <p className="mt-0.5 truncate text-[11px] leading-tight text-neutral-400 sm:text-[11.5px]">
                  {podcast.author || "Podcast"}
                </p>
              </div>
            </Link>
            <button
              type="button"
              onClick={() => onToggleFollow(podcast)}
              aria-pressed={true}
              aria-label={`Unfollow ${podcast.title}`}
              title="Following — tap to unfollow"
              data-podcast-follow-toggle={podcast.id}
              className="absolute right-3 top-3 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/60 text-[var(--theme-accent)] backdrop-blur-md transition-colors hover:bg-black/80 active:scale-95"
            >
              <Check className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
            </button>
          </div>
        ))}
      </Shelf>
    </section>
  );
}

// ─── 3. Recently Played (podcast-only history) ───────────────────────────────

function RecentlyPlayedShelf({
  entries,
  onResume,
}: {
  entries: PodcastProgressEntry[];
  onResume: (entry: PodcastProgressEntry) => void;
}) {
  const { currentTrack, isPlaying } = usePlayer();
  return (
    <section aria-label="Recently Played" className="mt-7" data-podcast-recent="true">
      <SectionHeader
        title="Recently Played"
        subtitle="Podcast episodes you listened to — separate from your song history."
      />
      <Shelf>
        {entries.slice(0, 12).map((entry) => {
          const episode = entry.episode;
          const showTitle = episode.podcastShowTitle || episode.album || episode.artist || "Podcast";
          const active = currentTrack?.id === episode.id;
          const playing = active && isPlaying;
          const episodeNumber = episodeNumberFrom(episode.title);
          return (
            <div
              key={episode.id}
              className={`group relative w-[148px] shrink-0 snap-start rounded-2xl border p-1.5 transition-all duration-200 sm:w-[184px] sm:p-2 ${
                active
                  ? "border-[color-mix(in_srgb,var(--theme-accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--theme-accent)_10%,rgba(255,255,255,0.03))]"
                  : "border-white/[0.06] bg-white/[0.03] hover:border-white/[0.14] hover:bg-white/[0.06]"
              }`}
            >
              <button
                type="button"
                onClick={() => onResume(entry)}
                className="block w-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)]"
                aria-label={playing ? `Pause ${episode.title}` : `Resume ${episode.title}`}
                title={episode.title}
              >
                <div className="relative aspect-square w-full overflow-hidden rounded-[11px] bg-neutral-800 sm:rounded-xl">
                  <PodcastThumb
                    src={episode.coverUrl || episode.podcastShowThumbnail}
                    alt={showTitle}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                  />
                  <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-black/5" />
                  <span className="pointer-events-none absolute left-2 top-2 inline-flex max-w-[calc(100%-16px)] items-center gap-1 rounded-full bg-black/65 px-2 py-1 text-[9.5px] font-bold uppercase tracking-[0.12em] text-white backdrop-blur-md">
                    <PodcastIcon className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{showTitle}</span>
                  </span>
                  {entry.position > 0 && episode.duration > 0 && (
                    <span className="pointer-events-none absolute inset-x-2 bottom-2 h-1 overflow-hidden rounded-full bg-black/50">
                      <span
                        className="block h-full rounded-full bg-[var(--theme-accent)]"
                        style={{ width: `${Math.max(3, Math.round(progressRatio(entry.position, episode.duration) * 100))}%` }}
                      />
                    </span>
                  )}
                  <span
                    className={`pointer-events-none absolute bottom-5 right-2 flex h-9 w-9 items-center justify-center rounded-full bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] shadow-lg transition-all ${
                      active
                        ? "scale-100 opacity-100"
                        : "translate-y-1 opacity-0 group-hover:translate-y-0 group-hover:opacity-100"
                    }`}
                  >
                    {playing ? (
                      <Pause className="h-4 w-4 fill-current" aria-hidden="true" />
                    ) : (
                      <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />
                    )}
                  </span>
                </div>
                <div className="min-w-0 px-0.5 pt-1.5">
                  <p className="line-clamp-2 text-[12px] font-semibold leading-tight text-white sm:text-[13px]">
                    {episode.title}
                  </p>
                  <p className="mt-1 flex items-center gap-1 truncate text-[10.5px] leading-tight text-neutral-400">
                    <PodcastIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="truncate">{showTitle}</span>
                  </p>
                  {(episodeNumber || entry.position > 0) && (
                    <p className="mt-0.5 truncate text-[10px] leading-tight text-neutral-500">
                      {episodeNumber ? `Ep ${episodeNumber}` : "Episode"}
                      {entry.position > 0 ? ` · ${progressLabel(entry.position, episode.duration)}` : ""}
                    </p>
                  )}
                </div>
              </button>
              {episode.podcastShowId && (
                <Link
                  href={`/podcast/${episode.podcastShowId}`}
                  aria-label={`Open ${showTitle}`}
                  title="Open podcast"
                  className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-black/65 text-white backdrop-blur-md transition-colors hover:bg-black/85"
                >
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              )}
            </div>
          );
        })}
      </Shelf>
    </section>
  );
}

// ─── Podcast shelf card (Trending / Recommended / Popular) ───────────────────

function PodcastCard({
  show,
  following,
  onToggleFollow,
  reason,
}: {
  show: PodcastShow;
  following: boolean;
  onToggleFollow: () => void;
  reason?: string;
}) {
  return (
    <div className="group relative w-[136px] shrink-0 snap-start rounded-2xl border border-white/[0.06] bg-white/[0.03] p-1.5 transition-all duration-200 hover:border-white/[0.14] hover:bg-white/[0.06] sm:w-[168px] sm:p-2">
      <Link
        href={`/podcast/${show.browseId}`}
        className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)]"
        title={show.title}
      >
        <div className="relative aspect-square w-full overflow-hidden rounded-[11px] bg-neutral-800 sm:rounded-xl">
          <PodcastThumb
            src={show.thumbnail}
            alt={show.title}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
          />
          <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/5 opacity-80 transition-opacity group-hover:opacity-95" />
          <span className="pointer-events-none absolute bottom-2 right-2 flex h-9 w-9 translate-y-1 items-center justify-center rounded-full bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] opacity-0 shadow-lg transition-all group-hover:translate-y-0 group-hover:opacity-100">
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </span>
        </div>
        <div className="min-w-0 px-0.5 pt-1.5">
          <p className="truncate text-[12.5px] font-semibold leading-tight text-white sm:text-[13.5px]" title={show.title}>
            {show.title}
          </p>
          <p className="mt-0.5 truncate text-[11px] leading-tight text-neutral-400 sm:text-[11.5px]" title={show.author}>
            {show.author || "Podcast"}
          </p>
          {reason && (
            <p className="mt-1 flex items-center gap-1 truncate text-[10px] leading-tight text-[var(--theme-accent)] sm:text-[10.5px]">
              <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{reason}</span>
            </p>
          )}
        </div>
      </Link>
      <button
        type="button"
        onClick={onToggleFollow}
        aria-pressed={following}
        aria-label={following ? `Unfollow ${show.title}` : `Follow ${show.title}`}
        title={following ? "Following — tap to unfollow" : "Follow podcast"}
        data-podcast-follow-toggle={show.browseId}
        className={`absolute right-3 top-3 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border backdrop-blur-md transition-all active:scale-95 ${
          following
            ? "border-white/20 bg-black/70 text-[var(--theme-accent)]"
            : "border-white/15 bg-black/55 text-white hover:bg-black/80"
        }`}
      >
        {following ? (
          <Check className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
        ) : (
          <Plus className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

function PodcastShelfSection({
  id,
  title,
  subtitle,
  shows,
  savedIds,
  onToggleFollow,
  reasonFor,
  right,
  loading,
}: {
  id: string;
  title: string;
  subtitle?: string;
  shows: PodcastShow[];
  savedIds: Set<string>;
  onToggleFollow: (show: PodcastShow) => void;
  reasonFor?: (show: PodcastShow) => string | undefined;
  right?: React.ReactNode;
  loading?: boolean;
}) {
  if (!loading && shows.length === 0) return null;
  return (
    <section aria-label={title} className="mt-7" data-podcast-section={id}>
      <SectionHeader title={title} subtitle={subtitle} right={right} />
      {loading ? (
        <ShelfSkeleton />
      ) : (
        <Shelf>
          {shows.map((show) => (
            <PodcastCard
              key={show.browseId}
              show={show}
              following={savedIds.has(show.browseId)}
              onToggleFollow={() => onToggleFollow(show)}
              reason={reasonFor?.(show)}
            />
          ))}
        </Shelf>
      )}
    </section>
  );
}

// ─── 5. Trending Episodes — two-column catalogue + pagination ────────────────

function EpisodeMeta({
  episode,
}: {
  episode: PodcastEpisodeItem & { episodeNumber?: number | null };
}) {
  const number = episode.episodeNumber ?? episodeNumberFrom(episode.title);
  const durationText = formatEpisodeDuration(episode.duration);
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9.5px] text-neutral-400 sm:gap-x-2.5 sm:text-[10px] lg:mt-1 lg:gap-y-1 lg:text-[11px]">
      {number && (
        <span className="inline-flex items-center gap-1">
          <Hash className="h-3 w-3" aria-hidden="true" />
          Episode {number}
        </span>
      )}
      {durationText && (
        <span className="inline-flex items-center gap-1">
          <Clock className="h-3 w-3" aria-hidden="true" />
          {durationText}
        </span>
      )}
      {episode.meta && (
        <span className="inline-flex min-w-0 items-center gap-1">
          {isDateLikeMeta(episode.meta) ? (
            <CalendarDays className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <Eye className="h-3 w-3 shrink-0" aria-hidden="true" />
          )}
          <span className="truncate">{episode.meta}</span>
        </span>
      )}
    </div>
  );
}

function TrendingEpisodesSection({
  episodes,
  loading,
  onPlay,
}: {
  episodes: PodcastEpisodeItem[];
  loading: boolean;
  onPlay: (episode: PodcastEpisodeItem) => void;
}) {
  const { currentTrack, isPlaying, isResolving } = usePlayer();

  if (!loading && episodes.length === 0) return null;

  return (
    <section
      aria-label="Trending Episodes"
      className="mt-7 scroll-mt-4"
      data-podcast-section="trending-episodes"
    >
      <SectionHeader
        title="Trending Episodes"
        right={
          <Link
            href="/podcast/trending-episodes"
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] font-semibold text-neutral-200 transition-colors hover:bg-white/[0.09] hover:text-white"
          >
            See all
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        }
      />

      {loading ? (
        <div
          className="grid snap-x snap-mandatory grid-flow-col grid-rows-5 auto-cols-[min(82vw,330px)] gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:auto-cols-[280px] lg:grid-flow-row lg:grid-cols-2 lg:grid-rows-none lg:auto-cols-auto lg:gap-2.5 lg:overflow-visible lg:pb-0"
          aria-hidden="true"
          data-podcast-episodes-skeleton="true"
        >
          {Array.from({ length: 8 }).map((_, index) => (
            <div key={index} className="flex items-center gap-2 rounded-xl border border-white/[0.06] bg-white/[0.03] p-2 sm:gap-2.5 sm:rounded-2xl sm:p-2.5 lg:gap-3.5 lg:p-3">
              <div className="h-14 w-14 shrink-0 animate-pulse rounded-lg bg-white/[0.06] sm:h-16 sm:w-16 sm:rounded-xl lg:h-24 lg:w-24 lg:rounded-2xl" />
              <div className="min-w-0 flex-1">
                <div className="h-3 w-4/5 animate-pulse rounded-full bg-white/[0.07] lg:h-3.5" />
                <div className="mt-2 h-2.5 w-2/5 animate-pulse rounded-full bg-white/[0.05] lg:h-3" />
                <div className="mt-2.5 h-2 w-3/5 animate-pulse rounded-full bg-white/[0.04] lg:mt-3 lg:h-2.5" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div
          className="grid snap-x snap-mandatory grid-flow-col grid-rows-5 auto-cols-[min(82vw,330px)] gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:auto-cols-[280px] lg:grid-flow-row lg:grid-cols-2 lg:grid-rows-none lg:auto-cols-auto lg:gap-2.5 lg:overflow-visible lg:pb-0"
          data-podcast-episodes-grid="true"
        >
          {episodes.map((episode) => {
            const track = podcastEpisodeToTrack(episode);
            const active = currentTrack?.id === track.id;
            const playing = active && isPlaying;
            const resolving = active && isResolving;
            const showTitle = episode.showTitle || episode.show || "Podcast";
            const number = episode.episodeNumber ?? episodeNumberFrom(episode.title);
            return (
              <button
                key={episode.videoId}
                type="button"
                onClick={() => onPlay(episode)}
                data-podcast-episode-card={episode.videoId}
                aria-label={playing ? `Pause ${episode.title}` : `Play ${episode.title}`}
                title={episode.title}
                className={`group flex w-full min-w-0 cursor-pointer snap-start items-center gap-2 rounded-xl border p-2 text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] sm:gap-2.5 sm:rounded-2xl sm:p-2.5 lg:gap-3.5 lg:p-3 ${
                  active
                    ? "border-[color-mix(in_srgb,var(--theme-accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--theme-accent)_10%,rgba(255,255,255,0.03))]"
                    : "border-white/[0.06] bg-white/[0.03] hover:border-white/[0.14] hover:bg-white/[0.06]"
                }`}
              >
                <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-neutral-800 ring-1 ring-white/10 sm:h-16 sm:w-16 sm:rounded-xl lg:h-24 lg:w-24 lg:rounded-2xl">
                  <PodcastThumb
                    src={episode.thumbnail || episode.showThumbnail}
                    alt={showTitle}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                  />
                  <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent" />
                </div>

                <div className="min-w-0 flex-1 self-center">
                  <p className="line-clamp-2 text-[11.5px] font-semibold leading-snug text-white sm:text-[12.5px] lg:text-[14.5px]">
                    {episode.title}
                  </p>
                  <p className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-neutral-300 sm:gap-1.5 sm:text-[10.5px] lg:mt-1 lg:text-[12px]">
                    <UserRound className="h-3 w-3 shrink-0 text-[var(--theme-accent)]" aria-hidden="true" />
                    <span className="truncate" title={showTitle}>
                      {showTitle}
                    </span>
                    {episode.author && (
                      <>
                        <span className="text-neutral-600">·</span>
                        <span className="truncate text-neutral-400">{episode.author}</span>
                      </>
                    )}
                  </p>
                  <EpisodeMeta episode={{ ...episode, episodeNumber: number }} />
                </div>

                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center self-center rounded-full transition-all sm:h-8 sm:w-8 lg:h-10 lg:w-10 ${
                    active
                      ? "bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)]"
                      : "bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] opacity-90 group-hover:scale-105 group-hover:opacity-100"
                  }`}
                >
                  {resolving ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : playing ? (
                    <Pause className="h-4 w-4 fill-current" aria-hidden="true" />
                  ) : (
                    <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

// ─── 8. Podcasters (personalized creators) ───────────────────────────────────

function PodcastersSection({ podcasters }: { podcasters: PodcasterSummary[] }) {
  if (podcasters.length === 0) return null;
  return (
    <section aria-label="Podcasters" className="mt-7" data-podcast-section="podcasters">
      <SectionHeader
        title="Podcasters"
        subtitle="Creators behind the shows you follow and listen to, plus voices worth discovering."
        right={
          <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400 sm:inline-flex">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            For you
          </span>
        }
      />
      <Shelf>
        {podcasters.map((podcaster) => (
          <Link
            key={podcaster.name}
            href={`/podcast/podcaster/${encodeURIComponent(podcaster.name)}`}
            title={podcaster.showTitle}
            data-podcaster-card={podcaster.name}
            className="group flex w-[136px] shrink-0 snap-start flex-col items-center rounded-2xl border border-white/[0.06] bg-white/[0.03] px-2.5 pb-3.5 pt-3 text-center transition-all duration-200 hover:border-white/[0.14] hover:bg-white/[0.06] sm:w-[172px] sm:px-3 sm:pb-4 sm:pt-3.5 lg:w-[188px]"
          >
            <span className="relative mb-3 block h-28 w-28 overflow-hidden rounded-full border border-white/10 bg-neutral-800 shadow-lg transition-transform group-hover:scale-[1.04] sm:mb-3 sm:h-32 sm:w-32 lg:h-36 lg:w-36">
              <PodcastThumb
                src={podcaster.thumbnail}
                alt={podcaster.name}
                className="h-full w-full object-cover"
              />
            </span>
            <span className="w-full truncate text-[13px] font-semibold text-white transition-colors group-hover:text-[var(--theme-accent)] sm:text-[13.5px] lg:text-[14px]">
              {podcaster.name}
            </span>
            <span className="mt-1 line-clamp-2 w-full text-[10.5px] leading-snug text-neutral-400 sm:text-[11px]">
              {podcaster.note}
            </span>
          </Link>
        ))}
      </Shelf>
    </section>
  );
}

// ─── 9. Categories ───────────────────────────────────────────────────────────

const CATEGORY_ICONS: Record<PodcastCategoryIcon, React.ComponentType<{ className?: string }>> = {
  news: Newspaper,
  comedy: Smile,
  education: GraduationCap,
  spirituality: Sparkles,
  stories: BookOpen,
  history: Landmark,
  technology: Cpu,
  business: Briefcase,
  health: Heart,
  entertainment: Film,
  religion: Flame,
  motivation: Zap,
};

function CategoriesSection() {
  return (
    <section aria-label="Categories" className="mt-7" data-podcast-section="categories">
      <SectionHeader
        title="Categories"
        subtitle="Browse podcasts by topic."
      />
      <div
        className="grid snap-x snap-mandatory grid-flow-col grid-rows-3 auto-cols-[148px] gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:grid-flow-row sm:auto-cols-auto sm:grid-cols-4 sm:grid-rows-none sm:gap-2.5 sm:overflow-visible sm:pb-0 lg:grid-cols-6"
        data-podcast-categories-grid="true"
      >
        {PODCAST_CATEGORIES.map((category) => {
          const Icon = CATEGORY_ICONS[category.icon];
          return (
            <Link
              key={category.slug}
              href={`/podcast/category/${category.slug}`}
              data-podcast-category={category.slug}
              className="group relative flex min-h-[54px] snap-start items-center gap-2 overflow-hidden rounded-xl border border-white/10 p-2 transition-transform duration-200 hover:scale-[1.015] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] sm:min-h-[68px] sm:gap-2.5 sm:rounded-2xl sm:p-2.5 lg:min-h-[62px]"
              style={{
                background: `linear-gradient(135deg, ${category.from} 0%, ${category.to} 100%)`,
              }}
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 opacity-60"
                style={{
                  background:
                    "radial-gradient(circle at 88% 12%, rgba(255,255,255,0.26), transparent 44%), linear-gradient(180deg, transparent 35%, rgba(0,0,0,0.34) 100%)",
                }}
              />
              <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/20 bg-black/25 text-white shadow-sm backdrop-blur-sm sm:h-9 sm:w-9 sm:rounded-xl">
                <Icon className="h-4 w-4 sm:h-[18px] sm:w-[18px]" />
              </span>
              <span className="relative min-w-0">
                <span className="block truncate font-display text-[12px] font-bold leading-tight text-white sm:text-[13px] lg:text-[13.5px]">
                  {category.title}
                </span>
                <span className="mt-0.5 line-clamp-1 block text-[9.5px] leading-snug text-white/75 sm:line-clamp-2 sm:text-[10px]">
                  {category.subtitle}
                </span>
              </span>
              <ArrowRight
                className="relative ml-auto hidden h-3.5 w-3.5 shrink-0 text-white/70 transition-transform group-hover:translate-x-0.5 group-hover:text-white sm:block"
                aria-hidden="true"
              />
            </Link>
          );
        })}
      </div>
    </section>
  );
}

// ─── Main Podcast page ───────────────────────────────────────────────────────

export function PodcastHubView() {
  const {
    savedPodcasts,
    toggleSavedPodcast,
    lastPlayedPodcast,
    podcastHistory,
    playTrack,
    togglePlay,
    currentTrack,
    offlineIds,
  } = usePlayer();
  const { online, isOnline, isOffline, retry } = useConnectivity();

  const [discovery, setDiscovery] = useState<PodcastDiscoveryResponse | null>(null);
  const [discoverLoading, setDiscoverLoading] = useState(true);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [episodes, setEpisodes] = useState<PodcastEpisodeItem[]>([]);
  const [episodeLoading, setEpisodeLoading] = useState(true);
  const [episodeError, setEpisodeError] = useState<string | null>(null);
  const episodesRequestIdRef = useRef(0);

  const savedIds = useMemo(() => new Set(savedPodcasts.map((podcast) => podcast.id)), [savedPodcasts]);
  const hydratedSavedPodcasts = useMemo(() => {
    if (!discovery) return savedPodcasts;
    const freshThumbs = new Map<string, string>();
    const addShow = (show: PodcastShow) => {
      if (show.browseId && show.thumbnail) freshThumbs.set(show.browseId, show.thumbnail);
    };
    discovery.trending.forEach(addShow);
    discovery.popularIndia.forEach(addShow);
    discovery.recommended.forEach(addShow);
    discovery.podcasters.forEach((podcaster) => (podcaster.shows || []).forEach(addShow));
    return savedPodcasts.map((podcast) => {
      const fresh = freshThumbs.get(podcast.id);
      return fresh ? { ...podcast, thumbnail: fresh } : podcast;
    });
  }, [savedPodcasts, discovery]);
  const savedKey = savedPodcasts.map((podcast) => podcast.id).join(",");
  const historyKey = podcastHistory.map((entry) => entry.episode.id).join(",");
  const lastKey = lastPlayedPodcast
    ? `${lastPlayedPodcast.episode.id}:${lastPlayedPodcast.episode.podcastAuthor || lastPlayedPodcast.episode.artist || ""}`
    : "";

  // Discovery: real YouTube Music podcast searches, personalised by the user's
  // followed shows, podcast history and search queries. Changes after follows.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setDiscoverLoading(true);
    setDiscoverError(null);

    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ discover: "1" });
      if (savedPodcasts.length > 0) {
        params.set(
          "saved",
          savedPodcasts
            .slice(0, 8)
            .map((podcast) => `${podcast.author || ""}::${podcast.title || ""}::${podcast.thumbnail || ""}`)
            .join("|"),
        );
      }
      const recentShows = [
        ...(lastPlayedPodcast ? [lastPlayedPodcast] : []),
        ...podcastHistory,
      ]
        .map((entry) => entry.episode)
        .map(
          (episode) =>
            `${episode.podcastAuthor || episode.artist || ""}::${episode.podcastShowTitle || episode.album || ""}::${episode.podcastShowThumbnail || episode.coverUrl || ""}`,
        )
        .filter((value) => value !== "::");
      if (recentShows.length > 0) params.set("recent", [...new Set(recentShows)].slice(0, 8).join("|"));

      try {
        const queries = JSON.parse(window.localStorage.getItem("shubhu_search_history") || "[]") as unknown;
        if (Array.isArray(queries)) {
          const list = queries.filter((value): value is string => typeof value === "string" && value.trim().length > 0);
          if (list.length > 0) params.set("queries", list.slice(0, 6).join("|"));
        }
      } catch {
        // Search history is optional.
      }

      const language = window.localStorage.getItem("languagePreference");
      if (language) params.set("lang", language);

      // Music taste hints (liked / recent artists) only nudge podcast ranking;
      // they never create a podcast history or Continue Listening entry.
      try {
        const liked = JSON.parse(window.localStorage.getItem("likedSongs") || "[]") as unknown;
        const recent = JSON.parse(window.localStorage.getItem("recentlyPlayed") || "[]") as unknown;
        const hints = [...(Array.isArray(liked) ? liked : []), ...(Array.isArray(recent) ? recent : [])]
          .map((item) => (item && typeof item === "object" ? (item as { artist?: unknown }).artist : null))
          .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
        if (hints.length > 0) params.set("hints", [...new Set(hints)].slice(0, 8).join("|"));
      } catch {
        // Taste hints are optional.
      }

      fetch(`/api/podcast?${params.toString()}`, { cache: "no-store", signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error(`discover_${res.status}`);
          return (await res.json()) as PodcastDiscoveryResponse;
        })
        .then((data) => {
          if (cancelled) return;
          setDiscovery({
            trending: Array.isArray(data.trending) ? data.trending : [],
            popularIndia: Array.isArray(data.popularIndia) ? data.popularIndia : [],
            recommended: Array.isArray(data.recommended) ? data.recommended : [],
            recommendedBasis: data.recommendedBasis === "personal" ? "personal" : "popular",
            podcasters: Array.isArray(data.podcasters) ? data.podcasters : [],
            generatedAt: data.generatedAt || Date.now(),
          });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          if (error instanceof DOMException && error.name === "AbortError") return;
          setDiscoverError("We couldn't load podcast discovery right now. Check your connection and try again.");
        })
        .finally(() => {
          if (!cancelled) setDiscoverLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keys represent the personalisation inputs
  }, [savedKey, historyKey, lastKey, refreshNonce]);

  const loadEpisodes = useCallback(() => {
    const requestId = ++episodesRequestIdRef.current;
    const controller = new AbortController();
    setEpisodeLoading(true);
    setEpisodeError(null);
    fetch("/api/podcast?episodes=1&limit=20", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`episodes_${res.status}`);
        return (await res.json()) as PodcastEpisodePage;
      })
      .then((data) => {
        if (requestId !== episodesRequestIdRef.current) return;
        setEpisodes(Array.isArray(data.items) ? data.items : []);
      })
      .catch((error: unknown) => {
        if (requestId !== episodesRequestIdRef.current) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        setEpisodeError("Couldn't load trending episodes. Please try again.");
      })
      .finally(() => {
        if (requestId === episodesRequestIdRef.current) setEpisodeLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const abort = loadEpisodes();
    return abort;
  }, [loadEpisodes]);

  const handleFollowShow = (show: PodcastShow) => {
    toggleSavedPodcast({
      id: show.browseId,
      title: show.title,
      author: show.author || "",
      thumbnail: show.thumbnail || "",
      episodeCount: 0,
    });
  };

  const handleResumeEntry = (entry: PodcastProgressEntry) => {
    const episode = entry.episode;
    if (currentTrack?.id === episode.id) {
      togglePlay();
      return;
    }
    void playTrack(episode, undefined, {
      appendSimilar: false,
      startSeconds: Math.max(0, entry.position || 0),
      context: "new",
    });
  };

  const handlePlayEpisode = (episode: PodcastEpisodeItem) => {
    const track = podcastEpisodeToTrack(episode);
    if (currentTrack?.id === track.id) {
      togglePlay();
      return;
    }
    void playTrack(track, undefined, { appendSimilar: false, context: "new" });
  };

  const recommendedReason = (show: PodcastShow): string | undefined => {
    if (!discovery || discovery.recommendedBasis !== "personal") return undefined;
    const savedAuthor = savedPodcasts.find(
      (item) => item.author && show.author && item.author.toLowerCase() === show.author.toLowerCase(),
    );
    if (savedAuthor) return "Because you follow this creator";
    const savedTitleMatch = savedPodcasts.find((item) => item.title === show.title);
    if (savedTitleMatch) return "In your podcasts";
    const recentAuthor = podcastHistory.find((entry) => {
      const author = entry.episode.podcastAuthor || entry.episode.artist || "";
      return author && show.author && author.toLowerCase() === show.author.toLowerCase();
    });
    if (recentAuthor) return "Because you listened recently";
    return undefined;
  };

  const savedSet = savedIds;

  return (
    <div
      className="podcast-page relative -mx-4 -mt-4 px-4 pb-6 pt-5 sm:-mx-8 sm:-mt-6 sm:px-8 sm:pb-4 sm:pt-7"
      data-podcast-page="true"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-0 h-[420px] opacity-70"
        style={{
          background:
            "radial-gradient(ellipse 70% 60% at 12% 0%, rgba(var(--theme-accent-rgb), 0.14), transparent 65%), radial-gradient(ellipse 50% 50% at 92% 6%, rgba(var(--theme-accent-rgb), 0.08), transparent 70%)",
        }}
      />

      <div className="relative mx-auto w-full max-w-[1240px]">
        <header className="relative">
          <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.2em] text-[var(--theme-accent)]">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--theme-accent)] shadow-[0_0_10px_rgba(var(--theme-accent-rgb),0.7)]"
            />
            On demand
          </p>
          <div className="mt-1 flex flex-wrap items-end justify-between gap-2 sm:gap-6">
            <h1 className="font-display text-[34px] font-extrabold leading-[1.02] tracking-[-0.025em] text-white sm:text-[44px]">
              Podcasts
            </h1>
            <p className="max-w-[440px] text-[12.5px] leading-relaxed text-neutral-400 sm:text-right sm:text-[13px]">
              Stories, news, spirituality and conversations. Pick up where you left off, or find
              something new.
            </p>
          </div>
        </header>

        {discoverError && (
          <div
            role="alert"
            data-podcast-discover-error="true"
            className="mt-5 flex flex-col items-center gap-3 rounded-2xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-4 text-center sm:flex-row sm:text-left"
          >
            <AlertTriangle className="h-5 w-5 shrink-0 text-rose-300" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-semibold text-rose-100">Couldn&rsquo;t load podcast discovery</p>
              <p className="mt-0.5 text-[12px] leading-snug text-rose-100/70">{discoverError}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                retry();
                setRefreshNonce((value) => value + 1);
              }}
              data-podcast-discover-retry="true"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-4 py-2 text-[12px] font-semibold text-white transition-colors hover:bg-white/[0.14]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        {isOffline && !discovery && (
          <div
            role="alert"
            data-podcast-offline="true"
            className="mt-5 flex flex-col items-center gap-3 rounded-2xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-4 text-center sm:flex-row sm:text-left"
          >
            <AlertTriangle className="h-5 w-5 shrink-0 text-rose-300" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-semibold text-rose-100">You are offline</p>
              <p className="mt-0.5 text-[12px] leading-snug text-rose-100/70">No podcast content available. Tap Retry when you have connectivity.</p>
            </div>
            <button
              type="button"
              onClick={() => retry()}
              data-podcast-offline-retry="true"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-4 py-2 text-[12px] font-semibold text-white transition-colors hover:bg-white/[0.14]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        {/* Downloaded Podcasts — shown when available, hidden when empty */}
        {offlineIds.size > 0 && (
          <section aria-label="Downloaded Podcasts" className="mt-7" data-podcast-downloaded="true">
            <SectionHeader
              title="Downloaded Podcasts"
              subtitle="Episodes saved for offline listening"
            />
            <Shelf>
              {Array.from(offlineIds)
                .map((trackId) => {
                  const track = episodes.find((ep) => ep.videoId === trackId);
                  if (!track) return null;
                  const episode = track;
                  const showTitle = episode.showTitle || episode.show || "Podcast";
                  return (
                    <div
                      key={trackId}
                      className="group relative w-[148px] shrink-0 snap-start rounded-2xl border p-1.5 transition-all duration-200 sm:w-[184px] sm:p-2"
                    >
                      <button
                        type="button"
                        onClick={() => handlePlayEpisode(episode)}
                        className="block w-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)]"
                        aria-label={`Play ${episode.title}`}
                        title={episode.title}
                      >
                        <div className="relative aspect-square w-full overflow-hidden rounded-[11px] bg-neutral-800 sm:rounded-xl">
                          <PodcastThumb
                            src={episode.thumbnail || episode.showThumbnail}
                            alt={showTitle}
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                          />
                          <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-black/5" />
                        </div>
                        <div className="min-w-0 px-0.5 pt-1.5">
                          <p className="line-clamp-2 text-[12px] font-semibold text-white sm:text-[13px]">
                            {episode.title}
                          </p>
                          <p className="mt-1 flex items-center gap-1 truncate text-[10.5px] leading-tight text-neutral-400">
                            <PodcastIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">{showTitle}</span>
                          </p>
                          <p className="mt-0.5 truncate text-[10px] leading-tight text-neutral-500">
                            {"Episode"}
                          </p>
                        </div>
                      </button>
                    </div>
                  );
                })
                .filter(Boolean)}
            </Shelf>
          </section>
        )}

        {/* 1. Continue Listening — hidden until the user plays a podcast episode */}
        {lastPlayedPodcast && (
          <ContinueListeningCard
            entry={lastPlayedPodcast}
            onResume={() => handleResumeEntry(lastPlayedPodcast)}
          />
        )}

        {/* 2. Your Podcasts — followed/saved shows only */}
        {hydratedSavedPodcasts.length > 0 && (
          <YourPodcastsShelf podcasts={hydratedSavedPodcasts} onToggleFollow={(podcast) => toggleSavedPodcast(podcast)} />
        )}

        {/* 3. Recently Played — podcast-only history */}
        {podcastHistory.length > 0 && (
          <RecentlyPlayedShelf entries={podcastHistory} onResume={handleResumeEntry} />
        )}

        {/* 4. Trending Podcasts */}
        <PodcastShelfSection
          id="trending"
          title="Trending Podcasts"
          subtitle="Shows trending across podcast discovery right now."
          shows={discovery?.trending ?? []}
          savedIds={savedSet}
          onToggleFollow={handleFollowShow}
          loading={discoverLoading && !discovery}
          right={
            discovery && discovery.trending.length > 0 ? (
              <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400 sm:inline-flex">
                <TrendingUp className="h-3 w-3" aria-hidden="true" />
                Trending
              </span>
            ) : null
          }
        />

        {/* 5. Trending Episodes — scrollable catalogue with See all */}
        <TrendingEpisodesSection
          episodes={episodes}
          loading={episodeLoading && episodes.length === 0}
          onPlay={handlePlayEpisode}
        />
        {episodeError && episodes.length === 0 && (
          <section className="mt-7" aria-label="Trending Episodes error">
            <SectionHeader title="Trending Episodes" />
            <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-4 text-center sm:flex-row sm:text-left">
              <p className="min-w-0 flex-1 text-[12.5px] text-neutral-300">{episodeError}</p>
              <button
                type="button"
                onClick={() => void loadEpisodes()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-4 py-2 text-[12px] font-semibold text-white transition-colors hover:bg-white/[0.14]"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Retry
              </button>
            </div>
          </section>
        )}

        {/* 6. Recommended For You */}
        <PodcastShelfSection
          id="recommended"
          title="Recommended For You"
          subtitle={
            discovery
              ? discovery.recommendedBasis === "personal"
                ? "Picked from the podcasts you follow and listen to."
                : "Popular podcast picks to get you started — they improve as you listen."
              : "Finding podcasts that match your taste…"
          }
          shows={discovery?.recommended ?? []}
          savedIds={savedSet}
          onToggleFollow={handleFollowShow}
          reasonFor={recommendedReason}
          loading={discoverLoading && !discovery}
          right={
            discovery && discovery.recommended.length > 0 ? (
              <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400 sm:inline-flex">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                {discovery.recommendedBasis === "personal" ? "For you" : "Start here"}
              </span>
            ) : null
          }
        />

        {/* 7. Popular in India */}
        <PodcastShelfSection
          id="popular-india"
          title="Popular in India"
          subtitle="Indian podcasts across news, spirituality, stories, business and entertainment."
          shows={discovery?.popularIndia ?? []}
          savedIds={savedSet}
          onToggleFollow={handleFollowShow}
          loading={discoverLoading && !discovery}
          right={
            discovery && discovery.popularIndia.length > 0 ? (
              <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-400 sm:inline-flex">
                <PodcastIcon className="h-3 w-3" aria-hidden="true" />
                India
              </span>
            ) : null
          }
        />

        {/* 8. Podcasters */}
        <PodcastersSection podcasters={discovery?.podcasters ?? []} />

        {/* 9. Categories */}
        <CategoriesSection />

        <p className="mt-6 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-neutral-500">
          <PodcastIcon className="h-3.5 w-3.5" aria-hidden="true" />
          Continue Listening, followed podcasts and podcast history are saved separately from your
          music library and song history.
        </p>
      </div>
    </div>
  );
}
