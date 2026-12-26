"use client";

/**
 * Renders a Spotify-style shareable lyric card on a canvas:
 * a soft dark backdrop, a rounded card with a thumbnail + song name/artist,
 * the lyric lines (previous / current / next) and the Shubhu lockup at the
 * bottom. Artwork is loaded through the app's own /api/image proxy so the
 * YouTube thumbnails can be read without CORS failures.
 *
  * Two shapes are supported:
 * - "square" 1080x1080 for feed posts.
 * - "story" 1080x1920 (9:16) for Instagram / WhatsApp stories. It fills the
 *   phone screen, so the story does not look like a square cut-out.
 *
 * Two designs are supported:
 * - "shubhu": the lyric card with the line the listener is on.
 * - "spotify": a plain cover card — artwork, song name, artist and a music
 *   service mark. It needs no lyrics, so it always works.
 */

export type LyricCardFormat = "square" | "story";
export type LyricCardStyle = "shubhu" | "spotify";

export interface LyricCardInput {
  /** Previous, current and next lyric lines (max 3 meaningful entries). */
  lines: string[];
  /** Card design. Defaults to "shubhu". */
  style?: LyricCardStyle;
  /** Index of the bold/current line inside `lines`. */
  activeIndex?: number;
  title: string;
  artist: string;
  artworkUrl?: string | null;
  /** Absolute path to the brand logo, e.g. "/icons/shubhu-logo.png". */
  logoUrl?: string;
  /** Card shape. Defaults to "square". */
  format?: LyricCardFormat;
}

interface CardLayout {
  width: number;
  height: number;
  marginX: number;
  marginY: number;
  radius: number;
  pad: number;
  headGap: number;
  thumb: number;
  thumbGap: number;
  titleSize: number;
  titleMin: number;
  artistMin: number;
  lyricsGap: number;
  lyricsStart: number;
  lyricsMin: number;
  footerGap: number;
  brandScale: number;
  blurredCover: boolean;
}

const LAYOUT: Record<LyricCardFormat, CardLayout> = {
  square: {
    width: 1080,
    height: 1080,
    marginX: 80,
    marginY: 80,
    radius: 44,
    pad: 66,
    headGap: 66,
    thumb: 190,
    thumbGap: 34,
    titleSize: 56,
    titleMin: 32,
    artistMin: 22,
    lyricsGap: 90,
    lyricsStart: 62,
    lyricsMin: 30,
    footerGap: 66,
    brandScale: 1,
    blurredCover: false,
  },
  story: {
    width: 1080,
    height: 1920,
    marginX: 64,
    marginY: 110,
    radius: 48,
    pad: 72,
    headGap: 84,
    thumb: 280,
    thumbGap: 42,
    titleSize: 62,
    titleMin: 36,
    artistMin: 26,
    lyricsGap: 110,
    lyricsStart: 78,
    lyricsMin: 40,
    footerGap: 90,
    brandScale: 1.25,
    blurredCover: true,
  },
};

// Muted, low-contrast palette: pure black + pure white looked harsh.
const COLOR = {
  title: "#f2f2f4",
  meta: "rgba(242,242,244,0.6)",
  active: "#f2f2f4",
  idle: "rgba(242,242,244,0.42)",
  card: "#1b1b20",
};

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const timeout = setTimeout(() => resolve(null), 8000);
    img.onload = () => {
      clearTimeout(timeout);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timeout);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Builds the list of same-origin URLs to try for the artwork. `artworkUrl` is
 * sometimes already an /api/image URL (data saver / mobile helper), and
 * proxying it twice returns 400 — so local paths are used as they are.
 */
function artworkCandidates(artworkUrl?: string | null): string[] {
  const value = (artworkUrl || "").trim();
  if (!value) return [];
  if (value.startsWith("/")) return [value];
  if (!/^https?:\/\//i.test(value)) return [];
  const encoded = encodeURIComponent(value);
  return [
    `/api/image?url=${encoded}&size=512&q=85`,
    `/api/image?url=${encoded}&size=512`,
    `/api/image?url=${encoded}`,
  ];
}

async function loadArtwork(artworkUrl?: string | null): Promise<HTMLImageElement | null> {
  for (const candidate of artworkCandidates(artworkUrl)) {
    const img = await loadImage(candidate);
    if (img) return img;
  }
  return null;
}

async function loadFont(family: string, weight: number): Promise<void> {
  try {
    await document.fonts.load(`${weight} 40px "${family}"`);
  } catch {
    // Fallback font will be used if the named one is unavailable.
  }
}

function setFont(
  ctx: CanvasRenderingContext2D,
  weight: number,
  size: number,
  family = "Sora",
): void {
  ctx.font = `${weight} ${size}px "${family}", sans-serif`;
}

/**
 * Wraps text inside `maxWidth`. Breaks at spaces, and also at hyphens or
 * between characters for a very long single word (e.g. a lyric that repeats
 * "wanna-wanna-wanna"): plain word wrapping let that run off the card.
 */
function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const chars = Array.from(text.trim());
  if (chars.length === 0) return [""];

  const lines: string[] = [];
  let line = "";
  let lastBreak = -1;

  for (const ch of chars) {
    const trial = line + ch;
    if (line && ctx.measureText(trial).width > maxWidth) {
      if (lastBreak > 0) {
        lines.push(line.slice(0, lastBreak).trimEnd());
        line = line.slice(lastBreak).replace(/^\s+/, "") + ch;
      } else {
        lines.push(line);
        line = ch;
      }
      lastBreak = -1;
    } else {
      line = trial;
    }

    // Remember where this line may break next: after a space or a hyphen.
    const space = line.lastIndexOf(" ");
    const hyphen = line.lastIndexOf("-");
    lastBreak = Math.max(space, hyphen >= 0 ? hyphen + 1 : -1);
  }

  if (line.trim()) lines.push(line.trimEnd());
  return lines.length ? lines : [""];
}

/** Shrinks a single line until it fits, down to `minSize`. */
function fitFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  family: string,
  weight: number,
  startSize: number,
  minSize: number,
  maxWidth: number,
): number {
  let size = startSize;
  while (size > minSize) {
    setFont(ctx, weight, size, family);
    if (ctx.measureText(text).width <= maxWidth) break;
    size -= 2;
  }
  setFont(ctx, weight, size, family);
  return size;
}

/** Shrinks a multi-line title so it fits inside `maxLines` lines. */
function fitWrapped(
  ctx: CanvasRenderingContext2D,
  text: string,
  weight: number,
  startSize: number,
  minSize: number,
  maxWidth: number,
  maxLines: number,
): { size: number; lines: string[] } {
  for (let size = startSize; size >= minSize; size -= 2) {
    setFont(ctx, weight, size);
    const lines = wrapText(ctx, text, maxWidth);
    if (lines.length <= maxLines) return { size, lines };
  }
  setFont(ctx, weight, minSize);
  const lines = wrapText(ctx, text, maxWidth);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[kept.length - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1);
    }
    kept[kept.length - 1] = `${last.trimEnd()}…`;
    return { size: minSize, lines: kept };
  }
  return { size: minSize, lines };
}

function drawPlaceholder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const gradient = ctx.createLinearGradient(x, y, x + w, y + h);
  gradient.addColorStop(0, "#242430");
  gradient.addColorStop(1, "#17171d");
  ctx.fillStyle = gradient;
  ctx.fillRect(x, y, w, h);

  // Simple music note so the empty slot still looks intentional.
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.fillStyle = "rgba(242,242,244,0.28)";
  const noteW = w * 0.17;
  ctx.beginPath();
  ctx.ellipse(-noteW * 0.55, noteW * 0.9, noteW * 0.62, noteW * 0.46, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(noteW * 0.95, noteW * 0.55, noteW * 0.62, noteW * 0.46, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(-noteW * 0.1, -noteW * 1.35, noteW * 0.24, noteW * 2.3);
  ctx.fillRect(noteW * 1.35, -noteW * 1.7, noteW * 0.24, noteW * 2.3);
  ctx.beginPath();
  ctx.moveTo(-noteW * 0.1, -noteW * 1.35);
  ctx.lineTo(noteW * 1.59, -noteW * 1.7);
  ctx.lineTo(noteW * 1.59, -noteW * 1.1);
  ctx.lineTo(-noteW * 0.1, -noteW * 0.75);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.clip();
  if (img) {
    const scale = Math.max(w / img.width, h / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  } else {
    drawPlaceholder(ctx, x, y, w, h, radius);
  }
  ctx.restore();
}

/** "S" mark + "Shubhu" wordmark + small "MUSIC" line, like the brand lockup. */
function drawBrand(
  ctx: CanvasRenderingContext2D,
  logo: HTMLImageElement | null,
  x: number,
  top: number,
  scale: number,
): void {
  const markH = 62 * scale;
  let cursorX = x;
  if (logo) {
    const markW = (logo.width / logo.height) * markH;
    ctx.drawImage(logo, cursorX, top - (markH - 62) / 2, markW, markH);
    cursorX += markW + 20 * scale;
  }

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = `700 ${58 * scale}px "Fraunces", Georgia, serif`;
  ctx.fillStyle = COLOR.title;
  ctx.fillText("Shubhu", cursorX, top + 44 * scale);

  const previousSpacing = (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing;
  try {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${7 * scale}px`;
  } catch {
    // Older browsers: plain spacing is fine.
  }
  ctx.font = `600 ${19 * scale}px "Sora", sans-serif`;
  ctx.fillStyle = COLOR.meta;
  ctx.fillText("MUSIC", cursorX + 4 * scale, top + 70 * scale);
  try {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing =
      previousSpacing ?? "0px";
  } catch {
    // Ignore.
  }
}

/** White disc + three cut bars: the familiar music-service mark. */
function drawServiceMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  cardColor: string,
): void {
  ctx.save();
  ctx.fillStyle = "#f2f2f4";
  ctx.beginPath();
  ctx.arc(x + radius, y + radius, radius, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = cardColor;
  ctx.lineCap = "round";
  const bars = [
    { y: 0.62, width: 0.115, spread: 0.62 },
    { y: 0.44, width: 0.145, spread: 0.5 },
    { y: 0.26, width: 0.17, spread: 0.38 },
  ];
  for (const bar of bars) {
    const cy = y + radius * (1 + bar.y - 0.62);
    ctx.lineWidth = radius * bar.width;
    ctx.beginPath();
    ctx.moveTo(x + radius * (1 - bar.spread * 0.5), cy);
    ctx.quadraticCurveTo(
      x + radius,
      cy - radius * 0.3,
      x + radius * (1 + bar.spread * 0.5),
      cy,
    );
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * The plain cover card: a dark rounded card, the cover inside it, the song
 * name, the artist and the service mark. Lyrics are never needed, so this
 * card works for every song.
 */
async function renderCoverCard(
  input: LyricCardInput,
  format: LyricCardFormat,
  artwork: HTMLImageElement | null,
): Promise<Blob> {
  const width = 1080;
  const height = format === "story" ? 1920 : 1080;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available in this browser");

  const cardW = 820;
  const cardH = 940;
  const cardX = (width - cardW) / 2;
  const cardY = (height - cardH) / 2;
  const cardColor = "#12191d";

  // Backdrop: a muted slate, or the blurred cover for a story frame.
  if (format === "story" && artwork) {
    ctx.save();
    try {
      ctx.filter = "blur(80px)";
    } catch {
      // Filter unsupported: the scaled cover still fills the frame.
    }
    const scale = Math.max(width / artwork.width, height / artwork.height);
    ctx.drawImage(
      artwork,
      (width - artwork.width * scale) / 2,
      (height - artwork.height * scale) / 2,
      artwork.width * scale,
      artwork.height * scale,
    );
    ctx.restore();
    ctx.fillStyle = "rgba(12,16,19,0.72)";
    ctx.fillRect(0, 0, width, height);
  } else {
    const backdrop = ctx.createLinearGradient(0, 0, width, height);
    backdrop.addColorStop(0, "#5b6d75");
    backdrop.addColorStop(1, "#43535a");
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, width, height);
  }

  // Card.
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = 60;
  ctx.shadowOffsetY = 24;
  ctx.fillStyle = cardColor;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, 40);
  ctx.fill();
  ctx.restore();

  // Cover: a thin inset frame, like a printed sleeve.
  const inset = 22;
  const coverW = cardW - inset * 2;
  const coverH = 620;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(cardX + inset, cardY + inset, coverW, coverH, 14);
  ctx.clip();
  if (artwork) {
    const scale = Math.max(coverW / artwork.width, coverH / artwork.height);
    ctx.drawImage(
      artwork,
      cardX + inset + (coverW - artwork.width * scale) / 2,
      cardY + inset + (coverH - artwork.height * scale) / 2,
      artwork.width * scale,
      artwork.height * scale,
    );
  } else {
    drawPlaceholder(ctx, cardX + inset, cardY + inset, coverW, coverH, 14);
  }
  ctx.restore();

  // Song name and artist.
  const textX = cardX + 46;
  const textW = cardW - 92;
  const titleTop = cardY + inset + coverH + 96;
  const title = fitWrapped(ctx, input.title || "Unknown song", 700, 66, 40, textW, 2);
  let baseline = titleTop;
  ctx.font = `700 ${title.size}px "Sora", sans-serif`;
  ctx.fillStyle = "#f2f2f4";
  for (const line of title.lines) {
    ctx.fillText(line, textX, baseline);
    baseline += title.size * 1.18;
  }

  const artistSize = fitFont(ctx, input.artist || "", "Sora", 400, 42, 28, textW);
  ctx.font = `400 ${artistSize}px "Sora", sans-serif`;
  ctx.fillStyle = "rgba(242,242,244,0.62)";
  ctx.fillText(input.artist || "", textX, baseline + 14);

  // Service mark at the bottom left of the card.
  const markRadius = 26;
  const markY = cardY + cardH - 92;
  drawServiceMark(ctx, textX, markY, markRadius, cardColor);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = `700 40px "Sora", sans-serif`;
  ctx.fillStyle = "#f2f2f4";
  ctx.fillText("Shubhu", textX + markRadius * 2 + 16, markY + markRadius + 2);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not render the card"))),
      "image/png",
    );
  });
}

export async function renderLyricCard(input: LyricCardInput): Promise<Blob> {
  await Promise.all([
    loadFont("Sora", 400),
    loadFont("Sora", 600),
    loadFont("Sora", 700),
    loadFont("Fraunces", 700),
  ]);

  const format: LyricCardFormat = input.format === "story" ? "story" : "square";
  const style: LyricCardStyle = input.style === "spotify" ? "spotify" : "shubhu";
  const layout = LAYOUT[format];
  const { width, height } = layout;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available in this browser");

  const [artwork, logo] = await Promise.all([
    loadArtwork(input.artworkUrl),
    input.logoUrl ? loadImage(input.logoUrl) : Promise.resolve(null),
  ]);

  if (style === "spotify") return renderCoverCard(input, format, artwork);

  // ── Backdrop ─────────────────────────────────────────────────────────────
  if (layout.blurredCover && artwork) {
    // Story: a blurred, full-bleed copy of the cover fills the whole frame, so
    // the post does not read as a square pasted into a phone screen.
    ctx.save();
    try {
      ctx.filter = "blur(90px)";
    } catch {
      // Filter unsupported: the scaled cover still covers the frame.
    }
    ctx.globalAlpha = 0.5;
    const scale = Math.max(width / artwork.width, height / artwork.height);
    const dw = artwork.width * scale;
    const dh = artwork.height * scale;
    ctx.drawImage(artwork, (width - dw) / 2, (height - dh) / 2, dw, dh);
    ctx.restore();

    const shade = ctx.createLinearGradient(0, 0, 0, height);
    shade.addColorStop(0, "rgba(10,10,12,0.72)");
    shade.addColorStop(0.45, "rgba(10,10,12,0.55)");
    shade.addColorStop(1, "rgba(10,10,12,0.9)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, width, height);
  } else {
    const backdrop = ctx.createRadialGradient(
      width * 0.5,
      height * 0.4,
      60,
      width * 0.5,
      height * 0.55,
      Math.max(width, height) * 0.8,
    );
    backdrop.addColorStop(0, "#17171c");
    backdrop.addColorStop(1, "#0a0a0c");
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, width, height);
  }

  // ── Card ────────────────────────────────────────────────────────────────
  const cardX = layout.marginX;
  const cardY = layout.marginY;
  const cardW = width - layout.marginX * 2;
  const cardH = height - layout.marginY * 2;

  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = 70;
  ctx.shadowOffsetY = 22;
  ctx.fillStyle = layout.blurredCover ? "rgba(24,24,29,0.94)" : COLOR.card;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, layout.radius);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(cardX + 1, cardY + 1, cardW - 2, cardH - 2, layout.radius);
  ctx.stroke();
  ctx.restore();

  const padX = cardX + layout.pad;
  const innerW = cardW - layout.pad * 2;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  const lines = (input.lines || []).filter((l) => l && l.trim().length > 0).slice(0, 3);
  const active = Math.min(
    Math.max(0, typeof input.activeIndex === "number" ? input.activeIndex : 0),
    Math.max(0, lines.length - 1),
  );

  // ── Header: thumbnail + song name / artist ──────────────────────────────
  // Without lyrics the header is the whole card, so it sits in the middle.
  const headY =
    lines.length > 0 ? cardY + layout.headGap : cardY + (cardH - layout.thumb) / 2 - 24;
  drawCover(ctx, artwork, padX, headY, layout.thumb, layout.thumb, 16);

  const textX = padX + layout.thumb + layout.thumbGap;
  const availTitleW = cardX + cardW - layout.pad - textX;
  const title = fitWrapped(ctx, input.title, 700, layout.titleSize, layout.titleMin, availTitleW, 2);
  const artistSize = fitFont(
    ctx,
    input.artist,
    "Sora",
    400,
    Math.round(title.size * 0.58),
    layout.artistMin,
    availTitleW,
  );

  const titleLineH = title.size * 1.2;
  const blockH = title.lines.length * titleLineH + artistSize * 1.2 + 14;
  const centerY = headY + layout.thumb / 2;
  let textBaseline = centerY - blockH / 2 + title.size;

  ctx.font = `700 ${title.size}px "Sora", sans-serif`;
  ctx.fillStyle = COLOR.title;
  for (const line of title.lines) {
    ctx.fillText(line, textX, textBaseline);
    textBaseline += titleLineH;
  }

  ctx.font = `400 ${artistSize}px "Sora", sans-serif`;
  ctx.fillStyle = COLOR.meta;
  ctx.fillText(
    input.artist,
    textX,
    textBaseline - titleLineH + Math.max(32, artistSize * 1.4),
  );

  // ── Lyric lines: previous / current / next ──────────────────────────────
  const lyricsTop = headY + layout.thumb + layout.lyricsGap;
  const footerTop = cardY + cardH - layout.footerGap - 62 * layout.brandScale;
  const maxLyricHeight = footerTop - 44 - lyricsTop;

  let size = layout.lyricsStart;
  let wrapped: string[][] = [];
  let totalH = 0;
  while (size >= layout.lyricsMin) {
    setFont(ctx, 700, size);
    wrapped = lines.map((l) => wrapText(ctx, l, innerW));
    const visualCount = wrapped.reduce((sum, ls) => sum + ls.length, 0);
    totalH = visualCount * size * 1.34 + Math.max(0, lines.length - 1) * size * 0.55;
    if (totalH <= maxLyricHeight) break;
    size -= 4;
  }

  const lineHeight = size * 1.34;
  // In the tall story frame, centre the lyric block in the space between the
  // header and the brand instead of leaving one big empty gap at the bottom.
  const spare = Math.max(0, maxLyricHeight - totalH);
  let y = lyricsTop + size + (format === "story" ? spare / 2 : 0);
  lines.forEach((_, li) => {
    const isActive = li === active;
    ctx.font = isActive
      ? `700 ${size}px "Sora", sans-serif`
      : `400 ${size}px "Sora", sans-serif`;
    ctx.fillStyle = isActive ? COLOR.active : COLOR.idle;
    for (const visual of wrapped[li] || []) {
      ctx.fillText(visual, padX, y);
      y += lineHeight;
    }
    y += size * 0.55; // calm gap between the three lines
  });

  // ── Footer: Shubhu lockup ───────────────────────────────────────────────
  drawBrand(ctx, logo, padX, footerTop, layout.brandScale);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not render the card"))),
      "image/png",
    );
  });
}

/**
 * Builds the public song link that plays this track at a given second when
 * opened. `?song=<youtubeId>&t=<seconds>` is read by the player on load.
 */
export function buildSongShareUrl(
  origin: string,
  youtubeId: string,
  seconds: number,
): string {
  const base = origin.replace(/\/$/, "");
  const t = Math.max(0, Math.floor(seconds || 0));
  return `${base}/?song=${encodeURIComponent(youtubeId)}&t=${t}`;
}
