"use client";

/**
 * One Replay period as a routed collection page: banner artwork with the
 * period name and date range on it, the four actions (play all, shuffle,
 * add to library, download) and the top songs as a normal track list.
 *
 * It is a real route under the app shell, so the phone back control follows
 * browser history exactly like the album/playlist pages do. Playback, shuffling
 * and downloads all delegate to the shared PlayerContext; the library action
 * writes a normal playlist through the existing `/api/library` contract.
 */

import React, { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, Download, History, Play, Plus } from "lucide-react";
import { AnimatedShuffle } from "@/components/animations/MotionIcons";
import { TrackRow } from "@/components/TrackRow";
import { DownloadStatusList } from "@/components/DownloadStatusList";
import { MobileCollectionView, type MobileCollectionMenuItem } from "@/components/mobile/MobileCollectionView";
import { usePlayer } from "@/context/PlayerContext";
import { useDataMode } from "@/hooks/useDataMode";
import { useDetailBack } from "@/hooks/useDetailBack";
import { useImageQuality } from "@/hooks/useImageQuality";
import { getTrackArtworkFallbackUrl, getTrackArtworkUrl } from "@/lib/artwork";
import type { Track } from "@/lib/types";
import {
  parseReplayId,
  replayTrackToTrack,
  type ReplayCard,
} from "@/lib/replay";

const BANNER_WASH =
  "linear-gradient(180deg, rgba(0,0,0,0) 22%, rgba(0,0,0,0.18) 46%, rgba(var(--theme-accent-rgb), 0.94) 100%)";

export function ReplayView({ id }: { id: string }) {
  const { goBack, label: backLabel } = useDetailBack();
  const {
    user,
    playTrack,
    playShuffledQueue,
    isShuffle,
    playlists,
    refreshLibrary,
    downloadTracks,
  } = usePlayer();
  const { mode } = useDataMode();
  useImageQuality();

  const kind = parseReplayId(id)?.kind ?? null;
  const identity = user?.id ?? null;
  const guest = Boolean(identity) && !user?.email;

  const [card, setCard] = useState<ReplayCard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!kind || !identity) {
      queueMicrotask(() => {
        if (!cancelled) {
          setLoading(Boolean(kind));
          if (!kind) setError("Unknown replay");
        }
      });
      return () => {
        cancelled = true;
      };
    }

    const params = new URLSearchParams({ period: kind });
    if (guest) params.set("user_id", identity);

    queueMicrotask(() => {
      if (!cancelled) {
        setLoading(true);
        setError(null);
      }
    });

    fetch(`/api/replay?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("Failed to load replay"))))
      .then((data: { periods?: ReplayCard[] }) => {
        if (cancelled) return;
        const match = (data.periods ?? []).find((item) => item.id === id) ?? null;
        setCard(match);
        if (!match) setError("This replay isn't available");
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message || "Failed to load replay");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, kind, identity, guest]);

  const tracks = useMemo<Track[]>(
    () => (card?.tracks ?? []).map(replayTrackToTrack),
    [card],
  );
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;

  const artwork = useMemo(() => {
    const top = card?.tracks[0];
    if (!top) return getTrackArtworkFallbackUrl(null);
    return getTrackArtworkUrl(
      { youtubeId: top.youtube_id, coverUrl: top.cover_url },
      "hq",
      mode,
      "large",
    );
  }, [card, mode]);

  const savedReplayPlaylist = useMemo(
    () => (card ? playlists.find((pl) => pl.name === card.label) : undefined),
    [card, playlists],
  );
  const inLibrary = justSaved || Boolean(savedReplayPlaylist);
  const { deletePlaylist } = usePlayer();

  /** Library action reuses the normal playlists table through /api/library. */
  const handleAddToLibrary = async () => {
    if (!card || !identity || adding) return;
    if (inLibrary) {
      setNotice("Already in your library");
      return;
    }
    setAdding(true);
    setNotice(null);
    try {
      const res = await fetch("/api/library", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_playlist_with_tracks",
          userId: identity,
          playlistName: card.label,
          playlistDescription: `${card.range_label} · Replay`,
          coverUrl: artwork,
          tracks,
        }),
      });
      if (!res.ok) {
        const body: { error?: string } = await res.json().catch(() => ({}));
        setNotice(body.error || "Couldn't add to library");
        return;
      }
      setJustSaved(true);
      setNotice("Added to your library");
      await refreshLibrary();
    } catch {
      setNotice("Couldn't add to library");
    } finally {
      setAdding(false);
    }
  };

  const handleToggleLibrary = async (): Promise<string> => {
    if (savedReplayPlaylist) {
      await deletePlaylist(savedReplayPlaylist.id);
      await refreshLibrary();
      setJustSaved(false);
      setNotice("Removed from library");
      return "Removed from library";
    }
    await handleAddToLibrary();
    return "Added to library";
  };

  // Download is a placeholder for now: save the replay, then show the note.
  const handleDownloadFeature = async (): Promise<string> => {
    if (card && !inLibrary) await handleAddToLibrary();
    return "Download feature coming soon";
  };

  const handleDownload = async () => {
    if (!card || tracks.length === 0) return;
    const result = await downloadTracks(tracks, {
      kind: "playlist",
      id: `replay:${card.id}`,
      title: card.label,
      index: 0,
      total: tracks.length,
      artworkUrl: artwork,
      author: card.range_label,
      description: card.so_far ? `${card.range_label} · so far` : card.range_label,
    });
    if (result.unavailable.length === tracks.length) {
      setNotice("No songs in this replay have a legal download source.");
    } else if (result.added.length > 0) {
      setNotice(`Downloading ${result.added.length} of ${tracks.length} songs…`);
    } else {
      setNotice(
        result.duplicates.length > 0
          ? "Those songs are already downloaded or queued."
          : "Nothing to download here.",
      );
    }
  };

  const mobileMenuItems: MobileCollectionMenuItem[] = [
    {
      label: "Play all",
      onClick: () => {
        if (tracks.length > 0) void playTrack(tracks[0], tracks, playOptions);
      },
    },
    {
      label: "Shuffle play",
      onClick: () => {
        if (tracks.length > 0) void playShuffledQueue(tracks);
      },
    },
    {
      label: savedReplayPlaylist ? "Remove from library" : adding ? "Adding…" : "Add to library",
      onClick: handleToggleLibrary,
    },
    {
      label: "Download",
      onClick: handleDownloadFeature,
    },
  ];

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-gradient-to-b from-neutral-900 via-neutral-950 to-[var(--background)]">
      {/* Phone: same collection look as playlist/album pages. */}
      <div className="sm:hidden flex-1 min-h-0 flex flex-col">
        <MobileCollectionView
          title={card?.label ?? "Replay"}
          author={card?.range_label}
          artwork={card ? artwork : null}
          metaLabel="Replay"
          tracks={tracks}
          loading={loading}
          loadingText="Loading replay…"
          error={error && !card ? error : null}
          errorTitle="Replay not available"
          errorFallback="Nothing to show here"
          errorIcon={<History aria-hidden="true" />}
          hasContent={Boolean(card)}
          emptyTitle="Not enough plays in this period yet"
          notice={notice}
          menuItems={mobileMenuItems}
          secondaryAction={{
            active: inLibrary,
            activeIcon: <Check aria-hidden="true" />,
            inactiveIcon: <Plus aria-hidden="true" />,
            activeLabel: "Remove from library",
            inactiveLabel: "Add to library",
            onClick: handleToggleLibrary,
          }}
          onBack={goBack}
          resetKey={id}
        />
      </div>
      <main className="hidden sm:block app-scroll-pad flex-1 overflow-y-auto px-4 sm:px-8 py-4 sm:py-6 scrollbar-thin scrollbar-thumb-neutral-800">
        <button
          type="button"
          onClick={goBack}
          // min-h-11 keeps the tap target at 44px on a phone without changing
          // how compact the row looks.
          className="mb-3 inline-flex min-h-11 items-center gap-2 px-1 -mx-1 text-sm text-neutral-400 transition-colors hover:text-white sm:mb-6 cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          {backLabel}
        </button>

        {loading ? (
          <div className="py-24 text-center text-neutral-400">
            <div
              className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-2 border-t-transparent"
              style={{ borderColor: "var(--theme-accent)", borderTopColor: "transparent" }}
            />
            <p className="text-xs font-mono">Loading replay…</p>
          </div>
        ) : error || !card ? (
          <div className="py-24 text-center">
            <History className="mx-auto mb-4 h-16 w-16 text-neutral-600" />
            <p className="text-lg font-bold text-white">Replay not available</p>
            <p className="mt-1.5 text-xs text-neutral-400">{error || "Nothing to show here"}</p>
          </div>
        ) : (
          <div className="space-y-4 animate-in fade-in duration-200 sm:space-y-6">
            {/* Banner: artwork with the period's own name and range on it. */}
            <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-neutral-900 shadow-2xl sm:rounded-3xl">
              <div className="relative aspect-[4/3] sm:aspect-[2.6/1]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={artwork}
                  alt={card.label}
                  referrerPolicy="no-referrer"
                  loading="eager"
                  decoding="async"
                  onError={(event) => {
                    event.currentTarget.src = getTrackArtworkFallbackUrl(null);
                  }}
                  className="absolute inset-0 h-full w-full object-cover"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{ background: BANNER_WASH }}
                />
                <div className="absolute inset-x-0 bottom-0 p-4 sm:p-8">
                  <p
                    className="text-[10px] font-semibold uppercase tracking-[0.22em]"
                    style={{ color: "color-mix(in oklab, var(--theme-accent-contrast) 72%, transparent)" }}
                  >
                    Replay
                  </p>
                  <h1
                    className="mt-1 line-clamp-2 break-words font-display text-[28px] font-bold leading-[1.05] tracking-tight sm:text-5xl"
                    style={{ color: "var(--theme-accent-contrast)" }}
                  >
                    {card.label}
                  </h1>
                  <p
                    className="mt-1.5 text-xs sm:text-sm"
                    style={{ color: "color-mix(in oklab, var(--theme-accent-contrast) 84%, transparent)" }}
                  >
                    {card.range_label}
                    {card.so_far ? " · so far" : ""} · {card.unique_tracks} songs
                  </p>
                </div>
              </div>
            </div>

            {/* Play all, shuffle, library, download */}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  if (tracks.length > 0) void playTrack(tracks[0], tracks, playOptions);
                }}
                disabled={tracks.length === 0}
                aria-label="Play all"
                title="Play all"
                className="flex h-14 w-14 items-center justify-center rounded-full shadow-xl transition-transform hover:scale-105 active:scale-95 disabled:opacity-50"
                style={{
                  backgroundColor: "var(--theme-accent)",
                  color: "var(--theme-accent-contrast)",
                }}
              >
                <Play className="ml-0.5 h-6 w-6 fill-current" />
              </button>

              <button
                type="button"
                onClick={() => {
                  if (tracks.length > 0) void playShuffledQueue(tracks);
                }}
                disabled={tracks.length === 0}
                aria-pressed={isShuffle}
                aria-label="Shuffle play"
                title="Shuffle play"
                className="flex h-11 w-11 items-center justify-center rounded-full border transition-all hover:scale-105 active:scale-95 disabled:opacity-50"
                style={
                  isShuffle
                    ? {
                        borderColor: "color-mix(in oklab, var(--theme-accent) 60%, transparent)",
                        backgroundColor: "color-mix(in oklab, var(--theme-accent) 15%, transparent)",
                        color: "var(--theme-accent-strong)",
                      }
                    : {
                        borderColor: "var(--theme-border)",
                        backgroundColor: "rgba(23,23,23,0.9)",
                        color: "#d4d4d4",
                      }
                }
              >
                <AnimatedShuffle active={isShuffle} className="h-5 w-5" />
              </button>

              <button
                type="button"
                onClick={() => void handleAddToLibrary()}
                disabled={adding}
                aria-pressed={inLibrary}
                title={inLibrary ? "Already in your library" : "Add to library"}
                className="inline-flex h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition-all active:scale-95 disabled:opacity-60"
                style={
                  inLibrary
                    ? {
                        borderColor: "color-mix(in oklab, var(--theme-accent) 60%, transparent)",
                        backgroundColor: "color-mix(in oklab, var(--theme-accent) 15%, transparent)",
                        color: "var(--theme-accent-strong)",
                      }
                    : {
                        borderColor: "var(--theme-border)",
                        backgroundColor: "rgba(23,23,23,0.9)",
                        color: "#e5e5e5",
                      }
                }
              >
                {inLibrary ? <Check className="h-[18px] w-[18px]" /> : <Plus className="h-[18px] w-[18px]" />}
                {inLibrary ? "In your library" : adding ? "Adding…" : "Add to library"}
              </button>

              <button
                type="button"
                onClick={() => void handleDownload()}
                disabled={tracks.length === 0}
                aria-label="Download replay"
                title="Download"
                className="ml-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-full border transition-all active:scale-95 disabled:opacity-50"
                style={{
                  borderColor: "var(--theme-border)",
                  backgroundColor: "rgba(23,23,23,0.9)",
                  color: "#d4d4d4",
                }}
              >
                <Download className="h-5 w-5" />
              </button>
            </div>

            {notice && (
              <p className="text-xs" style={{ color: "var(--theme-accent-strong)" }}>
                {notice}
              </p>
            )}

            <div className="rounded-2xl border border-neutral-900/60 bg-neutral-950/40 p-2 divide-y divide-neutral-900">
              {tracks.length === 0 ? (
                <p className="py-12 text-center text-sm text-neutral-400">
                  Not enough plays in this period yet.
                </p>
              ) : (
                tracks.map((track, index) => (
                  <TrackRow
                    key={`${track.id}-${index}`}
                    track={track}
                    index={index}
                    queue={tracks}
                    eagerArtwork
                    variant={index}
                  />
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
