"use client";

/**
 * Home Replay: Apple-Music-style recaps of the listener's calendar weeks,
 * months and years.
 *
 * Works for guests and accounts alike. The API is called with the identity the
 * player already uses everywhere else — a signed-in account relies on its
 * session cookie, a guest sends the same `device_…` id its listening events are
 * stored under. Tapping a card opens `/replay/<id>`, a real routed page, so the
 * phone back button and the app's detail-back history keep working.
 *
 * A period with no qualifying plays never gets a card, and nothing is
 * invented when there is no data.
 */

import React, { useEffect, useMemo, useState } from "react";
import Link from "@/lib/appRouter";
import { History } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { useDataMode } from "@/hooks/useDataMode";
import type { DataMode } from "@/lib/dataMode";
import { getTrackArtworkFallbackUrl, getTrackArtworkUrl } from "@/lib/artwork";
import {
  REPLAY_MIN_UNIQUE_TRACKS,
  groupReplayCards,
  type ReplayCard,
  type ReplayPeriodKind,
  type ReplayTrack,
} from "@/lib/replay";

function artworkFor(tracks: ReplayTrack[], mode: DataMode): string {
  const top = tracks[0];
  if (!top) return getTrackArtworkFallbackUrl(null);
  return getTrackArtworkUrl(
    { youtubeId: top.youtube_id, coverUrl: top.cover_url },
    "hq",
    mode,
    "large",
  );
}

/**
 * Accent wash behind the card text. Everything is a theme token, so switching
 * the app theme repaints the overlay too — no hardcoded purple.
 */
const ARTWORK_WASH =
  "linear-gradient(180deg, rgba(0,0,0,0) 32%, rgba(0,0,0,0.10) 50%, rgba(var(--theme-accent-rgb), 0.94) 100%)";

export function ReplaySection({
  only,
  emptyHint,
}: {
  only?: ReplayPeriodKind[];
  /** Shown with the heading when no period has unlocked a card yet. */
  emptyHint?: string;
} = {}) {
  const { user } = usePlayer();
  const { mode } = useDataMode();
  const identity = user?.id ?? null;
  // Signed-in accounts use their session; guests must identify explicitly.
  const guest = Boolean(identity) && !user?.email;

  const [cards, setCards] = useState<ReplayCard[]>([]);
  // Recaps live in listening_events, which only a refetch can see. The player
  // fires a "storage" event after library/playback changes (and pull-to-refresh
  // reuses it), so the cards follow along instead of going stale.
  const [refreshNonce, setRefreshNonce] = useState(0);
  useEffect(() => {
    const bump = () => setRefreshNonce((n) => n + 1);
    window.addEventListener("storage", bump);
    window.addEventListener("shubhu:activity-flushed", bump);
    return () => {
      window.removeEventListener("storage", bump);
      window.removeEventListener("shubhu:activity-flushed", bump);
    };
  }, []);

  useEffect(() => {
    if (!identity) return;
    let cancelled = false;
    const query = guest ? `?user_id=${encodeURIComponent(identity)}` : "";
    fetch(`/api/replay${query}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { periods?: ReplayCard[] } | null) => {
        if (cancelled || !data) return;
        setCards(
          (data.periods ?? []).filter(
            (card) => card.unique_tracks >= REPLAY_MIN_UNIQUE_TRACKS && card.tracks.length > 0,
          ),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [identity, guest, refreshNonce]);

  const visibleCards = useMemo(() => (identity ? cards : []), [cards, identity]);
  const groups = useMemo(() => {
    const all = groupReplayCards(visibleCards);
    return only ? all.filter((group) => only.includes(group.kind)) : all;
  }, [visibleCards, only]);

  if (groups.length === 0) {
    if (!emptyHint) return null;
    return (
      <section className="relative mt-8 px-4">
        <div className="mb-2 flex items-center gap-2">
          <span
            className="grid h-6 w-6 shrink-0 place-items-center rounded-full"
            style={{ backgroundColor: "color-mix(in oklab, var(--theme-accent) 16%, transparent)" }}
          >
            <History className="h-3.5 w-3.5" style={{ color: "var(--theme-accent-strong)" }} />
          </span>
          <h2 className="font-display text-[19px] font-semibold tracking-tight text-white sm:text-2xl">
            Replay
          </h2>
        </div>
        <p className="text-[12.5px] leading-relaxed text-neutral-400">{emptyHint}</p>
      </section>
    );
  }

  return (
    <section className="relative mt-8 sm:mt-0">
      <div className="mb-4 flex items-center gap-2 px-4 sm:px-0">
        <span
          className="grid h-6 w-6 shrink-0 place-items-center rounded-full"
          style={{ backgroundColor: "color-mix(in oklab, var(--theme-accent) 16%, transparent)" }}
        >
          <History className="h-3.5 w-3.5" style={{ color: "var(--theme-accent-strong)" }} />
        </span>
        <h2 className="font-display text-[19px] font-semibold tracking-tight text-white sm:text-2xl">
          Replay
        </h2>
      </div>

      <div className="space-y-5 sm:space-y-6">
        {groups.map((group) => (
          <div key={group.kind}>
            <h3 className="mb-2 px-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-400 sm:px-0">
              {group.title}
            </h3>
            <div
              data-edge-free
              className="flex gap-3 overflow-x-auto px-4 pb-2 scrollbar-hide sm:gap-4 sm:px-0"
            >
              {group.cards.map((card) => (
                <Link
                  key={card.id}
                  href={`/replay/${encodeURIComponent(card.id)}`}
                  aria-label={`Open ${card.label}, ${card.range_label}`}
                  className="group w-[168px] shrink-0 sm:w-[196px]"
                >
                  <span className="relative block aspect-square overflow-hidden rounded-2xl bg-neutral-900">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={artworkFor(card.tracks, mode)}
                      alt=""
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      decoding="async"
                      onError={(event) => {
                        event.currentTarget.src = getTrackArtworkFallbackUrl(null);
                      }}
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.05]"
                    />
                    {/* Accent wash keeps the big label readable over any cover. */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0"
                      style={{ background: ARTWORK_WASH }}
                    />
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 block px-3 pb-3">
                      <span
                        className="line-clamp-2 break-words font-display text-[17px] font-semibold leading-[1.1] tracking-tight sm:text-[19px]"
                        style={{ color: "var(--theme-accent-contrast)" }}
                      >
                        {card.label}
                      </span>
                      <span
                        className="mt-1 block truncate text-[10.5px] font-medium"
                        style={{ color: "color-mix(in oklab, var(--theme-accent-contrast) 82%, transparent)" }}
                      >
                        {card.range_label}
                      </span>
                    </span>
                    {card.so_far && (
                      <span
                        className="absolute right-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                        style={{
                          backgroundColor: "rgba(var(--theme-accent-rgb), 0.92)",
                          color: "var(--theme-accent-contrast)",
                        }}
                      >
                        so far
                      </span>
                    )}
                  </span>
                </Link>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
