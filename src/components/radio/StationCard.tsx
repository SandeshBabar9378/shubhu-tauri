"use client";

import React from "react";
import { Loader2, Pause, Play, Sparkles } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import type { RadioStation } from "@/lib/radio/types";
import { stationSubtitle } from "@/lib/radio/format";
import { StationArt } from "@/components/radio/StationArt";
import { RadioFavoriteButton } from "@/components/radio/RadioFavoriteButton";

/** Tiny animated bars shown on the station that is currently on air. */
export function LiveBars({ active }: { active: boolean }) {
  return (
    <span className="radio-eq" data-on={active ? "true" : "false"} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

function PlayGlyph({ active, status }: { active: boolean; status: string }) {
  if (active && (status === "connecting" || status === "reconnecting")) {
    return <Loader2 className="h-[18px] w-[18px] animate-spin" />;
  }
  if (active && status === "playing") {
    return <Pause className="h-[18px] w-[18px] fill-current" strokeWidth={0} />;
  }
  return <Play className="ml-0.5 h-[18px] w-[18px] fill-current" strokeWidth={0} />;
}

/**
 * Shelf card for Similar / Trending / Popular / All India Radio. Tapping the
 * card starts the live station (or pauses/resumes it when already active).
 */
export function StationCard({
  station,
  reason,
  badge,
  fluid = false,
}: {
  station: RadioStation;
  reason?: string;
  badge?: string;
  /** Fill the parent grid cell instead of a fixed shelf width. */
  fluid?: boolean;
}) {
  const { radioStation, radioStatus, playRadioStation, toggleRadioPlay } = usePlayer();
  const active = radioStation?.id === station.id;
  const playing = active && radioStatus === "playing";
  const connecting = active && (radioStatus === "connecting" || radioStatus === "reconnecting");

  const handlePlay = () => {
    if (active) {
      if (radioStatus === "error") {
        playRadioStation(station);
        return;
      }
      toggleRadioPlay();
    } else {
      playRadioStation(station);
    }
  };

  return (
    <div
      className={`group relative flex flex-col rounded-2xl border p-1.5 transition-all duration-200 sm:p-2 ${
        fluid ? "w-full min-w-0" : "w-[136px] shrink-0 snap-start sm:w-[168px]"
      } ${
        active
          ? "border-[color-mix(in_srgb,var(--theme-accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--theme-accent)_10%,rgba(255,255,255,0.03))]"
          : "border-white/[0.06] bg-white/[0.03] hover:border-white/[0.14] hover:bg-white/[0.06]"
      }`}
    >
      <div className="relative">
        <button
          type="button"
          onClick={handlePlay}
          className="relative block aspect-square w-full cursor-pointer overflow-hidden rounded-[11px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] sm:rounded-xl"
          aria-label={playing ? `Pause ${station.name}` : `Play ${station.name} live`}
          title={playing ? `Pause ${station.name}` : `Play ${station.name}`}
        >
          <StationArt
            station={station}
            className="h-full w-full rounded-xl"
            textClassName="text-xl"
            iconClassName="h-5 w-5"
          />
          <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/10 opacity-80 transition-opacity group-hover:opacity-95" />
          {(active || badge) && (
            <span className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1.5 rounded-full bg-black/65 px-2 py-1 text-[9.5px] font-bold uppercase tracking-[0.14em] text-[#ffffff] backdrop-blur-md">
              {active && <LiveBars active={playing} />}
              {badge || (playing ? "Live" : connecting ? "Tuning" : radioStatus === "paused" ? "Paused" : "On air")}
            </span>
          )}
          <span
            className={`pointer-events-none absolute bottom-2 right-2 flex h-9 w-9 items-center justify-center rounded-full text-[var(--theme-accent-contrast)] shadow-lg transition-transform ${
              active
                ? "bg-[var(--theme-accent)] scale-100"
                : "bg-[var(--theme-accent)] opacity-0 translate-y-1 group-hover:translate-y-0 group-hover:opacity-100"
            }`}
          >
            <PlayGlyph active={active} status={radioStatus} />
          </span>
        </button>
        <RadioFavoriteButton station={station} size="sm" className="absolute right-2 top-2" />
      </div>
      <div className="min-w-0 px-0.5 pt-1.5">
        <p className="truncate text-[12.5px] font-semibold leading-tight text-white sm:text-[13.5px]" title={station.name}>
          {station.name}
        </p>
        <p className="mt-0.5 truncate text-[11px] leading-tight text-neutral-400 sm:text-[11.5px]">{stationSubtitle(station)}</p>
        {reason && (
          <p className="mt-0.5 flex items-center gap-1 truncate text-[10px] leading-tight text-[var(--theme-accent)] sm:mt-1 sm:text-[10.5px]">
            <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate" title={reason}>
              {reason}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Compact row for Favorites / Recently Played lists. Explicit favorite toggle
 * and a single play/pause control; clicking the main area starts the station.
 */
export function StationRow({
  station,
  meta,
  reason,
}: {
  station: RadioStation;
  meta?: string;
  reason?: string;
}) {
  const { radioStation, radioStatus, playRadioStation, toggleRadioPlay } = usePlayer();
  const active = radioStation?.id === station.id;
  const playing = active && radioStatus === "playing";
  const connecting = active && (radioStatus === "connecting" || radioStatus === "reconnecting");

  const handlePlay = () => {
    if (active) {
      if (radioStatus === "error") {
        playRadioStation(station);
        return;
      }
      toggleRadioPlay();
    } else {
      playRadioStation(station);
    }
  };

  return (
    <div
                className={`group flex items-center gap-3 rounded-2xl border p-2 transition-colors sm:p-2.5 ${
        active
          ? "border-[color-mix(in_srgb,var(--theme-accent)_50%,transparent)] bg-[color-mix(in_srgb,var(--theme-accent)_9%,rgba(255,255,255,0.03))]"
          : "border-white/[0.06] bg-white/[0.03] hover:border-white/[0.13] hover:bg-white/[0.06]"
      }`}
    >
      <button
        type="button"
        onClick={handlePlay}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left focus-visible:outline-none"
        aria-label={playing ? `Pause ${station.name}` : `Play ${station.name} live`}
      >
        <div className="relative shrink-0">
          <StationArt station={station} className="h-12 w-12 rounded-xl" textClassName="text-[13px]" />
          {active && (
            <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-black/40 bg-[var(--theme-accent)] text-black">
              <LiveBars active={playing} />
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-semibold leading-tight text-white">{station.name}</p>
          <p className="mt-0.5 truncate text-[11.5px] leading-tight text-neutral-400">
            {meta || stationSubtitle(station)}
          </p>
          {active && (
            <p className="mt-0.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[var(--theme-accent)]">
              {playing ? "Live now" : connecting ? "Tuning in…" : radioStatus === "paused" ? "Paused" : "Your station"}
            </p>
          )}
          {!active && reason && (
            <p className="mt-0.5 truncate text-[10.5px] leading-tight text-[var(--theme-accent)]">{reason}</p>
          )}
        </div>
      </button>
      <RadioFavoriteButton station={station} size="sm" />
      <button
        type="button"
        onClick={handlePlay}
        aria-label={playing ? `Pause ${station.name}` : `Play ${station.name} live`}
        className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--theme-accent)] text-black transition-transform hover:scale-105 active:scale-95"
      >
        <PlayGlyph active={active} status={radioStatus} />
      </button>
    </div>
  );
}
