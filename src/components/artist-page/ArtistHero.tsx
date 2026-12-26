"use client";

/**
 * Bold typographic hero: the name is the page.
 *
 * Everything accent-coloured reads from the active theme
 * (`--theme-accent` / `--theme-accent-rgb`), so the page follows aurora,
 * ocean and graphite instead of pinning one colour.
 */

import React, { useState } from "react";

export function ArtistCover({
  src,
  alt,
  initials,
  className = "",
}: {
  src: string | null;
  alt: string;
  initials: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const showImage = Boolean(src) && !failed;

  return (
    <div
      className={`relative overflow-hidden rounded-2xl border border-white/10 ${className}`}
      style={{
        background:
          "linear-gradient(145deg, rgba(var(--theme-accent-rgb), 0.55) 0%, rgba(12,10,16,0.96) 72%)",
      }}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src ?? ""}
          alt={alt}
          referrerPolicy="no-referrer"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span
          className="absolute inset-0 grid place-items-center font-display font-bold tracking-tight"
          style={{ color: "rgba(255,255,255,0.86)", fontSize: "clamp(26px, 12vw, 64px)" }}
        >
          {initials}
        </span>
      )}
    </div>
  );
}

export function ArtistHero({
  displayName,
  bio,
  coverUrl,
  coverFallbackUrl,
  initials,
  statsLine,
  actions,
  menu,
}: {
  displayName: string;
  bio: string | null;
  coverUrl: string | null;
  coverFallbackUrl: string | null;
  initials: string;
  /** e.g. "4 picks · 2 playlists"; null hides the line entirely. */
  statsLine: string | null;
  actions?: React.ReactNode;
  /** The owner's top-right "⋯" control. Guests never receive it. */
  menu?: React.ReactNode;
}) {
  const cover = coverUrl || coverFallbackUrl;

  return (
    <header className="pt-1">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-neutral-500">
          Artist page
        </p>
        {menu}
      </div>
      <div className="mt-2 flex flex-col gap-5 sm:mt-3 sm:flex-row sm:items-end sm:justify-between sm:gap-10">
        <div className="min-w-0 flex-1">
          <h1 className="line-clamp-2 break-words font-display text-[40px] font-bold leading-[0.95] tracking-tight text-white sm:text-[84px] lg:text-[92px]">
            {displayName}
          </h1>
          <span
            aria-hidden="true"
            className="mt-3 block h-[3px] w-12 rounded-full"
            style={{ backgroundColor: "var(--theme-accent)" }}
          />
          {bio && (
            <p className="mt-4 max-w-[60ch] text-sm leading-relaxed text-neutral-300 sm:text-[15px]">
              {bio}
            </p>
          )}
          {statsLine && (
            <p className="mt-3 text-[11px] font-medium uppercase tracking-[0.14em] text-neutral-500">
              {statsLine}
            </p>
          )}
          {actions && <div className="mt-4 flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        <ArtistCover
          key={cover ?? "fallback"}
          src={cover}
          alt={`${displayName} cover`}
          initials={initials}
          className="h-[132px] w-[132px] shrink-0 sm:h-[248px] sm:w-[248px]"
        />
      </div>
    </header>
  );
}
