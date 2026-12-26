import type { Track } from "@/lib/types";

/**
 * The single seam between the existing player and a listening party.
 *
 * JamContext installs handlers here while a party is active and clears them on
 * leave. PlayerContext consults the bridge before it advances itself, so when
 * no party is running every field is empty and playback behaves exactly as it
 * always has. A module-level object is used instead of React context so the
 * 3,000-line player does not re-render when a party starts or ends.
 */

export type JamTransportIntent =
  | { type: "play" }
  | { type: "pause" }
  | { type: "seek"; position: number }
  | { type: "next" }
  | { type: "prev" };

export interface JamBridge {
  /** True while this device belongs to a party: the player must not self-advance. */
  suppressAutoAdvance: boolean;
  /** True while a committed state is being applied, so no intent echoes back. */
  applyingRemote: boolean;
  /** Routes a transport gesture to the party instead of local-only handling. */
  intent: ((intent: JamTransportIntent) => void) | null;
  /** Called on a natural track end so the party can advance exactly once. */
  ended: ((trackId: string) => void) | null;
  /** Called when the listener deliberately picks a song. */
  selectTrack: ((track: Track) => void) | null;
  /** Called when the listener adds a song to the queue. */
  enqueue: ((track: Track) => void) | null;
  /** Called when the listener reorders the queue. */
  moveQueue: ((from: number, to: number) => void) | null;
}

export const jamBridge: JamBridge = {
  suppressAutoAdvance: false,
  applyingRemote: false,
  intent: null,
  ended: null,
  selectTrack: null,
  enqueue: null,
  moveQueue: null,
};

export function isJamControlled(): boolean {
  return jamBridge.suppressAutoAdvance;
}

/** True when a local gesture should be forwarded to the party. */
export function shouldForwardToJam(): boolean {
  return jamBridge.suppressAutoAdvance && !jamBridge.applyingRemote;
}

export function detachJamBridge(): void {
  jamBridge.suppressAutoAdvance = false;
  jamBridge.applyingRemote = false;
  jamBridge.intent = null;
  jamBridge.ended = null;
  jamBridge.selectTrack = null;
  jamBridge.enqueue = null;
  jamBridge.moveQueue = null;
}
