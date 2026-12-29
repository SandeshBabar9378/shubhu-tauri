"use client";

import React, { useCallback, useContext, useEffect, useRef, useState } from "react";
import Link, { useRouter } from "@/lib/appRouter";
import { OfflineCollection, useCollectionManifest } from "@/components/OfflineCollection";
import { CollectionDownloadButton } from "@/components/DownloadIndicator";
import { useConnectivity } from "@/lib/connectivity";
import { AppShellContext } from "@/context/AppShellContext";
import {
  Check,
  GripVertical,
  Link2,
  ListMusic,
  Loader2,
  Play,
  Plus,
  Search,
  X,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { AuthModal, type AuthMode } from "@/components/AuthModal";
import { ReorderableList } from "@/components/ReorderableList";
import { showSettingSaved } from "@/lib/settingsFeedback";
import { getDefaultArtworkFallbackUrl } from "@/lib/artwork";
import type { ShareMode, Track } from "@/lib/types";

interface SharedTrack {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  thumbnail: string;
  duration: number;
}

interface SharedLinkData {
  id: string;
  token: string;
  name: string;
  ownerName: string;
  mode: ShareMode;
  tracks: SharedTrack[];
  trackCount: number;
  isOwner: boolean;
  canEdit: boolean;
  isSaved: boolean;
  savedCopyId: string | null;
  shouldPrompt: boolean;
}

const MODE_LABEL: Record<ShareMode, string> = {
  one_way: "Shared · owner edit",
  two_way: "Shared · everyone edit",
};

function toTrack(item: SharedTrack): Track {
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

export function ShareLinkView({ token }: { token: string }) {
  const { isOffline } = useConnectivity();
  const router = useRouter();
  const shell = useContext(AppShellContext);
  const { user, playTrack, refreshLibrary } = usePlayer();
  const [data, setData] = useState<SharedLinkData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [popupOpen, setPopupOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>("signin");
  const [addOpen, setAddOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SharedTrack[]>([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removedTracks, setRemovedTracks] = useState<SharedTrack[]>([]);

  const dataRef = useRef<SharedLinkData | null>(null);
  const promptShownRef = useRef(false);
  const selfRemovedRef = useRef<Set<string>>(new Set());
  const removedTimersRef = useRef<Map<string, number>>(new Map());
  const popupTimerRef = useRef<number | null>(null);

  const markRemoved = useCallback((track: SharedTrack) => {
    if (removedTimersRef.current.has(track.videoId)) return;
    setRemovedTracks((current) =>
      current.some((item) => item.videoId === track.videoId) ? current : [...current, track],
    );
    // One timer per track. Polling and re-renders never restart it.
    const timer = window.setTimeout(() => {
      removedTimersRef.current.delete(track.videoId);
      setRemovedTracks((current) => current.filter((item) => item.videoId !== track.videoId));
    }, 10_000);
    removedTimersRef.current.set(track.videoId, timer);
  }, []);

  const load = useCallback(async () => {
    try {
      const viewer = user?.id ? `?userId=${encodeURIComponent(user.id)}` : "";
      const res = await fetch(`/api/p/${encodeURIComponent(token)}${viewer}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as SharedLinkData & { error?: string };
      if (!res.ok) {
        setError(body.error || "Playlist not found");
        setLoading(false);
        return;
      }
      const previous = dataRef.current;
      if (previous) {
        const nextIds = new Set(body.tracks.map((track) => track.videoId));
        for (const track of previous.tracks) {
          if (
            !nextIds.has(track.videoId) &&
            !selfRemovedRef.current.has(track.videoId) &&
            !removedTimersRef.current.has(track.videoId)
          ) {
            markRemoved(track);
          }
        }
      }
      dataRef.current = body;
      setData(body);
      setError(null);
      setLoading(false);

      if (body.shouldPrompt && !promptShownRef.current) {
        promptShownRef.current = true;
        setPopupOpen(true);
        void fetch(`/api/p/${encodeURIComponent(token)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "seen", userId: user?.id }),
        }).catch(() => {});
      }
    } catch {
      setError("Playlist load nahi hui");
      setLoading(false);
    }
  }, [markRemoved, token, user?.id]);

  useEffect(() => {
    if (isOffline) return;
    queueMicrotask(() => void load());
    const interval = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(interval);
  }, [load, isOffline]);

  useEffect(() => {
    if (!popupOpen) return;
    popupTimerRef.current = window.setTimeout(() => setPopupOpen(false), 5000);
    return () => {
      if (popupTimerRef.current !== null) window.clearTimeout(popupTimerRef.current);
      popupTimerRef.current = null;
    };
  }, [popupOpen]);

  useEffect(() => {
    const timers = removedTimersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const requireLogin = (): boolean => {
    if (user?.email) return false;
    setAuthMode("signin");
    setAuthOpen(true);
    return true;
  };

  const post = async (payload: Record<string, unknown>) => {
    const res = await fetch(`/api/p/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, userId: user?.id }),
    });
    if (res.status === 401) {
      setAuthMode("signin");
      setAuthOpen(true);
      return false;
    }
    return res.ok;
  };

  const handleSave = async () => {
    if (requireLogin() || !data) return;
    setBusy(true);
    const ok = await post({ action: "save" });
    setBusy(false);
    if (ok) {
      setPopupOpen(false);
      showSettingSaved("Playlist saved to library", 3000);
      await load();
      void refreshLibrary();
    }
  };

  const handleRemove = async (track: SharedTrack) => {
    if (requireLogin()) return;
    selfRemovedRef.current.add(track.videoId);
    setData((current) =>
      current
        ? { ...current, tracks: current.tracks.filter((item) => item.videoId !== track.videoId) }
        : current,
    );
    await post({ action: "remove", trackId: track.videoId });
  };

  const handleReorder = async (next: SharedTrack[]) => {
    if (requireLogin()) return;
    setData((current) => (current ? { ...current, tracks: next } : current));
    const ok = await post({ action: "reorder", trackIds: next.map((track) => track.videoId) });
    if (ok) await load();
  };

  const handleSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=10`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { tracks?: SharedTrack[] };
      setResults(Array.isArray(body.tracks) ? body.tracks : []);
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const handleAdd = async (track: SharedTrack) => {
    if (requireLogin()) return;
    const ok = await post({ action: "add", track: toTrack(track) });
    if (ok) {
      setResults((current) => current.filter((item) => item.videoId !== track.videoId));
      await load();
    }
  };

  const tracks = data?.tracks ?? [];
  const queue = tracks.map(toTrack);
  const group = { kind: "playlist" as const, id: `shared:${token}`, title: data?.name ?? "Shared playlist", author: data?.ownerName };
  useCollectionManifest(group, queue, !isOffline && Boolean(data?.token === token));
  if (isOffline) return <OfflineCollection id={group.id} onBack={shell?.detailBack ?? (() => router.push("/"))} />;

  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--background)] text-neutral-400">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Playlist load ho rahi hai…
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-[var(--background)] px-6 text-center">
        <ListMusic className="h-14 w-14 text-neutral-600" />
        <h1 className="text-xl font-bold text-white">Playlist not found</h1>
        <p className="text-sm text-neutral-400">Ye link band ho gaya hai ya galat hai.</p>
        <Link href="/" className="mt-2 rounded-full bg-emerald-500 px-5 py-2 text-sm font-semibold text-black">
          Open Shubhu
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-[var(--background)] text-white">
      <header className="sticky top-0 z-20 border-b border-white/10 bg-[var(--background)]/85 backdrop-blur-xl">
        <div className="mx-auto flex h-14 w-full max-w-4xl items-center gap-3 px-4">
          <Link href="/" className="text-sm font-bold tracking-tight text-white">
            Shubhu
          </Link>
          <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-300">
            {MODE_LABEL[data.mode]}
          </span>
          <div className="ml-auto">
            {!data.isOwner ? (
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={busy || data.isSaved}
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-black disabled:opacity-50 cursor-pointer"
              >
                {data.isSaved ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {data.isSaved ? "Saved" : "Save to library"}
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl px-4 pb-24 pt-6">
        <div className="flex items-center gap-4">
          <div className="grid h-20 w-20 shrink-0 place-items-center rounded-2xl bg-neutral-900 text-neutral-500">
            <ListMusic className="h-8 w-8" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-emerald-400">Shared playlist</p>
            <h1 className="mt-1 truncate text-2xl font-bold tracking-tight text-white sm:text-3xl">{data.name}</h1>
            <p className="mt-1 text-xs text-neutral-400">
              By {data.ownerName} · {tracks.length} songs
              {data.canEdit ? " · You can edit this playlist" : ""}
            </p>
          </div>
        </div>

        <CollectionDownloadButton tracks={queue} group={group} className="mt-3 flex h-11 w-11 items-center justify-center rounded-full border border-white/10" />
        {data.canEdit ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAddOpen((value) => !value)}
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-200 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> Add songs
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] text-neutral-400">
              <GripVertical className="h-3.5 w-3.5" /> Drag to reorder
            </span>
          </div>
        ) : null}

        {addOpen && data.canEdit ? (
          <div className="mt-3 rounded-2xl border border-neutral-800 bg-neutral-950/50 p-3">
            <form onSubmit={handleSearch} className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Song search karo"
                  className="w-full rounded-xl border border-neutral-800 bg-neutral-950 py-2 pl-9 pr-3 text-sm text-white placeholder-neutral-600 outline-none focus:border-emerald-500/60"
                />
              </div>
              <button
                type="submit"
                disabled={searching || !query.trim()}
                className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-black disabled:opacity-40 cursor-pointer"
              >
                {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : "Search"}
              </button>
            </form>
            {results.length > 0 ? (
              <div className="mt-2 max-h-64 space-y-1 overflow-y-auto">
                {results.map((track) => (
                  <div key={track.videoId} className="flex items-center gap-2 rounded-lg p-1.5 hover:bg-white/5">
                    <img src={track.thumbnail || getDefaultArtworkFallbackUrl()} alt="" className="h-9 w-9 rounded object-cover bg-neutral-800" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-white">{track.title}</p>
                      <p className="truncate text-[10px] text-neutral-500">{track.artist}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleAdd(track)}
                      className="rounded-full bg-white/10 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-white/20 cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="mt-5 rounded-2xl border border-neutral-900/60 bg-neutral-950/40 p-2">
          {tracks.length === 0 && removedTracks.length === 0 ? (
            <p className="py-12 text-center text-sm text-neutral-500">This playlist has no tracks</p>
          ) : data.canEdit ? (
            <ReorderableList
              items={tracks}
              itemKey={(track) => track.videoId}
              onReorder={(next) => void handleReorder(next)}
              rowClassName={() => "border-b border-neutral-900 last:border-0"}
            >
              {(track, index) => (
                <SharedTrackRow
                  track={track}
                  index={index}
                  queue={queue}
                  canEdit
                  onPlay={() => void playTrack(toTrack(track), queue)}
                  onRemove={() => void handleRemove(track)}
                />
              )}
            </ReorderableList>
          ) : (
            tracks.map((track, index) => (
              <SharedTrackRow
                key={track.videoId}
                track={track}
                index={index}
                queue={queue}
                canEdit={false}
                onPlay={() => void playTrack(toTrack(track), queue)}
              />
            ))
          )}

          {removedTracks.map((track) => (
            <div
              key={`removed-${track.videoId}`}
              className="flex items-center gap-3 border-b border-neutral-900 px-2 py-2.5 opacity-40 last:border-0"
              aria-disabled="true"
            >
              <span className="w-5 text-center text-[11px] text-neutral-500">–</span>
              <img src={track.thumbnail || getDefaultArtworkFallbackUrl()} alt="" className="h-10 w-10 rounded object-cover bg-neutral-800" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-neutral-400 line-through">{track.title}</p>
                <p className="truncate text-[11px] text-neutral-500">{track.artist}</p>
              </div>
              <span className="rounded-full bg-neutral-800 px-2 py-0.5 text-[10px] font-semibold text-neutral-400">
                Removed
              </span>
            </div>
          ))}
        </div>
      </main>

      {popupOpen ? (
        <div className="fixed inset-x-3 bottom-4 z-40 mx-auto max-w-md rounded-2xl border border-emerald-400/30 bg-[#0f1a15] p-4 shadow-2xl sm:bottom-6">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-emerald-300">
              <Link2 className="h-4 w-4" />
            </span>
            <p className="min-w-0 flex-1 text-xs leading-relaxed text-neutral-200">
              Ye ek shared playlist hai. Long-term access ke liye Save to library karo.
            </p>
            <button
              type="button"
              onClick={() => setPopupOpen(false)}
              aria-label="Close"
              className="shrink-0 rounded-full p-1 text-neutral-400 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}

      <AuthModal
        isOpen={authOpen}
        mode={authMode}
        onModeChange={setAuthMode}
        onClose={() => setAuthOpen(false)}
      />
    </div>
  );
}

function SharedTrackRow({
  track,
  index,
  canEdit,
  onPlay,
  onRemove,
}: {
  track: SharedTrack;
  index: number;
  queue: Track[];
  canEdit: boolean;
  onPlay: () => void;
  onRemove?: () => void;
}) {
  return (
    <div className="flex items-center gap-3 px-2 py-2.5">
      {canEdit ? (
        <span className="shubhu-reorder-handle grid h-8 w-6 shrink-0 cursor-grab place-items-center text-neutral-600">
          <GripVertical className="h-4 w-4" />
        </span>
      ) : (
        <span className="w-5 text-center text-[11px] text-neutral-500">{index + 1}</span>
      )}
      <button
        type="button"
        onClick={onPlay}
        aria-label={`Play ${track.title}`}
        className="relative h-10 w-10 shrink-0 overflow-hidden rounded bg-neutral-800 cursor-pointer group"
      >
        <img src={track.thumbnail || getDefaultArtworkFallbackUrl()} alt="" className="h-full w-full object-cover" />
        <span className="absolute inset-0 grid place-items-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
          <Play className="h-4 w-4 fill-white text-white" />
        </span>
      </button>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-white">{track.title}</p>
        <p className="truncate text-[11px] text-neutral-500">{track.artist}</p>
      </div>
      {canEdit ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${track.title}`}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-neutral-500 hover:bg-white/10 hover:text-red-300 cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}
