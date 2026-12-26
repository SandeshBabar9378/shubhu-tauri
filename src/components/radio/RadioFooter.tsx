"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Loader2,
  Maximize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { formatRadioElapsed, useRadioElapsed } from "@/lib/radio/clock";
import { stationSubtitle } from "@/lib/radio/format";
import { StationArt } from "./StationArt";
import { RadioFavoriteButton } from "./RadioFavoriteButton";
import { RadioLockedSeekbar } from "./RadioLockedSeekbar";
import { LiveBars } from "./StationCard";
import { VolumeIcon } from "@/components/VolumeIcon";

/**
 * Desktop live-radio footer. Same floating pill as the song player, but with
 * radio controls only: play/pause, locked seekbar, disabled prev/next, LIVE +
 * elapsed listening time. The maximize button opens the shared full-screen
 * radio player (which carries the 3-dot Suggest more/less menu).
 */
export function RadioFooter({
  embedded = false,
  hideDesktop = false,
  onOpenFullscreen,
}: {
  embedded?: boolean;
  hideDesktop?: boolean;
  onOpenFullscreen: () => void;
}) {
  const {
    radioStation: station,
    radioStatus,
    radioError,
    toggleRadioPlay,
    retryRadio,
    playNextRadio,
    volume,
    isMuted,
    setVolume,
    toggleMute,
  } = usePlayer();
  const elapsedSeconds = useRadioElapsed();

  const footerRef = useRef<HTMLElement | null>(null);
  const [compact, setCompact] = useState(false);

  const stationId = station?.id ?? null;
  useEffect(() => {
    const element = footerRef.current;
    if (!element) return;
    const measure = () => setCompact(element.clientWidth < 800);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [stationId]);

  if (!station) return null;

  const playing = radioStatus === "playing";
  const connecting = radioStatus === "connecting";
  const reconnecting = radioStatus === "reconnecting";
  const paused = radioStatus === "paused";
  const failed = radioStatus === "error";
  const busy = connecting || reconnecting;
  const elapsedLabel = formatRadioElapsed(elapsedSeconds);

  const positionClasses = embedded
    ? "absolute bottom-3 left-3 right-3"
    : "fixed bottom-3 left-4 right-4";
  const volumePercent = Math.min(100, Math.max(0, (isMuted ? 0 : volume) * 100));

  const handlePlayPause = () => {
    if (failed) {
      retryRadio();
      return;
    }
    toggleRadioPlay();
  };

  return (
    <footer
      ref={footerRef}
      data-radio-footer="true"
      data-radio-status={radioStatus}
      style={{
        background: `linear-gradient(
          to right,
          rgba(var(--theme-accent-rgb), 0.2) 0%,
          rgba(var(--player-surface-rgb), 0.94) 42%
        )`,
        backdropFilter: "blur(24px)",
      }}
      className={`${hideDesktop ? "hidden" : "hidden sm:flex"} ${positionClasses} shubhu-ui-controls h-22 flex-nowrap min-w-0 select-none items-center justify-between gap-3 rounded-2xl border border-white/10 shadow-2xl transition-all duration-300 z-40 ${
        compact ? "gap-2 px-3" : "gap-4 px-5"
      }`}
    >
      {/* LEFT — station identity */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
        <button
          type="button"
          onClick={onOpenFullscreen}
          className="group flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left focus-visible:outline-none"
          title="Open full-screen radio player"
        >
          <div className="relative h-14 w-14 shrink-0">
            <StationArt
              station={station}
              className="h-14 w-14 rounded-xl"
              textClassName="text-[15px]"
              iconClassName="h-4 w-4"
            />
            {playing && (
              <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-black/40 bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)]">
                <LiveBars active />
              </span>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-white transition-colors group-hover:text-[var(--theme-accent)]">
              {station.name}
            </p>
            {failed ? (
              <p className="truncate text-[11px] text-rose-300">
                {radioError || "Couldn't connect — press play to retry"}
              </p>
            ) : reconnecting ? (
              <p className="truncate text-[11px] text-amber-200">Connection lost — reconnecting…</p>
            ) : connecting ? (
              <p className="truncate text-[11px] text-neutral-400">Tuning in…</p>
            ) : (
              <p className="truncate text-xs text-neutral-400">
                {stationSubtitle(station)}
                {paused ? " · Paused" : ""}
              </p>
            )}
          </div>
        </button>
        <RadioFavoriteButton station={station} size="md" />
      </div>

      {/* CENTER — transport + locked seekbar */}
      <div
        className={`flex min-w-0 flex-col items-center gap-1.5 ${
          compact ? "flex-1" : "w-[44%] max-w-xl flex-[1.4]"
        }`}
      >
        <div className="flex shrink-0 items-center gap-4 lg:gap-6">
          <button
            type="button"
            disabled
            aria-disabled="true"
            aria-label="Previous station (disabled for live radio)"
            title="Previous is unavailable for live radio"
            className="flex cursor-not-allowed items-center justify-center text-white/20"
          >
            <SkipBack className="h-5 w-5 fill-current" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={handlePlayPause}
            aria-label={
              failed
                ? "Retry live radio"
                : playing || busy
                  ? "Pause live radio"
                  : "Play live radio"
            }
            data-radio-play="true"
            className="shubhu-play-btn flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--theme-accent-contrast)] shadow-md disabled:opacity-60"
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : playing ? (
              <Pause className="h-4 w-4 fill-current" strokeWidth={0} aria-hidden="true" />
            ) : (
              <Play className="ml-0.5 h-4 w-4 fill-current" strokeWidth={0} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={playNextRadio}
            aria-label="Next radio station"
            title="Play next nearby station"
            data-radio-next="true"
            className="flex cursor-pointer items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white active:scale-95"
          >
            <SkipForward className="h-5 w-5 fill-current" aria-hidden="true" />
          </button>
        </div>

        <div className="flex w-full min-w-0 items-center gap-2.5 overflow-hidden font-mono text-[10px] text-neutral-400 sm:text-[11px]">
          <span
            data-radio-live={playing ? "true" : "false"}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 ${
              playing
                ? "border-[color-mix(in_srgb,var(--theme-accent)_35%,transparent)] bg-[color-mix(in_srgb,var(--theme-accent)_12%,transparent)]"
                : "border-white/10 bg-white/[0.04]"
            }`}
          >
            {playing ? (
              <LiveBars active />
            ) : (
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  failed ? "bg-rose-400" : reconnecting ? "bg-amber-300" : "bg-white/35"
                }`}
              />
            )}
            <span
              className={`text-[9.5px] font-bold uppercase tracking-[0.14em] ${
                playing ? "text-[var(--theme-accent)]" : "text-white/55"
              }`}
            >
              {failed ? "Offline" : reconnecting ? "Reconnecting" : connecting ? "Tuning" : paused ? "Paused" : "LIVE"}
            </span>
            <span className="font-mono text-[10.5px] font-semibold tabular-nums text-white/85" data-radio-elapsed="true">
              {elapsedLabel}
            </span>
          </span>
          <RadioLockedSeekbar compact className="min-w-0 flex-1" />
        </div>
      </div>

      {/* RIGHT — volume + open full-screen player */}
      <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 lg:gap-2">
        <button
          type="button"
          onClick={toggleMute}
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-white transition-colors hover:bg-white/[0.08]"
          title={isMuted ? "Unmute" : "Mute"}
          aria-label={isMuted ? "Unmute radio" : "Mute radio"}
        >
          <VolumeIcon volume={volume} isMuted={isMuted || volume === 0} className="h-5 w-5" />
        </button>
        {!compact && (
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={isMuted ? 0 : volume}
            onChange={(event) => setVolume(Number(event.target.value))}
            aria-label="Radio volume"
            style={{
              background: `linear-gradient(to right, var(--theme-accent) ${volumePercent}%, var(--theme-slider-track) ${volumePercent}%)`,
            }}
            className="h-1 w-[clamp(60px,9vw,100px)] min-w-0 cursor-pointer appearance-none rounded-full [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
          />
        )}
        <button
          type="button"
          onClick={onOpenFullscreen}
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-white transition-colors hover:bg-white/[0.08] hover:text-white/80"
          title="Open full-screen radio player"
          aria-label="Open full-screen radio player"
          data-radio-open-fullscreen="true"
        >
          <Maximize2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </footer>
  );
}
