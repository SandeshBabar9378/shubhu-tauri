"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Loader2, Pencil, X } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { showSettingSaved } from "@/lib/settingsFeedback";
import type { Track } from "@/lib/types";

type Step = "link" | "preview";
type MatchStatus = "pending" | "matching" | "matched" | "unmatched";

interface ImportSong {
  title: string;
  artist: string;
  status: MatchStatus;
  selected: boolean;
  match?: Track;
}

interface SearchTrack {
  videoId: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  duration?: number;
}

const MATCH_THRESHOLD = 60;
/** Parallel searches. Keeps a 50-song import quick without hammering /api/search. */
const MATCH_WORKERS = 3;
const MATCH_GAP_MS = 120;

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/\((?:feat|ft|from|with)[^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreMatch(song: ImportSong, candidate: SearchTrack): number {
  const title = normalize(candidate.title);
  const artist = normalize(candidate.artist);
  const wantTitle = normalize(song.title);
  const wantArtist = normalize(song.artist);
  if (!wantTitle) return 0;
  let score = 0;
  if (title === wantTitle) score += 100;
  else if (title.startsWith(wantTitle) || wantTitle.startsWith(title)) score += 60;
  else if (title.includes(wantTitle) || wantTitle.includes(title)) score += 40;
  if (!wantArtist) return score;
  if (artist === wantArtist) score += 50;
  else if (artist.includes(wantArtist) || wantArtist.includes(artist)) score += 25;
  return score;
}

function toTrack(item: SearchTrack): Track {
  return {
    id: item.videoId,
    title: item.title,
    artist: item.artist,
    album: item.album || "",
    coverUrl: item.thumbnail || "",
    duration: item.duration || 0,
    youtubeId: item.videoId,
  };
}

export function ImportPlaylistModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const { createPlaylist, addToPlaylist } = usePlayer();

  const [step, setStep] = useState<Step>("link");
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [title, setTitle] = useState("Imported playlist");
  const [editingTitle, setEditingTitle] = useState(false);
  const [songs, setSongs] = useState<ImportSong[]>([]);
  const [matching, setMatching] = useState(false);
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (isOpen) return;
    cancelledRef.current = true;
    setStep("link");
    setInput("");
    setError(null);
    setLoading(false);
    setSaving(false);
    setSavedCount(0);
    setTitle("Imported playlist");
    setEditingTitle(false);
    setSongs([]);
    setMatching(false);
  }, [isOpen]);

  if (!isOpen) return null;

  const total = songs.length;
  const doneCount = songs.filter((song) => song.status !== "pending" && song.status !== "matching").length;
  const matchedCount = songs.filter((song) => song.status === "matched").length;
  const selectedCount = songs.filter((song) => song.selected && song.status === "matched").length;

  const patchSong = (index: number, patch: Partial<ImportSong>) => {
    setSongs((prev) => prev.map((song, i) => (i === index ? { ...song, ...patch } : song)));
  };

  const matchAll = useCallback(async (list: ImportSong[]) => {
    setMatching(true);
    const queue = list.map((song, index) => ({ song, index }));
    const worker = async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        if (!item || cancelledRef.current) return;
        const { song, index } = item;
        patchSong(index, { status: "matching" });
        try {
          const response = await fetch(
            `/api/search?q=${encodeURIComponent(`${song.title} ${song.artist}`.trim())}&limit=5`,
          );
          const data = (await response.json()) as { tracks?: SearchTrack[] };
          let best: SearchTrack | null = null;
          let bestScore = 0;
          for (const candidate of data.tracks ?? []) {
            const score = scoreMatch(song, candidate);
            if (score > bestScore) {
              bestScore = score;
              best = candidate;
            }
          }
          if (best && bestScore >= MATCH_THRESHOLD) {
            patchSong(index, { status: "matched", selected: true, match: toTrack(best) });
          } else {
            patchSong(index, { status: "unmatched", selected: false });
          }
        } catch {
          patchSong(index, { status: "unmatched", selected: false });
        }
        await new Promise((resolve) => setTimeout(resolve, MATCH_GAP_MS));
      }
    };
    await Promise.all(Array.from({ length: MATCH_WORKERS }, () => worker()));
    if (!cancelledRef.current) setMatching(false);
  }, []);

  const handleFind = async () => {
    setError(null);
    setLoading(true);
    cancelledRef.current = false;
    try {
      const response = await fetch("/api/import-playlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input }),
      });
      const data = (await response.json()) as {
        title?: string;
        songs?: { title: string; artist: string }[];
        error?: string;
      };
      if (!response.ok || !data.songs) throw new Error(data.error || "Import failed");
      if (data.songs.length === 0) throw new Error("No songs found in that link.");

      const list: ImportSong[] = data.songs.map((song) => ({
        title: song.title,
        artist: song.artist,
        status: "pending",
        selected: false,
      }));
      setSongs(list);
      setTitle(data.title?.trim() || "Imported playlist");
      setStep("preview");
      setLoading(false);
      await matchAll(list);
      return;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    }
    setLoading(false);
  };

  const handleDone = async () => {
    const picked = songs.filter((song) => song.selected && song.status === "matched" && song.match);
    if (picked.length === 0 || saving) return;
    setSaving(true);
    const playlistId = await createPlaylist(title.trim() || "Imported playlist", "Imported playlist");
    if (!playlistId) {
      setSaving(false);
      setError("Could not create the playlist. Try again.");
      return;
    }
    let count = 0;
    for (const song of picked) {
      if (!song.match) continue;
      await addToPlaylist(playlistId, song.match);
      count += 1;
      setSavedCount(count);
    }
    setSaving(false);
    showSettingSaved(`Playlist imported · ${count} song${count === 1 ? "" : "s"}`);
    onClose();
  };

  const setAllSelected = (value: boolean) => {
    setSongs((prev) =>
      prev.map((song) =>
        song.status === "matched" ? { ...song, selected: value } : song,
      ),
    );
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div className="relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-neutral-800 bg-neutral-900 shadow-2xl animate-in fade-in zoom-in-95 duration-150 sm:max-w-lg sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-white/5 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-white">Import playlist</h2>
            <p className="text-xs text-neutral-400">
              {step === "link"
                ? "Paste a Spotify, Apple Music or JioSaavn playlist link."
                : matching
                  ? `Matching songs… ${doneCount}/${total}`
                  : `${matchedCount} of ${total} songs matched`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import"
            className="shrink-0 rounded-full p-1 text-neutral-400 transition-colors hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {step === "link" ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-neutral-400">
              Playlist link
            </label>
            <textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              rows={3}
              placeholder="https://open.spotify.com/playlist/…"
              className="w-full resize-none rounded-xl border border-neutral-800 bg-neutral-950 px-3 py-2.5 text-sm text-white outline-none transition-colors focus:border-emerald-500"
            />
            <p className="mt-2 text-[11px] text-neutral-500">
              Link public hona chahiye. Ya song list bhi paste kar sakte ho, ek line me
              &quot;Song - Artist&quot;.
            </p>
            {error && <p className="mt-3 text-sm text-rose-400">{error}</p>}
            <button
              type="button"
              onClick={() => void handleFind()}
              disabled={loading || !input.trim()}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-black transition-all hover:brightness-110 disabled:opacity-50"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {loading ? "Reading playlist…" : "Find songs"}
            </button>
          </div>
        ) : (
          <>
            <div className="border-b border-white/5 px-5 py-3">
              <div className="flex items-center gap-2">
                {editingTitle ? (
                  <input
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") setEditingTitle(false);
                    }}
                    autoFocus
                    className="min-w-0 flex-1 rounded-lg border border-neutral-700 bg-neutral-950 px-2 py-1.5 text-sm font-semibold text-white outline-none focus:border-emerald-500"
                  />
                ) : (
                  <p className="min-w-0 flex-1 truncate text-sm font-semibold text-white">{title}</p>
                )}
                <button
                  type="button"
                  onClick={() => setEditingTitle((value) => !value)}
                  aria-label="Edit playlist name"
                  className="shrink-0 rounded-full p-1.5 text-neutral-400 transition-colors hover:text-white"
                >
                  {editingTitle ? <Check className="h-4 w-4" /> : <Pencil className="h-4 w-4" />}
                </button>
              </div>

              <div className="mt-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setAllSelected(true)}
                    className="text-[11px] font-semibold text-emerald-400 hover:underline"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => setAllSelected(false)}
                    className="text-[11px] font-semibold text-neutral-400 hover:underline"
                  >
                    Deselect all
                  </button>
                </div>
                <span className="text-[11px] text-neutral-500">{selectedCount} selected</span>
              </div>
            </div>

            <ul className="min-h-0 flex-1 divide-y divide-white/5 overflow-y-auto">
              {songs.map((song, index) => {
                const unmatched = song.status === "unmatched";
                return (
                  <li key={`${song.title}-${index}`} className="flex items-center gap-3 px-5 py-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (unmatched) return;
                        patchSong(index, { selected: !song.selected });
                      }}
                      disabled={unmatched}
                      aria-label={song.selected ? "Deselect song" : "Select song"}
                      aria-pressed={song.selected}
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                        unmatched
                          ? "cursor-not-allowed border-white/10 bg-neutral-800"
                          : song.selected
                            ? "border-emerald-500 bg-emerald-500 text-black"
                            : "border-neutral-600 bg-transparent"
                      }`}
                    >
                      {song.selected && !unmatched && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                    </button>

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-white">
                        {song.match?.title || song.title}
                      </p>
                      <p className="truncate text-[11px] text-neutral-400">
                        {song.match ? `${song.match.artist}` : song.artist || "—"}
                      </p>
                    </div>

                    {song.status === "matching" ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-neutral-500" />
                    ) : unmatched ? (
                      <span className="shrink-0 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-300">
                        Unmatch
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>

            <div className="flex items-center justify-between gap-3 border-t border-white/5 px-5 py-3">
              <button
                type="button"
                onClick={onClose}
                className="px-2 py-2 text-sm text-neutral-400 transition-colors hover:text-white"
              >
                Cancel
              </button>
              {error && <p className="truncate text-xs text-rose-400">{error}</p>}
              <button
                type="button"
                onClick={() => void handleDone()}
                disabled={saving || selectedCount === 0}
                className="flex items-center gap-2 rounded-full bg-emerald-500 px-5 py-2 text-sm font-semibold text-black transition-all hover:brightness-110 disabled:opacity-50"
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {saving ? `Saving ${savedCount}/${selectedCount}` : `Done (${selectedCount})`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
