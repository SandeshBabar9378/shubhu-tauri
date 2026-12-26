"use client";

import { useEffect, useRef } from "react";
import { usePlayer } from "@/context/PlayerContext";

/** True for text fields, where the player must not take the key. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

/** Instant step on the first press so the key feels responsive. */
const VOLUME_NUDGE = 0.03;
/** While the key is held the level slides at this speed (1 = full range). */
const VOLUME_RAMP_PER_SECOND = 0.55;
/** Repaint interval while ramping: smooth to the ear, easy on the tree. */
const VOLUME_PAINT_MS = 30;

/**
 * Basic laptop keyboard control for the player:
 *   Space        play / pause
 *   ArrowRight   next song
 *   ArrowLeft    previous song
 *   ArrowUp      volume up (hold to slide)
 *   ArrowDown    volume down (hold to slide)
 *   M            mute / unmute
 * Browser and OS shortcuts (Ctrl/Cmd/Alt) are left alone.
 */
export function useKeyboardShortcuts(enabled = true) {
  const { currentTrack, togglePlay, nextTrack, prevTrack, volume, isMuted, setVolume, toggleMute } =
    usePlayer();

  // Actions change on every render; a ref keeps the key listener registered once.
  const actionsRef = useRef({
    hasTrack: false,
    volume: 0,
    isMuted: false,
    togglePlay,
    nextTrack,
    prevTrack,
    setVolume,
    toggleMute,
  });
  useEffect(() => {
    actionsRef.current = {
      hasTrack: Boolean(currentTrack),
      volume,
      isMuted,
      togglePlay,
      nextTrack,
      prevTrack,
      setVolume,
      toggleMute,
    };
  });

  // One shared animation frame drives a held volume key, so holding ↓ glides
  // down instead of stepping through 5% jumps on every key auto-repeat.
  const rampRef = useRef<{
    raf: number | null;
    dir: 1 | -1;
    value: number;
    lastTick: number;
    lastPaint: number;
  } | null>(null);

  useEffect(() => {
    if (!enabled) return;

    const stopRamp = () => {
      const ramp = rampRef.current;
      if (ramp?.raf != null) cancelAnimationFrame(ramp.raf);
      rampRef.current = null;
    };

    const startRamp = (dir: 1 | -1) => {
      const actions = actionsRef.current;
      if (!actions.hasTrack) return;
      const running = rampRef.current;
      // Auto-repeat: the ramp for this direction is already sliding.
      if (running && running.raf !== null && running.dir === dir) return;

      stopRamp();
      const base = actions.isMuted ? 0 : actions.volume;
      const value = Math.min(1, Math.max(0, base + dir * VOLUME_NUDGE));
      actions.setVolume(value);

      const state = {
        raf: null as number | null,
        dir,
        value,
        lastTick: performance.now(),
        lastPaint: performance.now(),
      };
      rampRef.current = state;

      const tick = (now: number) => {
        const step = Math.min(0.06, Math.max(0, now - state.lastTick) / 1000);
        state.lastTick = now;
        state.value = Math.min(
          1,
          Math.max(0, state.value + dir * VOLUME_RAMP_PER_SECOND * step),
        );
        if (now - state.lastPaint >= VOLUME_PAINT_MS) {
          state.lastPaint = now;
          actionsRef.current.setVolume(state.value);
        }
        if (state.value === 0 || state.value === 1) {
          actionsRef.current.setVolume(state.value);
          state.raf = null;
          // Let the next press start a fresh ramp even in the same direction.
          if (rampRef.current === state) rampRef.current = null;
          return;
        }
        state.raf = requestAnimationFrame(tick);
      };
      state.raf = requestAnimationFrame(tick);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;

      const actions = actionsRef.current;
      if (!actions.hasTrack) return;

      if (event.code === "Space") {
        event.preventDefault();
        actions.togglePlay();
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        actions.nextTrack();
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        actions.prevTrack();
        return;
      }
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        // Held keys fire repeated keydowns; the ramp already handles those.
        if (event.repeat) return;
        startRamp(event.key === "ArrowUp" ? 1 : -1);
        return;
      }
      if (event.key === "m" || event.key === "M") {
        event.preventDefault();
        actions.toggleMute();
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "ArrowUp" || event.key === "ArrowDown") stopRamp();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", stopRamp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", stopRamp);
      stopRamp();
    };
  }, [enabled]);
}
