import type { TtmlLine } from "@/lib/lyrics/ttml";

/**
 * Pure timing helpers for the karaoke view.
 *
 * All functions take a playback position in milliseconds and the exact times
 * the provider supplied. Nothing is estimated here: when a part has no timing,
 * its fill follows the part before it so the line still reads left to right.
 */

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** Fill fraction (0-1) for every part in a line at `timeMs`. */
export function getPartFills(line: TtmlLine, timeMs: number): number[] {
  const hasPartTiming = line.parts.some((part) => part.timed && part.startMs !== null);

  // Line-level documents time the line, not its words. Spread the line's real
  // window across its parts by text length so the fill still travels left to
  // right, without inventing a timestamp for any individual word.
  if (!hasPartTiming) {
    const lengths = line.parts.map((part) => Math.max(0, part.text.length));
    const total = lengths.reduce((sum, length) => sum + length, 0);
    if (total === 0) return line.parts.map(() => getLineFill(line, timeMs));

    const span = Math.max(0, line.endMs - line.startMs);
    const fills: number[] = [];
    let consumed = 0;
    for (const length of lengths) {
      const start = line.startMs + (consumed / total) * span;
      consumed += length;
      const end = line.startMs + (consumed / total) * span;
      fills.push(end > start ? clamp01((timeMs - start) / (end - start)) : timeMs >= start ? 1 : 0);
    }
    return fills;
  }

  const fills: number[] = new Array(line.parts.length);
  let previous = 0;

  for (let index = 0; index < line.parts.length; index += 1) {
    const part = line.parts[index];
    if (part.timed && part.startMs !== null) {
      const start = part.startMs;
      const end = part.endMs !== null && part.endMs > start ? part.endMs : start;
      previous = end > start ? clamp01((timeMs - start) / (end - start)) : timeMs >= start ? 1 : 0;
      fills[index] = previous;
    } else {
      // Whitespace and untimed connective text belong to the syllable before
      // it, so a space never leads the highlight.
      fills[index] = previous;
    }
  }

  return fills;
}

/** Overall fill fraction (0-1) of a line at `timeMs`, from its own begin/end. */
export function getLineFill(line: TtmlLine, timeMs: number): number {
  const { startMs, endMs } = line;
  if (endMs > startMs) return clamp01((timeMs - startMs) / (endMs - startMs));
  return timeMs >= startMs ? 1 : 0;
}

/**
 * Index of the line that is currently being sung: the last line whose start
 * time has passed. Returns -1 before the first line.
 */
export function findActiveLineIndex(lines: TtmlLine[], timeMs: number): number {
  if (lines.length === 0) return -1;

  let low = 0;
  let high = lines.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].startMs <= timeMs) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

/** True when every line is fully sung at `timeMs`. */
export function isPastLastLine(lines: TtmlLine[], timeMs: number): boolean {
  if (lines.length === 0) return false;
  return timeMs > lines[lines.length - 1].endMs;
}

/**
 * Best available end time of a line's sung part. Word-timed lines use their
 * timed parts. For line-synced lyrics the provider end often equals the next
 * line's start (or the song end), which hides instrumental gaps, so a short
 * realistic sung window is estimated from the line length instead.
 */
export function lineSungEndMs(lines: TtmlLine[], index: number): number {
  const line = lines[index];
  if (!line) return 0;

  if (line.parts.some((part) => part.timed && part.startMs !== null)) {
    let end = line.startMs;
    for (const part of line.parts) {
      if (!part.timed) continue;
      if (part.endMs !== null) end = Math.max(end, part.endMs);
      else if (part.startMs !== null) end = Math.max(end, part.startMs);
    }
    return end;
  }

  const nextStart = index + 1 < lines.length ? lines[index + 1].startMs : null;
  const chars = line.text.replace(/\s+/g, " ").trim().length;
  const estimated = Math.max(1800, Math.min(8000, chars * 220));
  const windowEnd = nextStart ?? line.endMs;
  if (
    line.endMs > line.startMs &&
    line.endMs < line.startMs + estimated &&
    (nextStart === null || line.endMs <= nextStart)
  ) {
    return line.endMs;
  }
  return Math.min(
    line.startMs + estimated,
    windowEnd > line.startMs ? windowEnd : line.startMs + estimated,
  );
}

export interface LyricGapWindow {
  startMs: number;
  endMs: number;
}

/**
 * The silent / instrumental window around `timeMs`. Returns null always,
 * so the waiting dots never appear (neither at start, middle, nor end).
 */
export function getGapWindow(
  lines: TtmlLine[],
  timeMs: number,
  durationMs = 0,
): LyricGapWindow | null {
  // Always return null: no gap dots at start, middle, or end.
  (void lines, timeMs, durationMs);
  return null;
}

/** True when `timeMs` is in a silent / instrumental part with no active line. */
export function isInLyricGap(lines: TtmlLine[], timeMs: number): boolean {
  return getGapWindow(lines, timeMs) !== null;
}
