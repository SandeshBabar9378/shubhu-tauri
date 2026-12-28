"use client";
import { downloadManager } from "@/lib/downloadManager";
import { CollectionDownloadButton } from "@/components/DownloadIndicator";

import React, { useEffect, useState } from "react";
import { ArrowLeft, Disc3, Download, Play, Check, Plus, MoreVertical, Mic2 } from "lucide-react";
import { AnimatedShuffle } from "@/components/animations/MotionIcons";
import { usePlayer } from "@/context/PlayerContext";
import { useDataMode } from "@/hooks/useDataMode";
import { useImageQuality } from "@/hooks/useImageQuality";
import { useDetailBack } from "@/hooks/useDetailBack";
import { useHomeMode } from "@/hooks/useHomeMode";
import { AppleCollectionPage } from "@/components/mobile/AppleCollectionPage";
import { MobileCollectionView, type MobileCollectionMenuItem } from "@/components/mobile/MobileCollectionView";
import { TrackRow } from "@/components/TrackRow";
import { DownloadStatusList } from "@/components/DownloadStatusList";
import { Track } from "@/lib/types";
import { getDefaultArtworkFallbackUrl, getArtworkUrlForRole } from "@/lib/artwork";
import { getDownloadTestAlbum } from "@/lib/testDownloadProvider";
import { requestArtistPageAdd } from "@/lib/artistPageClient";

const TEST_ALBUM_ID = "download-test-samples";

interface AlbumTrack {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  thumbnail: string;
  duration: number;
}

interface AlbumData {
  title: string;
  author: string;
  thumbnail: string;
  tracks: AlbumTrack[];
}

function toTrack(item: AlbumTrack): Track {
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

function testAlbumData(): AlbumData {
  const album = getDownloadTestAlbum();
  return {
    title: album.title,
    author: album.author,
    thumbnail: album.coverUrl || getDefaultArtworkFallbackUrl(),
    tracks: album.tracks.map((track) => ({
      videoId: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      thumbnail: track.coverUrl,
      duration: track.duration,
    })),
  };
}

export function AlbumView({ id }: { id: string }) {
  const { goBack: goDetailBack, label: detailBackLabel } = useDetailBack();
  const { playTrack, playShuffledQueue, isShuffle, downloadTracks, offlineIds, savedAlbums, toggleSavedAlbum, downloadRecords, downloadCollections, downloadJobs, downloadOnline, deleteCollectionDownloads } = usePlayer();
  const { mode } = useDataMode();
  // Apple layout opt-in: phone only, and only while the saved Home layout is
  // "apple". Every other combination keeps the committed page.
  const { mode: homeMode } = useHomeMode();
  const appleMobile = homeMode === "apple";
  // Header artwork follows the large tier; the hook re-renders on a change.
  useImageQuality();
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;
  const [remoteAlbum, setAlbum] = useState<AlbumData | null>(null);
  const [remoteLoading, setLoading] = useState(true);
  const [remoteError, setError] = useState<string | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);
  const [showHeaderMenu, setShowHeaderMenu] = useState(false);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setLoading(true);
        setError(null);
        setDownloadNotice(null);
      }
    });

    if (id === TEST_ALBUM_ID) {
      queueMicrotask(() => {
        if (!cancelled) {
          setAlbum(testAlbumData());
          setLoading(false);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    fetch(`/api/album?id=${encodeURIComponent(id)}`)
      .then(async (res) => {
        if (!res.ok) {
          const body: { error?: string } = await res.json().catch(() => ({}));
          throw new Error(body.error || "Failed to load album");
        }
        return res.json() as Promise<AlbumData>;
      })
      .then((data) => {
        if (!cancelled) setAlbum(data);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message || "Failed to load album");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id]);

  const localCollection = downloadCollections.find(c=>c.id==="album:"+id);
  const playableIds = new Set(downloadRecords.map(r=>r.id));
  const localAlbum: AlbumData | null = localCollection ? {title:localCollection.name,author:localCollection.author||"",thumbnail:localCollection.artworkUrl||"",tracks:localCollection.trackMetas.filter(t=>downloadOnline||playableIds.has(t.id)&&!localCollection.excludedTrackIds?.includes(t.id)).map(t=>({videoId:t.id,title:t.title,artist:t.artist,album:t.album,thumbnail:t.coverUrl,duration:t.duration}))} : null;
  const album = downloadOnline ? remoteAlbum ?? localAlbum : localAlbum ?? remoteAlbum;
  const loading=remoteLoading&&!album;
  const error=album?null:remoteError;
  // Test fixtures keep their original Track fields (catalogue/API rows are lossy).
  const testTracks = id === TEST_ALBUM_ID ? getDownloadTestAlbum().tracks : [];
  const tracks: Track[] = testTracks.length > 0
    ? testTracks
    : album
      ? album.tracks.map(toTrack).filter(t=>downloadOnline||playableIds.has(t.id))
      : [];
  const downloadedCount = tracks.filter((track) => offlineIds.has(track.id)).length;

  const handleDownloadAlbum = async () => {
    if (!album || tracks.length === 0) return;
    const result = await downloadTracks(tracks, {
      kind: "album",
      id: `album:${id}`,
      title: album.title,
      index: 0,
      total: tracks.length,
      artworkUrl: album.thumbnail || undefined,
      author: album.author || undefined,
    });
    if (result.unavailable.length === tracks.length) {
      setDownloadNotice("No songs in this album have a legal download source.");
    } else if (result.added.length > 0) {
      setDownloadNotice(`Downloading ${result.added.length} of ${tracks.length} songs…`);
    } else {
      setDownloadNotice(
        result.duplicates.length > 0
          ? "Those songs are already downloaded or queued."
          : "Nothing to download here.",
      );
    }
  };

  const albumArtwork =
    getArtworkUrlForRole(album?.thumbnail || "", "large") || getDefaultArtworkFallbackUrl();
  const isAlbumSaved = savedAlbums.some((saved) => saved.id === id);

  /** "+" in the header: save the album to the Library (and take it back out). */
  const toggleAlbumInLibrary = () => {
    if (!album) return undefined;
    toggleSavedAlbum({
      id,
      title: album.title,
      author: album.author,
      thumbnail: albumArtwork,
      trackCount: album.tracks.length,
    });
    return isAlbumSaved ? "Removed from Library" : "Added to Library";
  };

  // Same global handler as songs and playlists: sign-in / create / POST.
  const handleAddToArtistPage = () => {
    if (!album) return;
    requestArtistPageAdd({
      section: "albums",
      item: {
        id,
        browseId: id,
        title: album.title,
        artist: album.author,
        coverUrl: getArtworkUrlForRole(album.thumbnail, "large") || undefined,
        trackCount: album.tracks.length,
      },
    });
    setShowHeaderMenu(false);
  };

  const mobileMenuItems: MobileCollectionMenuItem[] = [
    {
      label: "Play all",
      onClick: () => {
        if (tracks.length === 0) return "No tracks to play";
        void playTrack(tracks[0], tracks, playOptions);
      },
    },
    {
      label: "Shuffle play",
      onClick: () => {
        if (tracks.length === 0) return "No tracks to play";
        void playShuffledQueue(tracks);
      },
    },
    {
      label: isAlbumSaved ? "Remove from library" : "Add to library",
      onClick: toggleAlbumInLibrary,
    },
  ];
  if (tracks.length > 0) {
    mobileMenuItems.push({ label: "Download album", onClick: () => void handleDownloadAlbum() });
  if(downloadJobs.some(j=>(j.groupId==="album:"+id||j.groupIds?.includes("album:"+id))&&["queued","paused","waiting-network","downloading"].includes(j.status))) mobileMenuItems.push({label:"Cancel download",onClick:()=>downloadManager.cancelGroup("album:"+id)});
  if(localCollection?.trackIds.some(t=>playableIds.has(t)&&!localCollection.excludedTrackIds?.includes(t))) mobileMenuItems.push({label:"Delete downloads",onClick:()=>{if(window.confirm("Delete album downloads?"))void deleteCollectionDownloads("album:"+id)}});
  }
  mobileMenuItems.push({ label: "Add to artist page", onClick: handleAddToArtistPage });

  const totalMinutes = Math.round(tracks.reduce((sum, track) => sum + (track.duration || 0), 0) / 60);
  const appleMeta = [
    "Album",
    tracks.find((track) => track.genre)?.genre,
    tracks.length > 0 ? `${tracks.length} songs` : null,
    totalMinutes > 0
      ? `${Math.floor(totalMinutes / 60) > 0 ? `${Math.floor(totalMinutes / 60)} hr ` : ""}${totalMinutes % 60} min`
      : null,
  ]
    .filter(Boolean)
    .join(" • ");

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-gradient-to-b from-neutral-900 via-neutral-950 to-[var(--background)]">
      {appleMobile && album && (
        <div className="sm:hidden flex-1 min-h-0">
          <AppleCollectionPage
            kind="album"
            title={album.title}
            author={album.author}
            artwork={albumArtwork}
            tracks={tracks}
            meta={appleMeta}
            onBack={goDetailBack}
            onPlus={toggleAlbumInLibrary}
            plusActive={isAlbumSaved}
            plusLabel={isAlbumSaved ? "Remove from Library" : "Add to Library"}
            onDownload={() => void handleDownloadAlbum()}
            downloadGroup={{ kind: "album", id: `album:${id}`, title: album.title, artworkUrl: albumArtwork }}
            notice={downloadNotice}
          />
        </div>
      )}
      {!appleMobile && (
        <div className="sm:hidden flex-1 min-h-0 flex flex-col">
          <MobileCollectionView
            title={album?.title ?? "Album"}
            author={album?.author}
            artwork={album ? albumArtwork : null}
            metaLabel="Album"
            tracks={tracks}
            downloadGroup={{ kind: "album", id: `album:${id}`, title: album?.title || "Album", artworkUrl: albumArtwork }}
            loading={loading}
            loadingText="Loading album…"
            error={!loading && !album ? error || "Album not found" : null}
            errorTitle="Could not load album"
            errorFallback="Album not found"
            errorIcon={<Disc3 aria-hidden="true" />}
            hasContent={Boolean(album)}
            notice={downloadNotice}
            emptyTitle="No tracks found"
            onBack={goDetailBack}
            menuItems={mobileMenuItems}
            secondaryAction={{
              active: isAlbumSaved,
              activeIcon: <Check aria-hidden="true" />,
              inactiveIcon: <Plus aria-hidden="true" />,
              activeLabel: "Remove from library",
              inactiveLabel: "Save to library",
              onClick: toggleAlbumInLibrary,
            }}
            resetKey={id}
          />
        </div>
      )}
      <main
        className={`app-scroll-pad flex-1 overflow-y-auto px-4 sm:px-8 py-4 sm:py-6 scrollbar-thin scrollbar-thumb-neutral-800 ${
          !appleMobile || album ? "hidden sm:block" : ""
        }`}
      >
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
              <p className="text-xs font-mono">Loading album...</p>
            </div>
          ) : error || !album ? (
            <div className="py-24 text-center">
              <Disc3 className="w-16 h-16 mx-auto mb-4 text-neutral-600" />
              <p className="text-lg font-bold text-white">Could not load album</p>
              <p className="text-xs text-neutral-400 mt-1.5">{error || "Album not found"}</p>
              <button
                type="button"
                onClick={goDetailBack}
                className="mt-4 inline-flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-xs text-neutral-200 hover:bg-white/5 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                {detailBackLabel}
              </button>
            </div>
          ) : (
            <div className="space-y-4 sm:space-y-6 animate-in fade-in duration-200">
              {/* Album header */}
              <div className="relative flex flex-col sm:flex-row items-center sm:items-end gap-4 sm:gap-6 overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-neutral-800/70 to-neutral-950/40 p-4 shadow-2xl sm:rounded-3xl sm:p-8">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 opacity-30"
                  style={{
                    backgroundImage: `url("${getArtworkUrlForRole(album.thumbnail, "large") || getDefaultArtworkFallbackUrl()}")`,
                    backgroundSize: "cover",
                    backgroundPosition: "center",
                    filter: "blur(60px) saturate(1.3)",
                  }}
                />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[var(--background)] via-[var(--background)]/55 to-transparent" />
                <div className="relative z-10 w-[120px] h-[120px] sm:w-[200px] sm:h-[200px] rounded-lg overflow-hidden shadow-2xl shrink-0 bg-neutral-800">
                  {album.thumbnail ? (
                    <img
                      src={getArtworkUrlForRole(album.thumbnail, "large")}
                      alt={album.title}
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
                      <Disc3 className="w-20 h-20 text-neutral-600" />
                    </div>
                  )}
                </div>

                <div className="relative z-10 min-w-0 flex-1 text-center sm:text-left">
                  <p className="text-[10px] sm:text-xs uppercase font-bold tracking-wider text-emerald-400 font-mono">ALBUM</p>
                  <h1 className="font-display text-3xl sm:text-5xl font-bold text-white mt-1 mb-1.5 sm:mb-2 tracking-tight break-words leading-tight line-clamp-2">
                    {album.title}
                  </h1>
                  <p className="text-sm text-neutral-300">
                    <span className="font-semibold text-white">{album.author}</span>
                    <span> • </span>
                    <span>{tracks.length} songs</span>
                  </p>
                </div>

                {/* Header three-dot: tap on phones, click on desktop */}
                <div className="absolute right-3 top-3 z-20 sm:right-4 sm:top-4">
                  <button
                    onClick={() => setShowHeaderMenu((value) => !value)}
                    className="grid h-11 w-11 place-items-center rounded-full text-neutral-300 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
                    aria-label="Album options"
                    aria-expanded={showHeaderMenu}
                  >
                    <MoreVertical className="w-5 h-5" />
                  </button>
                  {showHeaderMenu && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setShowHeaderMenu(false)} />
                      <div className="fixed inset-x-0 bottom-0 z-40 flex flex-col rounded-t-2xl border-t border-neutral-800 bg-neutral-950 p-2 pb-[max(12px,env(safe-area-inset-bottom))] text-sm text-neutral-200 shadow-2xl sm:inset-x-auto sm:bottom-auto sm:right-8 sm:top-24 sm:w-56 sm:rounded-xl sm:border sm:p-1 sm:text-xs">
                        <button
                          onClick={handleAddToArtistPage}
                          className="flex min-h-11 w-full items-center gap-2 rounded px-2 text-left hover:bg-neutral-800 cursor-pointer sm:min-h-0 sm:py-1.5"
                        >
                          <Mic2 className="w-4 h-4" />
                          Add to artist page
                        </button>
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
                      title="Play Album"
                      aria-label="Play Album"
                    >
                      <Play className="w-6 h-6 fill-black ml-0.5" />
                    </button>
                    <button
                      onClick={() => void playShuffledQueue(tracks)}
                      aria-pressed={isShuffle}
                      aria-label="Shuffle Play Album"
                      className={`w-11 h-11 rounded-full border flex items-center justify-center hover:scale-105 active:scale-95 transition-all cursor-pointer ${isShuffle ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300 shadow-lg shadow-emerald-500/10" : "border-white/10 bg-neutral-900 text-neutral-300 hover:text-white hover:border-white/20"}`}
                      title={isShuffle ? "Shuffle is on" : "Shuffle Play Album"}
                    >
                      <AnimatedShuffle active={isShuffle} className="w-5 h-5" />
                    </button>
                  </>
                )}
                <button
                  onClick={toggleAlbumInLibrary}
                  className={`flex h-11 w-11 items-center justify-center rounded-full border transition-all cursor-pointer active:scale-95 ${isAlbumSaved ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300" : "border-white/10 bg-neutral-900 text-neutral-300 hover:border-white/20 hover:text-white"}`}
                  title={isAlbumSaved ? "Remove from library" : "Save to library"}
                  aria-pressed={isAlbumSaved}
                >
                  {isAlbumSaved ? <Check className="w-[18px] h-[18px]" /> : <Plus className="w-[18px] h-[18px]" />}
                </button>
                {tracks.length > 0 && (
                  <CollectionDownloadButton tracks={tracks} group={{ kind: "album", id: `album:${id}`, title: album?.title || "Album", artworkUrl: albumArtwork }} className="ml-auto w-11 h-11 shrink-0 rounded-full border border-white/15 bg-neutral-900/70 text-neutral-300 flex items-center justify-center" onNotice={setDownloadNotice} />
                )}
              </div>
              {downloadNotice && (
                <p className="sm:hidden text-xs text-emerald-300">{downloadNotice}</p>
              )}
              <p className="sm:hidden text-[11px] text-neutral-500">
                {downloadedCount}/{tracks.length} songs downloaded on this device
              </p>

              {/* Track list */}
              <div className="bg-neutral-950/40 rounded-2xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
                {tracks.length === 0 ? (
                  <div className="py-16 text-center text-neutral-500">
                    <Disc3 className="w-12 h-12 mx-auto mb-3 opacity-30" />
                    <p className="text-base font-semibold text-neutral-300">No tracks found</p>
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