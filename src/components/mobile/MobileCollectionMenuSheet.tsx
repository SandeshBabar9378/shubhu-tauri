"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "@/lib/appRouter";
import {
  BookmarkMinus,
  BookmarkPlus,
  ChevronRight,
  Download,
  FolderPlus,
  ListEnd,
  ListMusic,
  Play,
  Share2,
  Shuffle,
} from "lucide-react";
import { downloadManager } from "@/lib/downloadManager";
import { usePlayer } from "@/context/PlayerContext";
import { useDataMode } from "@/hooks/useDataMode";
import { useAnchoredSheet } from "@/hooks/useAnchoredSheet";
import type { LongPressAnchor } from "@/hooks/useLongPress";
import { FolderSheet } from "@/components/library/FolderSheet";
import { applyStableArtworkFallback, getDefaultArtworkFallbackUrl } from "@/lib/artwork";
import type { LibraryFolder } from "@/lib/libraryFolders";
import { mixIdFromPlaylist, mixPlaylistDescription, saveLocalMix } from "@/lib/localMix";
import { showSettingSaved } from "@/lib/settingsFeedback";
import type { OgMix } from "@/lib/ogHome";
import type { Track } from "@/lib/types";
import "./MobileCollectionMenuSheet.css";

export interface CollectionMenuTarget {
  kind: "playlist" | "album" | "mix";
  /** Normalized playlist id (no VL prefix), album id, or mix id. */
  id: string;
  title: string;
  author?: string;
  artwork?: string;
  mix?: OgMix;
}

interface RawTrack {
  videoId?: string;
  title?: string;
  artist?: string;
  album?: string;
  thumbnail?: string;
  duration?: number;
}

const tracksCache = new Map<string, Promise<Track[]>>();

function rawToTrack(item: RawTrack): Track | null {
  if (!item?.videoId || !item?.title) return null;
  return {
    id: item.videoId,
    title: item.title,
    artist: item.artist || "Unknown Artist",
    album: item.album || "",
    coverUrl: item.thumbnail || getDefaultArtworkFallbackUrl(),
    duration: item.duration || 0,
    youtubeId: item.videoId,
  };
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function loadCollectionTracks(target: CollectionMenuTarget): Promise<Track[]> {
  if (target.kind === "mix") {
    return Promise.resolve(target.mix?.tracks ?? []);
  }
  const key = `${target.kind}:${target.id}`;
  const cached = tracksCache.get(key);
  if (cached) return cached;
  const endpoint =
    target.kind === "album"
      ? `/api/album?id=${encodeURIComponent(target.id)}`
      : `/api/playlist?id=${encodeURIComponent(target.id)}`;
  const promise = fetchJson<{ tracks?: RawTrack[] }>(endpoint)
    .then((data) =>
      Array.isArray(data?.tracks)
        ? data.tracks.map(rawToTrack).filter((track): track is Track => track !== null)
        : [],
    )
    .catch(() => []);
  tracksCache.set(key, promise);
  return promise;
}

function CollectionMenuDialog({
  target,
  anchor,
  onClose,
  onAddToFolder,
}: {
  target: CollectionMenuTarget;
  anchor: LongPressAnchor | null;
  onClose: () => void;
  onAddToFolder: () => void;
}) {
  const router = useRouter();
  const { mode } = useDataMode();
  const {
    playTrack,
    playShuffledQueue,
    playNext,
    setAppQueue,
    queue,
    currentTrack,
    savedPlaylists,
    savedAlbums,
    toggleSavedPlaylist,
    toggleSavedAlbum,
    downloadTracks, downloadJobs, downloadRecords, downloadCollections, deleteCollectionDownloads,
    createPlaylist,
    addToPlaylist,
    deletePlaylist,
    playlists,
  } = usePlayer();
  const playOptions = mode === "low" ? { appendSimilar: false } : undefined;

  const downloadGroupId = target.kind === "album" ? "album:" + target.id : target.kind === "mix" ? "mix:" + target.id : "playlist:" + target.id;
  const collectionJobs = downloadJobs.filter(j => j.groupId === downloadGroupId || j.groupIds?.includes(downloadGroupId));
  const hasPending = collectionJobs.some(j => ["queued","downloading","waiting-network","paused"].includes(j.status));
  const collection = downloadCollections.find(c => c.id === downloadGroupId);
  const hasFiles = collection?.trackIds.some(id => !collection.excludedTrackIds?.includes(id) && downloadRecords.some(r=>r.id===id));
  const artwork = target.artwork || getDefaultArtworkFallbackUrl();
  const { wrapRef, style: sheetStyle, placement } = useAnchoredSheet(
    anchor,
    `${target.kind}:${target.id}:${savedPlaylists.length}:${savedAlbums.length}`,
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (typeof document === "undefined") return null;

  const finish = (message: string) => {
    onClose();
    showSettingSaved(message);
  };

  const isPlaylistSaved =
    target.kind === "playlist" &&
    savedPlaylists.some((entry) => entry.id === target.id || entry.id === `VL${target.id}`);
  const isAlbumSaved = target.kind === "album" && savedAlbums.some((entry) => entry.id === target.id);
  const savedMixPlaylist =
    target.kind === "mix"
      ? playlists.find(
          (entry) =>
            mixIdFromPlaylist(entry.name, entry.description) === target.id ||
            entry.name === target.title,
        )
      : undefined;
  const savedToLibrary =
    target.kind === "playlist"
      ? isPlaylistSaved
      : target.kind === "album"
        ? isAlbumSaved
        : Boolean(savedMixPlaylist);
  const libraryLabel = savedToLibrary ? "Remove from Library" : "Add to Library";
  const openLabel =
    target.kind === "album" ? "Open album" : target.kind === "mix" ? "Open mix" : "Open playlist";

  const handleLibrary = () => {
    if (target.kind === "playlist") {
      toggleSavedPlaylist({
        id: target.id,
        title: target.title,
        author: target.author || "YouTube Music",
        thumbnail: artwork,
        trackCount: 0,
      });
      finish(isPlaylistSaved ? "Removed from Library" : "Added to Library");
      return;
    }
    if (target.kind === "album") {
      toggleSavedAlbum({
        id: target.id,
        title: target.title,
        author: target.author || "Unknown Artist",
        thumbnail: artwork,
        trackCount: 0,
      });
      finish(isAlbumSaved ? "Removed from Library" : "Added to Library");
      return;
    }
    // Mixes are local: toggle a personal playlist copy in the Library.
    onClose();
    void (async () => {
      if (savedMixPlaylist) {
        await deletePlaylist(savedMixPlaylist.id);
        showSettingSaved("Removed from Library");
        return;
      }
      const tracks = target.mix?.tracks ?? [];
      if (tracks.length === 0) {
        showSettingSaved("This mix has no songs");
        return;
      }
      const playlistId = await createPlaylist(
        target.title,
        mixPlaylistDescription(target.id, target.author),
      );
      if (!playlistId) {
        showSettingSaved("Couldn't save this mix");
        return;
      }
      for (const track of tracks) await addToPlaylist(playlistId, track);
      showSettingSaved("Added to Library");
    })();
  };

  const handlePlay = () => {
    onClose();
    void loadCollectionTracks(target).then((tracks) => {
      if (tracks.length === 0) {
        showSettingSaved("Couldn't load songs");
        return;
      }
      void playTrack(tracks[0], tracks, playOptions);
    });
  };

  const handleShuffle = () => {
    onClose();
    void loadCollectionTracks(target).then((tracks) => {
      if (tracks.length === 0) {
        showSettingSaved("Couldn't load songs");
        return;
      }
      void playShuffledQueue(tracks);
    });
  };

  const handlePlayNext = () => {
    onClose();
    void loadCollectionTracks(target).then((tracks) => {
      if (tracks.length === 0) {
        showSettingSaved("Couldn't load songs");
        return;
      }
      if (!currentTrack) {
        void playTrack(tracks[0], tracks, playOptions);
        return;
      }
      // playNext inserts one track after the current one; reverse keeps the order.
      [...tracks].reverse().forEach((track) => playNext(track));
      showSettingSaved("Playing next");
    });
  };

  const handleAddQueue = () => {
    onClose();
    void loadCollectionTracks(target).then((tracks) => {
      if (tracks.length === 0) {
        showSettingSaved("Couldn't load songs");
        return;
      }
      const ids = new Set(queue.map((track) => track.id));
      const additions = tracks.filter((track) => !ids.has(track.id));
      if (additions.length > 0) setAppQueue([...queue, ...additions]);
      showSettingSaved(additions.length > 0 ? "Added to queue" : "Already in queue");
    });
  };

  const handleDownloadAll = () => {
    onClose();
    void loadCollectionTracks(target).then(async (tracks) => {
      if (tracks.length === 0) {
        showSettingSaved("Couldn't load songs");
        return;
      }
      const groupKind = target.kind === "album" ? "album" : "playlist";
      const result = await downloadTracks(tracks, {
        kind: groupKind,
        id: target.kind === "mix" ? `mix:${target.id}` : `${groupKind}:${target.id}`,
        title: target.title,
        index: 0,
        total: tracks.length,
        artworkUrl: artwork,
        author: target.author || undefined,
      });
      if (result.batchId === "mobile-only") {
        showSettingSaved("Downloads are available in the mobile app only.");
      } else if (result.unavailable.length === tracks.length) {
        showSettingSaved("No songs here have a legal download source.");
      } else if (result.added.length > 0) {
        showSettingSaved(`Downloading ${result.added.length} of ${tracks.length} songs…`);
      } else if (result.duplicates.length > 0) {
        showSettingSaved("Already downloaded or queued.");
      } else {
        showSettingSaved("Nothing to download.");
      }
    });
  };

  const handleOpen = () => {
    if (target.kind === "mix" && target.mix) saveLocalMix(target.mix);
    onClose();
    if (target.kind === "album") router.push(`/album/${encodeURIComponent(target.id)}`);
    else if (target.kind === "mix") router.push(`/mix/${encodeURIComponent(target.id)}`);
    else router.push(`/playlist/${encodeURIComponent(target.id)}`);
  };

  const handleShare = () => {
    onClose();
    const path =
      target.kind === "album"
        ? `/album/${encodeURIComponent(target.id)}`
        : target.kind === "mix"
          ? `/mix/${encodeURIComponent(target.id)}`
          : `/playlist/${encodeURIComponent(target.id)}`;
    const url = typeof window !== "undefined" ? `${window.location.origin}${path}` : path;
    const text = target.author ? `${target.title} — ${target.author}` : target.title;
    void (async () => {
      try {
        if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
          await navigator.share({ title: target.title, text, url });
        } else if (typeof navigator !== "undefined" && navigator.clipboard) {
          await navigator.clipboard.writeText(url);
          showSettingSaved("Link copied to clipboard");
        } else {
          showSettingSaved("Sharing is not available here");
        }
      } catch {
        // The user closed the native share sheet — no action needed.
      }
    })();
  };

  return createPortal(
    <div className="shubhu-colsheet-layer" role="presentation">
      <button
        type="button"
        className="shubhu-colsheet-scrim"
        aria-label="Close options"
        onClick={onClose}
      />
      <div
        ref={wrapRef}
        className={`shubhu-colsheet-wrap${placement === "up" ? " is-up" : ""}`}
        style={sheetStyle}
        role="dialog"
        aria-modal="true"
        aria-label={`Options for ${target.title}`}
      >
        <div className="shubhu-colsheet-head">
          <div className="shubhu-colsheet-art">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={artwork}
              alt=""
              crossOrigin="anonymous"
              referrerPolicy="no-referrer"
              draggable={false}
              onError={(event) => applyStableArtworkFallback(event.currentTarget)}
            />
          </div>
          <h2 className="shubhu-colsheet-title">{target.title}</h2>
          {target.author ? <p className="shubhu-colsheet-author">{target.author}</p> : null}
        </div>

        <div className="shubhu-colsheet-panel">
          <button type="button" className="shubhu-colsheet-row" onClick={handleLibrary}>
            <span>{libraryLabel}</span>
            {savedToLibrary ? (
              <BookmarkMinus aria-hidden="true" />
            ) : (
              <BookmarkPlus aria-hidden="true" />
            )}
          </button>

          <div className="shubhu-colsheet-divider" aria-hidden="true" />

          <button type="button" className="shubhu-colsheet-row" onClick={handlePlay}>
            <span>Play</span>
            <Play aria-hidden="true" />
          </button>
          <button type="button" className="shubhu-colsheet-row" onClick={handleShuffle}>
            <span>Shuffle</span>
            <Shuffle aria-hidden="true" />
          </button>
          <button type="button" className="shubhu-colsheet-row" onClick={handlePlayNext}>
            <span>Play next</span>
            <ListEnd aria-hidden="true" />
          </button>
          <button type="button" className="shubhu-colsheet-row" onClick={handleAddQueue}>
            <span>Add to queue</span>
            <ListMusic aria-hidden="true" />
          </button>
          <button type="button" className="shubhu-colsheet-row" onClick={onAddToFolder}>
            <span>Add to folder</span>
            <FolderPlus aria-hidden="true" />
          </button>
          <button type="button" className="shubhu-colsheet-row" onClick={handleDownloadAll}>
            <span>Download all</span>
            <Download aria-hidden="true" />
          </button>
          {hasPending && <><button type="button" className="shubhu-colsheet-row" onClick={()=>{downloadManager.pauseGroup(downloadGroupId);onClose()}}>Pause downloads</button><button type="button" className="shubhu-colsheet-row" onClick={()=>{downloadManager.resumeGroup(downloadGroupId);onClose()}}>Resume downloads</button><button type="button" className="shubhu-colsheet-row" onClick={()=>{downloadManager.cancelGroup(downloadGroupId);onClose()}}>Cancel download</button></>}
          {hasFiles && <button type="button" className="shubhu-colsheet-row" onClick={()=>{onClose();if(window.confirm("Delete this collection’s downloaded audio? Shared audio will be kept.")) void deleteCollectionDownloads(downloadGroupId)}}>Delete downloads</button>}
          <button type="button" className="shubhu-colsheet-row" onClick={handleOpen}>
            <span>{openLabel}</span>
            <ChevronRight aria-hidden="true" />
          </button>
          <button type="button" className="shubhu-colsheet-row" onClick={handleShare}>
            <span>Share</span>
            <Share2 aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Phone-only long-press menu for playlist, album and mix cards. Owns the
 * folder picker and scroll lock so the picker stays open after this sheet
 * closes.
 */
export function MobileCollectionMenuSheet({
  target,
  anchor = null,
  onClose,
}: {
  target: CollectionMenuTarget | null;
  anchor?: LongPressAnchor | null;
  onClose: () => void;
}) {
  const {
    user,
    playlists,
    savedPlaylists,
    toggleSavedPlaylist,
    createPlaylist,
    addToPlaylist,
  } = usePlayer();
  const [folderTarget, setFolderTarget] = useState<CollectionMenuTarget | null>(null);
  const [folders, setFolders] = useState<LibraryFolder[]>([]);
  const [folderBusy, setFolderBusy] = useState(false);

  const sheetVisible = Boolean(target);

  useEffect(() => {
    if (!sheetVisible) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [sheetVisible]);

  const loadFolders = useCallback(async () => {
    const userId = user?.id;
    if (!userId) {
      setFolders([]);
      return;
    }
    try {
      const res = await fetch(`/api/library-folders?userId=${encodeURIComponent(userId)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { folders?: LibraryFolder[] } | null;
      setFolders(Array.isArray(data?.folders) ? data.folders : []);
    } catch {
      // Keep the current list; the next attempt retries.
    }
  }, [user?.id]);

  const postFolders = useCallback(
    async (payload: Record<string, unknown>): Promise<boolean> => {
      try {
        const res = await fetch("/api/library-folders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ userId: user?.id, ...payload }),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
    [user?.id],
  );

  const resolveFolderItem = useCallback(async (): Promise<{ type: "playlist" | "album"; id: string } | null> => {
    if (!folderTarget) return null;
    if (folderTarget.kind === "album") return { type: "album", id: folderTarget.id };
    if (folderTarget.kind === "playlist") {
      const existing = savedPlaylists.find(
        (entry) => entry.id === folderTarget.id || entry.id === `VL${folderTarget.id}`,
      );
      if (existing) return { type: "playlist", id: existing.id };
      toggleSavedPlaylist({
        id: folderTarget.id,
        title: folderTarget.title,
        author: folderTarget.author || "YouTube Music",
        thumbnail: folderTarget.artwork || getDefaultArtworkFallbackUrl(),
        trackCount: 0,
      });
      // The Library resolves folder cards from savedPlaylists by this exact id.
      return { type: "playlist", id: folderTarget.id };
    }
    // A mix becomes a personal playlist copy, then joins the folder.
    const tracks = folderTarget.mix?.tracks ?? [];
    const existing = playlists.find((entry) => entry.name === folderTarget.title);
    if (existing && (existing.tracks?.length ?? 0) >= tracks.length) {
      return { type: "playlist", id: existing.id };
    }
    const playlistId = await createPlaylist(folderTarget.title, folderTarget.author || "Mix");
    if (!playlistId) return null;
    for (const track of tracks) await addToPlaylist(playlistId, track);
    return { type: "playlist", id: playlistId };
  }, [addToPlaylist, createPlaylist, folderTarget, playlists, savedPlaylists, toggleSavedPlaylist]);

  const handleFolderMove = (folderId: string) => {
    if (!folderTarget || folderBusy) return;
    setFolderBusy(true);
    const name = folders.find((folder) => folder.id === folderId)?.name ?? "folder";
    void (async () => {
      const item = await resolveFolderItem();
      const ok = item
        ? await postFolders({
            action: "move_item",
            folderId,
            itemType: item.type,
            itemId: item.id,
          })
        : false;
      setFolderBusy(false);
      setFolderTarget(null);
      showSettingSaved(ok ? `Copied to ${name}` : "Couldn't copy item");
    })();
  };

  const handleFolderCreate = (name: string) => {
    if (!folderTarget || folderBusy) return;
    setFolderBusy(true);
    void (async () => {
      const item = await resolveFolderItem();
      const ok = item
        ? await postFolders({ action: "create_folder", name, item })
        : false;
      setFolderBusy(false);
      setFolderTarget(null);
      showSettingSaved(ok ? `Copied to ${name}` : "Couldn't create folder");
    })();
  };

  const handleFolderRemove = () => {
    if (!folderTarget || folderBusy) return;
    if (folderTarget.kind === "mix") {
      setFolderTarget(null);
      return;
    }
    setFolderBusy(true);
    void (async () => {
      const itemType = folderTarget.kind === "album" ? "album" : "playlist";
      const ok = await postFolders({
        action: "remove_item",
        itemType,
        itemId: folderTarget.id,
      });
      setFolderBusy(false);
      setFolderTarget(null);
      showSettingSaved(ok ? "Removed from folder" : "Couldn't remove item");
    })();
  };

  const currentFolderId = useMemo(() => {
    if (!folderTarget || folderTarget.kind === "mix") return null;
    const type = folderTarget.kind === "album" ? "album" : "playlist";
    const ids =
      folderTarget.kind === "playlist"
        ? new Set([
            folderTarget.id,
            ...savedPlaylists
              .filter((entry) => entry.id === folderTarget.id || entry.id === `VL${folderTarget.id}`)
              .map((entry) => entry.id),
          ])
        : new Set([folderTarget.id]);
    for (const folder of folders) {
      if (
        folder.items.some(
          (item) => item.type === type && ids.has(item.id),
        )
      ) {
        return folder.id;
      }
    }
    return null;
  }, [folderTarget, folders, savedPlaylists]);

  const openFolderPicker = (next: CollectionMenuTarget) => {
    setFolderTarget(next);
    onClose();
    void loadFolders();
  };

  if (typeof document === "undefined") return null;

  return (
    <>
      {target ? (
        <CollectionMenuDialog
          key={`${target.kind}-${target.id}`}
          target={target}
          anchor={anchor}
          onClose={onClose}
          onAddToFolder={() => openFolderPicker(target)}
        />
      ) : null}
      <FolderSheet
        open={folderTarget !== null}
        itemName={folderTarget?.title ?? ""}
        folders={folders}
        currentFolderId={currentFolderId}
        busy={folderBusy}
        onClose={() => setFolderTarget(null)}
        onMove={handleFolderMove}
        onCreate={handleFolderCreate}
        onRemove={handleFolderRemove}
      />
    </>
  );
}

export default MobileCollectionMenuSheet;
