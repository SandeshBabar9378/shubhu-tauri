import { useEffect, useState } from "react";

/**
 * A single, vivid tint sampled from the artwork — the colour Apple Music washes
 * the Now Playing backdrop with.
 *
 * `useDominantColor` reads one pixel, which is usually a dark corner and makes
 * the washed backdrop muddy grey. This samples a small downscale instead,
 * weights saturated pixels so the artwork's actual colour wins, then lifts the
 * saturation/lightness into a range that reads as a tint rather than a photo.
 *
 * Returns an `"r, g, b"` triplet so callers can use `rgb(var(--tint))` /
 * `rgba(var(--tint), a)`. Falls back to a calm green when no usable colour is
 * available (CORS, offline artwork) or the image is effectively greyscale.
 */
const FALLBACK = "58, 106, 74";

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
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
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
    Math.round(channel(h + 1 / 3) * 255),
    Math.round(channel(h) * 255),
    Math.round(channel(h - 1 / 3) * 255),
  ];
}

export function useArtworkTint(imageUrl: string | undefined): string {
  const [tint, setTint] = useState(FALLBACK);

  useEffect(() => {
    let cancelled = false;
    if (!imageUrl) {
      // Deferred so the effect body never sets state synchronously.
      queueMicrotask(() => {
        if (!cancelled) setTint(FALLBACK);
      });
      return () => {
        cancelled = true;
      };
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.referrerPolicy = "no-referrer";
    img.src = imageUrl;

    img.onload = () => {
      if (cancelled) return;
      try {
        const size = 32;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        // Cover-fit the artwork so the sample is not stretched (stretched
        // samples average edges with corners and mute the colour).
        const ratio = img.width / img.height || 1;
        let sw = img.width;
        let sh = img.height;
        let sx = 0;
        let sy = 0;
        if (ratio > 1) {
          sw = img.height;
          sx = (img.width - sw) / 2;
        } else if (ratio < 1) {
          sh = img.width;
          sy = (img.height - sh) / 2;
        }
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, size, size);

        const { data } = ctx.getImageData(0, 0, size, size);

        // Average RGB blends complementary colours into muddy olive. Instead,
        // pick the dominant *hue family* and average only inside it, so the
        // backdrop reads as the artwork's real colour (green cover → green wash).
        const BUCKETS = 24;
        const hueWeights = new Array<number>(BUCKETS).fill(0);
        const bucketS = new Array<number>(BUCKETS).fill(0);
        const bucketL = new Array<number>(BUCKETS).fill(0);
        let totalWeight = 0;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          if (data[i + 3] < 200) continue;
          const [h, s, l] = rgbToHsl(r, g, b);
          // Ignore blown highlights, crushed blacks and near-grey pixels.
          if (l < 0.08 || l > 0.92 || s < 0.08) continue;
          const weight = s * s;
          const bucket = Math.min(BUCKETS - 1, Math.floor(h * BUCKETS));
          hueWeights[bucket] += weight;
          bucketS[bucket] += s * weight;
          bucketL[bucket] += l * weight;
          totalWeight += weight;
        }

        if (totalWeight <= 0) {
          setTint(FALLBACK);
          return;
        }

        let best = 0;
        for (let i = 1; i < BUCKETS; i += 1) {
          if (hueWeights[i] > hueWeights[best]) best = i;
        }

        // A grey cover has no dominant hue: keep the calm green wash.
        if (hueWeights[best] / totalWeight < 0.12) {
          setTint(FALLBACK);
          return;
        }

        let hue = ((best + 0.5) / BUCKETS) * 360;
        const sat = bucketS[best] / hueWeights[best];
        const light = bucketL[best] / hueWeights[best];
        // Yellow/olive artwork (dry grass, warm skin, sepia covers) would wash
        // the screen in muddy mustard. Nudge that band into the green family so
        // the backdrop stays the calm, Apple-like green; every other hue is
        // left exactly as the artwork dictates.
        if (hue >= 35 && hue <= 95) {
          hue = 118 + (hue - 35) * 0.55;
        }
        const hsl = hslToRgb(
          hue / 360,
          // Muted on purpose: the reference wash is a soft sage, not neon.
          Math.min(0.36, Math.max(0.22, sat * 0.62)),
          Math.min(0.42, Math.max(0.33, light)),
        );
        setTint(`${hsl[0]}, ${hsl[1]}, ${hsl[2]}`);
      } catch {
        if (!cancelled) setTint(FALLBACK);
      }
    };
    img.onerror = () => {
      if (!cancelled) setTint(FALLBACK);
    };

    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
    };
  }, [imageUrl]);

  return tint;
}
