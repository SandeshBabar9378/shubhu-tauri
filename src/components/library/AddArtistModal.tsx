"use client";

/**
 * Pick a public artist page and keep it in the Library "Artists" row.
 * Search hits our own pages (display name or slug), never the catalogue, so it
 * can find any user's shared page.
 */

import React, { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { showSettingSaved, showToastError } from "@/lib/settingsFeedback";

export interface LibraryArtist {
  slug: string;
  displayName: string;
  coverUrl: string | null;
  /** True for the signed-in account's own artist page (always shown first). */
  isOwner?: boolean;
}

export function AddArtistModal({
  open,
  existingSlugs,
  onClose,
  onAdded,
}: {
  open: boolean;
  existingSlugs: string[];
  onClose: () => void;
  onAdded: (artist: LibraryArtist) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LibraryArtist[]>([]);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }
    const id = ++requestId.current;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/artist-pages?q=${encodeURIComponent(trimmed)}`, { cache: "no-store" });
        const body: { results?: LibraryArtist[] } = await res.json().catch(() => ({}));
        if (id !== requestId.current) return;
        setResults(Array.isArray(body.results) ? body.results : []);
      } catch {
        if (id === requestId.current) setResults([]);
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    }, 260);
    return () => window.clearTimeout(timer);
  }, [open, query]);

  if (!open) return null;

  const add = async (artist: LibraryArtist) => {
    if (adding) return;
    setAdding(artist.slug);
    setError(null);
    try {
      const res = await fetch("/api/library/artists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: artist.slug }),
      });
      const body: { error?: string; artist?: LibraryArtist; duplicate?: boolean } = await res
        .json()
        .catch(() => ({}));
      if (!res.ok || !body.artist) {
        const message = body.error || "Couldn't add that artist";
        setError(message);
        showToastError(message);
        return;
      }
      onAdded(body.artist);
      showSettingSaved(body.duplicate ? "Already in your artists" : "Artist added to your library");
      onClose();
    } catch {
      const message = "Network error — try again";
      setError(message);
      showToastError(message);
    } finally {
      setAdding(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 cursor-default" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Add an artist"
        className="relative z-10 flex max-h-[88vh] w-full flex-col overflow-hidden rounded-t-2xl border border-neutral-800 bg-neutral-950 sm:max-w-[520px] sm:rounded-2xl"
      >
        <div className="flex items-center justify-between border-b border-neutral-900 px-4 py-3">
          <h2 className="font-display text-base font-semibold text-white">Add an artist</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-11 w-11 place-items-center rounded-full text-neutral-400 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="border-b border-neutral-900 px-4 py-3">
          <div className="flex items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-900 px-3">
            <Search className="h-4 w-4 shrink-0 text-neutral-500" aria-hidden="true" />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by name or /u/ link"
              aria-label="Search artist pages"
              className="min-h-11 w-full bg-transparent text-sm text-white placeholder-neutral-600 outline-none"
            />
          </div>
          <p className="mt-2 text-[11px] text-neutral-500">Only artist pages made on Shubhu appear here.</p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {error && <p className="px-2 py-1 text-xs text-rose-400">{error}</p>}
          {loading && <p className="px-2 py-6 text-center text-xs text-neutral-500">Searching…</p>}
          {!loading && query.trim().length < 2 && (
            <p className="px-2 py-6 text-center text-xs text-neutral-500">Type at least 2 characters.</p>
          )}
          {!loading && query.trim().length >= 2 && results.length === 0 && (
            <p className="px-2 py-6 text-center text-xs text-neutral-500">No artist page matches that.</p>
          )}
          {results.map((artist) => {
            const already = existingSlugs.includes(artist.slug);
            return (
              <div key={artist.slug} className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-neutral-900/70">
                <span className="relative grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-full border border-white/10 bg-neutral-800">
                  {artist.coverUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={artist.coverUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="text-xs font-semibold text-neutral-300">
                      {artist.displayName.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-white">{artist.displayName}</span>
                  <span className="block truncate text-[11px] text-neutral-500">/u/{artist.slug}</span>
                </span>
                <button
                  type="button"
                  onClick={() => void add(artist)}
                  disabled={already || adding === artist.slug}
                  className={`min-h-11 shrink-0 rounded-full px-4 text-xs font-semibold ${
                    already
                      ? "border border-white/10 text-neutral-500"
                      : "bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] disabled:opacity-60"
                  }`}
                >
                  {already ? "Added" : adding === artist.slug ? "Adding…" : "Add"}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
