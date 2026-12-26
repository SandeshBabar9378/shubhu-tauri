/**
 * OG theme accent palettes.
 *
 * The OG theme keeps its classic black phone Home, while the accent colour can
 * be switched between five looks: Red Pulse, Classic Black (default), Ocean
 * Glow, Aurora Glow and Dynamic (sampled from the playing thumbnail). The
 * choice is stored separately from the theme and reflected on <html> as
 * `data-og-accent`, so the CSS token overrides in globals.css apply everywhere.
 */

export const OG_ACCENT_STORAGE_KEY = "shubhu_og_accent";
export const OG_ACCENT_ATTR = "data-og-accent";
export const OG_ACCENT_IDS = ["red", "black", "ocean", "aurora", "dynamic"] as const;

export type OgAccentId = (typeof OG_ACCENT_IDS)[number];

/** Classic Black is the default OG accent. */
export const DEFAULT_OG_ACCENT: OgAccentId = "black";

export interface OgAccentOption {
  id: OgAccentId;
  name: string;
  hint: string;
  /** Preview swatch shown in Settings (fixed colours, not theme tokens). */
  swatch: string;
}

export const OG_ACCENT_OPTIONS: OgAccentOption[] = [
  {
    id: "red",
    name: "Red",
    hint: "Red pulse on black",
    swatch: "radial-gradient(circle at 32% 28%, #ff2d46 0%, #a3122a 42%, #160608 100%)",
  },
  {
    id: "black",
    name: "Black",
    hint: "Classic black & white",
    swatch: "radial-gradient(circle at 32% 28%, #ffffff 0%, #a3a3a3 34%, #0a0a0a 100%)",
  },
  {
    id: "ocean",
    name: "Ocean",
    hint: "Teal glow from Ocean",
    swatch: "radial-gradient(circle at 32% 28%, #62e6d3 0%, #22d3ee 36%, #041414 100%)",
  },
  {
    id: "aurora",
    name: "Aurora",
    hint: "Violet glow from Aurora",
    swatch: "radial-gradient(circle at 32% 28%, #c9b0ff 0%, #a855f7 38%, #0b0812 100%)",
  },
  {
    id: "dynamic",
    name: "Dynamic",
    hint: "Thumbnail ke rang se",
    swatch: "conic-gradient(from 210deg, #ff2d46, #f59e0b, #22d3ee, #a855f7, #ff2d46)",
  },
];

export function isOgAccentId(value: string | null | undefined): value is OgAccentId {
  return value != null && (OG_ACCENT_IDS as readonly string[]).includes(value);
}

export function normaliseOgAccent(value: string | null | undefined): OgAccentId {
  return isOgAccentId(value) ? value : DEFAULT_OG_ACCENT;
}

type Listener = (accent: OgAccentId) => void;

const listeners = new Set<Listener>();
let activeAccent: OgAccentId | null = null;
let storageBound = false;

function readStoredAccent(): OgAccentId {
  if (typeof window === "undefined") return DEFAULT_OG_ACCENT;
  try {
    return normaliseOgAccent(window.localStorage.getItem(OG_ACCENT_STORAGE_KEY));
  } catch {
    return DEFAULT_OG_ACCENT;
  }
}

function reflectOnDocument(accent: OgAccentId) {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute(OG_ACCENT_ATTR, accent);
}

function emit(next: OgAccentId) {
  activeAccent = next;
  reflectOnDocument(next);
  listeners.forEach((listener) => listener(next));
}

function onStorage(event: StorageEvent) {
  if (event.key !== OG_ACCENT_STORAGE_KEY) return;
  emit(normaliseOgAccent(event.newValue));
}

/** Current OG accent for non-React callers, including before first render. */
export function getActiveOgAccent(): OgAccentId {
  if (activeAccent === null) {
    activeAccent = readStoredAccent();
    reflectOnDocument(activeAccent);
  }
  return activeAccent;
}

/** React subscription for the saved OG accent. */
export function subscribeOgAccent(listener: Listener): () => void {
  listeners.add(listener);

  if (!storageBound && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
    storageBound = true;
  }

  listener(getActiveOgAccent());

  return () => {
    listeners.delete(listener);
  };
}

export function setActiveOgAccent(next: OgAccentId): void {
  const normalised = normaliseOgAccent(next);
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(OG_ACCENT_STORAGE_KEY, normalised);
    }
  } catch {
    // Storage can be unavailable; keep the in-memory value for this session.
  }
  emit(normalised);
}

/** CSS custom properties that carry the Dynamic (thumbnail) colour. */
export interface OgDynamicPalette {
  accent: string;
  strong: string;
  soft: string;
  deep: string;
  contrast: string;
  rgb: string;
  glowRgb: string;
  secondaryRgb: string;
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

function hexFromHsl(h: number, s: number, l: number): string {
  const [r, g, b] = hslToRgb(h, s, l);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function rgbFromHsl(h: number, s: number, l: number): string {
  return hslToRgb(h, s, l).join(", ");
}

/**
 * Sample the playing artwork and return a vivid accent palette built from its
 * dominant hue. Returns null for greyscale / unreadable covers so the CSS
 * neutral fallback stays in charge.
 */
export function extractOgDynamicPalette(imageUrl: string): Promise<OgDynamicPalette | null> {
  if (typeof window === "undefined" || !imageUrl) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.referrerPolicy = "no-referrer";
    let settled = false;
    const finish = (value: OgDynamicPalette | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 8000);

    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const size = 36;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          finish(null);
          return;
        }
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

        const BUCKETS = 24;
        const weights = new Array<number>(BUCKETS).fill(0);
        const bucketSat = new Array<number>(BUCKETS).fill(0);
        let total = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 200) continue;
          const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
          if (l < 0.08 || l > 0.94 || s < 0.14) continue;
          const weight = s * s;
          const bucket = Math.min(BUCKETS - 1, Math.floor(h * BUCKETS));
          weights[bucket] += weight;
          bucketSat[bucket] += s * weight;
          total += weight;
        }
        if (total <= 0) {
          finish(null);
          return;
        }
        let best = 0;
        for (let i = 1; i < BUCKETS; i += 1) {
          if (weights[i] > weights[best]) best = i;
        }
        if (weights[best] / total < 0.1) {
          finish(null);
          return;
        }
        const hue = (((best + 0.5) / BUCKETS) * 360) % 360 / 360;
        const sat = Math.min(0.86, Math.max(0.6, bucketSat[best] / weights[best] + 0.18));
        const [ar, ag, ab] = hslToRgb(hue, sat, 0.6);
        const lum = (0.2126 * ar + 0.7152 * ag + 0.0722 * ab) / 255;
        finish({
          accent: hexFromHsl(hue, sat, 0.6),
          strong: hexFromHsl(hue, sat, 0.78),
          soft: hexFromHsl(hue, Math.min(0.9, sat + 0.05), 0.86),
          deep: hexFromHsl(hue, sat, 0.44),
          contrast: lum > 0.42 ? "#080808" : "#ffffff",
          rgb: `${ar}, ${ag}, ${ab}`,
          glowRgb: rgbFromHsl(hue, Math.min(0.95, sat + 0.1), 0.56),
          secondaryRgb: rgbFromHsl((hue + 0.07) % 1, sat, 0.5),
        });
      } catch {
        finish(null);
      }
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      finish(null);
    };
    img.src = imageUrl;
  });
}

const DYNAMIC_VAR_MAP: Record<keyof OgDynamicPalette, string> = {
  accent: "--og-dyn-accent",
  strong: "--og-dyn-strong",
  soft: "--og-dyn-soft",
  deep: "--og-dyn-deep",
  contrast: "--og-dyn-contrast",
  rgb: "--og-dyn-rgb",
  glowRgb: "--og-dyn-glow-rgb",
  secondaryRgb: "--og-dyn-secondary-rgb",
};

/** Write the sampled artwork palette onto <html> for the Dynamic accent. */
export function applyOgDynamicPalette(palette: OgDynamicPalette): void {
  if (typeof document === "undefined") return;
  const style = document.documentElement.style;
  (Object.keys(DYNAMIC_VAR_MAP) as (keyof OgDynamicPalette)[]).forEach((key) => {
    style.setProperty(DYNAMIC_VAR_MAP[key], palette[key]);
  });
}

/** Drop the sampled palette so the CSS neutral fallback takes over. */
export function clearOgDynamicPalette(): void {
  if (typeof document === "undefined") return;
  const style = document.documentElement.style;
  Object.values(DYNAMIC_VAR_MAP).forEach((name) => style.removeProperty(name));
}
