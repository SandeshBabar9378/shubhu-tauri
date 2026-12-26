"use client";

import { useEffect, useState } from "react";

/**
 * Phone artist page palette, sampled from the artist portrait.
 *
 * The desktop artist page keeps its own neutral theme. The phone redesign reads
 * the artwork's dominant hue and builds a deep teal-ish page wash plus a pale
 * pill colour from it (MC Stan's silhouette light is cyan, so that lands on
 * the reference #17353D / #86D0E9 pair). Greyscale or unreadable artwork falls
 * back to that reference pair, never to an invented loud colour.
 */

export interface ArtistPalette {
  /** Deep page colour under the hero. */
  bg: string;
  /** Slightly lifted top of the hero wash. */
  bgTop: string;
  /** Darkest foot of the teal wash. */
  bgDeep: string;
  /** Pale pill / "Show all" colour. */
  accent: string;
  /** Ink on top of the pale pill. */
  accentInk: string;
  bgRgb: [number, number, number];
}

/** Warm brown chapter that carries Featured On → About the Artist. */
export const ARTIST_WARM = {
  top: "#4C3B31",
  mid: "#47362C",
  deep: "#433228",
  rgb: [71, 54, 44] as [number, number, number],
};

export const DEFAULT_ARTIST_PALETTE: ArtistPalette = {
  bg: "#17353D",
  bgTop: "#1F4650",
  bgDeep: "#12313A",
  accent: "#86D0E9",
  accentInk: "#0C2229",
  bgRgb: [23, 53, 61],
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s <= 0) {
    const v = Math.round(clamp(l, 0, 1) * 255);
    return [v, v, v];
  }
  const hn = ((h % 1) + 1) % 1;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  return [
    Math.round(channel(hn + 1 / 3) * 255),
    Math.round(channel(hn) * 255),
    Math.round(channel(hn - 1 / 3) * 255),
  ];
}

function rgbHex(rgb: [number, number, number]): string {
  return `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("")}`;
}

function buildPaletteFromImage(img: HTMLImageElement): ArtistPalette | null {
  const size = 40;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  // Cover-fit so a square portrait is not squashed into a different hue mix.
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return null;
  const side = Math.min(iw, ih);
  ctx.drawImage(img, (iw - side) / 2, (ih - side) / 2, side, side, 0, 0, size, size);

  const { data } = ctx.getImageData(0, 0, size, size);
  const BUCKETS = 12;
  const bucketWeight = new Array<number>(BUCKETS).fill(0);
  const pixels: { h: number; s: number; l: number; hueDeg: number }[] = [];

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 200) continue;
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (l < 0.14 || l > 0.9 || s < 0.14) continue;
    const hueDeg = h * 360;
    const weight = s * (0.35 + 0.65 * (1 - Math.abs(l - 0.5) * 2));
    const bucket = Math.min(BUCKETS - 1, Math.floor((hueDeg / 360) * BUCKETS));
    bucketWeight[bucket] += weight;
    pixels.push({ h, s, l, hueDeg });
  }

  let best = -1;
  let bestWeight = 0;
  for (let b = 0; b < BUCKETS; b += 1) {
    if (bucketWeight[b] > bestWeight) {
      bestWeight = bucketWeight[b];
      best = b;
    }
  }
  if (best < 0 || bestWeight < 1.5 || pixels.length < 25) return null;

  const centerDeg = (best + 0.5) * (360 / BUCKETS);
  // Circular mean of the pixels near the winning hue (keeps wrap-around sane).
  let sx = 0;
  let sy = 0;
  let satSum = 0;
  let count = 0;
  for (const px of pixels) {
    const raw = Math.abs(px.hueDeg - centerDeg);
    const dist = Math.min(raw, 360 - raw);
    if (dist > 42) continue;
    const rad = (px.hueDeg * Math.PI) / 180;
    sx += Math.cos(rad) * px.s;
    sy += Math.sin(rad) * px.s;
    satSum += px.s;
    count += 1;
  }
  if (count < 12) return null;

  const hue = (Math.atan2(sy, sx) / (2 * Math.PI) + 1) % 1;
  const avgSat = clamp(satSum / count, 0.16, 0.85);
  // Greyscale-ish portrait: keep the approved teal rather than washing grey.
  if (avgSat < 0.18) return null;

  // MC Stan's cyan-lit portrait lands on the reference pair
  // (#17353D / #86D0E9); a warm portrait still gets its own colour family.
  const bgRgbHsl: [number, number, number] = [
    hue,
    clamp(avgSat * 1.1, 0.36, 0.48),
    0.168,
  ];
  const bgTopHsl: [number, number, number] = [hue, bgRgbHsl[1], 0.212];
  const bgDeepHsl: [number, number, number] = [hue, bgRgbHsl[1], 0.144];
  const accentHsl: [number, number, number] = [
    hue,
    clamp(avgSat * 1.6, 0.6, 0.78),
    0.722,
  ];
  const accentInkHsl: [number, number, number] = [hue, clamp(avgSat * 1.2, 0.42, 0.62), 0.1];

  const bgRgbTuple = hslToRgb(bgRgbHsl[0], bgRgbHsl[1], bgRgbHsl[2]);
  return {
    bg: rgbHex(bgRgbTuple),
    bgTop: rgbHex(hslToRgb(bgTopHsl[0], bgTopHsl[1], bgTopHsl[2])),
    bgDeep: rgbHex(hslToRgb(bgDeepHsl[0], bgDeepHsl[1], bgDeepHsl[2])),
    accent: rgbHex(hslToRgb(accentHsl[0], accentHsl[1], accentHsl[2])),
    accentInk: rgbHex(hslToRgb(accentInkHsl[0], accentInkHsl[1], accentInkHsl[2])),
    bgRgb: bgRgbTuple,
  };
}

export function useArtistPalette(imageUrl: string | undefined): ArtistPalette {
  const [palette, setPalette] = useState<ArtistPalette>(DEFAULT_ARTIST_PALETTE);

  useEffect(() => {
    let cancelled = false;
    if (!imageUrl) {
      queueMicrotask(() => {
        if (!cancelled) setPalette(DEFAULT_ARTIST_PALETTE);
      });
      return () => {
        cancelled = true;
      };
    }

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.referrerPolicy = "no-referrer";
    img.decoding = "async";
    img.onload = () => {
      if (cancelled) return;
      try {
        const next = buildPaletteFromImage(img);
        setPalette(next || DEFAULT_ARTIST_PALETTE);
      } catch {
        // Canvas taint / decode edge cases: the reference teal is the fallback.
        setPalette(DEFAULT_ARTIST_PALETTE);
      }
    };
    img.onerror = () => {
      if (!cancelled) setPalette(DEFAULT_ARTIST_PALETTE);
    };
    img.src = imageUrl;

    return () => {
      cancelled = true;
    };
  }, [imageUrl]);

  return palette;
}

/** Blend two hex/rgb colours for the sticky bar; returns `rgb(r, g, b)`. */
export function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): string {
  const k = clamp(t, 0, 1);
  const r = Math.round(a[0] + (b[0] - a[0]) * k);
  const g = Math.round(a[1] + (b[1] - a[1]) * k);
  const bl = Math.round(a[2] + (b[2] - a[2]) * k);
  return `rgb(${r}, ${g}, ${bl})`;
}
