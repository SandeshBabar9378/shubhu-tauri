"use client";

import React from "react";
import { Loader2, Pause, Play, SkipForward } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { formatRadioElapsed, useRadioElapsed } from "@/lib/radio/clock";
import { useOgChromeCompact } from "@/hooks/useOgScrollChrome";
import { StationArt } from "./StationArt";
import { LiveBars } from "./StationCard";

/**
 * Phone mini dock for live radio. Uses the same pill shape and controls as the
 * song mini player: round cover, title + status line, round play/pause button
 * and Next (which plays a nearby radio station, never a song).
 */
export function RadioMiniBar({ onOpen }: { onOpen: () => void }) {
  const {
    radioStation: station,
    radioStatus,
    toggleRadioPlay,
    retryRadio,
    playNextRadio,
  } = usePlayer();
  const elapsedSeconds = useRadioElapsed();
  const compact = useOgChromeCompact();

  if (!station) return null;

  const playing = radioStatus === "playing";
  const connecting = radioStatus === "connecting";
  const reconnecting = radioStatus === "reconnecting";
  const paused = radioStatus === "paused";
  const failed = radioStatus === "error";
  const busy = connecting || reconnecting;

  const handleToggle = () => {
    if (failed) {
      retryRadio();
      return;
    }
    toggleRadioPlay();
  };

  const statusLabel = failed
    ? "Offline"
    : busy
      ? reconnecting
        ? "Reconnecting…"
        : "Tuning in…"
      : paused
        ? "Paused"
        : "LIVE";

  return (
    <div
      className={`shubhu-og-minibar ${compact ? "is-compact" : ""}`}
      data-radio-mini="true"
      data-radio-status={radioStatus}
    >
      <button
        type="button"
        onClick={onOpen}
        className="shrink-0 cursor-pointer"
        aria-label={`Open live radio player for ${station.name}`}
      >
        <StationArt
          station={station}
          className="shubhu-og-minibar-cover h-11 w-11 rounded-full"
          textClassName="text-[11px]"
          iconClassName="h-3 w-3"
        />
      </button>

      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 cursor-pointer text-left"
        aria-label={`Open live radio player for ${station.name}`}
      >
        <p className="shubhu-og-minibar-title truncate text-[15px] font-semibold leading-tight text-white">
          {station.name}
        </p>
        <p className="shubhu-og-minibar-artist mt-0.5 flex items-center gap-1.5 truncate text-[12px] leading-tight text-neutral-400">
          {playing ? (
            <LiveBars active />
          ) : (
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                failed ? "bg-rose-400" : reconnecting ? "bg-amber-300" : "bg-white/40"
              }`}
            />
          )}
          <span className={playing ? "font-semibold text-[var(--theme-accent)]" : undefined}>
            {statusLabel}
          </span>
          {!failed && !busy && (
            <span className="font-mono text-[11px] tabular-nums text-neutral-500">
              {formatRadioElapsed(elapsedSeconds)}
            </span>
          )}
        </p>
      </button>

      <button
        type="button"
        onClick={handleToggle}
        aria-label={
          failed
            ? "Retry live radio"
            : playing || busy
              ? "Pause live radio"
              : "Play live radio"
        }
        data-radio-play="true"
        className={`shubhu-og-minibar-play ${playing ? "is-playing" : ""} flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full`}
      >
        {busy ? (
          <Loader2 className="h-[18px] w-[18px] animate-spin" aria-hidden="true" />
        ) : playing ? (
          <Pause className="h-[18px] w-[18px] fill-current" strokeWidth={1.4} aria-hidden="true" />
        ) : (
          <Play
            className="ml-0.5 h-[18px] w-[18px] fill-current"
            strokeWidth={1.4}
            aria-hidden="true"
          />
        )}
      </button>

      <button
        type="button"
        onClick={playNextRadio}
        aria-label="Next radio station"
        data-radio-next="true"
        className="shubhu-og-minibar-next flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-white active:bg-white/10"
      >
        <SkipForward className="h-[20px] w-[20px]" fill="currentColor" strokeWidth={1.6} aria-hidden="true" />
      </button>
    </div>
  );
}
