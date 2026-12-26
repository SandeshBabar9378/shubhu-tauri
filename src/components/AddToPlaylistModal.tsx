"use client";

import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ListMusic, Loader2, Plus, X } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import type { Track } from "@/lib/types";
import { trackKey } from "@/lib/playlistIdentity";
import { showSettingSaved, showToastError } from "@/lib/settingsFeedback";

interface AddToPlaylistModalProps {
  open: boolean;
  track: Track | null;
  onClose: () => void;
  /** Called after a successful add, e.g. to pulse the list-plus icon. */
  onAdded?: (playlistName: string) => void;
}

/**
 * One shared "Add to playlist" dialog: pick one or more playlists, create one
 * inline, cancel out, and confirm with the Add button. After the add the
 * dialog closes and a short toast says "Added successfully". A song that is
 * already in a playlist is shown as added and cannot be picked there.
 */
export function AddToPlaylistModal(props: AddToPlaylistModalProps) {
  if (!props.open || !props.track || typeof document === "undefined") return null;
  // Re-keyed per song and opening, so every dialog starts from a clean state.
  return <AddToPlaylistDialog key={`${props.track.id}-${props.open}`} {...props} />;
}

function AddToPlaylistDialog({ open, track, onClose, onAdded }: AddToPlaylistModalProps) {
  const { playlists, createPlaylist, addToPlaylist } = usePlayer();
  const [newName, setNewName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Escape cancels, and the page behind does not scroll while the dialog is up.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const key = useMemo(() => (track ? trackKey(track) : ""), [track]);

  if (!open || !track || typeof document === "undefined") return null;

  const toggle = (playlistId: string) => {
    if (busy) return;
    setSelected((prev) =>
      prev.includes(playlistId)
        ? prev.filter((id) => id !== playlistId)
        : [...prev, playlistId],
    );
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = newName.trim();
    if (!name || busy) return;
    setBusy("new");
    setError(null);
    const existing = playlists.find((pl) => pl.name.trim().toLowerCase() === name.toLowerCase());
    let playlistId = existing?.id;
    if (!playlistId) {
      playlistId = (await createPlaylist(name)) ?? undefined;
    }
    setBusy(null);
    if (!playlistId) {
      setError("Couldn't create that playlist. Please try again.");
      return;
    }
    setNewName("");
    // Creating a playlist only selects it; the Add button does the adding.
    setSelected((prev) => (prev.includes(playlistId!) ? prev : [...prev, playlistId!]));
  };

  const handleAdd = async () => {
    if (busy || selected.length === 0) return;
    setBusy("add");
    setError(null);
    const addedNames: string[] = [];
    let duplicates = 0;
    let failed = 0;
    for (const playlistId of selected) {
      const playlist = playlists.find((pl) => pl.id === playlistId);
      const result = await addToPlaylist(playlistId, track);
      if (result === "added") addedNames.push(playlist?.name ?? "playlist");
      else if (result === "duplicate") duplicates += 1;
      else failed += 1;
    }
    setBusy(null);

    if (addedNames.length > 0) {
      // Close the dialog first, then let the small toast confirm the add.
      onClose();
      onAdded?.(addedNames[0]);
      showSettingSaved(
        addedNames.length === 1
          ? "Added successfully"
          : `Added successfully to ${addedNames.length} playlists`,
        4000,
      );
      return;
    }
    if (duplicates > 0) {
      setError(`“${track.title}” is already in the selected playlist.`);
      return;
    }
    if (failed > 0) {
      setError("Couldn't add this song. Please try again.");
      return;
    }
    showToastError("Couldn't add this song. Please try again.");
  };

  const footerButton = (variant: "cancel" | "add") => {
    if (variant === "cancel") {
      return (
        <button
          type="button"
          onClick={onClose}
          disabled={busy === "add"}
          className="flex-1 cursor-pointer rounded-full border border-white/15 bg-white/[0.03] py-2.5 text-sm font-semibold text-neutral-200 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          Cancel
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={handleAdd}
        disabled={selected.length === 0 || Boolean(busy)}
        className="flex flex-[1.4] cursor-pointer items-center justify-center gap-2 rounded-full bg-emerald-500 py-2.5 text-sm font-semibold text-black transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {busy === "add" ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          `Add${selected.length > 0 ? ` (${selected.length})` : ""}`
        )}
      </button>
    );
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[220] flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Add to playlist"
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className="flex max-h-[88vh] w-full flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#0f0e13] shadow-[0_-20px_60px_rgba(0,0,0,0.65)] sm:max-w-md sm:rounded-2xl sm:shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-emerald-400">
              <ListMusic className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-base font-bold text-white">Add to playlist</h2>
              <p className="truncate text-xs text-neutral-400">Pick one or more playlists</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="shrink-0 cursor-pointer rounded-full p-1.5 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex items-center gap-3 px-5 pt-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={track.coverUrl}
            alt=""
            className="h-12 w-12 shrink-0 rounded-lg bg-white/5 object-cover"
          />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">{track.title}</p>
            <p className="truncate text-xs text-neutral-400">{track.artist}</p>
          </div>
        </div>

        <form onSubmit={handleCreate} className="mx-5 mt-4 flex items-center gap-2">
          <div className="relative flex-1">
            <Plus className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-400" />
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              maxLength={80}
              placeholder="Create new playlist"
              aria-label="New playlist name"
              className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2.5 pl-9 pr-3 text-sm text-white placeholder-neutral-500 outline-none transition-colors focus:border-emerald-500/60"
            />
          </div>
          <button
            type="submit"
            disabled={!newName.trim() || Boolean(busy)}
            className="shrink-0 cursor-pointer rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-black transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy === "new" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Create"}
          </button>
        </form>

        {error && (
          <p
            role="alert"
            className="mx-5 mt-3 rounded-lg border border-amber-400/20 bg-amber-400/10 px-3 py-2 text-xs text-amber-200"
          >
            {error}
          </p>
        )}

        <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-3 pb-2">
          {playlists.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-neutral-500">
              No playlists yet — create one above.
            </p>
          ) : (
            playlists.map((playlist) => {
              const alreadyAdded = (playlist.tracks ?? []).some((item) => trackKey(item) === key);
              const isSelected = selected.includes(playlist.id);
              return (
                <button
                  key={playlist.id}
                  type="button"
                  aria-pressed={isSelected}
                  disabled={alreadyAdded || Boolean(busy)}
                  onClick={() => toggle(playlist.id)}
                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                    alreadyAdded
                      ? "cursor-default opacity-60"
                      : "cursor-pointer hover:bg-white/[0.06]"
                  } ${isSelected ? "bg-emerald-500/10" : ""}`}
                >
                  <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-md bg-white/[0.06] text-neutral-400">
                    {playlist.coverUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={playlist.coverUrl} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <ListMusic className="h-4 w-4" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-white">{playlist.name}</span>
                    <span className="block truncate text-[11px] text-neutral-500">
                      {playlist.tracks?.length ?? playlist.trackCount ?? 0} songs
                      {alreadyAdded ? " · already added" : ""}
                    </span>
                  </span>
                  {alreadyAdded ? (
                    <span className="flex shrink-0 items-center gap-1 text-[11px] font-semibold text-emerald-400">
                      <Check className="h-3.5 w-3.5" /> Added
                    </span>
                  ) : (
                    <span
                      className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-colors ${
                        isSelected
                          ? "border-emerald-500 bg-emerald-500 text-black"
                          : "border-white/25 text-transparent"
                      }`}
                    >
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center gap-2.5 border-t border-white/[0.07] px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
          {footerButton("cancel")}
          {footerButton("add")}
        </div>
      </div>
    </div>,
    document.body,
  );
}
