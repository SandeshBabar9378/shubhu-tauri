"use client";

import React, { useEffect, useState } from "react";
import { Radio as RadioIcon } from "lucide-react";
import type { RadioStation } from "@/lib/radio/types";
import { resolveAssetUrl } from "@/lib/offlineRuntime";

/** Stable 0..359 hue per station so fallback art looks intentional. */
export function stationHue(station: Pick<RadioStation, "id" | "name">): number {
  const source = `${station.id}:${station.name}`;
  let hash = 0;
  for (let i = 0; i < source.length; i++) {
    hash = (hash * 31 + source.charCodeAt(i)) >>> 0;
  }
  return hash % 360;
}

export function stationInitials(name: string): string {
  const words = (name || "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w && !/^(fm|am|radio|live|the|hd|24x7)$/i.test(w));
  if (words.length === 0) return (name || "R").slice(0, 2).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function stationGradient(station: Pick<RadioStation, "id" | "name">): string {
  const hue = stationHue(station);
  return `linear-gradient(135deg, hsl(${hue} 68% 42%) 0%, hsl(${(hue + 42) % 360} 62% 22%) 55%, hsl(${(hue + 90) % 360} 48% 12%) 100%)`;
}

/**
 * Station artwork with a clean generated fallback: a station-tinted gradient
 * with an antenna glyph and initials. Broken or missing favicons never leave a
 * blank box or a broken-image icon.
 */
export function StationArt({
  station,
  className = "h-12 w-12 rounded-xl",
  textClassName = "text-sm",
  iconClassName = "h-3.5 w-3.5",
}: {
  station: Pick<RadioStation, "id" | "name" | "favicon">;
  className?: string;
  textClassName?: string;
  iconClassName?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [station.favicon]);

  // Give slow external hosts a few seconds, then fall back to generated art.
  useEffect(() => {
    if (!station.favicon || failed) return;
    const timer = window.setTimeout(() => setFailed(true), 9000);
    return () => window.clearTimeout(timer);
  }, [station.favicon, failed]);

  const showImage = Boolean(station.favicon) && !failed;
  const hue = stationHue(station);
  const proxiedFavicon = station.favicon
    ? resolveAssetUrl(`/api/radio/favicon?url=${encodeURIComponent(station.favicon)}`)
    : null;

  return (
    <div
      className={`relative shrink-0 overflow-hidden ${className}`}
      style={{ background: showImage ? `hsl(${hue} 40% 14%)` : stationGradient(station) }}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={proxiedFavicon}
          src={proxiedFavicon as string}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setFailed(false)}
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div
          className="flex h-full w-full flex-col items-center justify-center gap-0.5"
          style={{ color: "#ffffff" }}
        >
          <RadioIcon className={iconClassName} aria-hidden="true" />
          <span className={`${textClassName} font-bold leading-none tracking-tight`}>
            {stationInitials(station.name)}
          </span>
        </div>
      )}
      <span className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/15" />
    </div>
  );
}
