"use client";

import React from "react";
import { Lock } from "lucide-react";

/**
 * The live seekbar: always visible, always disabled.
 *
 * Live streams have no duration or timeline to scrub, so this renders the
 * track and thumb look of the song player but with a slow "live" sheen instead
 * of progress, and a real disabled range input on top for assistive tech and
 * tests. Nothing here reacts to pointer or keyboard input.
 */
export function RadioLockedSeekbar({
  compact = false,
  showLabel = true,
  className = "",
}: {
  compact?: boolean;
  showLabel?: boolean;
  className?: string;
}) {
  return (
    <div
      className={`relative w-full cursor-not-allowed select-none ${className}`}
      data-radio-seekbar="locked"
      title="Live radio can't be skipped or scrubbed"
    >
      <div className={`flex w-full items-center ${compact ? "gap-2" : "gap-2.5"}`}>
        <div
          className={`relative min-w-0 flex-1 overflow-hidden rounded-full bg-white/10 ring-1 ring-inset ring-white/[0.06] ${
            compact ? "h-1" : "h-1.5"
          }`}
        >
          <div className="radio-seek-shimmer absolute inset-0" />
          {/* Locked thumb parked at the live edge */}
          <span
            aria-hidden="true"
            className={`absolute top-1/2 flex -translate-y-1/2 items-center justify-center rounded-full border border-white/40 bg-white/80 text-black/70 shadow-sm ${
              compact ? "right-0 h-2.5 w-2.5" : "right-0 h-3.5 w-3.5"
            }`}
          >
            {!compact && <Lock className="h-2 w-2" strokeWidth={2.6} />}
          </span>
        </div>
        {showLabel && (
          <span
            className={`inline-flex shrink-0 items-center gap-1 font-semibold uppercase text-white/45 ${
              compact
                ? "text-[9px] tracking-[0.12em]"
                : "text-[10px] tracking-[0.16em]"
            }`}
          >
            <Lock className={compact ? "h-2.5 w-2.5" : "h-3 w-3"} aria-hidden="true" />
            {compact ? (
              "Locked"
            ) : (
              <>
                <span className="sm:hidden">Locked</span>
                <span className="hidden sm:inline">Seeking locked</span>
              </>
            )}
          </span>
        )}
      </div>

      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={0}
        disabled
        aria-disabled="true"
        aria-label="Seek bar — locked for live radio"
        title="Live radio can't be skipped or scrubbed"
        tabIndex={-1}
        onChange={() => {}}
        className="pointer-events-none absolute inset-0 h-full w-full cursor-not-allowed opacity-0"
      />
      <span className="sr-only">This is a live stream. Seeking is disabled.</span>
    </div>
  );
}
