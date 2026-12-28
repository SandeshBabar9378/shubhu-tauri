"use client";
import { downloadManager } from "@/lib/downloadManager";
import { useOfflineCollection, useCollectionManifest } from "@/components/OfflineCollection";
import { useConnectivity } from "@/lib/connectivity";
import { CollectionDownloadButton } from "@/components/DownloadIndicator";

import React, { useEffect, useState } from "react";
import Link from "@/lib/appRouter";
import { useRouter } from "@/lib/appRouter";
import { ArrowLeft, ListMusic, Play, Plus, Check, MoreVertical, X, Mic2, Share2 } from "lucide-react";
import { AnimatedShuffle } from "@/components/animations/MotionIcons";
import { usePlayer } from "@/context/PlayerContext";
import { useDataMode } from "@/hooks/useDataMode";
import { useImageQuality } from "@/hooks/useImageQuality";
import { useDetailBack } from "@/hooks/useDetailBack";
import { MobilePlaylistView } from "@/components/mobile/MobilePlaylistView";
import { TrackRow } from "@/components/TrackRow";
import { DownloadStatusList } from "@/components/DownloadStatusList";
import { Track, SavedPlaylist } from "@/lib/types";
import { getDefaultArtworkFallbackUrl, getArtworkUrlForRole } from "@/lib/artwork";
import { DOWNLOAD_TEST_NOTE, isDownloadTestPlaylistId } from "@/lib/testDownloadProvider";
import { requestArtistPageAdd } from "@/lib/artistPageClient";
import { SharePlaylistDialog } from "@/components/playlist/SharePlaylistDialog";

interface PlaylistTrack {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  thumbnail: string;
  duration: number;
}

interface PlaylistData {
  id: string;
  title: string;
  author: string;
  thumbnail: string;
  trackCount: number;
  tracks: PlaylistTrack[];
  isOwner?: boolean;
  shareMode?: string | null;
  shareToken?: string | null;
}

function toTrack(item: PlaylistTrack): Track {
  return {
    id: item.videoId,
    title: item.title,
    artist: item.artist,
    album: item.album,
    coverUrl: item.thumbnail || getDefaultArtworkFallbackUrl(),
    duration: item.duration || 0,
    youtubeId: item.videoId,
  };
}

export function PlaylistView({ id }: { id: string }) {
  const { isOffline } = useConnectivity();
  const collectionId = `playlist:${id}`;
  const router = useRouter();
  const { goBack: goDetailBack, label: detailBackLabel } = useDetailBack();
  const {
    user,
    playTrack,
    playShuffledQueue,
    isShuffle,
    savedPlaylists,
    toggleSavedPlaylist,
    downloadTestPlaylist,
    hideDownloadTestPlaylist,
    offlineIds, downloadCollections, downloadRecords, downloadOnline, deleteCollectionDownloads, downloadJobs,
  } = usePlayer();
  const { mode } = useDataMode();
  // Header artwork follows the large tier; the hook re-renders on a change.
  useImageQuality();
  const playOptions = isOffline || mode === "low" ? { appendSimilar: false } : undefined;
  const [onlinePlaylist, setPlaylist] = useState<PlaylistData | null>(null);
  const [onlineLoading, setLoading] = useState(true);
  const [onlineError, setError] = useState<string | null>(null);
  const [showHeaderMenu, setShowHeaderMenu] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);
  const isTestPlaylist = isDownloadTestPlaylistId(id);

  const local = useOfflineCollection(collectionId);
  const playlist = isOffline
    ? local.collection ? ({ id, title: local.collection.name, author: local.collection.author ?? "", thumbnail: local.artwork, trackCount: local.availableTracks.length, tracks: [] } as PlaylistData) : null
    : onlinePlaylist;
  const loading = !isOffline && onlineLoading;
  const error = isOffline ? null : onlineError;

  useEffect(() => {
    if (isOffline) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setLoading(true);
        setError(null);
        setDownloadNotice(null);
      }
    });

    if (isTestPlaylist) {
      const tracks = downloadTestPlaylist.tracks || [];
      queueMicrotask(() => {
        if (!cancelled) {
          setPlaylist({
            id,
            title: downloadTestPlaylist.name,
            author: "Temporary test provider",
            thumbnail: downloadTestPlaylist.coverUrl || getDefaultArtworkFallbackUrl(),
            trackCount: tracks.length,
            tracks: tracks.map((track) => ({
              videoId: track.id,
              title: track.title,
              artist: track.artist,
              album: track.album,
              thumbnail: track.coverUrl,
              duration: track.duration,
            })),
          });
          setLoading(false);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    // Playlists made inside the app (`pl_…`) live in our database, not in the
    // YouTube browse proxy, so visitors opening one from a public artist page
    // need the local read endpoint. Everything else keeps using the proxy.
    const endpoint = id.startsWith("pl_")
      ? `/api/user-playlist?id=${encodeURIComponent(id)}&userId=${encodeURIComponent(user?.id ?? "")}`
      : `/api/playlist?id=${encodeURIComponent(id)}`;

    fetch(endpoint)
      .then(async (res) => {
        if (!res.ok) {
          const body: { error?: string } = await res.json().catch(() => ({}));
          throw new Error(body.error || "Failed to load playlist");
        }
        return res.json() as Promise<PlaylistData>;
      })
      .then((data) => {
        if (!cancelled) setPlaylist(data);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message || "Failed to load playlist");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, isTestPlaylist, downloadTestPlaylist, user?.id, isOffline]);

  const localCollection = downloadCollections.find(c=>c.id==="playlist:"+id);
  const playableIds = new Set(downloadRecords.filter(r => r.playable !== false).map(r=>r.id));
  // Test fixtures keep their original Track fields (catalogue/API rows are lossy).
  const tracks: Track[] = isOffline ? local.availableTracks : isTestPlaylist
    ? downloadTestPlaylist.tracks ?? []
    : playlist
      ? playlist.tracks.map(toTrack).filter(t=>downloadOnline||playableIds.has(t.id))
      : [];
  const downloadGroup = { kind: "playlist", id: collectionId, title: playlist?.title ?? "Playlist", author: playlist?.author, artworkUrl: playlist?.thumbnail } as const;
  useCollectionManifest(downloadGroup, tracks, !isOffline && !loading && Boolean(playlist?.id === id));
  const isSaved = savedPlaylists.some((p) => p.id === id);

  const savedPlaylistPayload: SavedPlaylist | null = playlist
    ? {
        id: playlist.id,
        title: playlist.title,
        author: playlist.author,
        thumbnail: playlist.thumbnail,
        trackCount: playlist.trackCount || tracks.length,
      }
    : null;

  const handleToggleSave = () => {
    if (savedPlaylistPayload) toggleSavedPlaylist(savedPlaylistPayload);
    setShowHeaderMenu(false);
  };

  // The global handler owns sign-in / page creation / the actual POST.
  const handleAddToArtistPage = () => {
    if (!playlist || isTestPlaylist) return;
    requestArtistPageAdd({
      section: "playlists",
      item: {
        id: playlist.id,
        title: playlist.title,
        author: playlist.author,
        coverUrl: getArtworkUrlForRole(playlist.thumbnail, "large") || undefined,
        trackCount: playlist.trackCount || tracks.length,
      },
    });
    setShowHeaderMenu(false);
  };

  const downloadedCount = tracks.filter((track) => offlineIds.has(track.id)).length;





  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-gradient-to-b from-neutral-900 via-neutral-950 to-[var(--background)]">
      {/* Phone layout: same look as the phone "Top songs" page. Desktop stays below. */}
      <div className="sm:hidden flex-1 min-h-0 flex flex-col">
        <MobilePlaylistView
          playlist={playlist}
          tracks={tracks}
          offline={isOffline}
          loading={loading}
          error={error}
          isSaved={isSaved}
          isTestPlaylist={isTestPlaylist}
          notice={downloadNotice}
          onBack={goDetailBack}
          onToggleSave={handleToggleSave}
          onShare={() => setShareOpen(true)}
          onAddToArtistPage={handleAddToArtistPage}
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
              <p className="text-xs font-mono">Loading playlist...</p>
            </div>
          ) : error || !playlist ? (
            <div className="py-24 text-center">
              <ListMusic className="w-16 h-16 mx-auto mb-4 text-neutral-600" />
              <p className="text-lg font-bold text-white">Could not load playlist</p>
              <p className="text-xs text-neutral-400 mt-1.5">{error || "Playlist not found"}</p>
            </div>
          ) : (
            <div className="space-y-4 sm:space-y-6 animate-in fade-in duration-200">
              {/* Playlist header */}
              <div className="relative flex flex-col sm:flex-row items-center sm:items-end gap-4 sm:gap-6 overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-neutral-800/70 to-neutral-950/40 p-4 shadow-2xl sm:rounded-3xl sm:p-8">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 opacity-30"
                  style={{
                    backgroundImage: `url("${getArtworkUrlForRole(playlist.thumbnail, "large") || getDefaultArtworkFallbackUrl()}")`,
                    backgroundSize: "cover",
                    backgroundPosition: "center",
                    filter: "blur(60px) saturate(1.3)",
                  }}
                />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[var(--background)] via-[var(--background)]/55 to-transparent" />
                <div className="relative w-[120px] h-[120px] sm:w-[200px] sm:h-[200px] rounded-lg overflow-hidden shadow-2xl shrink-0 bg-neutral-800">
                  {playlist.thumbnail ? (
                    <img
                      src={getArtworkUrlForRole(playlist.thumbnail, "large")}
                      alt={playlist.title}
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
                      <ListMusic className="w-20 h-20 text-neutral-600" />
                    </div>
                  )}
                </div>

                <div className="relative z-10 min-w-0 flex-1 text-center sm:text-left">
                  <p className="text-[10px] sm:text-xs uppercase font-bold tracking-wider text-emerald-400 font-mono">
                    PLAYLIST{isTestPlaylist ? " • TEMPORARY TEST" : ""}
                  </p>
                  <h1 className="font-display text-3xl sm:text-5xl font-bold text-white mt-1 mb-1.5 sm:mb-2 tracking-tight break-words leading-tight line-clamp-2">
                    {playlist.title}
                  </h1>
                  <p className="text-sm text-neutral-300 flex items-center justify-center sm:justify-start gap-2">
                    <span className="font-semibold text-white">{playlist.author}</span>
                    <span>•</span>
                    <span>{playlist.trackCount || tracks.length} songs</span>
                  </p>
                  {isTestPlaylist && (
                    <div className="sm:hidden mt-3 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-left">
                      <p className="text-[11px] leading-snug text-amber-200">{DOWNLOAD_TEST_NOTE}</p>
                      <div className="mt-2 flex flex-wrap gap-3 text-[11px]">
                        <Link href="/album/download-test-samples" className="text-emerald-300 underline">
                          Open test album
                        </Link>
                        <button
                          onClick={() => {
                            hideDownloadTestPlaylist();
                            router.push("/");
                          }}
                          className="inline-flex items-center gap-1 text-neutral-300 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                          Hide test playlist
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Header three-dot menu: tap on phones, hover/click on desktop */}
                <div className="absolute right-3 top-3 z-20 sm:right-4 sm:top-4">
                  <button
                    onClick={() => setShowHeaderMenu((value) => !value)}
                    className="p-2 text-neutral-400 hover:text-white transition-colors cursor-pointer rounded-full hover:bg-white/10"
                    title="More options"
                  >
                    <MoreVertical className="w-5 h-5" />
                  </button>
                  {showHeaderMenu && (
                    <>
                      <div
                        className="fixed inset-0 z-30"
                        onClick={() => setShowHeaderMenu(false)}
                      />
                      <div className="fixed inset-x-0 bottom-0 z-40 flex flex-col rounded-t-2xl border-t border-neutral-800 bg-neutral-950 p-2 pb-[max(12px,env(safe-area-inset-bottom))] text-sm text-neutral-200 shadow-2xl sm:inset-x-auto sm:bottom-auto sm:right-8 sm:top-24 sm:w-56 sm:rounded-xl sm:border sm:p-1 sm:text-xs">
                        <button
                          onClick={handleToggleSave}
                          className="flex min-h-11 w-full items-center gap-2 rounded px-2 text-left hover:bg-neutral-800 cursor-pointer sm:min-h-0 sm:py-1.5"
                        >
                          {isSaved ? (
                            <>
                              <Check className="w-4 h-4" />
                              Remove from library
                            </>
                          ) : (
                            <>
                              <Plus className="w-4 h-4" />
                              Save playlist
                            </>
                          )}
                        </button>
                        {playlist.isOwner && !isTestPlaylist && (
                          <button
                            onClick={() => {
                              setShowHeaderMenu(false);
                              setShareOpen(true);
                            }}
                            className="flex min-h-11 w-full items-center gap-2 rounded px-2 text-left hover:bg-neutral-800 cursor-pointer sm:min-h-0 sm:py-1.5"
                          >
                            <Share2 className="w-4 h-4" />
                            Share playlist
                          </button>
                        )}
                        {!isTestPlaylist && (
                          <button
                            onClick={handleAddToArtistPage}
                            className="flex min-h-11 w-full items-center gap-2 rounded px-2 text-left hover:bg-neutral-800 cursor-pointer sm:min-h-0 sm:py-1.5"
                          >
                            <Mic2 className="w-4 h-4" />
                            Add to artist page
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Play, Shuffle, Save and Download actions */}
              <div className="flex items-center gap-3 sm:gap-4">
                {tracks.length > 0 && (
                  <>
                    <button
                      onClick={() => playTrack(tracks[0], tracks, playOptions)}
                      className="w-14 h-14 rounded-full bg-emerald-500 text-black flex items-center justify-center hover:scale-105 active:scale-95 transition-all shadow-xl shadow-emerald-500/20 cursor-pointer"
                      title="Play Playlist"
                      aria-label="Play Playlist"
                    >
                      <Play className="w-6 h-6 fill-black ml-0.5" />
                    </button>
                    <button
                      onClick={() => void playShuffledQueue(tracks)}
                      aria-pressed={isShuffle}
                      aria-label="Shuffle Playlist"
                      className={`w-11 h-11 rounded-full border flex items-center justify-center hover:scale-105 active:scale-95 transition-all cursor-pointer ${
                        isShuffle
                          ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300 shadow-lg shadow-emerald-500/10"
                          : "border-white/10 bg-neutral-900 text-neutral-300 hover:text-white hover:border-white/20"
                      }`}
                      title={isShuffle ? "Shuffle is on" : "Shuffle Playlist"}
                    >
                      <AnimatedShuffle active={isShuffle} className="w-5 h-5" />
                    </button>
                  </>
                )}
                {playlist.isOwner && !isTestPlaylist && (
                  <button
                    type="button"
                    onClick={() => setShareOpen(true)}
                    className="flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-neutral-900 text-neutral-300 hover:border-white/20 hover:text-white transition-all cursor-pointer active:scale-95"
                    title="Share playlist"
                    aria-label="Share playlist"
                  >
                    <Share2 className="w-[18px] h-[18px]" />
                  </button>
                )}
                <button
                  onClick={handleToggleSave}
                  className={`flex h-11 w-11 items-center justify-center rounded-full border transition-all cursor-pointer active:scale-95 ${
                    isSaved
                      ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300"
                      : "border-white/10 bg-neutral-900 text-neutral-300 hover:border-white/20 hover:text-white"
                  }`}
                  title={isSaved ? "Remove from library" : "Save to library"}
                  aria-pressed={isSaved}
                >
                  {isSaved ? <Check className="w-[18px] h-[18px]" /> : <Plus className="w-[18px] h-[18px]" />}
                </button>
                {tracks.length > 0 && (
                  <CollectionDownloadButton tracks={tracks} group={{ kind: "playlist", id: `playlist:${id}`, title: playlist?.title || "Playlist", artworkUrl: playlist?.thumbnail }} className="ml-auto w-11 h-11 shrink-0 rounded-full border border-white/15 bg-neutral-900/70 text-neutral-300 flex items-center justify-center" onNotice={setDownloadNotice} />
                )}
              </div>
              {downloadNotice && (
                <p className="text-xs text-emerald-300">{downloadNotice}</p>
              )}
              <p className="sm:hidden text-[11px] text-neutral-500">
                {downloadedCount}/{tracks.length} songs downloaded on this device
              </p>

              {/* Track list: number, cover, title + artist, duration, 3-dot (right) */}
              <div className="bg-neutral-950/40 rounded-2xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
                {tracks.length === 0 ? (
                  <div className="py-16 text-center text-neutral-500">
                    <ListMusic className="w-12 h-12 mx-auto mb-3 opacity-30" />
                    <p className="text-base font-semibold text-neutral-300">This playlist has no tracks</p>
                  </div>
                ) : (
                  tracks.map((track, index) => (
                    <TrackRow downloadGroup={isOffline ? undefined : downloadGroup} key={track.id} track={track} index={index} queue={tracks} />
                  ))
                )}
              </div>
              <DownloadStatusList tracks={tracks} />
            </div>
          )}
      </main>

      <SharePlaylistDialog
        open={shareOpen}
        playlistId={playlist?.id ?? id}
        playlistName={playlist?.title ?? "Playlist"}
        onClose={() => setShareOpen(false)}
      />
    </div>
  );
}
