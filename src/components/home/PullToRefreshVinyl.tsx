"use client";

/**
 * The record that appears while Home is being pulled down.
 *
 * Fixed to the top of the viewport and pointer-events-none, so it can never
 * push the page around, cover the bottom navigation or swallow a tap. It is
 * hidden from 640px up (no touch gesture there, so nothing should show).
 *
 * With reduced motion the record does not rotate or spin; only the caption fades
 * in and out.
 */

import type { PullPhase } from "@/lib/pullRefresh";
import { pullProgress } from "@/lib/pullRefresh";

interface PullToRefreshVinylProps {
  phase: PullPhase;
  pull: number;
  rotation: number;
  reducedMotion: boolean;
}

const CAPTION: Record<PullPhase, string> = {
  idle: "",
  pulling: "Pull to refresh",
  ready: "Release to refresh",
  refreshing: "Refreshing…",
  error: "Couldn't refresh",
};

export function PullToRefreshVinyl({
  phase,
  pull,
  rotation,
  reducedMotion,
}: PullToRefreshVinylProps) {
  if (phase === "idle" && pull === 0) return null;

  const refreshing = phase === "refreshing";
  const progress = pullProgress(pull);
  const offset = refreshing ? 10 : Math.round(pull * 0.9 - 26);
  const opacity = refreshing ? 1 : Math.min(1, pull / 24);
  const glow = refreshing
    ? "0 0 26px rgba(var(--theme-accent-rgb), 0.55)"
    : `0 0 ${Math.round(12 + 14 * progress)}px rgba(var(--theme-accent-rgb), ${(
        0.12 +
        progress * 0.4
      ).toFixed(2)})`;

  return (
    <div
      aria-hidden={!refreshing && !phase.startsWith("error")}
      className="pointer-events-none fixed inset-x-0 z-30 flex justify-center md:hidden"
      style={{
        top: "calc(env(safe-area-inset-top) + 6px)",
        transform: `translate3d(0, ${offset}px, 0)`,
        opacity,
        transition: refreshing
          ? "transform 200ms ease-out, opacity 200ms ease-out"
          : "none",
      }}
    >
      <div className="flex flex-col items-center gap-1.5">
        <div
          className="relative flex h-[68px] w-[68px] items-center justify-center rounded-full"
          style={{
            background:
              "repeating-radial-gradient(circle at 50% 50%, #0a0a0a 0px, #0a0a0a 1.5px, #1b1b1b 1.5px, #1b1b1b 3px)",
            boxShadow: `${glow}, inset 0 0 14px rgba(0,0,0,0.85)`,
            transform: rotation ? `rotate(${rotation}deg)` : undefined,
            animation:
              refreshing && !reducedMotion ? "ptr-vinyl-spin 1s linear infinite" : undefined,
            transition: refreshing ? "none" : "box-shadow 160ms ease-out",
          }}
        >
          <span
            className="absolute inset-[9px] rounded-full"
            style={{ backgroundColor: "var(--theme-accent)", opacity: 0.92 }}
          />
          <span className="absolute inset-[27px] rounded-full bg-[#0a0a0a]" />
          <span
            className="absolute inset-[32px] rounded-full"
            style={{ backgroundColor: "var(--theme-accent-contrast)", opacity: 0.55 }}
          />
        </div>
        <span
          className="text-[10px] font-semibold uppercase tracking-[0.16em]"
          style={{ color: "var(--theme-accent-strong)" }}
        >
          {CAPTION[phase]}
        </span>
      </div>
      <span role="status" aria-live="polite" className="sr-only">
        {CAPTION[phase]}
      </span>
    </div>
  );
}
