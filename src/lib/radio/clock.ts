"use client";

import { useSyncExternalStore } from "react";

/**
 * Elapsed listening time for live radio, in a tiny external store (same
 * pattern as playbackClock). Live streams have no duration or seekable
 * position, so this is the only clock: it runs while the radio is actually
 * playing, pauses when paused, and resets when a new station starts or radio
 * stops. Components that show `LIVE 12:45` subscribe only to this store.
 */

const TICK_MS = 500;

let accumulatedMs = 0;
let startedAt: number | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let snapshot = 0;
const listeners = new Set<() => void>();

function computeSeconds(now = Date.now()): number {
  const total = accumulatedMs + (startedAt !== null ? Math.max(0, now - startedAt) : 0);
  return Math.floor(total / 1000);
}

function emit(): void {
  const next = computeSeconds();
  if (next === snapshot) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

function stopTimer(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function startTimer(): void {
  if (timer !== null) return;
  if (startedAt === null || listeners.size === 0) return;
  timer = setInterval(emit, TICK_MS);
}

function forceEmit(): void {
  const next = computeSeconds();
  snapshot = next;
  for (const listener of listeners) listener();
}

export function getRadioClockSnapshot(): number {
  return snapshot;
}

export function getRadioClockServerSnapshot(): number {
  return 0;
}

export function subscribeRadioClock(listener: () => void): () => void {
  listeners.add(listener);
  startTimer();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stopTimer();
  };
}

/** Starts / continues counting listening time from now. */
export function radioClockResume(): void {
  if (startedAt !== null) return;
  startedAt = Date.now();
  startTimer();
}

/** Freezes the accumulated listening time (pause or disconnect). */
export function radioClockPause(): void {
  if (startedAt === null) {
    stopTimer();
    return;
  }
  accumulatedMs += Math.max(0, Date.now() - startedAt);
  startedAt = null;
  stopTimer();
  forceEmit();
}

/** Stops and resets to 00:00 (new station or radio closed). */
export function radioClockReset(): void {
  accumulatedMs = 0;
  startedAt = null;
  stopTimer();
  forceEmit();
}

/** Formats seconds as mm:ss, or h:mm:ss past an hour. */
export function formatRadioElapsed(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function useRadioElapsed(): number {
  return useSyncExternalStore(subscribeRadioClock, getRadioClockSnapshot, getRadioClockServerSnapshot);
}
