/**
 * Pull-to-refresh maths, kept pure so the gesture can be reasoned about (and
 * unit tested) without a DOM.
 *
 * One finger drags down from the top of the Home scroller. The record follows
 * the finger with resistance and spins proportionally; nothing about the page
 * content moves, so the scroll viewport's layout is untouched.
 */

/** Only part of the finger travel counts, so the pull feels weighted. */
export const PULL_RESISTANCE = 0.55;
/** Hard stop for the visual offset, so a long drag cannot fly off-screen. */
export const PULL_MAX_PX = 120;
/** Rendered offset at which releasing triggers a refresh. */
export const PULL_READY_PX = 44;
/** Finger travel below this is treated as a scroll, not a pull. */
export const PULL_ENGAGE_PX = 8;
/** Minimum time the spinning record stays visible after a fast refresh. */
export const PULL_MIN_SPIN_MS = 450;
/** How long a failed refresh message stays up. */
export const PULL_FAIL_MS = 1200;
/** A refresh that takes longer than this is treated as a failure. */
export const PULL_TIMEOUT_MS = 8000;
/** Rotation in degrees per rendered pixel of pull. */
export const PULL_DEGREES_PER_PX = 2.2;

export type PullPhase = "idle" | "pulling" | "ready" | "refreshing" | "error";

/** Finger travel → rendered offset, clamped and resisted. */
export function resistedPull(deltaY: number): number {
  if (!Number.isFinite(deltaY) || deltaY <= 0) return 0;
  return Math.min(deltaY * PULL_RESISTANCE, PULL_MAX_PX);
}

/** 0 → nothing shown, 1 → release-now feedback is complete. */
export function pullProgress(renderedPx: number): number {
  if (!Number.isFinite(renderedPx) || renderedPx <= 0) return 0;
  return Math.min(1, renderedPx / PULL_READY_PX);
}

/** Rotation follows the pull distance; motion-sensitive users get none. */
export function pullRotation(renderedPx: number, reducedMotion = false): number {
  if (reducedMotion) return 0;
  const clamped = Math.max(0, Math.min(renderedPx, PULL_MAX_PX));
  return Math.round(clamped * PULL_DEGREES_PER_PX);
}

/** The phase a given offset means while the finger is still down. */
export function phaseForPull(renderedPx: number, engaged: boolean): PullPhase {
  if (!engaged || renderedPx <= 0) return "idle";
  return renderedPx >= PULL_READY_PX ? "ready" : "pulling";
}
