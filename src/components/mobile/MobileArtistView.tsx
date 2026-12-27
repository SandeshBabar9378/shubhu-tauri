"use client";

import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "@/lib/appRouter";
import { buildImageProxyUrl } from "@/lib/imageQuality";
import {
  ArrowLeft,
  AudioLines,
  Check,
  Heart,
  Mic2,
  MoreHorizontal,
  Play,
  Plus,
  Search,
  Share2,
  Shuffle,
  User,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { AppShellContext } from "@/context/AppShellContext";
import { useDataMode } from "@/hooks/useDataMode";
import { ARTIST_WARM, mixRgb, useArtistPalette } from "@/hooks/useArtistPalette";
import { Track } from "@/lib/types";
import {
  applyStableArtworkFallback,
  getArtworkUrlForRole,
  getDefaultArtworkFallbackUrl,
} from "@/lib/artwork";
import { MobileSongActionSheet } from "@/components/mobile/MobileSongActionSheet";
import { AddToPlaylistModal } from "@/components/AddToPlaylistModal";
import { DownloadIndicator } from "@/components/DownloadIndicator";
import { SwipeableRow } from "@/components/SwipeableRow";
import "./MobileArtistView.css";

/* ------------------------------------------------------------------ */
/* Data shapes (mirror of /api/artist)                                 */
/* ------------------------------------------------------------------ */

export interface MobileArtistTrack {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  thumbnail: string;
  duration: number;
  explicit?: boolean;
}

export interface MobileArtistRelease {
  browseId: string;
  title: string;
  year: string;
  type: string;
  thumbnail: string;
  explicit?: boolean;
}

export interface MobileFeaturedPlaylist {
  browseId: string;
  title: string;
  subtitle: string;
  author?: string;
  thumbnail: string;
  isCommunity?: boolean;
}

export interface MobileSimilarArtist {
  browseId: string;
  name: string;
  thumbnail: string;
  subtitle?: string;
}

export interface MobileArtistData {
  title: string;
  thumbnail: string;
  heroImage?: string;
  description?: string;
  subscriberCount?: string;
  monthlyAudience?: string;
  tracks: MobileArtistTrack[];
  albums?: MobileArtistRelease[];
  singles?: MobileArtistRelease[];
  featuredOn?: MobileFeaturedPlaylist[];
  playlistsBy?: MobileFeaturedPlaylist[];
  communityPlaylists?: MobileFeaturedPlaylist[];
  fansAlsoLike?: MobileSimilarArtist[];
}

interface MobileArtistViewProps {
  id: string;
  artist: MobileArtistData | null;
  loading: boolean;
  error: string | null;
  /** Leaves the artist page (browser back / Home), same as the desktop link. */
  onBack: () => void;
}

type ShowAllView = "singles" | "tracks" | null;

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatTotalDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "";
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0) return `${hours} HR ${mins} MIN`;
  return `${totalMinutes} MIN`;
}

function toTrack(item: MobileArtistTrack): Track {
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

/** Small "E" explicit badge used on rows, release cards and overlay rows. */
function ExplicitBadge() {
  return (
    <span className="shubhu-map-e" aria-label="Explicit">
      E
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Playlist placeholder cover ("Playlists by <artist>")                */
/* ------------------------------------------------------------------ */

/** Route an image through the same-origin proxy (adds the Google Referer that
 *  YouTube's signed playlist covers require, and resizes to a square). */
function proxiedArtwork(url: string, size = 320): string {
  return buildImageProxyUrl(url, size, 80);
}

/** Signed `i.ytimg.com/pl_c/...` playlist covers 404 unless the request carries
 *  a music.youtube.com Referer, which the <img> tag cannot send — so those go
 *  through `/api/image` from the start, and any other cover retries through it
 *  once before showing the placeholder. */
function isSignedPlaylistCover(url: string): boolean {
  return /i\.ytimg\.com\/pl_c\//i.test(url);
}

function isUnusableCover(url: string): boolean {
  return (
    !url ||
    /playlist-empty-state/i.test(url) ||
    /gstatic\.com\/youtube\/media\/ytm\/images\//i.test(url)
  );
}

function PlaylistCover({ playlist, fallback }: { playlist: MobileFeaturedPlaylist; fallback?: string }) {
  const raw = isUnusableCover(playlist.thumbnail || "")
    ? fallback || ""
    : playlist.thumbnail || "";
  const isRemote = /^https?:\/\//i.test(raw);
  const [viaProxy, setViaProxy] = useState(() => isSignedPlaylistCover(raw));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setViaProxy(isSignedPlaylistCover(raw));
    setFailed(false);
  }, [raw]);

  if (!raw || failed) {
    return (
      <div className="shubhu-map-pl-ph" aria-hidden="true">
        <span className="shubhu-map-pl-glyph">
          <i />
          <i />
          <i />
        </span>
      </div>
    );
  }

  const src = viaProxy && isRemote ? proxiedArtwork(raw) : raw;

  return (
    <img
      key={src}
      src={src}
      alt=""
      crossOrigin="anonymous"
      referrerPolicy="no-referrer"
      loading="lazy"
      decoding="async"
      onError={() => {
        if (isRemote && !viaProxy) setViaProxy(true);
        else setFailed(true);
      }}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Release grid (Albums, Singles & EPs, show-all overlay)              */
/* ------------------------------------------------------------------ */

function ReleaseCard({
  release,
  variant,
}: {
  release: MobileArtistRelease;
  variant: "album" | "single";
}) {
  const meta = variant === "album" ? release.year : [release.type, release.year].filter(Boolean).join(" • ");
  return (
    <Link href={`/album/${release.browseId}`} className="shubhu-map-rel">
      <div className="shubhu-map-rel-art">
        {release.thumbnail ? (
          <img
            src={release.thumbnail}
            alt=""
            crossOrigin="anonymous"
            referrerPolicy="no-referrer"
            loading="lazy"
            decoding="async"
            onError={(event) => applyStableArtworkFallback(event.currentTarget)}
          />
        ) : (
          <div className="shubhu-map-rel-fallback">
            <Mic2 aria-hidden="true" />
          </div>
        )}
      </div>
      <p className="shubhu-map-rel-title">{release.title}</p>
      <p className="shubhu-map-rel-meta">
        {release.explicit ? <ExplicitBadge /> : null}
        {meta ? <span>{meta}</span> : null}
      </p>
    </Link>
  );
}

/* ------------------------------------------------------------------ */
/* Track row + list                                                    */
/* ------------------------------------------------------------------ */

function MobileTrackRow({
  item,
  current,
  playing,
  onPlay,
  onMore,
  showDuration = false,
}: {
  item: MobileArtistTrack;
  current: boolean;
  playing: boolean;
  onPlay: () => void;
  onMore: () => void;
  showDuration?: boolean;
}) {
  return (
    <div className={`shubhu-map-row ${current ? "is-current" : ""}`}>
      <button type="button" className="shubhu-map-row-main" onClick={onPlay} aria-label={`Play ${item.title}`}>
        <span className="shubhu-map-row-art">
          {item.thumbnail ? (
            <img
              src={item.thumbnail}
              alt=""
              crossOrigin="anonymous"
              referrerPolicy="no-referrer"
              loading="lazy"
              decoding="async"
              onError={(event) => applyStableArtworkFallback(event.currentTarget)}
            />
          ) : (
            <span className="shubhu-map-row-art-fallback">
              <Mic2 aria-hidden="true" />
            </span>
          )}
        </span>
        <span className="shubhu-map-row-text">
          <span className="shubhu-map-row-title">{item.title}</span>
          <span className="shubhu-map-row-sub">
            {item.explicit ? <ExplicitBadge /> : null}
            <span className="shubhu-map-row-artist">{item.artist || "Artist"}</span>
            {showDuration && item.duration > 0 ? (
              <span className="shubhu-map-row-dur">
                <span aria-hidden="true">•</span> {formatDuration(item.duration)}
              </span>
            ) : null}
            {current && playing ? <span className="shubhu-map-row-now">Playing</span> : null}
          </span>
        </span>
      </button>
      <DownloadIndicator track={toTrack(item)} />
      <button
        type="button"
        className="shubhu-map-row-more"
        data-swipe-ignore="true"
        onClick={(event) => {
          event.stopPropagation();
          onMore();
        }}
        aria-label={`More options for ${item.title}`}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Main phone artist page                                              */
/* ------------------------------------------------------------------ */

export function MobileArtistView({ id, artist, loading, error, onBack }: MobileArtistViewProps) {
  const {
    playTrack,
    playShuffledQueue,
    currentTrack,
    isPlaying,
    savedAlbums,
    toggleSavedAlbum,
    followedArtists,
    toggleFollowArtist,
  } = usePlayer();
  const { mode } = useDataMode();
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;

  const heroSource = artist?.heroImage || (artist?.thumbnail ? getArtworkUrlForRole(artist.thumbnail, "large") : "");
  const palette = useArtistPalette(heroSource || undefined);

  const [showAll, setShowAll] = useState<ShowAllView>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [actionSheetTrack, setActionSheetTrack] = useState<Track | null>(null);
  const [addTrack, setAddTrack] = useState<Track | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [tsMenuOpen, setTsMenuOpen] = useState(false);
  const tsMenuRef = useRef<HTMLDivElement | null>(null);
  const tsMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const shell = useContext(AppShellContext);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const topbarRef = useRef<HTMLElement | null>(null);
  const tealRef = useRef<HTMLDivElement | null>(null);
  const overlayScrollRef = useRef<HTMLDivElement | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    };
  }, []);

  // Reset per-artist local UI when navigating to another artist.
  useEffect(() => {
    setShowAll(null);
    setAboutOpen(false);
    setActionSheetTrack(null);
    setAddTrack(null);
    setScrolled(false);
    setTsMenuOpen(false);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [id]);

  // Close the show-all overlay menu when tapping outside it or its button.
  useEffect(() => {
    if (!tsMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (tsMenuRef.current?.contains(target) || tsMenuButtonRef.current?.contains(target)) return;
      setTsMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTsMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [tsMenuOpen]);

  /* ----------------------------- derived data ----------------------------- */

  const trackItems = useMemo(() => artist?.tracks ?? [], [artist]);
  const tracks = useMemo(() => trackItems.map(toTrack), [trackItems]);

  const albums = useMemo(() => artist?.albums ?? [], [artist]);
  const singles = useMemo(() => artist?.singles ?? [], [artist]);

  const playlistsBy = useMemo<MobileFeaturedPlaylist[]>(() => {
    if (!artist) return [];
    if (artist.playlistsBy && artist.playlistsBy.length > 0) return artist.playlistsBy;
    // Fallback for API responses cached before playlistsBy existed.
    const artistKey = artist.title.toLowerCase().replace(/[^a-z0-9]+/g, "").trim();
    return (artist.featuredOn ?? []).filter((item) => {
      const authorKey = (item.author || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
      return Boolean(artistKey) && Boolean(authorKey) && authorKey.includes(artistKey);
    });
  }, [artist]);

  const communityPlaylists = useMemo<MobileFeaturedPlaylist[]>(
    () => artist?.communityPlaylists ?? [],
    [artist],
  );

  const featuredOn = useMemo(() => {
    const all = artist?.featuredOn ?? [];
    const byIds = new Set(playlistsBy.map((item) => item.browseId));
    return all.filter((item) => !byIds.has(item.browseId));
  }, [artist, playlistsBy]);

  const fansAlsoLike = useMemo(() => artist?.fansAlsoLike ?? [], [artist]);

  const totalDurationLabel = useMemo(
    () => formatTotalDuration(trackItems.reduce((sum, item) => sum + (item.duration || 0), 0)),
    [trackItems],
  );

  const releaseCount = albums.length + singles.length;
  const latestRelease = singles[0] ?? albums[0] ?? null;

  const isFollowing = followedArtists.some((followed) => followed.browseId === id);
  const latestSaved = latestRelease ? savedAlbums.some((album) => album.id === latestRelease.browseId) : false;

  /* ----------------------------- scroll chrome ----------------------------- */

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    let raf = 0;
    const update = () => {
      raf = 0;
      const y = el.scrollTop;
      const tealZone = tealRef.current;
      const tealBottom = tealZone ? tealZone.offsetTop + tealZone.offsetHeight : 1200;
      const hero = el.querySelector<HTMLElement>(".shubhu-map-hero");
      const heroBottom = hero ? hero.offsetTop + hero.offsetHeight : 540;
      // The bar takes over from the hero title once the hero has scrolled past.
      const showAt = heroBottom - 110;
      // The bar reaches the fade at the foot of the teal chapter: blend the wash.
      const fadeStart = tealBottom - 130;
      const t = Math.min(1, Math.max(0, (y + 110 - fadeStart) / 120));
      topbarRef.current?.style.setProperty("--map-bar-bg", mixRgb(palette.bgRgb, ARTIST_WARM.rgb, t));
      topbarRef.current?.style.setProperty("--map-bar-fade", t > 0.5 ? "1" : "0");
      setScrolled((prev) => {
        const next = y > showAt;
        return prev === next ? prev : next;
      });
    };
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };

    update();
    el.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      el.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [palette.bgRgb, artist, loading, showAll]);

  // Each show-all view starts at its own top.
  useEffect(() => {
    if (showAll && overlayScrollRef.current) overlayScrollRef.current.scrollTop = 0;
    if (!showAll) {
      setTsMenuOpen(false);
    }
  }, [showAll]);

  /* -------------------------------- actions -------------------------------- */

  const startPlay = useCallback(() => {
    if (tracks.length === 0) return;
    void playTrack(tracks[0], tracks, playOptions);
  }, [playOptions, playTrack, tracks]);

  const startShuffle = useCallback(() => {
    if (tracks.length === 0) return;
    void playShuffledQueue(tracks);
  }, [playShuffledQueue, tracks]);

  const toggleFollow = useCallback(() => {
    if (!artist) return;
    toggleFollowArtist({ browseId: id, name: artist.title, thumbnail: artist.thumbnail });
    showToast(isFollowing ? "Removed from your library" : "Added to your library");
  }, [artist, id, isFollowing, showToast, toggleFollowArtist]);

  const shareArtist = useCallback(async () => {
    if (!artist) return;
    const url = typeof window !== "undefined" ? window.location.href : "";
    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({ title: artist.title, text: `${artist.title} on Shubhu Music`, url });
        return;
      }
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        showToast("Link copied to clipboard");
        return;
      }
      showToast("Sharing is not available here");
    } catch {
      // The share sheet was dismissed — nothing to do.
    }
  }, [artist, showToast]);

  const toggleLatestSaved = useCallback(() => {
    if (!artist || !latestRelease) return;
    toggleSavedAlbum({
      id: latestRelease.browseId,
      title: latestRelease.title,
      author: artist.title,
      thumbnail: latestRelease.thumbnail,
      trackCount: 0,
    });
    showToast(latestSaved ? "Removed from your library" : "Added to your library");
  }, [artist, latestRelease, latestSaved, showToast, toggleSavedAlbum]);

  const playTrackFromList = useCallback(
    (index: number) => {
      const item = trackItems[index];
      const track = tracks[index];
      if (!item || !track) return;
      void playTrack(track, tracks, playOptions);
    },
    [playOptions, playTrack, trackItems, tracks],
  );

  const openSheet = useCallback(
    (index: number) => {
      const track = tracks[index];
      if (track) setActionSheetTrack(track);
    },
    [tracks],
  );

  /* --------------------------------- styles -------------------------------- */

  const paletteVars = {
    "--map-bg": palette.bg,
    "--map-bg-top": palette.bgTop,
    "--map-bg-deep": palette.bgDeep,
    "--map-accent": palette.accent,
    "--map-accent-ink": palette.accentInk,
    "--map-warm-top": ARTIST_WARM.top,
    "--map-warm": ARTIST_WARM.mid,
    "--map-warm-deep": ARTIST_WARM.deep,
    "--map-bar-bg": palette.bg,
  } as React.CSSProperties;

  const description = artist?.description?.trim() || "";
  const coverFallback =
    (heroSource ? getArtworkUrlForRole(heroSource, "list") : "") || artist?.thumbnail || "";

  /* --------------------------------- render -------------------------------- */

  return (
    <div className="shubhu-map-root sm:hidden" style={paletteVars}>
      {/* Sticky condensed bar: appears once the hero has scrolled away. */}
      <header ref={topbarRef} className={`shubhu-map-topbar ${scrolled && !showAll ? "is-visible" : ""}`}>
        <button type="button" className="shubhu-map-topbar-back" onClick={onBack} aria-label="Go back" tabIndex={scrolled ? undefined : -1}>
          <ArrowLeft aria-hidden="true" />
        </button>
        <span className="shubhu-map-topbar-title">{artist?.title || ""}</span>
        <button
          type="button"
          className="shubhu-map-topbar-share"
          onClick={() => void shareArtist()}
          aria-label="Share artist"
          tabIndex={scrolled ? undefined : -1}
        >
          <Share2 aria-hidden="true" />
        </button>
      </header>

      <div
        ref={scrollRef}
        className={`shubhu-map-scroll ${showAll ? "is-locked" : ""}`}
        data-state={loading ? "loading" : error || !artist ? "error" : "ready"}
        aria-hidden={showAll ? "true" : undefined}
      >
        {loading ? (
          <div className="shubhu-map-state">
            <div className="shubhu-map-spinner" aria-hidden="true" />
            <p>Loading artist…</p>
          </div>
        ) : error || !artist ? (
          <div className="shubhu-map-state">
            <button type="button" className="shubhu-map-state-back" onClick={onBack}>
              <ArrowLeft aria-hidden="true" />
              Back
            </button>
            <Mic2 className="shubhu-map-state-icon" aria-hidden="true" />
            <p className="shubhu-map-state-title">Could not load artist</p>
            <p className="shubhu-map-state-sub">{error || "Artist not found"}</p>
          </div>
        ) : (
          <>
            {/* ================= Teal chapter: hero → Singles & EPs ================= */}
            <div ref={tealRef} className="shubhu-map-teal">
              <section className="shubhu-map-hero">
                <div className="shubhu-map-hero-media" aria-hidden="true">
                  {heroSource ? (
                    <img
                      src={heroSource}
                      alt=""
                      crossOrigin="anonymous"
                      referrerPolicy="no-referrer"
                      decoding="async"
                      onError={(event) => {
                        const img = event.currentTarget;
                        if (img.dataset.fallback === "1") {
                          applyStableArtworkFallback(img);
                          return;
                        }
                        img.dataset.fallback = "1";
                        img.src = getArtworkUrlForRole(artist.thumbnail, "large") || getDefaultArtworkFallbackUrl();
                      }}
                    />
                  ) : null}
                </div>
                <div className="shubhu-map-hero-top">
                  <button type="button" className="shubhu-map-orb" onClick={onBack} aria-label="Go back">
                    <ArrowLeft aria-hidden="true" />
                  </button>
                  <button type="button" className="shubhu-map-orb" onClick={() => void shareArtist()} aria-label="Share artist">
                    <Share2 aria-hidden="true" />
                  </button>
                </div>
                <div className="shubhu-map-hero-info">
                  <h1 className="shubhu-map-name">{artist.title}</h1>
                  <p className="shubhu-map-kicker">
                    Artist
                    {releaseCount > 0 ? ` · ${releaseCount} ${releaseCount === 1 ? "release" : "releases"}` : ""}
                  </p>
                </div>
              </section>

              <div className="shubhu-map-actions">
                <button type="button" className="shubhu-map-pill" onClick={startPlay} disabled={tracks.length === 0}>
                  <Play aria-hidden="true" fill="currentColor" strokeWidth={0} />
                  Play
                </button>
                <button type="button" className="shubhu-map-pill" onClick={startShuffle} disabled={tracks.length === 0}>
                  <Shuffle aria-hidden="true" strokeWidth={2.1} />
                  Shuffle
                </button>
                <button
                  type="button"
                  className={`shubhu-map-pill shubhu-map-pill-follow ${isFollowing ? "is-on" : ""}`}
                  onClick={toggleFollow}
                  aria-pressed={isFollowing}
                  aria-label={isFollowing ? "Following — tap to remove from your library" : "Add artist to your library"}
                >
                  <Heart aria-hidden="true" strokeWidth={2} fill={isFollowing ? "currentColor" : "none"} />
                </button>
              </div>

              {latestRelease ? (
                <div className="shubhu-map-latest">
                  <Link href={`/album/${latestRelease.browseId}`} className="shubhu-map-latest-main">
                    <span className="shubhu-map-latest-art">
                      {latestRelease.thumbnail ? (
                        <img
                          src={latestRelease.thumbnail}
                          alt=""
                          crossOrigin="anonymous"
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          decoding="async"
                          onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                        />
                      ) : (
                        <span className="shubhu-map-latest-art-fallback">
                          <Mic2 aria-hidden="true" />
                        </span>
                      )}
                    </span>
                    <span className="shubhu-map-latest-text">
                      <span className="shubhu-map-latest-kind">
                        {[latestRelease.type || "Single", latestRelease.year].filter(Boolean).join(" • ")}
                      </span>
                      <span className="shubhu-map-latest-title">{latestRelease.title}</span>
                      <span className="shubhu-map-latest-note">Latest release</span>
                    </span>
                  </Link>
                  <button
                    type="button"
                    className={`shubhu-map-latest-plus ${latestSaved ? "is-on" : ""}`}
                    onClick={toggleLatestSaved}
                    aria-pressed={latestSaved}
                    aria-label={latestSaved ? `Remove ${latestRelease.title} from your library` : `Save ${latestRelease.title} to your library`}
                  >
                    {latestSaved ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}
                  </button>
                </div>
              ) : null}

              {trackItems.length > 0 ? (
                <section className="shubhu-map-section shubhu-map-topsongs" aria-labelledby="map-top-songs">
                  <div className="shubhu-map-rule" />
                  <div className="shubhu-map-head">
                    <h2 id="map-top-songs" className="shubhu-map-heading">
                      Top Songs
                    </h2>
                    {trackItems.length > 5 ? (
                      <button type="button" className="shubhu-map-showall" onClick={() => setShowAll("tracks")}>
                        Show all
                      </button>
                    ) : null}
                  </div>
                  <div className="shubhu-map-tracklist">
                    {trackItems.slice(0, 20).map((item, index) => (
                      <MobileTrackRow
                        key={item.videoId}
                        item={item}
                        current={Boolean(currentTrack && currentTrack.id === item.videoId)}
                        playing={isPlaying}
                        onPlay={() => playTrackFromList(index)}
                        onMore={() => openSheet(index)}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {albums.length > 0 ? (
                <section className="shubhu-map-section" aria-labelledby="map-albums">
                  <div className="shubhu-map-rule" />
                  <div className="shubhu-map-head">
                    <h2 id="map-albums" className="shubhu-map-heading">
                      Albums
                    </h2>
                  </div>
                  <div className="shubhu-map-relrail">
                    {albums.map((release) => (
                      <ReleaseCard key={release.browseId} release={release} variant="album" />
                    ))}
                  </div>
                </section>
              ) : null}

              {singles.length > 0 ? (
                <section className="shubhu-map-section" aria-labelledby="map-singles">
                  <div className="shubhu-map-rule" />
                  <div className="shubhu-map-head">
                    <h2 id="map-singles" className="shubhu-map-heading">
                      Singles &amp; EPs
                    </h2>
                    <button type="button" className="shubhu-map-showall" onClick={() => setShowAll("singles")}>
                      Show all
                    </button>
                  </div>
                  <div className="shubhu-map-relrail">
                    {singles.map((release) => (
                      <ReleaseCard key={release.browseId} release={release} variant="single" />
                    ))}
                  </div>
                </section>
              ) : null}
            </div>

            {/* ================= Warm chapter: Featured On → About ================= */}
            <div className="shubhu-map-warm">
              {featuredOn.length > 0 ? (
                <section className="shubhu-map-section shubhu-map-first-warm" aria-labelledby="map-featured">
                  <div className="shubhu-map-rule shubhu-map-rule-warm" />
                  <div className="shubhu-map-head">
                    <h2 id="map-featured" className="shubhu-map-heading">
                      Featured On
                    </h2>
                  </div>
                  <div className="shubhu-map-rail">
                    {featuredOn.map((playlist) => (
                      <Link
                        key={playlist.browseId}
                        href={`/playlist/${playlist.browseId}`}
                        className="shubhu-map-card"
                      >
                        <span className="shubhu-map-card-art">
                          {playlist.thumbnail ? (
                            <img
                              src={playlist.thumbnail}
                              alt=""
                              crossOrigin="anonymous"
                              referrerPolicy="no-referrer"
                              loading="lazy"
                              decoding="async"
                              onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                            />
                          ) : (
                            <span className="shubhu-map-rel-fallback">
                              <Mic2 aria-hidden="true" />
                            </span>
                          )}
                        </span>
                        <span className="shubhu-map-card-title">{playlist.title}</span>
                        <span className="shubhu-map-card-sub">
                          {playlist.subtitle || playlist.author || "Playlist"}
                        </span>
                      </Link>
                    ))}
                  </div>
                </section>
              ) : null}

              {playlistsBy.length > 0 ? (
                <section className="shubhu-map-section" aria-labelledby="map-playlists-by">
                  <div className="shubhu-map-rule" />
                  <div className="shubhu-map-head">
                    <h2 id="map-playlists-by" className="shubhu-map-heading">
                      Playlists by {artist.title}
                    </h2>
                  </div>
                  <div className="shubhu-map-rail">
                    {playlistsBy.map((playlist) => (
                      <Link
                        key={`by-${playlist.browseId}`}
                        href={`/playlist/${playlist.browseId}`}
                        className="shubhu-map-card"
                      >
                        <span className="shubhu-map-card-art">
                          <PlaylistCover playlist={playlist} fallback={coverFallback} />
                        </span>
                        <span className="shubhu-map-card-title">{playlist.title}</span>
                        <span className="shubhu-map-card-sub">
                          {playlist.subtitle || "Playlist"}
                        </span>
                      </Link>
                    ))}
                  </div>
                </section>
              ) : null}

              {communityPlaylists.length > 0 ? (
                <section className="shubhu-map-section" aria-labelledby="map-community-playlists">
                  <div className="shubhu-map-rule" />
                  <div className="shubhu-map-head">
                    <h2 id="map-community-playlists" className="shubhu-map-heading">
                      Community playlists
                    </h2>
                  </div>
                  <div className="shubhu-map-rail">
                    {communityPlaylists.map((playlist) => (
                      <Link
                        key={`community-${playlist.browseId}`}
                        href={`/playlist/${playlist.browseId}`}
                        className="shubhu-map-card"
                      >
                        <span className="shubhu-map-card-art">
                          <PlaylistCover playlist={playlist} fallback={coverFallback} />
                        </span>
                        <span className="shubhu-map-card-title">{playlist.title}</span>
                        <span className="shubhu-map-card-sub">
                          {playlist.author || playlist.subtitle || "Community playlist"}
                        </span>
                      </Link>
                    ))}
                  </div>
                </section>
              ) : null}

              {fansAlsoLike.length > 0 ? (
                <section className="shubhu-map-section" aria-labelledby="map-fans">
                  <div className="shubhu-map-rule" />
                  <div className="shubhu-map-head">
                    <h2 id="map-fans" className="shubhu-map-heading">
                      Fans might also like
                    </h2>
                  </div>
                  <div className="shubhu-map-rail shubhu-map-rail-fans">
                    {fansAlsoLike.map((similar) => (
                      <Link
                        key={`fan-${similar.browseId}`}
                        href={`/artist/${similar.browseId}`}
                        className="shubhu-map-fan"
                      >
                        <span className="shubhu-map-fan-art">
                          {similar.thumbnail ? (
                            <img
                              src={similar.thumbnail}
                              alt=""
                              crossOrigin="anonymous"
                              referrerPolicy="no-referrer"
                              loading="lazy"
                              decoding="async"
                              onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                            />
                          ) : (
                            <span className="shubhu-map-fan-fallback">
                              <Mic2 aria-hidden="true" />
                            </span>
                          )}
                        </span>
                        <span className="shubhu-map-fan-name">{similar.name}</span>
                        <span className="shubhu-map-fan-sub">{similar.subtitle || "Artist"}</span>
                      </Link>
                    ))}
                  </div>
                </section>
              ) : null}

              {description ? (
                <section className="shubhu-map-section shubhu-map-about" aria-labelledby="map-about">
                  <div className="shubhu-map-rule" />
                  <div className="shubhu-map-head">
                    <h2 id="map-about" className="shubhu-map-heading">
                      About the Artist
                    </h2>
                  </div>
                  <p className={`shubhu-map-about-text ${aboutOpen ? "is-open" : ""}`}>{description}</p>
                  <button
                    type="button"
                    className="shubhu-map-about-toggle"
                    onClick={() => setAboutOpen((open) => !open)}
                    aria-expanded={aboutOpen}
                  >
                    {aboutOpen ? "Less" : "More"}
                  </button>
                  <div className="shubhu-map-facts">
                    {artist.subscriberCount ? (
                      <div className="shubhu-map-fact">
                        <User aria-hidden="true" />
                        <span>{artist.subscriberCount}</span>
                      </div>
                    ) : null}
                    {artist.monthlyAudience ? (
                      <div className="shubhu-map-fact">
                        <AudioLines aria-hidden="true" />
                        <span>{artist.monthlyAudience}</span>
                      </div>
                    ) : null}
                  </div>
                </section>
              ) : null}
            </div>
          </>
        )}
      </div>

      {/* ===================== Show-all overlay views ===================== */}
      {showAll && artist ? (
        <div className="shubhu-map-overlay" role="dialog" aria-modal="true" aria-label={showAll === "singles" ? "Singles & EPs" : "Top Songs"}>
          {showAll === "tracks" ? (
            <div ref={overlayScrollRef} className="shubhu-map-overlay-scroll shubhu-map-ts-scroll">
              <div className="shubhu-map-ts-hero">
                <div className="shubhu-map-ts-hero-media" aria-hidden="true">
                  {heroSource ? (
                    <img
                      src={heroSource}
                      alt=""
                      crossOrigin="anonymous"
                      referrerPolicy="no-referrer"
                      decoding="async"
                    />
                  ) : null}
                </div>
                <div className="shubhu-map-ts-hero-shade" aria-hidden="true" />
                <div className="shubhu-map-ts-top">
                  <button
                    type="button"
                    className="shubhu-map-orb"
                    onClick={() => setShowAll(null)}
                    aria-label="Back"
                  >
                    <ArrowLeft aria-hidden="true" />
                  </button>
                  <div className="shubhu-map-ts-tools">
                    <button
                      type="button"
                      className="shubhu-map-ts-tool"
                      onClick={() => {
                        setShowAll(null);
                        shell?.setCurrentView("search");
                      }}
                      aria-label="Search"
                    >
                      <Search aria-hidden="true" />
                    </button>
                    <button
                      ref={tsMenuButtonRef}
                      type="button"
                      className="shubhu-map-ts-tool"
                      onClick={() => setTsMenuOpen((open) => !open)}
                      aria-label="More options"
                      aria-expanded={tsMenuOpen}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </button>
                  </div>
                </div>
                {tsMenuOpen ? (
                  <div ref={tsMenuRef} className="shubhu-map-ts-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setTsMenuOpen(false);
                        startPlay();
                      }}
                    >
                      Play all
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setTsMenuOpen(false);
                        startShuffle();
                      }}
                    >
                      Shuffle play
                    </button>
                  </div>
                ) : null}
                <div className="shubhu-map-ts-hero-body">
                  <h2 className="shubhu-map-ts-title">Top songs</h2>
                  <div className="shubhu-map-ts-actions">
                    <button
                      type="button"
                      className="shubhu-map-ts-play"
                      onClick={startPlay}
                      disabled={trackItems.length === 0}
                    >
                      <Play aria-hidden="true" fill="currentColor" strokeWidth={0} />
                      Play
                    </button>
                    <button
                      type="button"
                      className="shubhu-map-ts-round"
                      onClick={startShuffle}
                      disabled={trackItems.length === 0}
                      aria-label="Shuffle"
                    >
                      <Shuffle aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="shubhu-map-ts-round"
                      onClick={toggleFollow}
                      aria-label={isFollowing ? "Remove from your library" : "Add to your library"}
                      aria-pressed={isFollowing}
                    >
                      {isFollowing ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}
                    </button>
                  </div>
                </div>
              </div>
              <div className="shubhu-map-ts-body">
                <p className="shubhu-map-ts-meta">
                  Playlist · {trackItems.length} {trackItems.length === 1 ? "Song" : "Songs"}
                  {totalDurationLabel ? ` · ${totalDurationLabel}` : ""}
                </p>
                <div className="shubhu-map-ts-list">
                  {trackItems.map((item, index) => {
                    const track = tracks[index];
                    if (!track) return null;
                    return (
                      <SwipeableRow
                        key={`all-${item.videoId}`}
                        track={track}
                        onHold={() => openSheet(index)}
                        onAddToPlaylist={(nextTrack) => setAddTrack(nextTrack)}
                      >
                        <MobileTrackRow
                          item={item}
                          showDuration
                          current={Boolean(currentTrack && currentTrack.id === item.videoId)}
                          playing={isPlaying}
                          onPlay={() => playTrackFromList(index)}
                          onMore={() => openSheet(index)}
                        />
                      </SwipeableRow>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div ref={overlayScrollRef} className="shubhu-map-overlay-scroll">
              <div className="shubhu-map-overlay-top">
                <button
                  type="button"
                  className="shubhu-map-orb shubhu-map-orb-solid"
                  onClick={() => setShowAll(null)}
                  aria-label="Back"
                >
                  <ArrowLeft aria-hidden="true" />
                </button>
              </div>
              <h2 className="shubhu-map-overlay-title">Singles &amp; EPs</h2>
              <div className="shubhu-map-overlay-grid">
                {singles.map((release) => (
                  <ReleaseCard key={`all-${release.browseId}`} release={release} variant="single" />
                ))}
              </div>
            </div>
          )}
        </div>
      ) : null}

      <MobileSongActionSheet
        track={actionSheetTrack}
        onClose={() => setActionSheetTrack(null)}
      />
      <AddToPlaylistModal
        open={Boolean(addTrack)}
        track={addTrack}
        onClose={() => setAddTrack(null)}
      />

      {toast && typeof document !== "undefined"
        ? createPortal(
            <div className="shubhu-map-toast" role="status" aria-live="polite">
              {toast}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

export default MobileArtistView;
