/**
 * Parsers that turn the other lyrics providers into the same structure the
 * TTML parser returns, so the karaoke renderer has one input shape.
 *
 * Formats handled:
 *  - LRC (line timing `[mm:ss.xx]`, optional enhanced word timing `<mm:ss.xx>`)
 *  - QRC (QQ Music word timing `[lineStart,lineDur]word(start,dur)...`)
 *  - Plain text (untimed lines, never given invented timestamps)
 *
 * Timing is kept exactly as the provider sent it. When a provider only times
 * a line, the words inside it stay untimed and the karaoke helper spreads the
 * line's real window across them for display.
 */

import type { ParsedTtmlLyrics, TtmlLine, TtmlPart } from "@/lib/lyrics/ttml";
import { parseTtml } from "@/lib/lyrics/ttml";

export type LyricsTextFormat = "ttml" | "lrc" | "qrc" | "plain";

export interface ParseLyricsTextOptions {
  durationMs?: number;
  language?: string;
}

const FALLBACK_LINE_WINDOW_MS = 5000;

const META_TAG_RE = /^\[(ti|ar|al|by|offset|length|re|ve|au):(.*)\]$/i;

function fractionMs(fraction: string | undefined): number {
  if (!fraction) return 0;
  if (fraction.length === 1) return Number.parseInt(fraction, 10) * 100;
  if (fraction.length === 2) return Number.parseInt(fraction, 10) * 10;
  return Number.parseInt(fraction.slice(0, 3), 10);
}

function timeFromMinSec(min: string, sec: string, fraction: string | undefined): number {
  return Number.parseInt(min, 10) * 60000 + Number.parseInt(sec, 10) * 1000 + fractionMs(fraction);
}

function makeLine(
  index: number,
  startMs: number,
  endMs: number,
  text: string,
  parts: TtmlPart[],
  hasWordTiming: boolean,
): TtmlLine {
  return {
    id: `L${index + 1}`,
    key: null,
    startMs,
    endMs,
    text,
    agent: null,
    songPart: null,
    parts,
    hasWordTiming,
    translations: {},
    romanization: null,
    romanizationLanguage: null,
    timedRomanization: [],
  };
}

function emptyTtml(options: ParseLyricsTextOptions): Omit<ParsedTtmlLyrics, "lines" | "untimedLines"> {
  return {
    language: options.language ?? "und",
    timing: "line",
    isWordSynced: false,
    timingMode: null,
    durationMs: options.durationMs ?? 0,
    lyricOffsetMs: null,
    songwriters: [],
    agents: [],
  };
}

/** Splits a line into word-sized parts (word + trailing space) without timing. */
function splitWords(text: string): TtmlPart[] {
  const parts: TtmlPart[] = [];
  const re = /\S+\s*|\s+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (!match[0]) continue;
    parts.push({
      text: match[0],
      startMs: null,
      endMs: null,
      timed: false,
      isBackground: false,
    });
  }
  if (parts.length === 0 && text.length > 0) {
    parts.push({ text, startMs: null, endMs: null, timed: false, isBackground: false });
  }
  return parts;
}

function parseEnhancedParts(text: string): { parts: TtmlPart[]; hasWordTiming: boolean } | null {
  const tagRe = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
  const marks: { time: number; index: number; end: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(text)) !== null) {
    marks.push({
      time: timeFromMinSec(match[1], match[2], match[3]),
      index: match.index,
      end: match.index + match[0].length,
    });
  }
  if (marks.length === 0) return null;

  const parts: TtmlPart[] = [];
  let hasWordTiming = false;

  const leading = text.slice(0, marks[0].index);
  if (leading) {
    parts.push({ text: leading, startMs: null, endMs: null, timed: false, isBackground: false });
  }

  for (let index = 0; index < marks.length; index += 1) {
    const current = marks[index];
    const next = marks[index + 1];
    if (next && next.time < current.time) continue;
    const partText = text.slice(current.end, next ? next.index : text.length);
    if (partText.length === 0) continue;
    parts.push({
      text: partText,
      startMs: current.time,
      endMs: next ? next.time : null,
      timed: true,
      isBackground: false,
    });
    hasWordTiming = true;
  }

  if (!hasWordTiming) return null;
  return { parts, hasWordTiming };
}

interface PendingLine {
  startMs: number;
  text: string;
  parts: TtmlPart[];
  hasWordTiming: boolean;
  /** Explicit end from a timestamped blank LRC line, when one follows. */
  endHintMs: number | null;
}

function finalizeLines(pending: PendingLine[], options: ParseLyricsTextOptions): TtmlLine[] {
  const sorted = pending.slice().sort((a, b) => a.startMs - b.startMs);
  const lines: TtmlLine[] = [];

  for (let index = 0; index < sorted.length; index += 1) {
    const entry = sorted[index];
    const next = sorted[index + 1];
    const nextStart = next && next.startMs > entry.startMs ? next.startMs : null;

    let explicitPartEnd = 0;
    for (const part of entry.parts) {
      if (part.timed && part.endMs !== null) {
        explicitPartEnd = Math.max(explicitPartEnd, part.endMs);
      }
    }

    const hint =
      entry.endHintMs !== null && entry.endHintMs > entry.startMs ? entry.endHintMs : null;

    let endMs: number;
    if (nextStart !== null) {
      endMs = Math.max(nextStart, explicitPartEnd);
    } else if (options.durationMs && options.durationMs > entry.startMs) {
      endMs = Math.max(options.durationMs, explicitPartEnd);
    } else {
      endMs = Math.max(entry.startMs + FALLBACK_LINE_WINDOW_MS, explicitPartEnd);
    }
    // A blank timestamped LRC line marks where the previous line stopped
    // being sung. Keeping it shorter than the next line start exposes the
    // silent / instrumental gap to the UI (for the waiting dots).
    if (hint !== null) endMs = Math.min(endMs, hint);
    endMs = Math.max(entry.startMs, endMs);

    for (const part of entry.parts) {
      if (!part.timed) continue;
      const start = part.startMs ?? entry.startMs;
      if (part.endMs === null || part.endMs < start) {
        part.endMs = Math.max(start, endMs);
      }
    }

    lines.push(makeLine(index, entry.startMs, endMs, entry.text, entry.parts, entry.hasWordTiming));
  }

  return lines;
}

/**
 * Parses LRC text (line-synced, or word-synced when enhanced `<mm:ss.xx>` word
 * tags are present) into the shared lyrics structure.
 */
export function parseLrcToLyrics(
  input: string,
  options: ParseLyricsTextOptions = {},
): ParsedTtmlLyrics {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error("Empty LRC document");
  }

  const rawLines = input.replace(/^\uFEFF/, "").split(/\r?\n/);
  const pending: PendingLine[] = [];
  let lastPending: PendingLine | null = null;
  let lyricOffsetMs: number | null = null;

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;

    const meta = META_TAG_RE.exec(line);
    if (meta) {
      if (meta[1].toLowerCase() === "offset") {
        const value = Number.parseInt(meta[2].trim(), 10);
        if (Number.isFinite(value)) lyricOffsetMs = value;
      }
      continue;
    }

    const timeRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    const starts: number[] = [];
    let timeMatch: RegExpExecArray | null;
    while ((timeMatch = timeRe.exec(line)) !== null) {
      starts.push(timeFromMinSec(timeMatch[1], timeMatch[2], timeMatch[3]));
    }
    if (starts.length === 0) continue;

    const cleanText = line
      .replace(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g, "")
      .trim();
    if (!cleanText) {
      // Timestamped blank line: it ends the previous lyric line and the time
      // until the next line is an instrumental / silent gap.
      if (lastPending) {
        for (const startMs of starts) {
          if (startMs > lastPending.startMs && lastPending.endHintMs === null) {
            lastPending.endHintMs = startMs;
          }
        }
      }
      continue;
    }

    const enhanced = parseEnhancedParts(cleanText);
    const hasWordTiming = Boolean(enhanced?.hasWordTiming);
    const baseParts = enhanced ? enhanced.parts : splitWords(cleanText);
    const lineText = baseParts.map((part) => part.text).join("");

    for (const startMs of starts) {
      const entry: PendingLine = {
        startMs,
        text: lineText,
        parts: baseParts.map((part) => ({ ...part })),
        hasWordTiming,
        endHintMs: null,
      };
      pending.push(entry);
      lastPending = entry;
    }
  }

  if (pending.length === 0) {
    return parsePlainToLyrics(input, options);
  }

  const lines = finalizeLines(pending, options);
  const isWordSynced = lines.some((line) => line.hasWordTiming);
  const lastEnd = lines.length > 0 ? lines[lines.length - 1].endMs : 0;

  return {
    ...emptyTtml(options),
    timing: isWordSynced ? "word" : "line",
    isWordSynced,
    timingMode: isWordSynced ? "Word" : "Line",
    durationMs: options.durationMs && options.durationMs > 0 ? options.durationMs : lastEnd,
    lyricOffsetMs,
    lines,
    untimedLines: [],
  };
}

/**
 * Parses QQ Music QRC text into the shared lyrics structure.
 * QRC times every word in absolute milliseconds: `[lineStart,lineDur]word(s,d)`.
 */
export function parseQrcToLyrics(
  input: string,
  options: ParseLyricsTextOptions = {},
): ParsedTtmlLyrics {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error("Empty QRC document");
  }

  let source = input.replace(/^\uFEFF/, "").trim();

  // The API docs describe QRC as XML. Unwrap a wrapper document when present.
  if (source.startsWith("<")) {
    const cdata = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(source);
    if (cdata) {
      source = cdata[1].trim();
    } else {
      const lyricNode = /<(?:lyric|qrc)[^>]*>([\s\S]*?)<\/(?:lyric|qrc)>/i.exec(source);
      source = lyricNode ? lyricNode[1] : source.replace(/<[^>]+>/g, "\n");
    }
  }

  const pending: PendingLine[] = [];
  let lyricOffsetMs: number | null = null;

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const meta = META_TAG_RE.exec(line);
    if (meta) {
      if (meta[1].toLowerCase() === "offset") {
        const value = Number.parseInt(meta[2].trim(), 10);
        if (Number.isFinite(value)) lyricOffsetMs = value;
      }
      continue;
    }

    const header = /^\[(\d+),(\d+)\]([\s\S]*)$/.exec(line);
    if (!header) continue;

    const lineStart = Number.parseInt(header[1], 10);
    const lineDur = Number.parseInt(header[2], 10);
    const body = header[3];
    if (!Number.isFinite(lineStart) || !body.trim()) continue;

    const parts: TtmlPart[] = [];
    const wordRe = /\((\d+),(\d+)\)/g;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = wordRe.exec(body)) !== null) {
      const wordText = body.slice(cursor, match.index);
      const startMs = Number.parseInt(match[1], 10);
      const durMs = Number.parseInt(match[2], 10);
      cursor = match.index + match[0].length;
      if (wordText.length === 0 || !Number.isFinite(startMs)) continue;
      parts.push({
        text: wordText,
        startMs,
        endMs: Number.isFinite(durMs) ? startMs + Math.max(0, durMs) : null,
        timed: true,
        isBackground: false,
      });
    }

    const trailing = body.slice(cursor);
    if (trailing.trim().length > 0) {
      parts.push({ text: trailing, startMs: null, endMs: null, timed: false, isBackground: false });
    }
    if (parts.length === 0) continue;

    const timedParts = parts.filter((part) => part.timed && part.startMs !== null);
    const firstStart = timedParts.length > 0 ? Math.min(...timedParts.map((part) => part.startMs as number)) : lineStart;
    const startMs = Number.isFinite(lineStart) ? lineStart : firstStart;
    const lineText = parts.map((part) => part.text).join("");

    pending.push({
      startMs,
      text: lineText,
      parts,
      hasWordTiming: timedParts.length > 0,
      endHintMs: null,
    });

    void lineDur;
  }

  if (pending.length === 0) {
    return parsePlainToLyrics(source, options);
  }

  const lines = finalizeLines(pending, options);
  const isWordSynced = lines.some((line) => line.hasWordTiming);
  const lastEnd = lines.length > 0 ? lines[lines.length - 1].endMs : 0;

  return {
    ...emptyTtml(options),
    timing: isWordSynced ? "word" : "line",
    isWordSynced,
    timingMode: isWordSynced ? "Word" : "Line",
    durationMs: options.durationMs && options.durationMs > 0 ? options.durationMs : lastEnd,
    lyricOffsetMs,
    lines,
    untimedLines: [],
  };
}

/** Untimed reading lyrics. No timing is invented. */
export function parsePlainToLyrics(
  input: string,
  options: ParseLyricsTextOptions = {},
): ParsedTtmlLyrics {
  const text = typeof input === "string" ? input.replace(/^\uFEFF/, "") : "";
  const untimedLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !META_TAG_RE.test(line));

  return {
    ...emptyTtml(options),
    lines: [],
    untimedLines,
  };
}

/** Guesses the format of a fetched lyrics file when the provider gave no hint. */
export function sniffLyricsFormat(input: string): LyricsTextFormat {
  const text = (input || "").trim();
  if (!text) return "plain";
  if (/<tt[\s>]/i.test(text)) return "ttml";
  if (/\[\d+,\d+\][^\n]*\(\d+,\d+\)/.test(text)) return "qrc";
  if (/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(text)) return "lrc";
  if (text.startsWith("<?xml") || text.startsWith("<")) return "ttml";
  return "plain";
}

export function parseLyricsContent(
  input: string,
  format: LyricsTextFormat,
  options: ParseLyricsTextOptions = {},
): ParsedTtmlLyrics {
  switch (format) {
    case "ttml":
      return parseTtml(input);
    case "qrc":
      return parseQrcToLyrics(input, options);
    case "lrc":
      return parseLrcToLyrics(input, options);
    default:
      return parsePlainToLyrics(input, options);
  }
}
