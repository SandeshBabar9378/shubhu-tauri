"use client";

/**
 * Touch pull-to-refresh for one scroll viewport.
 *
 * The gesture only ever engages when the viewport is at the very top *and* the
 * finger moves down, so ordinary scrolling (including scrolling back up) is
 * never intercepted. Once engaged, the touchmove listener is non-passive and
 * cancels the browser's own overscroll, which is what keeps the page still
 * under the record.
 *
 * Mouse drag is deliberately off: pointer events are not listened to at all, so
 * desktop behaves exactly as before.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  PULL_ENGAGE_PX,
  PULL_FAIL_MS,
  PULL_MIN_SPIN_MS,
  PULL_READY_PX,
  PULL_TIMEOUT_MS,
  pullRotation,
  resistedPull,
  type PullPhase,
} from "@/lib/pullRefresh";

interface UsePullToRefreshOptions {
  /** The scrollable element that owns the gesture (Home's scroll viewport). */
  scrollerRef: React.RefObject<HTMLElement | null>;
  /** Only run while the Home view is the visible one. */
  enabled: boolean;
  /** The actual work; resolved promise (or a throw) ends the spin. */
  onRefresh: () => Promise<void> | void;
}

export interface PullToRefreshState {
  phase: PullPhase;
  pull: number;
  rotation: number;
  reducedMotion: boolean;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function usePullToRefresh({
  scrollerRef,
  enabled,
  onRefresh,
}: UsePullToRefreshOptions): PullToRefreshState {
  const [pull, setPull] = useState(0);
  const [phase, setPhase] = useState<PullPhase>("idle");
  const [reducedMotion, setReducedMotion] = useState(false);

  const refreshRef = useRef(onRefresh);
  const phaseRef = useRef<PullPhase>("idle");

  // Refs are written in effects, never during render.
  useEffect(() => {
    refreshRef.current = onRefresh;
  }, [onRefresh]);

  // One setter for both the visible state and the value the touch handlers read
  // synchronously (a stale closure must never start a second refresh).
  const updatePhase = useCallback((next: PullPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  // Honour the OS motion setting: the record then never rotates or spins.
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!enabled || !el) return;

    let startY: number | null = null;
    let engaged = false;
    let startedAtTop = false;
    let latest = 0;
    let mounted = true;

    // Applied immediately rather than in a rAF: touchmove already fires at frame
    // rate, and an occluded tab (where rAF is paused) must not lose the gesture.
    const applyPull = (value: number) => {
      latest = value;
      setPull(value);
    };

    const onTouchStart = (event: TouchEvent) => {
      if (phaseRef.current === "refreshing" || event.touches.length !== 1) {
        startY = null;
        engaged = false;
        return;
      }
      startY = event.touches[0].clientY;
      engaged = false;
      startedAtTop = el.scrollTop <= 0;
      updatePhase("idle");
    };

    const onTouchMove = (event: TouchEvent) => {
      if (startY === null || phaseRef.current === "refreshing") return;
      const dy = event.touches[0].clientY - startY;

      if (!engaged) {
        // Scrolled away from the top, or moving up: hand it to normal scrolling.
        if (!startedAtTop || el.scrollTop > 0 || dy <= 0) return;
        if (dy < PULL_ENGAGE_PX) return;
        engaged = true;
      }

      if (dy <= 0) {
        // Reversed past the grab point: let go instead of holding the page.
        engaged = false;
        applyPull(0);
        updatePhase("idle");
        return;
      }

      if (event.cancelable) event.preventDefault();
      const rendered = resistedPull(dy);
      applyPull(rendered);
      updatePhase(rendered >= PULL_READY_PX ? "ready" : "pulling");
    };

    const onTouchEnd = async () => {
      const wasEngaged = engaged;
      const released = latest;
      engaged = false;
      startY = null;
      if (!wasEngaged) return;

      if (released < PULL_READY_PX) {
        // Below the threshold: snap back, no network work.
        applyPull(0);
        updatePhase("idle");
        return;
      }

      updatePhase("refreshing");
      const startedAt = Date.now();
      let failed = false;
      let timeout: number | null = null;
      try {
        await Promise.race([
          Promise.resolve(refreshRef.current()),
          new Promise<never>((_, reject) => {
            timeout = window.setTimeout(
              () => reject(new Error("pull-to-refresh timeout")),
              PULL_TIMEOUT_MS,
            );
          }),
        ]);
      } catch {
        failed = true;
      } finally {
        if (timeout !== null) window.clearTimeout(timeout);
      }

      const elapsed = Date.now() - startedAt;
      if (elapsed < PULL_MIN_SPIN_MS) await sleep(PULL_MIN_SPIN_MS - elapsed);
      if (!mounted) return;

      applyPull(0);
      if (failed) {
        updatePhase("error");
        await sleep(PULL_FAIL_MS);
        if (!mounted) return;
      }
      updatePhase("idle");
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });

    return () => {
      mounted = false;
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [enabled, scrollerRef, updatePhase]);

  return {
    phase,
    pull,
    rotation: pullRotation(pull, reducedMotion),
    reducedMotion,
  };
}
