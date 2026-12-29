"use client";
import { useOfflineCollection, useCollectionManifest } from "@/components/OfflineCollection";
import { CollectionDownloadButton } from "@/components/DownloadIndicator";
import { useConnectivity } from "@/lib/connectivity";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, FolderPlus, ListMusic, Play, Plus } from "lucide-react";
import { AnimatedShuffle } from "@/components/animations/MotionIcons";
import { usePlayer } from "@/context/PlayerContext";
import { useDataMode } from "@/hooks/useDataMode";
import { useDetailBack } from "@/hooks/useDetailBack";
import { MobileCollectionView, type MobileCollectionMenuItem } from "@/components/mobile/MobileCollectionView";
import { TrackRow } from "@/components/TrackRow";
import { FolderSheet } from "@/components/library/FolderSheet";
import type { Track } from "@/lib/types";
import { getDefaultArtworkFallbackUrl, getArtworkUrlForRole } from "@/lib/artwork";
import {
  mixIdFromPlaylist,
  mixPlaylistDescription,
  readLocalMix,
  saveLocalMix,
} from "@/lib/localMix";
import { folderItemKey, type LibraryFolder } from "@/lib/libraryFolders";
import type { OgMix } from "@/lib/ogHome";

export function MixView({ id }: { id: string }) {
  const { isOffline } = useConnectivity();
  const collectionId = `mix:${id}`;
  const { goBack, label: backLabel } = useDetailBack();
  const {
    user,
    playlists,
    createPlaylist,
    addToPlaylist,
    playTrack,
    playShuffledQueue,
    isShuffle,
    refreshLibrary,
    deletePlaylist, downloadCollections, downloadRecords, downloadOnline, savedPlaylists, toggleSavedPlaylist,
  } = usePlayer();
  const { mode } = useDataMode();
  const playOptions = isOffline || mode === "low" ? { appendSimilar: false } : undefined;
  const userId = user?.id;
  const [onlineMix, setMix] = useState<OgMix | null>(null);
  const [onlineLoading, setLoading] = useState(true);

  // A mix is treated like a playlist once saved: a playlist copy is created
  // in the Library, which can then be copied into any folder.
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [folders, setFolders] = useState<LibraryFolder[]>([]);
  const [folderSheetOpen, setFolderSheetOpen] = useState(false);
  const [folderBusy, setFolderBusy] = useState(false);

  const local = useOfflineCollection(collectionId);
  const mix = isOffline
    ? local.collection ? ({ id, title: local.collection.name, tracks: local.availableTracks } as OgMix) : null
    : onlineMix;
  const loading = !isOffline && onlineLoading;

  useEffect(() => {
    if (isOffline) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const local = readLocalMix(id);
      if (local) {
        // Show the cached copy immediately, then always replace it with the
        // server mix so every device of the account sees the same songs.
        setMix(local);
        setLoading(false);
      } else {
        setMix(null);
        setLoading(true);
      }
      const params = new URLSearchParams({ id });
      if (userId) params.set("userId", userId);
      fetch(`/api/mix?${params.toString()}`, { cache: "no-store" })
        .then(async (res) => {
          if (!res.ok) throw new Error("mix_not_found");
          return (await res.json()) as { mix?: OgMix };
        })
        .then((data) => {
          if (cancelled) return;
          const next = data.mix ?? null;
          if (next) {
            saveLocalMix(next);
            setMix(next);
          } else if (!local) {
            setMix(null);
          }
          setLoading(false);
        })
        .catch(() => {
          if (cancelled) return;
          if (!local) setMix(null);
          setLoading(false);
        });
    });
    return () => {
      cancelled = true;
    };
  }, [id, userId, isOffline]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const tracks: Track[] = isOffline ? local.availableTracks : mix?.tracks ?? [];
  const downloadGroup = { kind: "playlist", id: collectionId, title: mix?.title ?? "Mix", artworkUrl: tracks[0]?.coverUrl } as const;
  useCollectionManifest(downloadGroup, tracks, !isOffline && !loading && Boolean(mix?.id === id));
  const artwork = isOffline ? local.artwork : tracks[0]?.coverUrl
    ? getArtworkUrlForRole(tracks[0].coverUrl, "large") || getDefaultArtworkFallbackUrl()
    : null;

  // The playlist copy made from this mix, if it was already added.
  const savedMixPlaylist = useMemo(
    () =>
      mix
        ? playlists.find(
            (playlist) =>
              mixIdFromPlaylist(playlist.name, playlist.description) === mix.id ||
              playlist.name === mix.title,
          )
        : undefined,
    [mix, playlists],
  );
  const savedMixPlaylistId = savedMixPlaylist?.id ?? null;
  const autoSavedMix = savedPlaylists.find(p => p.id === collectionId);

  const ensureMixPlaylist = useCallback(async (): Promise<string | null> => {
    if (savedMixPlaylistId) return savedMixPlaylistId;
    if (!mix || mix.tracks.length === 0 || savingRef.current) return null;
    savingRef.current = true;
    setSaving(true);
    try {
      const playlistId = await createPlaylist(
        mix.title,
        mixPlaylistDescription(mix.id, mix.subtitle),
      );
      if (!playlistId) return null;
      for (const track of mix.tracks) await addToPlaylist(playlistId, track);
      await refreshLibrary();
      return playlistId;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [addToPlaylist, createPlaylist, mix, refreshLibrary, savedMixPlaylistId]);

  const handleAddToLibrary = useCallback(async (): Promise<string> => {
    if (savedMixPlaylistId || autoSavedMix) {
      setNotice("Already in your library");
      return "Already in your library";
    }
    if (tracks.length === 0) return "This mix has no songs";
    const playlistId = await ensureMixPlaylist();
    if (!playlistId) return "Couldn't add this mix";
    setNotice("Added to library");
    return "Added to library";
  }, [ensureMixPlaylist, savedMixPlaylistId, autoSavedMix, tracks.length]);

  const handleRemoveFromLibrary = useCallback(async (): Promise<string> => {
    if (autoSavedMix) { toggleSavedPlaylist(autoSavedMix); setNotice("Removed from library"); return "Removed from library"; }
    if (!savedMixPlaylistId) return "Not in your library";
    await deletePlaylist(savedMixPlaylistId);
    await refreshLibrary();
    setNotice("Removed from library");
    return "Removed from library";
  }, [deletePlaylist, refreshLibrary, savedMixPlaylistId, autoSavedMix, toggleSavedPlaylist]);

  const handleToggleLibrary = useCallback(async (): Promise<string> => {
    return savedMixPlaylistId || autoSavedMix ? handleRemoveFromLibrary() : handleAddToLibrary();
  }, [handleAddToLibrary, handleRemoveFromLibrary, savedMixPlaylistId, autoSavedMix]);

  const loadFolders = useCallback(async () => {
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
      // Keep the current list; the next visit retries.
    }
  }, [userId]);

  const postFolders = useCallback(
    async (payload: Record<string, unknown>): Promise<boolean> => {
      try {
        const res = await fetch("/api/library-folders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ userId, ...payload }),
        });
        if (!res.ok) return false;
        await loadFolders();
        return true;
      } catch {
        return false;
      }
    },
    [loadFolders, userId],
  );

  const openFolderPicker = useCallback(() => {
    void loadFolders();
    setFolderSheetOpen(true);
  }, [loadFolders]);

  const currentFolderId = useMemo(() => {
    if (!savedMixPlaylistId) return null;
    const key = folderItemKey("playlist", savedMixPlaylistId);
    for (const folder of folders) {
      if (folder.items.some((item) => folderItemKey(item.type, item.id) === key)) return folder.id;
    }
    return null;
  }, [folders, savedMixPlaylistId]);

  const handleFolderMove = async (folderId: string) => {
    if (folderBusy) return;
    setFolderBusy(true);
    const name = folders.find((folder) => folder.id === folderId)?.name ?? "folder";
    const playlistId = await ensureMixPlaylist();
    const ok = playlistId
      ? await postFolders({
          action: "move_item",
          folderId,
          itemType: "playlist",
          itemId: playlistId,
        })
      : false;
    setFolderBusy(false);
    setFolderSheetOpen(false);
    setNotice(ok ? `Copied to ${name}` : "Couldn't copy item");
  };

  const handleFolderCreate = async (name: string) => {
    if (folderBusy) return;
    setFolderBusy(true);
    const playlistId = await ensureMixPlaylist();
    const ok = playlistId
      ? await postFolders({
          action: "create_folder",
          name,
          item: { type: "playlist", id: playlistId },
        })
      : false;
    setFolderBusy(false);
    setFolderSheetOpen(false);
    setNotice(ok ? `Copied to ${name}` : "Couldn't create folder");
  };

  const handleFolderRemove = async () => {
    if (!savedMixPlaylistId || folderBusy) return;
    setFolderBusy(true);
    const ok = await postFolders({
      action: "remove_item",
      itemType: "playlist",
      itemId: savedMixPlaylistId,
    });
    setFolderBusy(false);
    setFolderSheetOpen(false);
    setNotice(ok ? "Removed from folder" : "Couldn't remove item");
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
      label: savedMixPlaylist || autoSavedMix
        ? "Remove from library"
        : saving
          ? "Adding…"
          : "Add to library",
      onClick: handleToggleLibrary,
    },

    {
      label: "Add to folder",
      onClick: openFolderPicker,
    },
  ];



  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-gradient-to-b from-neutral-900 via-neutral-950 to-[var(--background)]">
      <div className="sm:hidden flex-1 min-h-0 flex flex-col">
        <MobileCollectionView
          title={mix?.title ?? "My Mix"}
          artwork={artwork}
          metaLabel="Mix"
          tracks={tracks}
          offline={isOffline}
          downloadGroup={isOffline ? undefined : { kind: "playlist", id: `mix:${id}`, title: mix?.title || "Mix" }}
          loading={loading}
          loadingText="Loading mix…"
          error={mix ? null : "This mix could not be loaded right now."}
          errorTitle="Could not load mix"
          errorFallback="Mix not found"
          hasContent={Boolean(mix)}
          emptyTitle="This mix has no songs"
          notice={notice}
          menuItems={mobileMenuItems}
          secondaryAction={{
            active: Boolean(savedMixPlaylist || autoSavedMix),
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
          className="inline-flex items-center gap-2 text-sm text-neutral-400 hover:text-white transition-colors mb-3 sm:mb-6 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          {backLabel}
        </button>

        {loading ? (
          <div className="py-24 text-center text-neutral-400">
            <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            <p className="text-xs font-mono">Loading mix...</p>
          </div>
        ) : !mix ? (
          <div className="py-24 text-center">
            <ListMusic className="w-16 h-16 mx-auto mb-4 text-neutral-600" />
            <p className="text-lg font-bold text-white">Could not load mix</p>
            <p className="text-xs text-neutral-400 mt-1.5">
              This mix could not be loaded right now.
            </p>
          </div>
        ) : (
          <div className="space-y-4 sm:space-y-6 animate-in fade-in duration-200">
            <div className="relative flex flex-col sm:flex-row items-center sm:items-end gap-4 sm:gap-6 overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-neutral-800/70 to-neutral-950/40 p-4 shadow-2xl sm:rounded-3xl sm:p-8">
              <div className="relative w-[120px] h-[120px] sm:w-[200px] sm:h-[200px] rounded-lg overflow-hidden shadow-2xl shrink-0 bg-neutral-800">
                {artwork ? (
                  <img
                    src={artwork}
                    alt={mix.title}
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
                  MIX
                </p>
                <h1 className="font-display text-3xl sm:text-5xl font-bold text-white mt-1 mb-1.5 sm:mb-2 tracking-tight break-words leading-tight line-clamp-2">
                  {mix.title}
                </h1>
                <p className="text-sm text-neutral-300">
                  {mix.subtitle || "Made for you"} • {tracks.length} songs
                </p>
              </div>
            </div>

            {tracks.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                <button
                  onClick={() => playTrack(tracks[0], tracks, playOptions)}
                  className="w-14 h-14 rounded-full bg-emerald-500 text-black flex items-center justify-center hover:scale-105 active:scale-95 transition-all shadow-xl shadow-emerald-500/20 cursor-pointer"
                  title="Play Mix"
                  aria-label="Play Mix"
                >
                  <Play className="w-6 h-6 fill-black ml-0.5" />
                </button>
                <button
                  onClick={() => void playShuffledQueue(tracks)}
                  aria-pressed={isShuffle}
                  aria-label="Shuffle Mix"
                  className={`w-11 h-11 rounded-full border flex items-center justify-center hover:scale-105 active:scale-95 transition-all cursor-pointer ${
                    isShuffle
                      ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300"
                      : "border-white/10 bg-neutral-900 text-neutral-300 hover:text-white hover:border-white/20"
                  }`}
                  title={isShuffle ? "Shuffle is on" : "Shuffle Mix"}
                >
                  <AnimatedShuffle active={isShuffle} className="w-5 h-5" />
                </button>
                <CollectionDownloadButton tracks={tracks} group={{ kind: "playlist", id: collectionId, title: mix.title, artworkUrl: artwork ?? undefined }} className="flex h-11 w-11 items-center justify-center rounded-full border border-white/10" />
                <button
                  type="button"
                  onClick={() => void handleToggleLibrary()}
                  disabled={saving}
                  aria-pressed={Boolean(savedMixPlaylist || autoSavedMix)}
                  className={`flex h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition-all cursor-pointer active:scale-95 disabled:opacity-60 ${
                    savedMixPlaylist
                      ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300"
                      : "border-white/10 bg-neutral-900 text-neutral-200 hover:border-white/20 hover:text-white"
                  }`}
                  title={savedMixPlaylist ? "Remove from library" : "Add to library"}
                >
                  {savedMixPlaylist ? <Check className="w-[18px] h-[18px]" /> : <Plus className="w-[18px] h-[18px]" />}
                  {savedMixPlaylist ? "Remove from library" : saving ? "Adding…" : "Add to library"}
                </button>
                <button
                  type="button"
                  onClick={openFolderPicker}
                  className="flex h-11 items-center gap-2 rounded-full border border-white/10 bg-neutral-900 px-4 text-sm font-semibold text-neutral-200 transition-all hover:border-white/20 hover:text-white cursor-pointer active:scale-95"
                  title="Add to folder"
                >
                  <FolderPlus className="w-[18px] h-[18px]" />
                  Add to folder
                </button>
              </div>
            )}

            {notice && <p className="text-xs font-medium text-emerald-300">{notice}</p>}

            <div className="bg-neutral-950/40 rounded-2xl border border-neutral-900/60 p-2 divide-y divide-neutral-900">
              {tracks.length === 0 ? (
                <div className="py-16 text-center text-neutral-500">
                  <ListMusic className="w-12 h-12 mx-auto mb-3 opacity-30" />
                  <p className="text-base font-semibold text-neutral-300">This mix has no songs</p>
                </div>
              ) : (
                tracks.map((track, index) => (
                  <TrackRow downloadGroup={isOffline ? undefined : downloadGroup} key={track.id} track={track} index={index} queue={tracks} />
                ))
              )}
            </div>
          </div>
        )}
      </main>

      <FolderSheet
        open={folderSheetOpen}
        itemName={mix?.title ?? "My Mix"}
        folders={folders}
        currentFolderId={currentFolderId}
        busy={folderBusy}
        onClose={() => setFolderSheetOpen(false)}
        onMove={(folderId) => void handleFolderMove(folderId)}
        onCreate={(name) => void handleFolderCreate(name)}
        onRemove={() => void handleFolderRemove()}
      />
    </div>
  );
}
