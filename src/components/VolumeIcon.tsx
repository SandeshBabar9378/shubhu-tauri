"use client";

/**
 * Speaker icon whose waves fade in one by one as the level rises, so the same
 * glyph shows silence, low, mid and loud. Levels and the mute slash animate,
 * which keeps the icon in step with the eased volume instead of snapping
 * between two lucide icons.
 */
export function VolumeIcon({
  volume,
  isMuted = false,
  className = "",
}: {
  volume: number;
  isMuted?: boolean;
  className?: string;
}) {
  const level = isMuted ? 0 : Math.min(1, Math.max(0, volume));

  // Each wave fades in over its own little window of the slider.
  const wave1 = clamp01((level - 0.02) / 0.1);
  const wave2 = clamp01((level - 0.34) / 0.22);
  const wave3 = clamp01((level - 0.68) / 0.18);
  const slash = isMuted ? 1 : 0;

  const waveTransition = "opacity 180ms ease-out";

  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* Speaker cone */}
      <path
        d="M11 4.6 6.5 8.2H3.2v7.6h3.3L11 19.4V4.6Z"
        fill="currentColor"
        strokeWidth={1.4}
      />
      {/* Level arcs */}
      <path
        d="M14.6 9.3a3.9 3.9 0 0 1 0 5.4"
        style={{ opacity: wave1, transition: waveTransition }}
      />
      <path
        d="M17.3 6.8a7.3 7.3 0 0 1 0 10.4"
        style={{ opacity: wave2, transition: waveTransition }}
      />
      <path
        d="M20 4.3a10.8 10.8 0 0 1 0 15.4"
        style={{ opacity: wave3, transition: waveTransition }}
      />
      {/* Mute slash */}
      <path
        d="M4.6 3.6 20.2 20.4"
        stroke="#f87171"
        style={{ opacity: slash, transition: "opacity 200ms ease-out" }}
      />
    </svg>
  );
}

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}
