"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Loader2,
  MoreVertical,
  Pause,
  Play,
  Radio as RadioIcon,
  RefreshCw,
  SkipBack,
  SkipForward,
  ThumbsDown,
  ThumbsUp,
  Volume1,
  Volume2,
  VolumeX,
  WifiOff,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { formatRadioElapsed, useRadioElapsed } from "@/lib/radio/clock";
import { setRadioFeedback, useRadioStore } from "@/lib/radio/clientStore";
import type { RadioFeedbackType } from "@/lib/radio/types";
import { stationQuality, stationSubtitle } from "@/lib/radio/format";
import { emitRadioToast } from "@/lib/radio/toast";
import { StationArt } from "./StationArt";
import { RadioLockedSeekbar } from "./RadioLockedSeekbar";
import { RadioFavoriteButton } from "./RadioFavoriteButton";
import { LiveBars } from "./StationCard";

const MORE_TOAST = "We\u2019ll suggest more like this";
const LESS_TOAST = "We\u2019ll suggest less like this";

/**
 * Shared full-screen live-radio player, used by both the desktop now-playing
 * overlay and the phone expanded player. On phones it uses the same shell as
 * the song player (MobilePlayer.css) so both players feel identical; on larger
 * screens it keeps the wide stage layout. It owns no playback state: the radio
 * engine lives in PlayerContext, so minimizing keeps the stream on air.
 */
export function RadioFullscreen({ onClose }: { onClose: () => void }) {
  const {
    radioStation: station,
    radioStatus,
    radioError,
    toggleRadioPlay,
    retryRadio,
    stopRadio,
    playNextRadio,
    volume,
    isMuted,
    setVolume,
    toggleMute,
  } = usePlayer();
  const { state } = useRadioStore();
  const elapsedSeconds = useRadioElapsed();

  const [showMenu, setShowMenu] = useState(false);
  const [busyFeedback, setBusyFeedback] = useState<RadioFeedbackType | null>(null);

  // ── Phone drag-to-minimize (same gesture as the song player) ──────────────
  const [minimizeY, setMinimizeY] = useState(0);
  const [minimizePhase, setMinimizePhase] = useState<"idle" | "dragging" | "settling">("idle");
  const minimizeGestureRef = useRef<{
    id: number;
    startY: number;
    startX: number;
    lastY: number;
    lastT: number;
    velocity: number;
    moved: boolean;
  } | null>(null);
  const minimizeTimer = useRef<number | null>(null);
  const suppressClickUntil = useRef(0);

  useEffect(() => {
    return () => {
      if (minimizeTimer.current !== null) window.clearTimeout(minimizeTimer.current);
    };
  }, []);

  const startMinimizeDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (showMenu) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select")) return;
    if (minimizeTimer.current !== null) {
      window.clearTimeout(minimizeTimer.current);
      minimizeTimer.current = null;
    }
    minimizeGestureRef.current = {
      id: event.pointerId,
      startY: event.clientY,
      startX: event.clientX,
      lastY: event.clientY,
      lastT: performance.now(),
      velocity: 0,
      moved: false,
    };
    setMinimizePhase("dragging");
  };

  const moveMinimizeDrag = (event: React.PointerEvent<HTMLElement>) => {
    const gesture = minimizeGestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    const dy = event.clientY - gesture.startY;
    const dx = event.clientX - gesture.startX;
    if (!gesture.moved) {
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
        minimizeGestureRef.current = null;
        setMinimizePhase("idle");
        setMinimizeY(0);
        return;
      }
      if (Math.abs(dy) < 4) return;
      gesture.moved = true;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is best-effort.
      }
    }
    const now = performance.now();
    const dt = now - gesture.lastT;
    if (dt >= 8) {
      gesture.velocity = Math.max(-4, Math.min(4, (event.clientY - gesture.lastY) / dt));
      gesture.lastY = event.clientY;
      gesture.lastT = now;
    }
    setMinimizeY(Math.max(0, dy));
  };

  const finishMinimizeDrag = (event: React.PointerEvent<HTMLElement>) => {
    const gesture = minimizeGestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    minimizeGestureRef.current = null;
    if (!gesture.moved) {
      setMinimizePhase("idle");
      setMinimizeY(0);
      return;
    }
    suppressClickUntil.current = Date.now() + 500;
    const dy = Math.max(0, event.clientY - gesture.startY);
    const velocity = performance.now() - gesture.lastT > 120 ? 0 : gesture.velocity;
    const shouldMinimize = dy > 96 || (dy > 36 && velocity > 0.55);
    setMinimizePhase("settling");
    if (shouldMinimize) {
      setMinimizeY(typeof window === "undefined" ? 900 : window.innerHeight);
      minimizeTimer.current = window.setTimeout(() => {
        minimizeTimer.current = null;
        onClose();
      }, 320);
    } else {
      setMinimizeY(0);
      minimizeTimer.current = window.setTimeout(() => {
        minimizeTimer.current = null;
        setMinimizePhase("idle");
      }, 360);
    }
  };

  const cancelMinimizeDrag = () => {
    if (!minimizeGestureRef.current) return;
    minimizeGestureRef.current = null;
    setMinimizePhase("settling");
    setMinimizeY(0);
    if (minimizeTimer.current !== null) window.clearTimeout(minimizeTimer.current);
    minimizeTimer.current = window.setTimeout(() => {
      minimizeTimer.current = null;
      setMinimizePhase("idle");
    }, 360);
  };

  const handleDragClickCapture = (event: React.MouseEvent<HTMLElement>) => {
    if (Date.now() < suppressClickUntil.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const stationId = station?.id ?? null;

  // A different station closes any open menu / stale feedback spinner.
  useEffect(() => {
    setShowMenu(false);
    setBusyFeedback(null);
  }, [stationId]);

  // Close the 3-dot menu on outside press or Escape.
  useEffect(() => {
    if (!showMenu) return;
    const handlePointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.("[data-radio-menu], [data-radio-menu-button]")) return;
      setShowMenu(false);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setShowMenu(false);
      }
    };
    document.addEventListener("pointerdown", handlePointer);
    document.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointer);
      document.removeEventListener("keydown", handleKey, true);
    };
  }, [showMenu]);

  // Escape minimizes the full-screen radio player (when the menu is closed).
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || showMenu) return;
      onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [showMenu, onClose]);

  if (!station) return null;

  const playing = radioStatus === "playing";
  const connecting = radioStatus === "connecting";
  const reconnecting = radioStatus === "reconnecting";
  const paused = radioStatus === "paused";
  const failed = radioStatus === "error";
  const busy = connecting || reconnecting;
  const elapsedLabel = formatRadioElapsed(elapsedSeconds);
  const currentFeedback = state.feedback[station.id] ?? null;
  const isFavorite = state.favorites.some((s) => s.id === station.id);

  const submitFeedback = async (verdict: RadioFeedbackType) => {
    if (busyFeedback) return;
    setShowMenu(false);
    setBusyFeedback(verdict);
    try {
      const res = await setRadioFeedback(station.id, verdict);
      if (!res.ok) {
        emitRadioToast(res.error || "Couldn\u2019t save that feedback. Please try again.");
        return;
      }
      emitRadioToast(verdict === "more" ? MORE_TOAST : LESS_TOAST);
    } finally {
      setBusyFeedback(null);
    }
  };

  const handlePlayPause = () => {
    if (failed) {
      retryRadio();
      return;
    }
    toggleRadioPlay();
  };

  const chooseAnotherStation = () => {
    stopRadio();
    onClose();
  };

  const volumePercent = Math.min(100, Math.max(0, (isMuted ? 0 : volume) * 100));

  const feedbackMenu = showMenu ? (
    <div
      role="menu"
      aria-label="Station feedback"
      data-radio-menu="true"
      className="absolute right-0 top-12 z-30 w-[264px] overflow-hidden rounded-2xl border border-white/12 bg-[#18181d]/95 p-1.5 shadow-[0_24px_60px_rgba(0,0,0,0.6)] backdrop-blur-xl"
    >
      <p className="px-3 pb-1.5 pt-2 text-[10px] font-bold uppercase tracking-[0.16em] text-white/40">
        Tune your suggestions
      </p>
      <button
        type="button"
        role="menuitem"
        onClick={() => void submitFeedback("more")}
        disabled={busyFeedback !== null}
        data-radio-feedback="more"
        className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium text-white/90 transition-colors hover:bg-white/[0.08] disabled:cursor-wait disabled:opacity-60"
      >
        <ThumbsUp className="h-4 w-4 shrink-0 text-[var(--theme-accent)]" aria-hidden="true" />
        <span className="flex-1">Suggest more like this</span>
        {currentFeedback === "more" && (
          <Check className="h-4 w-4 shrink-0 text-[var(--theme-accent)]" aria-hidden="true" />
        )}
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => void submitFeedback("less")}
        disabled={busyFeedback !== null}
        data-radio-feedback="less"
        className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium text-white/90 transition-colors hover:bg-white/[0.08] disabled:cursor-wait disabled:opacity-60"
      >
        <ThumbsDown className="h-4 w-4 shrink-0 text-white/55" aria-hidden="true" />
        <span className="flex-1">Suggest less like this</span>
        {currentFeedback === "less" && (
          <Check className="h-4 w-4 shrink-0 text-[var(--theme-accent)]" aria-hidden="true" />
        )}
      </button>
      <p className="px-3 pb-2 pt-1.5 text-[10.5px] leading-snug text-white/40">
        Shapes Similar stations and Trending. It never changes your Favorites.
      </p>
    </div>
  ) : null;

  const menuButtonClass = (extra: string) =>
    `relative cursor-pointer transition-colors ${extra} ${
      showMenu
        ? "border-[color-mix(in_srgb,var(--theme-accent)_50%,transparent)] bg-[color-mix(in_srgb,var(--theme-accent)_16%,transparent)] text-white"
        : "border-white/10 bg-white/[0.06] text-white/85 hover:bg-white/[0.12] hover:text-white"
    }`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Live radio player: ${station.name}`}
      data-radio-fullscreen="true"
      data-radio-status={radioStatus}
      className="fixed inset-0 z-[80] h-[100dvh] w-full"
    >
      {/* ── Phone: same shell as the song player (MobilePlayer.css) ───────── */}
      <div
        data-theme-region="legacy-dark"
        className={`shubhu-ui-controls shubhu-mp-root sm:hidden ${
          minimizePhase === "dragging"
            ? "shubhu-mp-rootDragging"
            : minimizePhase === "settling"
              ? "shubhu-mp-rootSnapping"
              : ""
        }`}
        style={minimizeY !== 0 ? { transform: `translateY(${minimizeY}px)` } : undefined}
      >
        <div className="shubhu-mp-background" aria-hidden="true">
          <div
            className="shubhu-mp-bgGlow"
            style={{
              background:
                "radial-gradient(circle at 50% 22%, rgba(var(--theme-accent-rgb), 0.42) 0%, transparent 62%)",
            }}
          />
          <div className="shubhu-mp-bgVeil" style={{ background: "var(--mp-veil-bg)" }} />
        </div>

        <div className="shubhu-mp-content">
          <header
            className="shubhu-mp-topBar shubhu-mp-topBarDraggable"
            onPointerDown={startMinimizeDrag}
            onPointerMove={moveMinimizeDrag}
            onPointerUp={finishMinimizeDrag}
            onPointerCancel={cancelMinimizeDrag}
            onClickCapture={handleDragClickCapture}
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Minimize radio player"
              title="Minimize"
              className="shubhu-mp-iconButton"
            >
              <ChevronDown className="shubhu-mp-chevron" />
            </button>
            <span className="shubhu-mp-headerTitle">Live Radio</span>
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowMenu((open) => !open)}
                aria-haspopup="menu"
                aria-expanded={showMenu}
                aria-label="More options for this station"
                data-radio-menu-button="true"
                className="shubhu-mp-iconButton"
              >
                {busyFeedback ? (
                  <Loader2 className="h-[18px] w-[18px] animate-spin" />
                ) : (
                  <MoreVertical className="shubhu-mp-chevron" />
                )}
              </button>
              {feedbackMenu}
            </div>
          </header>

          <main className="shubhu-mp-body">
            <div className="shubhu-mp-playerView overflow-y-auto">
              <div className="shubhu-mp-artworkStage">
                <div className="shubhu-mp-artworkFrame">
                  <div className="shubhu-mp-currentArt">
                    <StationArt
                      station={station}
                      className="h-full w-full rounded-[24px]"
                      textClassName="text-5xl"
                      iconClassName="h-10 w-10"
                    />
                    <RadioFavoriteButton
                      station={station}
                      size="md"
                      className="absolute bottom-3 right-3 !h-11 !w-11"
                    />
                  </div>
                </div>
              </div>

              <div className="shubhu-mp-songInfo">
                <div className="shubhu-mp-songTitleRow">
                  <span className="shubhu-mp-songTitleSpacer" aria-hidden="true" />
                  <h1 className="shubhu-mp-songTitle" title={station.name}>
                    {station.name}
                  </h1>
                  <span className="shubhu-mp-songTitleSpacer" aria-hidden="true" />
                </div>
                <p className="shubhu-mp-songArtist">
                  {stationSubtitle(station)}
                  <span className="mx-1.5 opacity-50">·</span>
                  {stationQuality(station)}
                </p>

                <div className="mt-2 flex items-center justify-center">
                  {failed ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/25 bg-rose-500/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-rose-200">
                      <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                      Offline
                    </span>
                  ) : (
                    <span
                      data-radio-live={playing ? "true" : "false"}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 ${
                        playing
                          ? "border-[color-mix(in_srgb,var(--theme-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--theme-accent)_14%,transparent)]"
                          : "border-white/10 bg-white/[0.05]"
                      }`}
                    >
                      {playing ? (
                        <>
                          <LiveBars active />
                          <span className="text-[10.5px] font-extrabold uppercase tracking-[0.16em] text-[var(--theme-accent)]">
                            LIVE
                          </span>
                        </>
                      ) : connecting ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin text-[var(--theme-accent)]" />
                          <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-white/75">
                            Tuning in…
                          </span>
                        </>
                      ) : reconnecting ? (
                        <>
                          <WifiOff className="h-3 w-3 text-amber-200" />
                          <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-amber-100">
                            Reconnecting…
                          </span>
                        </>
                      ) : paused ? (
                        <>
                          <Pause className="h-3 w-3 text-white/55" fill="currentColor" />
                          <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-white/70">
                            Paused
                          </span>
                        </>
                      ) : (
                        <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-white/65">
                          Live Radio
                        </span>
                      )}
                    </span>
                  )}
                </div>
              </div>

              {reconnecting && (
                <div
                  role="status"
                  aria-live="polite"
                  data-radio-reconnecting="true"
                  className="flex w-full items-center gap-2.5 rounded-2xl border border-amber-300/20 bg-amber-400/[0.08] px-3.5 py-2.5"
                >
                  <WifiOff className="h-4 w-4 shrink-0 animate-pulse text-amber-200" aria-hidden="true" />
                  <p className="min-w-0 flex-1 text-left text-[12px] font-semibold leading-tight text-amber-100">
                    Connection lost — reconnecting…
                  </p>
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-200" aria-hidden="true" />
                </div>
              )}

              {failed && (
                <div
                  role="alert"
                  data-radio-error="true"
                  className="w-full rounded-2xl border border-rose-400/25 bg-rose-500/[0.09] px-4 py-3 text-center"
                >
                  <p className="flex items-center justify-center gap-1.5 text-[13px] font-semibold text-rose-100">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
                    Couldn&rsquo;t connect to this station
                  </p>
                  <p className="mx-auto mt-1 max-w-[340px] text-[11.5px] leading-snug text-rose-100/70">
                    {radioError ||
                      "The stream may be offline, geo-blocked, or blocked on this network."}
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={retryRadio}
                      data-radio-retry="true"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--theme-accent)] px-4 py-1.5 text-[12px] font-bold text-[var(--theme-accent-contrast)] transition-transform hover:scale-[1.03] active:scale-95"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={chooseAnotherStation}
                      data-radio-choose-another="true"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-4 py-1.5 text-[12px] font-semibold text-white/85 transition-colors hover:bg-white/[0.12]"
                    >
                      Choose another station
                    </button>
                  </div>
                </div>
              )}

              {/* Locked seekbar — same row shape as the song progress row */}
              <div className="shubhu-mp-progressRow">
                <span className="shubhu-mp-timeLabel" data-radio-elapsed="true">
                  {elapsedLabel}
                </span>
                <div className="min-w-0 flex-1">
                  <RadioLockedSeekbar compact showLabel={false} className="min-w-0 flex-1" />
                </div>
                <span className="shubhu-mp-timeLabel">LIVE</span>
              </div>

              {/* Transport controls — same row shape as the song player */}
              <div className="shubhu-mp-controls">
                <span className="shubhu-mp-controlSmall" aria-hidden="true" />
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  aria-label="Previous station (unavailable for live radio)"
                  className="shubhu-mp-controlSkip cursor-not-allowed opacity-30"
                >
                  <SkipBack className="shubhu-mp-skipIcon" aria-hidden="true" />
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
                  className="shubhu-mp-playButton"
                >
                  {busy ? (
                    <Loader2 className="shubhu-mp-spinner" aria-hidden="true" />
                  ) : playing ? (
                    <Pause className="shubhu-mp-playIconFilled" aria-hidden="true" />
                  ) : (
                    <Play className="shubhu-mp-playIcon" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={playNextRadio}
                  aria-label="Next radio station"
                  data-radio-next="true"
                  className="shubhu-mp-controlSkip"
                >
                  <SkipForward className="shubhu-mp-skipIcon" aria-hidden="true" />
                </button>
                <span className="shubhu-mp-controlSmall" aria-hidden="true" />
              </div>
            </div>
          </main>
        </div>
      </div>

      {/* ── Laptop / tablet: wide stage layout ───────────────────────────── */}
      <div className="radio-dark-region relative hidden h-full w-full flex-col overflow-hidden bg-[#07070a] text-[#ffffff] sm:flex">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 95% 58% at 50% 0%, rgba(var(--theme-accent-rgb), 0.24), transparent 62%), radial-gradient(ellipse 70% 48% at 50% 100%, rgba(var(--theme-accent-rgb), 0.13), transparent 72%)",
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.05]"
          style={{
            backgroundImage: "radial-gradient(rgba(255,255,255,0.9) 0.6px, transparent 0.6px)",
            backgroundSize: "22px 22px",
          }}
        />

        <header className="relative z-10 flex shrink-0 items-center justify-between gap-3 px-8 pb-2 pt-6">
          <button
            type="button"
            onClick={onClose}
            aria-label="Minimize radio player"
            title="Minimize"
            className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-white/85 backdrop-blur-md transition-colors hover:bg-white/[0.12] hover:text-white active:scale-95"
          >
            <ChevronDown className="h-5 w-5" />
          </button>

          <div className="flex min-w-0 items-center gap-2 text-[10.5px] font-bold uppercase tracking-[0.22em] text-white/55">
            <RadioIcon className="h-3.5 w-3.5 shrink-0 text-[var(--theme-accent)]" aria-hidden="true" />
            <span className="truncate">Live Radio</span>
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => setShowMenu((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={showMenu}
              aria-label="More options for this station"
              title="More options"
              data-radio-menu-button="true"
              className={menuButtonClass(
                "flex h-10 w-10 items-center justify-center rounded-full border backdrop-blur-md active:scale-95",
              )}
            >
              {busyFeedback ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <MoreVertical className="h-5 w-5" />
              )}
            </button>
            {feedbackMenu}
          </div>
        </header>

        <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-8 pb-8 pt-2 scrollbar-thin">
          <div className="mx-auto my-auto flex w-full max-w-[440px] shrink-0 flex-col items-center justify-center gap-5">
            <div className="relative w-[min(34vw,38vh,320px)] shrink-0">
              <div
                aria-hidden="true"
                className="absolute -inset-5 -z-10 rounded-[40px] opacity-70 blur-3xl"
                style={{ background: "rgba(var(--theme-accent-rgb), 0.28)" }}
              />
              <div className="relative aspect-square overflow-hidden rounded-[32px] shadow-[0_30px_80px_rgba(0,0,0,0.62)] ring-1 ring-white/12">
                <StationArt
                  station={station}
                  className="h-full w-full rounded-[32px]"
                  textClassName="text-7xl"
                  iconClassName="h-14 w-14"
                />
              </div>
            </div>

            <div className="w-full text-center">
              <h1
                className="mx-auto line-clamp-2 text-balance text-[30px] font-extrabold leading-[1.12] tracking-[-0.015em] text-white"
                title={station.name}
              >
                {station.name}
              </h1>
              <p className="mt-1.5 truncate text-[13px] text-white/50">
                {stationSubtitle(station)}
                <span className="mx-1.5 text-white/25">·</span>
                {stationQuality(station)}
              </p>

              <div className="mt-3 flex items-center justify-center">
                {failed ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/25 bg-rose-500/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-rose-200">
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                    Offline
                  </span>
                ) : (
                  <span
                    data-radio-live={playing ? "true" : "false"}
                    className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 ${
                      playing
                        ? "border-[color-mix(in_srgb,var(--theme-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--theme-accent)_14%,transparent)]"
                        : "border-white/10 bg-white/[0.05]"
                    }`}
                  >
                    {playing ? (
                      <>
                        <LiveBars active />
                        <span className="text-[11px] font-extrabold uppercase tracking-[0.18em] text-[var(--theme-accent)]">
                          LIVE
                        </span>
                        <span
                          className="font-mono text-[13px] font-semibold tabular-nums text-white"
                          data-radio-elapsed="true"
                        >
                          {elapsedLabel}
                        </span>
                      </>
                    ) : connecting ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--theme-accent)]" />
                        <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-white/75">
                          Tuning in…
                        </span>
                      </>
                    ) : reconnecting ? (
                      <>
                        <WifiOff className="h-3.5 w-3.5 text-amber-200" />
                        <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-amber-100">
                          Reconnecting…
                        </span>
                      </>
                    ) : paused ? (
                      <>
                        <Pause className="h-3 w-3 text-white/55" fill="currentColor" />
                        <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-white/70">
                          Paused
                        </span>
                        <span className="font-mono text-[12px] font-medium tabular-nums text-white/55">
                          {elapsedLabel}
                        </span>
                      </>
                    ) : (
                      <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-white/65">
                        Live Radio
                      </span>
                    )}
                  </span>
                )}
              </div>

              {station.description && (
                <p className="mx-auto mt-2.5 hidden max-w-[360px] text-[12.5px] leading-relaxed text-white/45 sm:block">
                  {station.description}
                </p>
              )}
            </div>

            {reconnecting && (
              <div
                role="status"
                aria-live="polite"
                data-radio-reconnecting="true"
                className="flex w-full items-center gap-3 rounded-2xl border border-amber-300/20 bg-amber-400/[0.08] px-4 py-3"
              >
                <WifiOff className="h-4 w-4 shrink-0 animate-pulse text-amber-200" aria-hidden="true" />
                <div className="min-w-0 flex-1 text-left">
                  <p className="text-[12.5px] font-semibold leading-tight text-amber-100">
                    Connection lost — reconnecting…
                  </p>
                  <p className="mt-0.5 text-[11px] leading-snug text-amber-100/60">
                    Restoring the live stream automatically. Hang tight for a moment.
                  </p>
                </div>
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-200" aria-hidden="true" />
              </div>
            )}

            {failed && (
              <div
                role="alert"
                data-radio-error="true"
                className="w-full rounded-2xl border border-rose-400/25 bg-rose-500/[0.09] px-4 py-3.5 text-center"
              >
                <p className="flex items-center justify-center gap-1.5 text-[13px] font-semibold text-rose-100">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
                  Couldn&rsquo;t connect to this station
                </p>
                <p className="mx-auto mt-1 max-w-[340px] text-[11.5px] leading-snug text-rose-100/70">
                  {radioError ||
                    "The stream may be offline, geo-blocked, or blocked on this network."}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={retryRadio}
                    data-radio-retry="true"
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--theme-accent)] px-4 py-2 text-[12px] font-bold text-[var(--theme-accent-contrast)] transition-transform hover:scale-[1.03] active:scale-95"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={chooseAnotherStation}
                    data-radio-choose-another="true"
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-4 py-2 text-[12px] font-semibold text-white/85 transition-colors hover:bg-white/[0.12]"
                  >
                    Choose another station
                  </button>
                </div>
              </div>
            )}

            <div className="w-full">
              <RadioLockedSeekbar compact={false} />
            </div>

            <div className="flex items-center justify-center gap-9">
              <button
                type="button"
                disabled
                aria-disabled="true"
                aria-label="Previous station (unavailable for live radio)"
                className="flex h-11 w-11 cursor-not-allowed items-center justify-center rounded-full text-white/20"
              >
                <SkipBack className="h-6 w-6 fill-current" aria-hidden="true" />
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
                className="flex h-[64px] w-[64px] cursor-pointer items-center justify-center rounded-full bg-[var(--theme-accent)] text-[var(--theme-accent-contrast)] shadow-[0_14px_40px_rgba(var(--theme-accent-rgb),0.38)] transition-transform hover:scale-[1.04] active:scale-95"
              >
                {busy ? (
                  <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" />
                ) : playing ? (
                  <Pause className="h-7 w-7 fill-current" strokeWidth={0} aria-hidden="true" />
                ) : (
                  <Play className="ml-1 h-7 w-7 fill-current" strokeWidth={0} aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                onClick={playNextRadio}
                aria-label="Next radio station"
                title="Play next nearby station"
                data-radio-next="true"
                className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white active:scale-95"
              >
                <SkipForward className="h-6 w-6 fill-current" aria-hidden="true" />
              </button>
            </div>

            <div className="flex items-center justify-center gap-2.5">
              <RadioFavoriteButton station={station} size="md" />
              <span className="text-[11.5px] text-white/45">
                {isFavorite ? "In your Favorites" : "Save to Favorites"}
              </span>
            </div>

            <div className="flex w-full max-w-[300px] items-center gap-2.5">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={isMuted ? "Unmute radio" : "Mute radio"}
                title={isMuted ? "Unmute" : "Mute"}
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-white/65 transition-colors hover:bg-white/[0.08] hover:text-white"
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="h-4 w-4" aria-hidden="true" />
                ) : volume < 0.5 ? (
                  <Volume1 className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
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
                className="h-1 min-w-0 flex-1 cursor-pointer appearance-none rounded-full [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
