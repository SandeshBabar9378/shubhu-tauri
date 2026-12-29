"use client";

/**
 * OG phone Home — the classic black phone layout shown by the OG theme.
 *
 * Rows, top to bottom (fixed order):
 *   1. Speed dial (Favorite Songs collage + the listener's top songs)
 *   2. Quick picks
 *   3. Trending community playlists
 *   4. BRB, being nostalgic! (shaped by the oldest songs in the listener's history)
 *   5. Trending songs for you
 *   6. New releases
 *   7. Mixed for you (My Supermix + My Mix 1–3 built from the listening pool)
 *   8. Featured on
 *   9. Your top artists
 *  10. Albums
 *  11. Singles & EPs
 *  12. Replay (weekly row, then monthly row)
 *
 * Every shelf reads the listener's real history (`recentlyPlayed`, liked songs,
 * `/api/recommend` most / for-you) and the existing `/api/search`, `/api/artist`
 * and `/api/replay` endpoints. New listeners fall back to curated songs and
 * broad discovery searches, never to invented history. Shelves off screen mount
 * lazily (IntersectionObserver), so the top of the page stays fast.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/lib/appRouter";
import { MoreVertical, Settings, User } from "lucide-react";
import { useAppShell } from "@/context/AppShellContext";
import { usePlayer } from "@/context/PlayerContext";
import { AssistantSheet } from "@/components/assistant/AssistantSheet";
import { useConnectivity } from "@/lib/connectivity";
import type { Track } from "@/lib/types";
import type { DataMode } from "@/lib/dataMode";
import type { ReplayPeriodKind } from "@/lib/replay";
import { CURATED_TRACKS } from "@/lib/musicProvider";
import {
  applyStableArtworkFallback,
  getStableTrackArtworkUrl,
  normalizeArtworkUrl,
} from "@/lib/artwork";
import { getActiveDataMode, useDataMode } from "@/hooks/useDataMode";
import { useImageQuality } from "@/hooks/useImageQuality";
import { fitArtworkUrlToQuality } from "@/lib/imageQuality";
import { rankTopTracks, trackKey } from "@/components/home/ranking";
import { ReplaySection } from "@/components/home/ReplaySection";
import { UserAvatar } from "@/components/avatar/UserAvatar";
import { isDownloadTestTrack } from "@/lib/testDownloadProvider";
import { saveLocalMix } from "@/lib/localMix";
import { useLongPress, type LongPressAnchor } from "@/hooks/useLongPress";
import { getNotInterestedIds, NOT_INTERESTED_EVENT } from "@/lib/songPreferences";
import { MobileSongOptionsSheet } from "@/components/mobile/MobileSongSheet";
import { MobileSongActionSheet } from "@/components/mobile/MobileSongActionSheet";
import {
  MobileCollectionMenuSheet,
  type CollectionMenuTarget,
} from "@/components/mobile/MobileCollectionMenuSheet";
import {
  buildOgMixes,
  dedupeOgTracks,
  detectOgLanguage,
  fetchOgArtistCards,
  fetchOgArtistCatalog,
  fetchOgCommunityPlaylists,
  fetchOgNewReleaseSongs,
  fetchOgPlaylists,
  nostalgiaQuery,
  ogTopArtists,
  ogTrackLanguage,
  type OgAlbum,
  type OgArtistCatalog,
  type OgArtistResult,
  type OgLanguage,
  type OgMix,
  type OgPlaylist,
} from "@/lib/ogHome";

/** Replay in OG: weekly row first, monthly row second. */
const OG_REPLAY_KINDS: ReplayPeriodKind[] = ["week", "month"];

/* ------------------------------------------------------------------ */
/* Small shared pieces                                                 */
/* ------------------------------------------------------------------ */

/** Mounts its children only when they come near the phone viewport. */
function LazyShelf({
  children,
  minHeight = 240,
}: {
  children: React.ReactNode;
  minHeight?: number;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver !== "function") {
      queueMicrotask(() => setVisible(true));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "700px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} style={!visible ? { minHeight } : undefined}>
      {visible ? <div className="shubhu-og-shelf-enter">{children}</div> : null}
    </div>
  );
}

function ShelfHeading({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-4 min-w-0 px-4">
      <h2 className="shubhu-og-heading">{title}</h2>
      {subtitle ? (
        <p className="mt-1.5 truncate text-[10.5px] font-semibold uppercase tracking-[0.12em] text-neutral-400">
          {subtitle}
        </p>
      ) : null}
    </div>
  );
}

function SkeletonRow({
  count = 3,
  width = 150,
  height,
}: {
  count?: number;
  width?: number;
  height?: number;
}) {
  return (
    <div className="shubhu-og-row" aria-hidden="true">
      {Array.from({ length: count }).map((_, index) => (
        <span
          key={index}
          className="block shrink-0 animate-pulse rounded-[12px] bg-[#161616]"
          style={{ width, height: height ?? width }}
        />
      ))}
    </div>
  );
}

/** Music-line icon beside the avatar: five bars that pulse small-big while a
 *  song is playing and freeze in place when playback pauses. */
function OgWaveform({ playing }: { playing: boolean }) {
  return (
    <span aria-hidden="true" className={`shubhu-og-wave ${playing ? "is-playing" : ""}`}>
      <span />
      <span />
      <span />
      <span />
      <span />
    </span>
  );
}

function TrackThumb({
  track,
  mode,
  className,
}: {
  track: Track;
  mode: DataMode;
  className?: string;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={getStableTrackArtworkUrl(track, "hq", mode)}
      alt=""
      referrerPolicy="no-referrer"
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={(event) => applyStableArtworkFallback(event.currentTarget)}
      className={className}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Playlist shelf (community / nostalgia / featured)                   */
/* ------------------------------------------------------------------ */

function OgPlaylistShelf({
  title,
  subtitle,
  query,
  mode,
  community = false,
  onCollectionLongPress,
}: {
  title: string;
  subtitle?: string;
  query: string;
  mode: DataMode;
  community?: boolean;
  onCollectionLongPress: (target: CollectionMenuTarget, anchor: LongPressAnchor) => void;
}) {
  const router = useRouter();
  const bindCollectionPress = useLongPress<CollectionMenuTarget>(onCollectionLongPress);
  const [items, setItems] = useState<OgPlaylist[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = community ? fetchOgCommunityPlaylists(query, mode) : fetchOgPlaylists(query, mode);
    load
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [query, mode, community]);

  if (items !== null && items.length === 0) return null;

  return (
    <section className="mt-8">
      <ShelfHeading title={title} subtitle={subtitle} />
      {items === null ? (
        <SkeletonRow count={3} width={150} />
      ) : (
        <div className="shubhu-og-row">
          {items.map((item) => (
            <button
              key={item.browseId}
              type="button"
              {...bindCollectionPress({
                kind: "playlist",
                id: item.browseId.replace(/^VL/, ""),
                title: item.title,
                author: item.author,
                artwork: item.thumbnail,
              })}
              onClick={() => router.push(`/playlist/${item.browseId.replace(/^VL/, "")}`)}
              className="shubhu-song-press w-[150px] shrink-0 cursor-pointer text-left shubhu-og-press"
              title={item.title}
            >
              <span className="relative block aspect-square w-full overflow-hidden rounded-[12px] bg-[#141414]">
                {item.thumbnail ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={fitArtworkUrlToQuality(normalizeArtworkUrl(item.thumbnail), "list")}
                    alt=""
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="grid h-full w-full place-items-center text-xl font-bold text-white/40">
                    {item.title.slice(0, 1).toUpperCase()}
                  </span>
                )}
              </span>
              <span className="mt-2.5 line-clamp-2 text-[14px] font-semibold leading-[1.32] text-white">
                {item.title}
              </span>
              <span className="mt-1 block truncate text-[13.5px] leading-tight text-neutral-400">{item.author}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Song shelf                                                          */
/* ------------------------------------------------------------------ */

function OgSongShelf({
  title,
  subtitle,
  tracks,
  mode,
  onSongLongPress,
}: {
  title: string;
  subtitle?: string;
  tracks: Track[];
  mode: DataMode;
  onSongLongPress: (track: Track, anchor: LongPressAnchor) => void;
}) {
  const { playTrack } = usePlayer();
  const bindSongPress = useLongPress<Track>(onSongLongPress);
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;
  if (tracks.length === 0) return null;

  return (
    <section className="mt-8">
      <ShelfHeading title={title} subtitle={subtitle} />
      <div className="shubhu-og-row">
        {tracks.map((track) => (
          <button
            key={trackKey(track)}
            type="button"
            {...bindSongPress(track)}
            onClick={() => void playTrack(track, tracks, playOptions)}
            className="shubhu-song-press w-[150px] shrink-0 cursor-pointer text-left shubhu-og-press"
            title={track.title}
          >
            <span className="block aspect-square w-full overflow-hidden rounded-[12px] bg-[#141414]">
              <TrackThumb track={track} mode={mode} className="h-full w-full object-cover" />
            </span>
            <span className="mt-2.5 line-clamp-2 text-[14px] font-semibold leading-[1.32] text-white">
              {track.title}
            </span>
            <span className="mt-1 block truncate text-[13.5px] leading-tight text-neutral-400">{track.artist}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Mixed for you                                                       */
/* ------------------------------------------------------------------ */

function MixCollage({ tracks, mode }: { tracks: Track[]; mode: DataMode }) {
  return (
    <span aria-hidden="true" className="grid h-full w-full grid-cols-2 grid-rows-2 gap-[2px] bg-[#0a0a0a]">
      {Array.from({ length: 4 }).map((_, index) => {
        const track = tracks.length > 0 ? tracks[index % tracks.length] : null;
        return (
          <span key={index} className="relative block overflow-hidden bg-[#1c1c1c]">
            {track ? (
              <TrackThumb track={track} mode={mode} className="h-full w-full object-cover" />
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

function OgMixShelf({
  mixes,
  mode,
  onCollectionLongPress,
}: {
  mixes: OgMix[];
  mode: DataMode;
  onCollectionLongPress: (target: CollectionMenuTarget, anchor: LongPressAnchor) => void;
}) {
  const router = useRouter();
  const bindCollectionPress = useLongPress<CollectionMenuTarget>(onCollectionLongPress);
  if (mixes.length === 0) return null;

  return (
    <section className="mt-8">
      <ShelfHeading title="Mixed for you" />
      <div className="shubhu-og-row">
        {mixes.map((mix) => (
          <button
            key={mix.id}
            type="button"
            {...bindCollectionPress({
              kind: "mix",
              id: mix.id,
              title: mix.title,
              author: mix.subtitle,
              artwork: mix.tracks[0]?.coverUrl || "",
              mix,
            })}
            onClick={() => {
              saveLocalMix(mix);
              router.push(`/mix/${encodeURIComponent(mix.id)}`);
            }}
            className="shubhu-song-press w-[150px] shrink-0 cursor-pointer text-left shubhu-og-press"
            title={mix.title}
          >
            <span className="block aspect-square w-full overflow-hidden rounded-[12px] bg-[#141414]">
              <MixCollage tracks={mix.tracks} mode={mode} />
            </span>
            <span className="mt-2.5 line-clamp-2 text-[14px] font-semibold leading-[1.32] text-white">
              {mix.title}
            </span>
            <span className="mt-1 block truncate text-[13.5px] leading-tight text-neutral-400">{mix.subtitle}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Release / album catalog shelf (New releases, Albums, Singles & EPs) */
/* ------------------------------------------------------------------ */

function OgCatalogShelf({
  title,
  subtitle,
  artist,
  mode,
  pick,
  onCollectionLongPress,
}: {
  title: string;
  subtitle?: string;
  artist: string;
  mode: DataMode;
  pick: "all" | "album" | "single";
  onCollectionLongPress: (target: CollectionMenuTarget, anchor: LongPressAnchor) => void;
}) {
  const router = useRouter();
  const bindCollectionPress = useLongPress<CollectionMenuTarget>(onCollectionLongPress);
  const [catalog, setCatalog] = useState<OgArtistCatalog | null>(null);

  useEffect(() => {
    if (!artist) return;
    let cancelled = false;
    fetchOgArtistCatalog(artist, mode)
      .then((data) => {
        if (!cancelled) setCatalog(data);
      })
      .catch(() => {
        if (!cancelled) setCatalog({ browseId: null, albums: [], singles: [], all: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [artist, mode]);

  const items: OgAlbum[] = useMemo(() => {
    if (!catalog) return [];
    const list =
      pick === "album" ? catalog.albums : pick === "single" ? catalog.singles : catalog.all;
    return list.slice(0, 10);
  }, [catalog, pick]);

  if (!artist) return null;
  if (catalog === null) {
    // Still loading the artist catalog.
    return (
      <section className="mt-8">
        <ShelfHeading title={title} subtitle={subtitle} />
        <SkeletonRow count={3} width={150} />
      </section>
    );
  }
  if (items.length === 0) return null;

  const subFor = (item: OgAlbum) => {
    if (pick === "album") return `Album · ${item.artist}`;
    if (pick === "single") return `Single · ${item.artist}`;
    return item.year ? `${item.year} · ${item.artist}` : item.artist;
  };

  return (
    <section className="mt-8">
      <ShelfHeading title={title} subtitle={subtitle} />
      <div className="shubhu-og-row">
        {items.map((item) => (
          <button
            key={`${item.kind}-${item.browseId}`}
            type="button"
            {...bindCollectionPress({
              kind: "album",
              id: item.browseId,
              title: item.title,
              author: item.artist,
              artwork: item.thumbnail,
            })}
            onClick={() => router.push(`/album/${encodeURIComponent(item.browseId)}`)}
            className="shubhu-song-press w-[150px] shrink-0 cursor-pointer text-left shubhu-og-press"
            title={item.title}
          >
            <span className="relative block aspect-square w-full overflow-hidden rounded-[12px] bg-[#141414]">
              {item.thumbnail ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={fitArtworkUrlToQuality(normalizeArtworkUrl(item.thumbnail), "list")}
                  alt=""
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="grid h-full w-full place-items-center text-xl font-bold text-white/40">
                  {item.title.slice(0, 1).toUpperCase()}
                </span>
              )}
            </span>
            <span className="mt-2.5 line-clamp-2 text-[14px] font-semibold leading-[1.32] text-white">
              {item.title}
            </span>
            <span className="mt-1 block truncate text-[13.5px] leading-tight text-neutral-400">{subFor(item)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* New releases shelf (new songs in the listener's language)           */
/* ------------------------------------------------------------------ */

function OgNewReleasesShelf({
  language,
  mode,
  hiddenIds,
  onSongLongPress,
}: {
  language: OgLanguage;
  mode: DataMode;
  hiddenIds: Set<string>;
  onSongLongPress: (track: Track, anchor: LongPressAnchor) => void;
}) {
  const { playTrack } = usePlayer();
  const bindSongPress = useLongPress<Track>(onSongLongPress);
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;
  const [tracks, setTracks] = useState<Track[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchOgNewReleaseSongs(language, mode, 10)
      .then((list) => {
        if (!cancelled) setTracks(list);
      })
      .catch(() => {
        if (!cancelled) setTracks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [language, mode]);

  const shown = tracks === null ? null : tracks.filter((track) => !hiddenIds.has(track.id));
  if (shown !== null && shown.length === 0) return null;

  return (
    <section className="mt-8">
      <ShelfHeading title="New releases" />
      {shown === null ? (
        <SkeletonRow count={3} width={150} />
      ) : (
        <div className="shubhu-og-row">
          {shown.map((track) => (
            <button
              key={trackKey(track)}
              type="button"
              {...bindSongPress(track)}
              onClick={() => void playTrack(track, shown, playOptions)}
              className="shubhu-song-press w-[150px] shrink-0 cursor-pointer text-left shubhu-og-press"
              title={track.title}
            >
              <span className="block aspect-square w-full overflow-hidden rounded-[12px] bg-[#141414]">
                <TrackThumb track={track} mode={mode} className="h-full w-full object-cover" />
              </span>
              <span className="mt-2.5 line-clamp-2 text-[14px] font-semibold leading-[1.32] text-white">
                {track.title}
              </span>
              <span className="mt-1 block truncate text-[13.5px] leading-tight text-neutral-400">{track.artist}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Top artists shelf                                                   */
/* ------------------------------------------------------------------ */

function OgArtistsShelf({
  title,
  subtitle,
  names,
  mode,
}: {
  title: string;
  subtitle?: string;
  names: string[];
  mode: DataMode;
}) {
  const router = useRouter();
  const [artists, setArtists] = useState<OgArtistResult[] | null>(null);
  const namesKey = names.join("|");

  useEffect(() => {
    if (names.length === 0) return;
    let cancelled = false;
    fetchOgArtistCards(names, mode)
      .then((list) => {
        if (!cancelled) setArtists(list);
      })
      .catch(() => {
        if (!cancelled) setArtists([]);
      });
    return () => {
      cancelled = true;
    };
    // `namesKey` captures the memoised names list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [namesKey, mode]);

  if (names.length === 0) return null;
  if (artists === null) {
    return (
      <section className="mt-8">
        <ShelfHeading title={title} subtitle={subtitle} />
        <SkeletonRow count={3} width={128} />
      </section>
    );
  }
  if (artists.length === 0) return null;

  return (
    <section className="mt-8">
      <ShelfHeading title={title} subtitle={subtitle} />
      <div className="shubhu-og-row">
        {artists.map((artist) => {
          const content = (
            <>
              <span className="block h-[120px] w-[120px] overflow-hidden rounded-full bg-[#141414] ring-1 ring-white/10">
                {artist.thumbnail ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={fitArtworkUrlToQuality(normalizeArtworkUrl(artist.thumbnail), "list")}
                    alt=""
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="grid h-full w-full place-items-center text-base font-bold text-white/50">
                    {artist.name.slice(0, 1).toUpperCase()}
                  </span>
                )}
              </span>
              <span className="mt-2.5 block line-clamp-2 text-center text-[14.5px] font-medium leading-[1.32] text-white">
                {artist.name}
              </span>
            </>
          );
          return artist.browseId ? (
            <button
              key={artist.name}
              type="button"
              onClick={() => router.push(`/artist/${encodeURIComponent(artist.browseId as string)}`)}
              className="flex w-[128px] shrink-0 cursor-pointer flex-col items-center shubhu-og-press"
              title={artist.name}
            >
              {content}
            </button>
          ) : (
            <div key={artist.name} className="flex w-[128px] shrink-0 flex-col items-center" title={artist.name}>
              {content}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Screen                                                              */
/* ------------------------------------------------------------------ */

function daypartForHour(hour: number): string {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  if (hour >= 17 && hour < 21) return "Good evening";
  return "Good night";
}

export function MobileHomeOG() {
  const router = useRouter();
  const { openProfile } = useAppShell();
  const {
    user,
    currentTrack,
    isPlaying,
    playTrack,
    playShuffledQueue,
  } = usePlayer();
  const { mode } = useDataMode();
  useImageQuality();
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;

  const [recents, setRecents] = useState<Track[]>([]);
  const [liked, setLiked] = useState<Track[]>([]);
  const [mostPlayed, setMostPlayed] = useState<Track[]>([]);
  const [forYou, setForYou] = useState<Track[]>([]);
  const [hour, setHour] = useState<number | null>(null);
  // Read on mount only: reading the clock during render breaks prerendering.
  const [serverMixes, setServerMixes] = useState<OgMix[] | null>(null);
  // Shuffle tile stores the keys of the 8 songs currently shown in Speed dial.
  const [speedDialDeck, setSpeedDialDeck] = useState<string[] | null>(null);
  const [speedDialLock, setSpeedDialLock] = useState<string[] | null>(null);
  const [speedDialSpin, setSpeedDialSpin] = useState(0);
  const [speedDialExtra, setSpeedDialExtra] = useState<Track[]>([]);
  const [speedDialExtraLang, setSpeedDialExtraLang] = useState<OgLanguage | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [mostPlayedReady, setMostPlayedReady] = useState(false);
  const [forYouReady, setForYouReady] = useState(false);
  const { online, isOnline, isOffline } = useConnectivity();
  // Determine if there's any local content (downloaded tracks)
  const { downloads, offlineIds } = usePlayer();
  const hasLocalContent = downloads?.length > 0 || offlineIds.size > 0;
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [songSheetPress, setSongSheetPress] = useState<{
    track: Track;
    anchor: LongPressAnchor;
  } | null>(null);
  const [actionSheetTrack, setActionSheetTrack] = useState<Track | null>(null);
  const [collectionSheetPress, setCollectionSheetPress] = useState<{
    target: CollectionMenuTarget;
    anchor: LongPressAnchor;
  } | null>(null);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const openSongSheet = useCallback((track: Track, anchor: LongPressAnchor) => {
    setSongSheetPress({ track, anchor });
  }, []);
  const openCollectionSheet = useCallback(
    (target: CollectionMenuTarget, anchor: LongPressAnchor) => {
      setCollectionSheetPress({ target, anchor });
    },
    [],
  );
  const bindSongPress = useLongPress<Track>(openSongSheet);
  const closeSongSheet = useCallback(() => setSongSheetPress(null), []);
  const closeActionSheet = useCallback(() => setActionSheetTrack(null), []);
  const closeCollectionSheet = useCallback(() => setCollectionSheetPress(null), []);

  // Songs marked "Not interested" leave the Home shelves until cleared.
  useEffect(() => {
    const sync = () => setHiddenIds(getNotInterestedIds());
    sync();
    window.addEventListener(NOT_INTERESTED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(NOT_INTERESTED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  // Close the profile menu on an outside tap or Escape.
  useEffect(() => {
    if (!profileMenuOpen) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!profileMenuRef.current?.contains(target)) setProfileMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setProfileMenuOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [profileMenuOpen]);

  // Listening history: the same localStorage keys the player writes, refreshed
  // by the "storage" event after every play/like/sync.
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
        // Storage can be unavailable; keep the last good lists.
      }
      setHour(new Date().getHours());
      setStorageReady(true);
    };
    load();
    window.addEventListener("storage", load);
    const timer = window.setInterval(() => setHour(new Date().getHours()), 60 * 1000);
    return () => {
      window.removeEventListener("storage", load);
      window.clearInterval(timer);
    };
  }, []);

  // Real play counts (signed-in listeners only) from song_stats.
  useEffect(() => {
    const userId = user?.id;
    if (!userId) {
      setMostPlayed([]);
      setMostPlayedReady(true);
      return;
    }
    let cancelled = false;
    setMostPlayedReady(false);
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
          setMostPlayedReady(true);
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
        setMostPlayedReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setMostPlayed([]);
          setMostPlayedReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, mode]);

  // Overall-taste slate from the existing recommender.
  useEffect(() => {
    const userId = user?.id;
    if (!userId) {
      setForYou([]);
      setForYouReady(true);
      return;
    }
    let cancelled = false;
    setForYouReady(false);
    const activeMode = getActiveDataMode();
    const params = new URLSearchParams({
      userId,
      section: "for-you",
      limit: activeMode === "low" ? "8" : "12",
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
        setForYouReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setForYou([]);
          setForYouReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, mode]);

  // Mixed for you comes from the account on the server, so every device of the
  // same account sees the same four mixes instead of a device-local rebuild.
  useEffect(() => {
    const userId = user?.id;
    if (!userId) {
      setServerMixes(null);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({ all: "1", userId });
    fetch(`/api/mix?${params.toString()}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (cancelled) return;
        const list = (data as { mixes?: unknown } | null)?.mixes;
        if (Array.isArray(list)) setServerMixes(list as OgMix[]);
      })
      .catch(() => {
        // Keep the previous/serverless state; Home still works without mixes.
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const displayName = (user?.username || "Guest").replace(/#.*/, "").trim() || "Guest";
  const greeting = hour === null ? "" : daypartForHour(hour);

  const history = useMemo(() => dedupeOgTracks([...recents, ...liked]), [recents, liked]);
  // A signed-out account never sees a previous account's real play counts.
  const effectiveMostPlayed = useMemo(() => (user?.id ? mostPlayed : []), [mostPlayed, user?.id]);
  // The listener's own history and most-played songs lead every shelf; the
  // recommender and curated list only fill what is left.
  const discoveryPool = useMemo(
    () => dedupeOgTracks([...history, ...effectiveMostPlayed, ...forYou]),
    [history, effectiveMostPlayed, forYou],
  );
  // New listeners get curated songs; anyone with listening gets their own pool.
  const pool = useMemo(
    () =>
      (discoveryPool.length >= 5
        ? discoveryPool
        : dedupeOgTracks([...discoveryPool, ...CURATED_TRACKS])
      ).filter((track) => !hiddenIds.has(track.id)),
    [discoveryPool, hiddenIds],
  );

  const topTracks = useMemo(
    () => rankTopTracks(history, recents, effectiveMostPlayed, 12),
    [history, recents, effectiveMostPlayed],
  );

  // Language follows real listening (history + most played). With too little
  // signal the app's home audience defaults to Hindi, so discovery shelves
  // never fall back to an unrelated English-only catalogue.
  const personalSignals = useMemo(
    () => dedupeOgTracks([...history, ...effectiveMostPlayed]),
    [history, effectiveMostPlayed],
  );
  const language = useMemo<OgLanguage>(
    () => (personalSignals.length >= 4 ? detectOgLanguage(personalSignals) : "hindi"),
    [personalSignals],
  );

  // Extra in-language picks so Speed dial Shuffle always has fresh songs to
  // swap in, even while the listener's own history is still small.
  useEffect(() => {
    let cancelled = false;
    const targetLanguage = language;
    fetchOgNewReleaseSongs(targetLanguage, mode, 10)
      .then((list) => {
        if (!cancelled) {
          setSpeedDialExtra(list);
          setSpeedDialExtraLang(targetLanguage);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSpeedDialExtra([]);
          setSpeedDialExtraLang(targetLanguage);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [language, mode]);

  // Speed dial: 8 songs from the listener's own taste pool, plus a Shuffle
  // tile that swaps all 8 for another set of picks from that same pool.
  const speedDialCandidates = useMemo(
    () =>
      dedupeOgTracks([...topTracks, ...discoveryPool, ...speedDialExtra, ...CURATED_TRACKS]).filter(
        (track) => !hiddenIds.has(track.id),
      ),
    [topTracks, discoveryPool, speedDialExtra, hiddenIds],
  );

  const speedDialExtraReady = speedDialExtraLang === language;
  const speedDialReady =
    storageReady && mostPlayedReady && forYouReady && speedDialExtraReady;

  // Lock the first 8 songs once all sources have settled so the grid does not
  // reshuffle two or three times as localStorage and the API responses arrive.
  useEffect(() => {
    if (!speedDialReady || speedDialLock !== null) return;
    const initial = speedDialCandidates.slice(0, 8).map(trackKey);
    if (initial.length > 0) setSpeedDialLock(initial);
  }, [speedDialReady, speedDialCandidates, speedDialLock]);

  const speedDialSongs = useMemo(() => {
    if (!speedDialReady) return [];
    const base = speedDialCandidates.slice(0, 8);
    const deck = speedDialDeck ?? speedDialLock;
    if (!deck) return base;
    const byKey = new Map(speedDialCandidates.map((track) => [trackKey(track), track]));
    const picked: Track[] = [];
    const seen = new Set<string>();
    for (const key of deck) {
      const track = byKey.get(key);
      if (track && !seen.has(key)) {
        picked.push(track);
        seen.add(key);
      }
    }
    // If the pool changed after a shuffle, refill empty slots so the grid stays full.
    for (const track of speedDialCandidates) {
      if (picked.length >= 8) break;
      const key = trackKey(track);
      if (!seen.has(key)) {
        picked.push(track);
        seen.add(key);
      }
    }
    return picked;
  }, [speedDialReady, speedDialDeck, speedDialLock, speedDialCandidates]);

  const quickPicksReady = speedDialReady && speedDialLock !== null;

  const quickPicks = useMemo(() => {
    const used = new Set(speedDialSongs.map(trackKey));
    const rest = dedupeOgTracks([...discoveryPool, ...forYou, ...CURATED_TRACKS]).filter(
      (track) => !used.has(trackKey(track)) && !hiddenIds.has(track.id),
    );
    return rest.slice(0, 12);
  }, [speedDialSongs, discoveryPool, forYou, hiddenIds]);

  const quickPickColumns = useMemo(() => {
    const columns: Track[][] = [];
    for (let index = 0; index < quickPicks.length; index += 4) {
      columns.push(quickPicks.slice(index, index + 4));
    }
    return columns;
  }, [quickPicks]);

  const trendingSongs = useMemo(() => {
    const unique = dedupeOgTracks(pool);
    const inLanguage = unique.filter((track) => ogTrackLanguage(track) === language);
    const others = unique.filter((track) => ogTrackLanguage(track) !== language);
    // Rotate the language list by one so it is not a copy of Quick picks,
    // then let the rest of the listener's pool fill the row.
    const rotatedLanguage = inLanguage.length > 1 ? [...inLanguage.slice(1), inLanguage[0]] : inLanguage;
    return dedupeOgTracks([...rotatedLanguage, ...others, ...inLanguage])
      .filter((track) => !hiddenIds.has(track.id))
      .slice(0, 10);
  }, [pool, language, hiddenIds]);

  // Artists the listener actually plays come first; discovery fills the rest.
  // With no listening yet, artists are picked from tracks in the chosen
  // language so the shelf fits the listener instead of defaulting to one
  // unrelated artist.
  const topArtistNames = useMemo(() => {
    const fromListening = ogTopArtists(
      dedupeOgTracks([...topTracks, ...history, ...effectiveMostPlayed]),
      6,
    );
    const discovery = dedupeOgTracks([...forYou, ...CURATED_TRACKS]);
    const languageFirst =
      personalSignals.length === 0
        ? discovery.filter((track) => ogTrackLanguage(track) === language)
        : [];
    const fromDiscovery = ogTopArtists(dedupeOgTracks([...languageFirst, ...discovery]), 6);
    return [...new Set([...fromListening, ...fromDiscovery])].slice(0, 6);
  }, [topTracks, history, effectiveMostPlayed, forYou, personalSignals.length, language]);
  const primaryArtist = topArtistNames[0] ?? null;

  const localMixes = useMemo(() => buildOgMixes(pool), [pool]);
  const mixes = user?.id ? (serverMixes ?? []) : localMixes;

  const communityQuery = primaryArtist ? `${primaryArtist} playlist` : "trending hindi playlist";
  const nostalgiaSearch = useMemo(
    () => nostalgiaQuery(history, primaryArtist),
    [history, primaryArtist],
  );

  const handleShufflePlay = () => {
    const queue = pool.length > 0 ? pool : CURATED_TRACKS;
    void playShuffledQueue(queue);
  };

  // Shuffle tile in Speed dial: bring 8 different songs from the taste pool.
  const handleShuffleDeck = () => {
    const candidates = speedDialCandidates.length > 0 ? speedDialCandidates : CURATED_TRACKS;
    const currentKeys = new Set(speedDialSongs.map(trackKey));
    const fresh = candidates.filter((track) => !currentKeys.has(trackKey(track)));
    const freshKeys = new Set(fresh.map(trackKey));
    const fallback = candidates.filter((track) => !freshKeys.has(trackKey(track)));
    // Seen tracks only fill in when the taste pool has fewer than 8 unseen songs.
    const source = [...fresh, ...fallback];
    for (let i = source.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [source[i], source[j]] = [source[j], source[i]];
    }
    const next = source.slice(0, 8);
    if (next.length === 0) return;
    setSpeedDialDeck(next.map(trackKey));
    setSpeedDialSpin((count) => count + 1);
  };

  return (
    <div className="shubhu-og-home shubhu-mobile-home-tail relative -mx-4 -mt-4">
      {/* Top-right pill (waveform + avatar): stays fixed while the page scrolls,
          like the classic phone header. */}
      <div
        ref={profileMenuRef}
        className="fixed right-4 z-30 sm:hidden"
        style={{ top: "calc(env(safe-area-inset-top) + 12px)" }}
      >
        <div className="shubhu-og-top-pill flex items-center gap-1 rounded-full p-1.5 pl-2.5">
          <button
            type="button"
            onClick={() => setAssistantOpen(true)}
            aria-label="Open Shubhu AI Assistant"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-white"
          >
            <OgWaveform playing={isPlaying} />
          </button>
          <span aria-hidden="true" className="h-5 w-px bg-white/15" />
          <button
            type="button"
            onClick={() => setProfileMenuOpen((open) => !open)}
            aria-label="Profile menu"
            aria-haspopup="menu"
            aria-expanded={profileMenuOpen}
            className="h-8 w-8 cursor-pointer overflow-hidden rounded-full"
          >
            <UserAvatar
              user={user}
              alt=""
              fallbackSeed="user"
              className="h-full w-full object-cover"
            />
          </button>
        </div>

        {profileMenuOpen && (
          <div
            role="menu"
            aria-label="Profile menu"
            className="shubhu-og-top-pill absolute right-0 mt-2 w-44 rounded-2xl p-1.5"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setProfileMenuOpen(false);
                openProfile();
              }}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] font-semibold text-white transition-colors hover:bg-white/10"
            >
              <User className="h-4 w-4 shrink-0 text-[var(--theme-accent)]" />
              Edit avatar
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setProfileMenuOpen(false);
                router.push("/settings");
              }}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] font-semibold text-white transition-colors hover:bg-white/10"
            >
              <Settings className="h-4 w-4 shrink-0 text-[var(--theme-accent)]" />
              Settings
            </button>
          </div>
        )}
      </div>

      {/* Greeting — scrolls with the content. */}
      <header className="px-5 pt-[max(22px,env(safe-area-inset-top))] pr-28">
        <p className="flex items-center gap-2 text-[12.5px] font-bold uppercase tracking-[0.16em] text-[var(--theme-accent)]">
          <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--theme-accent)] shadow-[0_0_10px_rgba(var(--theme-accent-rgb),0.7)]" />
          {greeting || "\u00A0"}
        </p>
        <h1 className="mt-1 truncate text-[36px] font-extrabold leading-[1.05] tracking-[-0.02em] text-white">
          {displayName}
        </h1>
      </header>

      {/* ── 1. Speed dial ─────────────────────────────────────────────── */}
      <section className="mt-6" aria-labelledby="og-speed-dial-heading">
        <div className="mb-4 flex items-center gap-3 px-4">
          <span className="h-11 w-11 shrink-0 overflow-hidden rounded-full bg-[#1f1f1f]">
            <span className="block h-full w-full [transform:scaleX(-1)]">
              <UserAvatar
                user={user}
                alt=""
                fallbackSeed="user"
                className="h-full w-full object-cover"
              />
            </span>
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[11px] font-bold uppercase tracking-[0.14em] text-neutral-400">
              {displayName}
            </p>
            <h2
              id="og-speed-dial-heading"
              className="truncate text-[19px] font-bold leading-tight text-white"
            >
              Speed dial
            </h2>
          </div>
        </div>

        {quickPicksReady ? (
          <div className="grid grid-cols-3 gap-3 px-4">
            {speedDialSongs.map((track, index) => (
              <button
                key={`${trackKey(track)}-${speedDialSpin}`}
                type="button"
                {...bindSongPress(track)}
                onClick={() => void playTrack(track, speedDialSongs, playOptions)}
                className="shubhu-song-press shubhu-og-speed-card relative aspect-square cursor-pointer overflow-hidden rounded-[12px] bg-[#141414] text-left shubhu-og-press"
                title={track.title}
                style={{ animationDelay: `${index * 28}ms` }}
              >
                <TrackThumb
                  track={track}
                  mode={mode}
                  className="h-full w-full object-cover"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/90 via-black/15 to-transparent"
                />
                <span className="absolute inset-x-0 bottom-0 truncate px-2.5 pb-2 text-[13.5px] font-semibold leading-tight text-white">
                  {track.title}
                </span>
              </button>
            ))}

            {/* Last 3×3 cell: swap these 8 songs for new picks from the taste pool. */}
            <button
              type="button"
              onClick={handleShuffleDeck}
              className="relative aspect-square cursor-pointer overflow-hidden rounded-[12px] bg-white text-left shubhu-og-press"
              title="Shuffle — swap the 8 songs with new picks from your taste"
              aria-label="Shuffle — swap the 8 songs with new picks from your taste"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/og-shuffle-dice.png"
                alt=""
                draggable={false}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent"
              />
              <span className="absolute inset-x-0 bottom-0 truncate px-2.5 pb-2 text-[13.5px] font-semibold leading-tight text-white">
                Shuffle
              </span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-3 px-4" aria-hidden="true">
            {Array.from({ length: 9 }).map((_, index) => (
              <span
                key={index}
                className="block aspect-square animate-pulse rounded-[12px] bg-[#161616]"
              />
            ))}
          </div>
        )}
      </section>

      {/* ── 2. Quick picks: 4-row columns that scroll sideways ─────────── */}
      <section className="mt-8" aria-labelledby="og-quick-picks-heading">
        <div className="mb-4 flex items-center justify-between px-4">
          <h2 id="og-quick-picks-heading" className="shubhu-og-heading">
            Quick picks
          </h2>
        </div>
        {quickPicksReady ? (
          <div className="shubhu-og-row items-start">
            {quickPickColumns.map((column, columnIndex) => (
              <div
                key={`quick-col-${columnIndex}`}
                className="flex shrink-0 flex-col"
                style={{ width: "calc(100vw - 86px)", maxWidth: 380 }}
              >
                {column.map((track) => (
                  <div key={trackKey(track)} className="flex w-full items-center gap-1 py-2">
                    <button
                      type="button"
                      {...bindSongPress(track)}
                      onClick={() => void playTrack(track, quickPicks, playOptions)}
                      className="shubhu-song-press flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left shubhu-og-press"
                      title={track.title}
                    >
                      <span className="h-12 w-12 shrink-0 overflow-hidden rounded-[12px] bg-[#141414]">
                        <TrackThumb
                          track={track}
                          mode={mode}
                          className="h-full w-full object-cover"
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15.5px] font-medium leading-snug text-white">
                          {track.title}
                        </span>
                        <span className="mt-0.5 block truncate text-[13.5px] leading-snug text-neutral-400">
                          {track.artist}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActionSheetTrack(track)}
                      className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-neutral-300 active:bg-white/10"
                      aria-label={`More options for ${track.title}`}
                    >
                      <MoreVertical
                        className="h-[18px] w-[18px] shrink-0"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <div className="shubhu-og-row items-start" aria-hidden="true">
            <div
              className="flex shrink-0 flex-col gap-1"
              style={{ width: "calc(100vw - 86px)", maxWidth: 380 }}
            >
              {Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="flex items-center gap-3 py-2">
                  <span className="h-12 w-12 shrink-0 animate-pulse rounded-[12px] bg-[#161616]" />
                  <span className="flex flex-1 flex-col gap-2">
                    <span className="block h-3.5 w-2/3 animate-pulse rounded bg-[#161616]" />
                    <span className="block h-3 w-1/3 animate-pulse rounded bg-[#161616]" />
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* ── 3. Trending community playlists ───────────────────────────── */}
      {/* Hide when offline and no local content */}
      {(!isOffline || hasLocalContent) && (
        <LazyShelf minHeight={270}>
          <OgPlaylistShelf
            title="Trending community playlists"
            query={communityQuery}
            mode={mode}
            community
            onCollectionLongPress={openCollectionSheet}
          />
        </LazyShelf>
      )}

      {/* ── 4. BRB, being nostalgic! ──────────────────────────────────── */}
      {/* Hide when offline and no local content */}
      {(!isOffline || hasLocalContent) && (
        <LazyShelf minHeight={270}>
          <OgPlaylistShelf
            title="BRB, being nostalgic!"
            subtitle="Throwback to the OG eras of music"
            query={nostalgiaSearch}
            mode={mode}
            onCollectionLongPress={openCollectionSheet}
          />
        </LazyShelf>
      )}

      {/* ── 5. Trending songs for you ─────────────────────────────────── */}
      {/* Hide when offline and no local content */}
      {(!isOffline || hasLocalContent) && (
        <LazyShelf minHeight={250}>
          <OgSongShelf
            title="Trending songs for you"
            tracks={trendingSongs}
            mode={mode}
            onSongLongPress={openSongSheet}
          />
        </LazyShelf>
      )}

      {/* ── 6. New releases (in the listener's language) ──────────────── */}
      {/* Hide when offline and no local content */}
      {(!isOffline || hasLocalContent) && (
        <LazyShelf minHeight={260}>
          <OgNewReleasesShelf
            language={language}
            mode={mode}
            hiddenIds={hiddenIds}
            onSongLongPress={openSongSheet}
          />
        </LazyShelf>
      )}

      {/* ── 8. Mixed for you ──────────────────────────────────────────── */}
      {/* Hide when offline and no local content */}
      {(!isOffline || hasLocalContent) && (
        <LazyShelf minHeight={270}>
          <OgMixShelf
            mixes={mixes}
            mode={mode}
            onCollectionLongPress={openCollectionSheet}
          />
        </LazyShelf>
      )}

      {/* ── 9. Featured on ────────────────────────────────────────────── */}
      {/* Hide when offline and no local content */}
      {(!isOffline || hasLocalContent) && (
        <LazyShelf minHeight={270}>
          <OgPlaylistShelf
            title="Featured on"
            subtitle={primaryArtist ? `Because you like ${primaryArtist}` : "Picked for you"}
            query={primaryArtist || "hindi hits"}
            mode={mode}
            onCollectionLongPress={openCollectionSheet}
          />
        </LazyShelf>
      )}

      {/* ── 10. Your top artists ──────────────────────────────────────── */}
      {/* Hide when offline and no local content */}
      {(!isOffline || hasLocalContent) && (
        <LazyShelf minHeight={230}>
          <OgArtistsShelf
            title="Your top artists"
            subtitle="From your listening"
            names={topArtistNames}
            mode={mode}
          />
        </LazyShelf>
      )}

      {/* ── 11. Albums ────────────────────────────────────────────────── */}
      {(!isOffline || hasLocalContent) && (
        <LazyShelf minHeight={260}>
          <OgCatalogShelf
            title="Albums"
            subtitle={primaryArtist ? `Because you like ${primaryArtist}` : undefined}
            artist={primaryArtist ?? ""}
            mode={mode}
            pick="album"
            onCollectionLongPress={openCollectionSheet}
          />
        </LazyShelf>
      )}

      {/* ── 12. Singles & EPs ─────────────────────────────────────────── */}
      {(!isOffline || hasLocalContent) && (
        <LazyShelf minHeight={260}>
          <OgCatalogShelf
            title="Singles & EPs"
            subtitle={primaryArtist ? `Because you like ${primaryArtist}` : undefined}
            artist={primaryArtist ?? ""}
            mode={mode}
            pick="single"
            onCollectionLongPress={openCollectionSheet}
          />
        </LazyShelf>
      )}

      {/* ── 13. Replay: weekly row, then monthly row ──────────────────── */}
      <LazyShelf minHeight={220}>
        <ReplaySection
          only={OG_REPLAY_KINDS}
          emptyHint="Weekly and monthly Replay cards appear here as you listen."
        />
      </LazyShelf>

      <div className="h-4" />

      <MobileSongOptionsSheet
        track={songSheetPress?.track ?? null}
        anchor={songSheetPress?.anchor ?? null}
        onClose={closeSongSheet}
      />
      <MobileSongActionSheet track={actionSheetTrack} onClose={closeActionSheet} />
      <MobileCollectionMenuSheet
        target={collectionSheetPress?.target ?? null}
        anchor={collectionSheetPress?.anchor ?? null}
        onClose={closeCollectionSheet}
      />
      <AssistantSheet open={assistantOpen} onClose={() => setAssistantOpen(false)} />
    </div>
  );
}
