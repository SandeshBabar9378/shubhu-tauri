"use client";

import { useSyncExternalStore } from "react";

/**
 * Live playback position, kept in a tiny external store instead of React state
 * inside PlayerProvider.
 *
 * The player polls the engine a few times a second. If those values lived in
 * the provider's `useState`, every tick would rebuild the whole context value
 * and re-render every component that calls `usePlayer()` — even the ones that
 * only need the current track or play/pause. Instead the timer writes to this
 * store, and only components that explicitly subscribe through
 * `usePlaybackTime()` re-render on a tick.
 *
 * `usePlayer()` keeps its `currentTime` / `duration` fields for API
 * compatibility; live values should be read with `usePlaybackTime()`.
 */
export interface PlaybackClockSnapshot {
  currentTime: number;
  duration: number;
}

const INITIAL_SNAPSHOT: PlaybackClockSnapshot = { currentTime: 0, duration: 0 };

let snapshot: PlaybackClockSnapshot = INITIAL_SNAPSHOT;
const listeners = new Set<() => void>();

export function getPlaybackClockSnapshot(): PlaybackClockSnapshot {
  return snapshot;
}

export function getPlaybackClockServerSnapshot(): PlaybackClockSnapshot {
  return INITIAL_SNAPSHOT;
}

export function subscribePlaybackClock(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Updates the clock. Only emits when a value actually changes, so a paused or
 * buffering player that keeps returning the same second costs no renders.
 */
export function setPlaybackClock(next: Partial<PlaybackClockSnapshot>): void {
  const currentTime = next.currentTime ?? snapshot.currentTime;
  const duration = next.duration ?? snapshot.duration;
  if (currentTime === snapshot.currentTime && duration === snapshot.duration) return;
  snapshot = { currentTime, duration };
  for (const listener of listeners) listener();
}

/** Susbcribes the calling component to live playback time only. */
export function usePlaybackTime(): PlaybackClockSnapshot {
  return useSyncExternalStore(
    subscribePlaybackClock,
    getPlaybackClockSnapshot,
    getPlaybackClockServerSnapshot,
  );
}
