"use client";

/**
 * The four curated rows of a public artist page.
 *
 * Every row is hidden when empty (the parent also filters them out), cards are
 * 148px wide on mobile and 160px from sm up with 44px tap targets, and each rail
 * scrolls inside its own snap container so 375px stays smooth and nothing hides
 * behind the player. Songs play in place; playlist/album/artist cards open the
 * matching page, including other public /u/<slug> pages.
 *
 * Right-click (desktop) or long-press (mobile) on a card opens the actions that
 * make sense for that card: Play / Play next / Add to queue / Copy link /
 * Add to playlist / Add to library, and — only for the page owner — Reorder
 * the row sideways and Remove from page. Reordering is horizontal and its
 * "Done" control lives in the section header plus the page banner.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Disc3,
  ExternalLink,
  LibraryBig,
  ListMusic,
  ListPlus,
  Mic2,
  Music,
  Play,
  Plus,
  Shuffle,
  SkipForward,
  Trash2,
} from "lucide-react";
import { createPortal } from "react-dom";
import { usePlayer } from "@/context/PlayerContext";
import type { Track } from "@/lib/types";
import type { ArtistPageItem, ArtistPageSection, ArtistSectionKey } from "@/lib/artistPageContent";
import { showToast, showToastError } from "@/lib/settingsFeedback";
import { ReorderableRail } from "@/components/artist-page/ReorderableRail";

const MENU_WIDTH = 236;
const LONG_PRESS_MS = 500;

function formatDuration(seconds: number): string {
  if (!seconds) return "";
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${minutes}:${rest < 10 ? "0" : ""}${rest}`;
}

function songToTrack(item: ArtistPageItem): Track {
  return {
    id: item.youtubeId || item.itemId,
    title: item.title,
    artist: item.subtitle || "",
    album: item.type === "album" ? item.subtitle || "" : "",
    coverUrl: item.coverUrl || "",
    duration: item.duration || 0,
    youtubeId: item.youtubeId || item.itemId,
  };
}

/** Where a card goes. Songs return null because they play in place. */
function hrefForItem(item: ArtistPageItem): string | null {
  if (item.type === "playlist") {
    return `/playlist/${encodeURIComponent(item.browseId || item.itemId)}`;
  }
  if (item.type === "album") {
    return `/album/${encodeURIComponent(item.browseId || item.itemId)}`;
  }
  if (item.type === "artist") {
    // New catalogue picks store a browseId; older artist-page picks use the slug.
    return item.browseId
      ? `/artist/${encodeURIComponent(item.browseId)}`
      : `/u/${encodeURIComponent(item.itemId)}`;
  }
  return null;
}

interface RawApiTrack {
  videoId?: string;
  title?: string;
  artist?: string;
  album?: string;
  thumbnail?: string;
  duration?: number;
}

function rawToTrack(raw: RawApiTrack): Track {
  const videoId = raw.videoId || "";
  return {
    id: videoId,
    title: raw.title || "Untitled",
    artist: raw.artist || "",
    album: raw.album || "",
    coverUrl: raw.thumbnail || "",
    duration: raw.duration || 0,
    youtubeId: videoId,
  };
}

/** Loads the songs behind a playlist / album / artist card for Play + Queue. */
async function resolveCollectionTracks(item: ArtistPageItem): Promise<Track[]> {
  let endpoint = "";
  if (item.type === "playlist") {
    const id = item.browseId || item.itemId;
    endpoint = id.startsWith("pl_")
      ? `/api/user-playlist?id=${encodeURIComponent(id)}`
      : `/api/playlist?id=${encodeURIComponent(id)}`;
  } else if (item.type === "album") {
    endpoint = `/api/album?id=${encodeURIComponent(item.browseId || item.itemId)}`;
  } else if (item.type === "artist") {
    if (!item.browseId) return [];
    endpoint = `/api/artist?id=${encodeURIComponent(item.browseId)}`;
  }
  if (!endpoint) return [];
  const res = await fetch(endpoint, { cache: "no-store" });
  if (!res.ok) throw new Error("Couldn't load those songs");
  const body = (await res.json()) as { tracks?: RawApiTrack[] };
  return (body.tracks ?? []).map(rawToTrack).filter((track) => track.id);
}

function CoverArt({ item }: { item: ArtistPageItem }) {
  const [failed, setFailed] = useState(false);
  const showImage = Boolean(item.coverUrl) && !failed;
  const Icon =
    item.type === "playlist"
      ? ListMusic
      : item.type === "album"
        ? Disc3
        : item.type === "artist"
          ? Mic2
          : Music;

  return (
    <span
      className="relative block aspect-square w-full overflow-hidden rounded-xl border border-white/10"
      style={{
        background:
          "linear-gradient(150deg, rgba(var(--theme-accent-rgb), 0.34) 0%, rgba(14,12,18,0.96) 78%)",
      }}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={item.coverUrl ?? ""}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
        />
      ) : (
        <span className="absolute inset-0 grid place-items-center">
          <Icon className="h-7 w-7" style={{ color: "var(--theme-accent-strong)" }} aria-hidden="true" />
        </span>
      )}
      <span className="sr-only">{item.title}</span>
    </span>
  );
}

function CardBody({ item }: { item: ArtistPageItem }) {
  const detail =
    item.type === "song"
      ? [item.subtitle, formatDuration(item.duration)].filter(Boolean).join(" · ")
      : item.type === "playlist"
        ? item.trackCount > 0
          ? `${item.trackCount} songs`
          : "Playlist"
        : item.subtitle || (item.type === "artist" ? "Artist" : "");

  return (
    <>
      <span className="mt-2 block truncate text-sm font-semibold text-white">{item.title}</span>
      {detail && <span className="block truncate text-[11px] text-neutral-500">{detail}</span>}
    </>
  );
}

type MenuPoint = { x: number; y: number };
type MenuPanel = "main" | "playlists";

const ROW_NOUN: Record<ArtistSectionKey, [string, string]> = {
  picks: ["song", "songs"],
  playlists: ["playlist", "playlists"],
  albums: ["album", "albums"],
  artist: ["artist", "artists"],
};

function ItemCard({
  item,
  sectionKey,
  isCurrent,
  canEdit,
  reorderMode,
  pickQueue,
  onChanged,
  onStartReorder,
}: {
  item: ArtistPageItem;
  sectionKey: ArtistSectionKey;
  isCurrent: boolean;
  canEdit: boolean;
  reorderMode: boolean;
  pickQueue: Track[];
  onChanged: () => void;
  onStartReorder: (section: ArtistSectionKey) => void;
}) {
  const router = useRouter();
  const {
    playTrack,
    playNext,
    setAppQueue,
    queue,
    playShuffledQueue,
    playlists,
    addToPlaylist,
    savedPlaylists,
    toggleSavedPlaylist,
    savedAlbums,
    toggleSavedAlbum,
    followedArtists,
    toggleFollowArtist,
  } = usePlayer();
  const base = "group w-[148px] shrink-0 snap-start sm:w-[160px]";
  const [menu, setMenu] = useState<MenuPoint | null>(null);
  const [panel, setPanel] = useState<MenuPanel>("main");
  const [busy, setBusy] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const longPressRef = useRef<number | null>(null);
  const movedRef = useRef(false);
  const suppressClickRef = useRef(false);

  const clearLongPress = useCallback(() => {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  }, []);

  const openMenu = useCallback((x: number, y: number) => {
    const maxX = typeof window === "undefined" ? x : window.innerWidth - MENU_WIDTH - 8;
    const maxY = typeof window === "undefined" ? y : window.innerHeight - 96;
    setPanel("main");
    setMenu({
      x: Math.max(8, Math.min(x, Math.max(8, maxX))),
      y: Math.max(8, Math.min(y, maxY)),
    });
  }, []);

  const closeMenu = useCallback(() => {
    setMenu(null);
    setPanel("main");
  }, []);

  // Keep the portalled menu inside the viewport once its real height is known.
  useEffect(() => {
    if (!menu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    if (menu.x > maxX || menu.y > maxY) {
      setMenu({ x: Math.min(menu.x, maxX), y: Math.min(menu.y, maxY) });
    }
  }, [menu, panel]);

  // Close on outside press, Escape, scroll or resize.
  useEffect(() => {
    if (!menu) return;
    const close = () => closeMenu();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-artist-card-menu]")) return;
      close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [menu, closeMenu]);

  useEffect(() => () => clearLongPress(), [clearLongPress]);

  const href = hrefForItem(item);
  const track = item.type === "song" ? songToTrack(item) : null;

  const openTarget = useCallback(() => {
    if (track) {
      void playTrack(track, pickQueue.length > 0 ? pickQueue : undefined);
      return;
    }
    if (href) router.push(href);
  }, [track, href, pickQueue, playTrack, router]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    movedRef.current = false;
    if (reorderMode) return;
    if (event.pointerType === "mouse") return;
    const { clientX, clientY } = event;
    clearLongPress();
    longPressRef.current = window.setTimeout(() => {
      longPressRef.current = null;
      if (!movedRef.current) {
        // The following click after the finger lifts must not also activate
        // the card (which would play or navigate behind the open menu).
        suppressClickRef.current = true;
        openMenu(clientX, clientY);
      }
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = () => {
    movedRef.current = true;
    clearLongPress();
  };

  const handlePointerUp = () => {
    clearLongPress();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (reorderMode) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openTarget();
    }
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      openMenu(rect.left + rect.width / 2, rect.top + rect.height / 2);
    }
  };

  const removeItem = async () => {
    closeMenu();
    try {
      const res = await fetch("/api/artist-page/items", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ section: sectionKey, itemId: item.itemId }),
      });
      const data: { success?: boolean; error?: string } = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        showToastError(data.error || "Couldn't remove item");
        return;
      }
      showToast("Removed from artist page");
      onChanged();
    } catch {
      showToastError("Couldn't remove item");
    }
  };

  const copyLink = async () => {
    closeMenu();
    const url =
      item.type === "song"
        ? `https://music.youtube.com/watch?v=${encodeURIComponent(item.youtubeId || item.itemId)}`
        : href
          ? `${window.location.origin}${href}`
          : "";
    if (!url) {
      showToastError("This card has no link");
      return;
    }
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
        throw new Error("clipboard-unavailable");
      }
      await navigator.clipboard.writeText(url);
      showToast("Link copied");
    } catch {
      showToastError("Couldn't copy the link");
    }
  };

  const addSongToPlaylist = async (playlistId: string, playlistName: string) => {
    if (!track) return;
    closeMenu();
    try {
      await addToPlaylist(playlistId, track);
      showToast(`Added to ${playlistName}`);
    } catch {
      showToastError("Couldn't add to that playlist");
    }
  };

  const createPlaylistWithSong = () => {
    if (!track || typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent("shubhu:create-playlist", { detail: { track } }));
    closeMenu();
  };

  const withCollection = async (
    action: (tracks: Track[]) => Promise<void> | void,
    failureMessage: string,
  ) => {
    if (busy) return;
    setBusy(true);
    closeMenu();
    showToast(`Loading ${item.title}…`);
    try {
      const tracks = await resolveCollectionTracks(item);
      if (tracks.length === 0) {
        showToastError(failureMessage);
        return;
      }
      await action(tracks);
    } catch {
      showToastError(failureMessage);
    } finally {
      setBusy(false);
    }
  };

  const playCollection = (shuffle: boolean) =>
    withCollection(async (tracks) => {
      if (shuffle) await playShuffledQueue(tracks);
      else await playTrack(tracks[0], tracks);
    }, "Couldn't play that right now");

  const queueCollection = () =>
    withCollection(async (tracks) => {
      const existing = new Set(queue.map((queued) => queued.id));
      const next = tracks.filter((entry) => !existing.has(entry.id));
      if (next.length === 0) {
        showToast("Already in your queue");
        return;
      }
      setAppQueue([...queue, ...next]);
      showToast(`Added ${next.length} ${next.length === 1 ? "song" : "songs"} to queue`);
    }, "Couldn't add that to your queue");

  const toggleLibrary = () => {
    closeMenu();
    if (item.type === "playlist") {
      const saved = savedPlaylists.some(
        (entry) => entry.id === item.itemId || entry.id === item.browseId,
      );
      toggleSavedPlaylist({
        id: item.itemId,
        title: item.title,
        author: item.subtitle || "",
        thumbnail: item.coverUrl || "",
        trackCount: item.trackCount || 0,
      });
      showToast(saved ? "Removed from your library" : "Added to your library");
      return;
    }
    if (item.type === "album") {
      const saved = savedAlbums.some(
        (entry) => entry.id === item.itemId || entry.id === (item.browseId || item.itemId),
      );
      toggleSavedAlbum({
        id: item.itemId,
        title: item.title,
        author: item.subtitle || "",
        thumbnail: item.coverUrl || "",
        trackCount: item.trackCount || 0,
      });
      showToast(saved ? "Removed from your library" : "Added to your library");
      return;
    }
    if (item.type === "artist" && item.browseId) {
      const saved = followedArtists.some((entry) => entry.browseId === item.browseId);
      toggleFollowArtist({
        browseId: item.browseId,
        name: item.title,
        thumbnail: item.coverUrl || "",
      });
      showToast(saved ? "Removed from your library" : "Added to your library");
    }
  };

  const librarySaved =
    (item.type === "playlist" &&
      savedPlaylists.some((entry) => entry.id === item.itemId || entry.id === item.browseId)) ||
    (item.type === "album" &&
      savedAlbums.some(
        (entry) => entry.id === item.itemId || entry.id === (item.browseId || item.itemId),
      )) ||
    (item.type === "artist" &&
      Boolean(item.browseId) &&
      followedArtists.some((entry) => entry.browseId === item.browseId));

  const noun = ROW_NOUN[sectionKey];

  const menuContent = menu ? (
    <div
      ref={menuRef}
      data-artist-card-menu
      role="menu"
      aria-label={`Options for ${item.title}`}
      className="fixed z-[101] max-h-[calc(100vh-16px)] overflow-y-auto rounded-lg border border-neutral-800 bg-neutral-950 p-1.5 shadow-2xl backdrop-blur-sm"
      style={{ left: menu.x, top: menu.y, width: MENU_WIDTH }}
    >
      {panel === "playlists" ? (
        <>
          <button
            type="button"
            onClick={() => setPanel("main")}
            className="flex min-h-10 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs font-semibold uppercase tracking-wide text-neutral-400 hover:bg-neutral-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Add to playlist
          </button>
          <div className="my-1 h-px bg-neutral-800" />
          {playlists.length === 0 && (
            <p className="px-2.5 py-2 text-xs text-neutral-500">No playlists yet.</p>
          )}
          {playlists.map((playlist) => (
            <MenuButton
              key={playlist.id}
              icon={<ListMusic className="h-4 w-4" />}
              label={playlist.name}
              hint={playlist.trackCount ? `${playlist.trackCount}` : undefined}
              onClick={() => void addSongToPlaylist(playlist.id, playlist.name)}
            />
          ))}
          <div className="my-1 h-px bg-neutral-800" />
          <MenuButton
            icon={<Plus className="h-4 w-4" />}
            label="New playlist"
            onClick={createPlaylistWithSong}
          />
        </>
      ) : (
        <>
          {track && (
            <>
              <MenuButton
                icon={<Play className="h-4 w-4" />}
                label="Play"
                onClick={() => {
                  closeMenu();
                  void playTrack(track);
                }}
              />
              <MenuButton
                icon={<SkipForward className="h-4 w-4" />}
                label="Play next"
                onClick={() => {
                  closeMenu();
                  playNext(track);
                  showToast("Playing next");
                }}
              />
              <MenuButton
                icon={<ListPlus className="h-4 w-4" />}
                label="Add to queue"
                onClick={() => {
                  closeMenu();
                  if (!queue.some((queued: Track) => queued.id === track.id)) {
                    setAppQueue([...queue, track]);
                  }
                  showToast("Added to queue");
                }}
              />
              <MenuButton icon={<Copy className="h-4 w-4" />} label="Copy link" onClick={() => void copyLink()} />
              <MenuButton
                icon={<ListMusic className="h-4 w-4" />}
                label="Add to playlist"
                trailing={<ChevronRight className="h-4 w-4 text-neutral-500" />}
                onClick={() => setPanel("playlists")}
              />
            </>
          )}

          {href && (
            <>
              <MenuButton
                icon={<ExternalLink className="h-4 w-4" />}
                label="Open"
                onClick={() => {
                  closeMenu();
                  router.push(href);
                }}
              />
              {item.type !== "song" && (
                <>
                  <MenuButton
                    icon={<Play className="h-4 w-4" />}
                    label="Play"
                    onClick={() => void playCollection(false)}
                  />
                  <MenuButton
                    icon={<Shuffle className="h-4 w-4" />}
                    label="Shuffle play"
                    onClick={() => void playCollection(true)}
                  />
                  <MenuButton
                    icon={<ListPlus className="h-4 w-4" />}
                    label="Add to queue"
                    onClick={() => void queueCollection()}
                  />
                  <MenuButton icon={<Copy className="h-4 w-4" />} label="Copy link" onClick={() => void copyLink()} />
                  {(item.type !== "artist" || Boolean(item.browseId)) && (
                    <MenuButton
                      icon={<LibraryBig className="h-4 w-4" />}
                      label={librarySaved ? "Remove from library" : "Add to library"}
                      onClick={toggleLibrary}
                    />
                  )}
                </>
              )}
            </>
          )}

          {canEdit && (
            <>
              <div className="my-1 h-px bg-neutral-800" />
              <MenuButton
                icon={<ArrowUpDown className="h-4 w-4" />}
                label={`Reorder ${noun[1]}`}
                onClick={() => {
                  closeMenu();
                  onStartReorder(sectionKey);
                }}
              />
              <MenuButton
                icon={<Trash2 className="h-4 w-4" />}
                label="Remove from page"
                danger
                onClick={() => void removeItem()}
              />
            </>
          )}
        </>
      )}
    </div>
  ) : null;

  return (
    <>
      <div
        role="button"
        tabIndex={reorderMode ? -1 : 0}
        aria-label={track ? `Play ${item.title}` : `Open ${item.title}`}
        onClick={() => {
          if (reorderMode) return;
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          openTarget();
        }}
        onKeyDown={handleKeyDown}
        onContextMenu={(event) => {
          event.preventDefault();
          if (reorderMode) return;
          if (window.matchMedia("(min-width: 768px)").matches) {
            openMenu(event.clientX, event.clientY);
          }
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`${base} cursor-pointer text-left select-none ${
          reorderMode ? "cursor-grab" : ""
        } ${isCurrent ? "rounded-xl ring-1 ring-[var(--theme-accent)]" : ""}`}
      >
        <CoverArt item={item} />
        <CardBody item={item} />
      </div>
      {menuContent && typeof document !== "undefined" ? createPortal(menuContent, document.body) : null}
      {busy && (
        <span className="sr-only" role="status">
          Loading {item.title}
        </span>
      )}
    </>
  );
}

function MenuButton({
  icon,
  label,
  hint,
  trailing,
  onClick,
  danger = false,
}: {
  icon: React.ReactNode;
  label: string;
  hint?: string;
  trailing?: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`flex min-h-10 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm transition-colors hover:bg-neutral-900 ${
        danger ? "text-rose-400 hover:bg-rose-500/10" : "text-neutral-200"
      }`}
    >
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && <span className="shrink-0 font-mono text-[10px] text-neutral-500">{hint}</span>}
      {trailing}
    </button>
  );
}

export function ArtistSections({
  sections,
  displayName,
  reorderMode,
  onMove,
  canEdit = false,
  onChanged,
  itemReorderSection,
  onStartItemReorder,
  onFinishItemReorder,
  onSaveItemOrder,
}: {
  sections: ArtistPageSection[];
  displayName: string;
  reorderMode: boolean;
  onMove: (key: ArtistSectionKey, direction: -1 | 1) => void;
  canEdit?: boolean;
  onChanged?: () => void;
  itemReorderSection?: ArtistSectionKey | null;
  onStartItemReorder?: (key: ArtistSectionKey) => void;
  onFinishItemReorder?: () => void;
  onSaveItemOrder?: (key: ArtistSectionKey, items: ArtistPageItem[]) => void;
}) {
  const { currentTrack } = usePlayer();
  const picks = sections.find((section) => section.key === "picks")?.items ?? [];
  const picksQueue = picks.filter((item) => item.type === "song").map(songToTrack);

  return (
    <div className="mt-8 space-y-8 sm:mt-10 sm:space-y-10">
      {sections.map((section, index) => {
        const headingId = `artist-page-${section.key}`;
        const canUp = index > 0;
        const canDown = index < sections.length - 1;
        const sectionReordering = itemReorderSection === section.key;
        return (
          <section key={section.key} aria-labelledby={headingId}>
            <div className="mb-3 flex min-h-11 items-center justify-between gap-2">
              <h2
                id={headingId}
                className="min-w-0 truncate font-display text-[18px] font-semibold tracking-tight text-white sm:text-xl"
              >
                {section.title}
              </h2>
              <div className="flex shrink-0 items-center gap-1">
                <span className="font-mono text-[11px] text-neutral-500">{section.items.length}</span>
                {reorderMode && (
                  <div data-reorder-ui className="ml-1 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onMove(section.key, -1)}
                      disabled={!canUp}
                      aria-label={`Move ${section.title} up`}
                      className="grid h-11 w-11 place-items-center rounded-full border border-white/10 bg-neutral-900 text-neutral-300 disabled:opacity-30"
                    >
                      <ChevronUp className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onMove(section.key, 1)}
                      disabled={!canDown}
                      aria-label={`Move ${section.title} down`}
                      className="grid h-11 w-11 place-items-center rounded-full border border-white/10 bg-neutral-900 text-neutral-300 disabled:opacity-30"
                    >
                      <ChevronDown className="h-4 w-4" />
                    </button>
                  </div>
                )}
                {sectionReordering && !reorderMode && (
                  <button
                    type="button"
                    data-reorder-ui
                    onClick={() => onFinishItemReorder?.()}
                    className="ml-1 inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-bold transition-transform active:scale-95"
                    style={{
                      backgroundColor: "var(--theme-accent)",
                      color: "var(--theme-accent-contrast)",
                    }}
                  >
                    <Check className="h-4 w-4" />
                    Done
                  </button>
                )}
              </div>
            </div>

            <ReorderableRail
              items={section.items}
              itemKey={(item) => item.id}
              enabled={canEdit && sectionReordering}
              onReorder={(next) => onSaveItemOrder?.(section.key, next)}
              className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain px-4 pb-2 scrollbar-hide sm:mx-0 sm:gap-4 sm:px-0"
            >
              {(item) => (
                <ItemCard
                  item={item}
                  sectionKey={section.key}
                  isCurrent={Boolean(
                    currentTrack && item.type === "song" && item.youtubeId === currentTrack.youtubeId,
                  )}
                  canEdit={canEdit}
                  reorderMode={sectionReordering}
                  pickQueue={picksQueue}
                  onChanged={onChanged ?? (() => {})}
                  onStartReorder={onStartItemReorder ?? (() => {})}
                />
              )}
            </ReorderableRail>
          </section>
        );
      })}

      <p className="sr-only">{displayName}</p>
    </div>
  );
}
