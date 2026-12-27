"use client";

/**
 * The Library "Artists" row: public artist pages the listener added.
 *
 * Guests get the sign-in CTA in exactly the same place; signed-in listeners get
 * an Add button that opens the artist-page picker. The account's own page is
 * always the first card and carries a small "Your page" label; it is never
 * shown twice, even when it was also added to the library list.
 */

import React, { useState } from "react";
import Link from "@/lib/appRouter";
import { Mic2, Plus } from "lucide-react";
import type { LibraryArtist } from "@/components/library/AddArtistModal";

function ArtistThumb({ artist }: { artist: LibraryArtist }) {
  const [failed, setFailed] = useState(false);
  const showImage = Boolean(artist.coverUrl) && !failed;

  return (
    <span
      className="relative grid h-full w-full place-items-center overflow-hidden"
      style={{
        background:
          "linear-gradient(150deg, rgba(var(--theme-accent-rgb), 0.3) 0%, rgba(14,12,18,0.95) 80%)",
      }}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={artist.coverUrl ?? ""}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span className="font-display text-lg font-bold text-white/85">
          {artist.displayName.slice(0, 2).toUpperCase()}
        </span>
      )}
    </span>
  );
}

export function LibraryArtistsRow({
  artists,
  signedIn,
  hasOwnPage,
  onAdd,
  onSignIn,
  onCreatePage,
  onArtistMenu,
}: {
  artists: LibraryArtist[];
  signedIn: boolean;
  /** True once this account has an artist page; the "+" card then disappears. */
  hasOwnPage: boolean;
  onAdd: () => void;
  onSignIn: () => void;
  onCreatePage: () => void;
  /** Right-click on an artist card opens the app's own menu. */
  onArtistMenu?: (x: number, y: number, artist: LibraryArtist) => void;
}) {
  // Guests and signed-in users without a page get the same placeholder card,
  // at the same size as every other card in this row.
  const showCreateCard = !hasOwnPage;
  const showRail = artists.length > 0 || showCreateCard;

  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Mic2 className="h-5 w-5 shrink-0 text-[var(--theme-accent)]" />
          <h2 className="truncate text-lg font-bold text-white">Artists</h2>
          {artists.length > 0 && (
            <span className="font-mono text-xs text-neutral-500">{artists.length}</span>
          )}
        </div>
        <button
          type="button"
          onClick={signedIn ? onAdd : onSignIn}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-neutral-900 px-4 text-xs font-semibold text-neutral-200 transition-colors hover:border-white/20 hover:text-white"
        >
          <Plus className="h-4 w-4" />
          {signedIn ? "Add artist" : "Sign in to add artists"}
        </button>
      </div>

      {!showRail ? (
        <p className="rounded-2xl border border-dashed border-white/10 px-4 py-6 text-center text-sm text-neutral-400">
          {signedIn
            ? "No artists yet — add one to keep their page here."
            : "Sign in to keep the artist pages you love in one row."}
        </p>
      ) : (
        <div
          data-edge-free
          className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain px-4 pb-2 scrollbar-hide sm:mx-0 sm:flex-wrap sm:gap-4 sm:px-0"
          style={{ scrollbarWidth: "none" }}
        >
          {showCreateCard && (
            <button
              key="create-artist-page"
              type="button"
              onClick={onCreatePage}
              title={signedIn ? "Create your artist page" : "Sign in to create your artist page"}
              className="shubhu-thumb-card group flex w-[148px] shrink-0 snap-start flex-col bg-neutral-900/50 p-2.5 text-center hover:bg-neutral-800/70 sm:w-[160px] sm:p-3.5 rounded-lg sm:rounded-2xl border border-white/5 hover:border-[var(--theme-accent)]/20 shadow-md hover:shadow-2xl hover:-translate-y-1 transition-all duration-300"
            >
              <span className="mb-2 block aspect-square w-full sm:mb-3">
                <span className="grid h-full w-full place-items-center rounded-full border border-dashed border-white/20 bg-neutral-900/60 text-neutral-400 transition-colors group-hover:border-[var(--theme-accent)]/50 group-hover:text-[var(--theme-accent)]">
                  <Plus className="h-10 w-10" />
                </span>
              </span>
              <span className="mb-0.5 block truncate text-[13px] font-semibold text-white transition-colors group-hover:text-[var(--theme-accent)] sm:text-sm">
                Create your page
              </span>
              <span className="block truncate text-[11px] text-neutral-400 sm:text-xs">
                Set up your page
              </span>
            </button>
          )}

          {artists.map((artist) => (
            // Same shell, padding and typography as a compact Library playlist
            // card, so the Artists rail sits at the same rhythm.
            <Link
              key={artist.slug}
              href={`/u/${encodeURIComponent(artist.slug)}`}
              title={artist.displayName}
              onContextMenu={(event) => {
                event.preventDefault();
                onArtistMenu?.(event.clientX, event.clientY, artist);
              }}
              className="shubhu-thumb-card group flex w-[148px] shrink-0 snap-start flex-col bg-neutral-900/50 p-2.5 text-center hover:bg-neutral-800/70 sm:w-[160px] sm:p-3.5 rounded-lg sm:rounded-2xl border border-white/5 hover:border-[var(--theme-accent)]/20 shadow-md hover:shadow-2xl hover:-translate-y-1 transition-all duration-300"
            >
              <span className="relative mb-2 block aspect-square w-full sm:mb-3">
                <span className="block h-full w-full overflow-hidden rounded-full border border-white/10 shadow-md">
                  <ArtistThumb artist={artist} />
                </span>
                {artist.isOwner && (
                  <span className="absolute bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-white/15 bg-neutral-950/95 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--theme-accent)]">
                    You
                  </span>
                )}
              </span>
              <span className="mb-0.5 block truncate text-[13px] font-semibold text-white transition-colors group-hover:text-[var(--theme-accent)] sm:text-sm">
                {artist.displayName}
              </span>
              <span className="block truncate text-[11px] text-neutral-400 sm:text-xs">
                {artist.isOwner ? "Your page" : "Artist page"}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
