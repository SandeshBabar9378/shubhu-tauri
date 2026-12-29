"use client";

import { useCallback, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { lockSwipeAxis, movedBeyondTap, swipeDirection, type SwipeAxis } from "@/lib/miniPlayerSwipe";
import { useMiniPlayerSwipePreference } from "./useMiniPlayerSwipePreference";

const EXIT_MS = 105;
const ENTER_MS = 125;
const RETURN_MS = 220;
const TRACK_WAIT_MS = 750;
const VELOCITY_WINDOW_MS = 90;

interface Press {
  id: number;
  x: number;
  y: number;
  axis: SwipeAxis;
  moved: boolean;
  blocked: boolean;
  samples: { x: number; time: number }[];
  targets?: { next?: () => void; previous?: () => void };
}

interface TrackTransition {
  trackKey: string;
  sign: number;
  phase: "exit" | "waiting" | "enter";
  preview?: boolean;
}

/** One gesture for the whole mini bar, with motion applied only to its metadata. */
export function useMiniPlayerSwipe(trackKey: string, onNext: () => void, onPrevious: () => void, captureTargets?: () => { next?: () => void; previous?: () => void }) {
  const { enabled } = useMiniPlayerSwipePreference();
  const metadataRef = useRef<HTMLDivElement>(null);
  const pressRef = useRef<Press | null>(null);
  const motionRef = useRef<Animation | null>(null);
  const transitionRef = useRef<TrackTransition | null>(null);
  const waitRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClickRef = useRef(false);
  const previousKey = useRef(trackKey);
  const actions = useRef({ onNext, onPrevious });

  const stopMotion = useCallback(() => {
    motionRef.current?.cancel();
    motionRef.current = null;
    if (waitRef.current !== null) clearTimeout(waitRef.current);
    waitRef.current = null;
  }, []);

  function noMotion() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  const clearPosition = useCallback(() => {
    const element = metadataRef.current;
    if (!element) return;
    element.style.removeProperty("transform");
    element.style.removeProperty("opacity");
  }, []);

  const animate = useCallback((from: Keyframe, to: Keyframe, duration: number, finish: () => void) => {
    stopMotion();
    const element = metadataRef.current;
    if (!element || noMotion() || typeof element.animate !== "function") {
      finish();
      return;
    }
    // Set the final inline frame underneath the animation so cancelling the
    // finished effect never flashes the pre-transition position.
    element.style.transform = String(to.transform);
    element.style.opacity = String(to.opacity);
    const effect = element.animate([from, to], { duration, easing: "cubic-bezier(.22, 1, .36, 1)" });
    motionRef.current = effect;
    effect.onfinish = () => {
      if (motionRef.current !== effect) return;
      motionRef.current = null;
      finish();
    };
  }, [stopMotion]);

  useLayoutEffect(() => { actions.current = { onNext, onPrevious }; }, [onNext, onPrevious]);

  useLayoutEffect(() => {
    const changed = previousKey.current !== trackKey;
    previousKey.current = trackKey;
    const element = metadataRef.current;
    if (!enabled) {
      transitionRef.current = null;
      stopMotion();
      clearPosition();
      if (pressRef.current) pressRef.current.blocked = true;
      element?.removeAttribute("data-swipe-animated");
      return;
    }
    if (!changed) return;

    const pending = transitionRef.current;
    if (pending?.phase === "waiting" && pending.trackKey !== trackKey) {
      if (pending.preview) {
        stopMotion();
        transitionRef.current = null;
        clearPosition();
        element?.removeAttribute("data-swipe-animated");
        return;
      }
      pending.phase = "enter";
      const offset = pending.sign * -Math.min(element?.clientWidth ?? 0, 100);
      animate(
        { transform: `translateX(${offset}px)`, opacity: 0 },
        { transform: "translateX(0)", opacity: 1 },
        ENTER_MS,
        () => {
          transitionRef.current = null;
          clearPosition();
        },
      );
      return;
    }
    // An independent skip or automatic advance takes precedence over a drag.
    if (pressRef.current) pressRef.current.blocked = true;
    transitionRef.current = null;
    stopMotion();
    clearPosition();
    element?.removeAttribute("data-swipe-animated");
  }, [trackKey, enabled, animate, stopMotion, clearPosition]);

  useLayoutEffect(() => () => {
    stopMotion();
    transitionRef.current = null;
  }, [stopMotion]);

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary) {
      if (pressRef.current && !pressRef.current.blocked) {
        pressRef.current.blocked = true;
        settle();
      }
      return;
    }
    suppressClickRef.current = false;
    if (event.button !== 0 || event.pointerType === "mouse") return;
    const blocked = !enabled || transitionRef.current !== null;
    if (!blocked) {
      stopMotion();
      clearPosition();
    }
    pressRef.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      axis: "pending",
      moved: false,
      blocked,
      samples: [{ x: event.clientX, time: event.timeStamp }],
      targets: !blocked ? captureTargets?.() : undefined,
    };
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const press = pressRef.current;
    if (press?.id !== event.pointerId) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    press.moved ||= movedBeyondTap(dx, dy);
    const axis = lockSwipeAxis(press.axis, dx, dy);
    if (!press.blocked && axis === "horizontal" && press.axis !== "horizontal") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    press.axis = axis;
    press.samples = press.samples.filter(sample => event.timeStamp - sample.time <= VELOCITY_WINDOW_MS);
    press.samples.push({ x: event.clientX, time: event.timeStamp });
    const element = metadataRef.current;
    if (axis !== "horizontal" || press.blocked || !element || noMotion()) return;
    const preview = press.targets;
    const distance = preview ? (dx < 0 ? preview.next : preview.previous) ? Math.max(-element.clientWidth, Math.min(element.clientWidth, dx)) : dx * 0.12 : dx;
    element.style.transform = `translateX(${distance}px)`;
    element.style.opacity = preview ? "1" : String(Math.max(0.66, 1 - Math.abs(dx) / 340));
  }

  function settle() {
    const element = metadataRef.current;
    if (!element?.style.transform) return;
    animate(
      { transform: element.style.transform, opacity: element.style.opacity },
      { transform: "translateX(0)", opacity: 1 },
      RETURN_MS,
      clearPosition,
    );
  }

  function finishPress(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    const press = pressRef.current;
    if (press?.id !== event.pointerId) return;
    pressRef.current = null;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    suppressClickRef.current = press.moved || (!cancelled && movedBeyondTap(dx, dy));
    if (press.blocked || transitionRef.current) return;
    const recent = press.samples.find(sample => event.timeStamp - sample.time <= VELOCITY_WINDOW_MS);
    const elapsed = recent ? event.timeStamp - recent.time : 0;
    const velocity = recent && elapsed > 0 ? (event.clientX - recent.x) / elapsed : 0;
    const direction = !cancelled && enabled ? swipeDirection(lockSwipeAxis(press.axis, dx, dy), dx, dy, velocity) : null;
    const targetAction = direction && press.targets ? press.targets[direction] : undefined;
    if (!direction || (press.targets && !targetAction)) {
      settle();
      return;
    }

    const element = metadataRef.current;
    const sign = direction === "next" ? -1 : 1;
    const transition: TrackTransition = { trackKey, sign, phase: "exit", preview: Boolean(press.targets) };
    transitionRef.current = transition;
    element?.setAttribute("data-swipe-animated", "");
    const exit = press.targets ? element?.clientWidth ?? 0 : Math.max(Math.abs(dx) + 28, element?.clientWidth ?? 0);
    animate(
      { transform: element?.style.transform || "translateX(0)", opacity: element?.style.opacity || 1 },
      { transform: `translateX(${sign * exit}px)`, opacity: press.targets ? 1 : 0 },
      EXIT_MS,
      () => {
        transition.phase = "waiting";
        // A queue boundary or repeat can leave the track unchanged. Restore
        // the current metadata if playback never selects a new item.
        waitRef.current = setTimeout(() => {
          const current = metadataRef.current;
          transition.phase = "enter";
          animate(
            { transform: current?.style.transform || "translateX(0)", opacity: current?.style.opacity || 1 },
            { transform: "translateX(0)", opacity: 1 },
            RETURN_MS,
            () => {
              transitionRef.current = null;
              clearPosition();
            },
          );
        }, TRACK_WAIT_MS);
        if (targetAction) targetAction();
        else if (direction === "next") actions.current.onNext();
        else actions.current.onPrevious();
      },
    );
  }

  function onClickCapture(event: MouseEvent<HTMLDivElement>) {
    // Synthetic keyboard/assistive clicks carry detail 0. Suppress only the
    // pointer click generated by the drag that just ended.
    if (event.detail === 0 || !suppressClickRef.current) return;
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  return {
    metadataRef,
    surfaceProps: {
      "data-mini-swipe-enabled": enabled ? "true" : undefined,
      onPointerDown,
      onPointerMove,
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => finishPress(event),
      onPointerCancel: (event: PointerEvent<HTMLDivElement>) => finishPress(event, true),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => {
        // The touch target may lose its implicit capture to this surface
        // when the drag wins. Cancel only when the surface itself loses it.
        if (event.target === event.currentTarget) finishPress(event, true);
      },
      onClickCapture,
    },
  };
}
