"use client";

import React, { useEffect, useState } from "react";
import { ArrowLeft, Podcast, Play, Check, Plus, Download } from "lucide-react";
import { MobileCollectionView, type MobileCollectionMenuItem } from "@/components/mobile/MobileCollectionView";
import { usePlayer } from "@/context/PlayerContext";
import { useDataMode } from "@/hooks/useDataMode";
import { useImageQuality } from "@/hooks/useImageQuality";
import { useDetailBack } from "@/hooks/useDetailBack";
import { TrackRow } from "@/components/TrackRow";
import { DownloadStatusList } from "@/components/DownloadStatusList";
import type { PodcastEpisode, Track } from "@/lib/types";
import { getDefaultArtworkFallbackUrl, getArtworkUrlForRole } from "@/lib/artwork";

interface PodcastData {
  id: string;
  title: string;
  author: string;
  thumbnail: string;
  description?: string;
  episodeCount: number;
  episodes: PodcastEpisode[];
}

function toTrack(episode: PodcastEpisode, show: { id: string; title: string; author: string; thumbnail: string }): Track {
  return {
    id: episode.videoId,
    title: episode.title,
    artist: episode.show || show.author || "Podcast",
    album: episode.show || show.title || "",
    coverUrl: episode.thumbnail || getDefaultArtworkFallbackUrl(),
    duration: episode.duration || 0,
    youtubeId: episode.videoId,
    isPodcast: true,
    podcastShowId: show.id,
    podcastShowTitle: episode.show || show.title,
    podcastShowThumbnail: show.thumbnail || episode.thumbnail || undefined,
    podcastAuthor: show.author || undefined,
    podcastMeta: episode.meta,
  };
}

export function PodcastView({ id }: { id: string }) {
  const { goBack: goDetailBack, label: detailBackLabel } = useDetailBack();
  const { playTrack, downloadTracks, offlineIds, savedPodcasts, toggleSavedPodcast, podcastHistory } = usePlayer();
  const { mode } = useDataMode();
  useImageQuality();
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;
  const [podcast, setPodcast] = useState<PodcastData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setLoading(true);
        setError(null);
        setDownloadNotice(null);
      }
    });

    fetch(`/api/podcast?id=${encodeURIComponent(id)}`)
      .then(async (res) => {
        if (!res.ok) {
          const body: { error?: string } = await res.json().catch(() => ({}));
          throw new Error(body.error || "Failed to load podcast");
        }
        return res.json() as Promise<PodcastData>;
      })
      .then((data) => {
        if (!cancelled) setPodcast(data);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message || "Failed to load podcast");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id]);

  const tracks: Track[] = podcast
    ? podcast.episodes.map((episode) =>
        toTrack(episode, {
          id,
          title: podcast.title,
          author: podcast.author,
          thumbnail: podcast.thumbnail,
        }),
      )
    : [];
  const downloadedCount = tracks.filter((track) => offlineIds.has(track.id)).length;

  const handleDownloadPodcast = async () => {
    if (!podcast || tracks.length === 0) return;
    const result = await downloadTracks(tracks, {
      kind: "podcast",
      id: `podcast:${id}`,
      title: podcast.title,
      index: 0,
      total: tracks.length,
      artworkUrl: podcast.thumbnail || undefined,
      author: podcast.author || undefined,
    });
    if (result.unavailable.length === tracks.length) {
      setDownloadNotice("No episodes in this podcast have a legal download source.");
    } else if (result.added.length > 0) {
      setDownloadNotice(`Downloading ${result.added.length} of ${tracks.length} episodes…`);
    } else {
      setDownloadNotice(
        result.duplicates.length > 0
          ? "Those episodes are already downloaded or queued."
          : "Nothing to download here.",
      );
    }
  };

  const podcastArtwork =
    getArtworkUrlForRole(podcast?.thumbnail || "", "large") || getDefaultArtworkFallbackUrl();
  const isPodcastSaved = savedPodcasts.some((saved) => saved.id === id);

  const togglePodcastInLibrary = () => {
    if (!podcast) return;
    toggleSavedPodcast({
      id,
      title: podcast.title,
      author: podcast.author,
      thumbnail: podcastArtwork,
      episodeCount: podcast.episodes.length,
    });
  };

  const mobileMenuItems: MobileCollectionMenuItem[] = [
    {
      label: "Play all",
      onClick: () => {
        if (tracks.length === 0) return "No episodes to play";
        const saved = podcastHistory.find((entry) => entry.episode.id === tracks[0].id);
        void playTrack(tracks[0], tracks, {
          ...(playOptions ?? {}),
          appendSimilar: false,
          ...(saved ? { startSeconds: Math.max(0, saved.position), context: "continue" } : {}),
        });
      },
    },
    {
      label: isPodcastSaved ? "Following" : "Follow podcast",
      onClick: () => {
        togglePodcastInLibrary();
        return isPodcastSaved ? "Unfollowed podcast" : "Following podcast";
      },
    },
    {
      label: "Download",
      onClick: () => {
        if (!isPodcastSaved) togglePodcastInLibrary();
        return isPodcastSaved
          ? "Download feature coming soon"
          : "Following · Download feature coming soon";
      },
    },
  ];

  const totalMinutes = Math.round(tracks.reduce((sum, track) => sum + (track.duration || 0), 0) / 60);

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-gradient-to-b from-neutral-900 via-neutral-950 to-[var(--background)]">
      {/* Phone: same clean collection layout as playlist pages. */}
      <div className="sm:hidden flex-1 min-h-0 flex flex-col">
        <MobileCollectionView
          title={podcast?.title ?? "Podcast"}
          author={podcast?.author}
          artwork={podcast ? podcastArtwork : null}
          metaLabel="Podcast"
          countLabel="Episode"
          tracks={tracks}
          loading={loading}
          loadingText="Loading podcast…"
          error={error && !podcast ? error : null}
          errorTitle="Could not load podcast"
          errorFallback="Podcast not found"
          errorIcon={<Podcast aria-hidden="true" />}
          hasContent={Boolean(podcast)}
          emptyTitle="No episodes found"
          notice={downloadNotice}
          menuItems={mobileMenuItems}
          secondaryAction={{
            active: isPodcastSaved,
            activeIcon: <Check aria-hidden="true" />,
            inactiveIcon: <Plus aria-hidden="true" />,
            activeLabel: "Unfollow podcast",
            inactiveLabel: "Follow podcast",
            onClick: () => {
              togglePodcastInLibrary();
              return isPodcastSaved ? "Unfollowed podcast" : "Following podcast";
            },
          }}
          onBack={goDetailBack}
          resetKey={id}
        />
      </div>
      <main className="hidden sm:block app-scroll-pad flex-1 overflow-y-auto px-4 sm:px-8 py-4 sm:py-6 scrollbar-thin scrollbar-thumb-neutral-800">
        <button
          type="button"
          onClick={goDetailBack}
          className="inline-flex items-center gap-2 text-sm text-neutral-400 hover:text-white transition-colors mb-3 sm:mb-6 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          {detailBackLabel}
        </button>

        {loading ? (
          <div className="py-24 text-center text-neutral-400">
            <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            <p className="text-xs font-mono">Loading podcast...</p>
          </div>
        ) : error || !podcast ? (
          <div className="py-24 text-center">
            <Podcast className="w-16 h-16 mx-auto mb-4 text-neutral-600" />
            <p className="text-lg font-bold text-white">Could not load podcast</p>
            <p className="text-xs text-neutral-400 mt-1.5">{error || "Podcast not found"}</p>
          </div>
        ) : (
          <div className="space-y-4 sm:space-y-6 animate-in fade-in duration-200">
            <div className="relative flex flex-col sm:flex-row items-center sm:items-end gap-4 sm:gap-6 overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-neutral-800/70 to-neutral-950/40 p-4 shadow-2xl sm:rounded-3xl sm:p-8">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 opacity-30"
                style={{
                  backgroundImage: `url("${getArtworkUrlForRole(podcast.thumbnail, "large") || getDefaultArtworkFallbackUrl()}")`,
                  backgroundSize: "cover",
                  backgroundPosition: "center",
                  filter: "blur(60px) saturate(1.3)",
                }}
              />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[var(--background)] via-[var(--background)]/55 to-transparent" />
              <div className="relative z-10 w-[120px] h-[120px] sm:w-[200px] sm:h-[200px] rounded-lg overflow-hidden shadow-2xl shrink-0 bg-neutral-800">
                {podcast.thumbnail ? (
                  <img
                    src={getArtworkUrlForRole(podcast.thumbnail, "large")}
                    alt={podcast.title}
                    crossOrigin="anonymous"
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    decoding="async"
                    onError={(e) => {
                      e.currentTarget.src = getDefaultArtworkFallbackUrl();
                    }}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center">
                    <Podcast className="w-20 h-20 text-neutral-600" />
                  </div>
                )}
              </div>

              <div className="relative z-10 min-w-0 flex-1 text-center sm:text-left">
                <p className="text-[10px] sm:text-xs uppercase font-bold tracking-wider text-emerald-400 font-mono">Podcast</p>
                <h1 className="font-display text-3xl sm:text-5xl font-bold text-white mt-1 mb-1.5 sm:mb-2 tracking-tight break-words leading-tight line-clamp-2">
                  {podcast.title}
                </h1>
                <p className="text-sm text-neutral-300">
                  <span className="font-semibold text-white">{podcast.author}</span>
                  <span> • </span>
                  <span>{tracks.length} episodes</span>
                  {totalMinutes > 0 && (
                    <>
                      <span> • </span>
                      <span>{totalMinutes} min</span>
                    </>
                  )}
                </p>
                {podcast.description && (
                  <p className="text-xs sm:text-sm text-neutral-400 mt-2 line-clamp-3 max-w-2xl mx-auto sm:mx-0">
                    {podcast.description}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-3 sm:gap-4">
              {tracks.length > 0 && (
                <>
                  <button
                    onClick={() => {
                      const saved = podcastHistory.find((entry) => entry.episode.id === tracks[0].id);
                      if (saved) {
                        void playTrack(tracks[0], tracks, { ...(playOptions ?? {}), appendSimilar: false, startSeconds: Math.max(0, saved.position), context: "continue" });
                      } else {
                        void playTrack(tracks[0], tracks, { ...(playOptions ?? {}), appendSimilar: false });
                      }
                    }}
                    className="w-14 h-14 rounded-full bg-emerald-500 text-black flex items-center justify-center hover:scale-105 active:scale-95 transition-all shadow-xl shadow-emerald-500/20 cursor-pointer"
                    title="Play podcast"
                    aria-label="Play podcast"
                  >
                    <Play className="w-6 h-6 fill-black ml-0.5" />
                  </button>
                </>
              )}
              <button
                onClick={togglePodcastInLibrary}
                className={`flex h-11 w-11 items-center justify-center rounded-full border transition-all cursor-pointer active:scale-95 ${isPodcastSaved ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300" : "border-white/10 bg-neutral-900 text-neutral-300 hover:border-white/20 hover:text-white"}`}
                title={isPodcastSaved ? "Following — tap to unfollow" : "Follow podcast"}
                aria-label={isPodcastSaved ? "Unfollow podcast" : "Follow podcast"}
                aria-pressed={isPodcastSaved}
              >
                {isPodcastSaved ? <Check className="w-[18px] h-[18px]" /> : <Plus className="w-[18px] h-[18px]" />}
              </button>
              {tracks.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleDownloadPodcast()}
                  className="ml-auto w-11 h-11 shrink-0 rounded-full border border-white/15 bg-neutral-900/70 text-neutral-300 flex items-center justify-center hover:border-emerald-400/50 hover:bg-emerald-500/10 hover:text-emerald-300 active:scale-95 active:bg-emerald-500/20 transition-all cursor-pointer"
                  title="Download episodes"
                  aria-label="Download episodes"
                >
                  <Download className="w-5 h-5" />
                </button>
              )}
            </div>
            {downloadNotice && <p className="text-xs text-emerald-300">{downloadNotice}</p>}
            <p className="text-[11px] text-neutral-500">
              {downloadedCount}/{tracks.length} episodes downloaded on this device
            </p>

            <div className="bg-neutral-950/40 rounded-2xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
              {tracks.length === 0 ? (
                <div className="py-16 text-center text-neutral-500">
                  <Podcast className="w-12 h-12 mx-auto mb-3 opacity-30" />
                  <p className="text-base font-semibold text-neutral-300">No episodes found</p>
                </div>
              ) : (
                tracks.map((track, index) => (
                  <TrackRow key={track.id} track={track} index={index} queue={tracks} />
                ))
              )}
            </div>
            <DownloadStatusList tracks={tracks} />
          </div>
        )}
      </main>
    </div>
  );
}
