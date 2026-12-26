/**
 * Apple-Music-style Replay periods.
 *
 * Pure date and label helpers shared by `/api/replay` and the Home section.
 * Periods are calendar-based in Asia/Kolkata — India has a fixed +05:30 offset
 * with no DST — so every boundary is a real Monday–Sunday week, calendar month
 * or calendar year, never a rolling window ending today.
 *
 * The wire shape (`start`, `end`, `so_far`, `unique_tracks`, `tracks`) is the
 * contract the API returns; keep these field names stable.
 */

import type { Track } from "@/lib/types";

/** A period card only appears when it holds at least this many unique songs. */
export const REPLAY_MIN_UNIQUE_TRACKS = 1;
/** Plays shorter than this never count (display filter only — rows stay stored). */
export const REPLAY_MIN_LISTENED_SECONDS = 10;
/** Card tap opens this many top songs for the period. */
export const REPLAY_TOP_TRACKS = 50;

export type ReplayPeriodKind = "week" | "month" | "year";

export interface ReplayPeriod {
  /** Stable id, e.g. "week:2026-12-07" / "month:2026-12" / "year:2026". */
  id: string;
  kind: ReplayPeriodKind;
  /** Card title: "This Week", "November Replay", "2026 Replay". */
  label: string;
  /** "7 Dec – 13 Dec" */
  range_label: string;
  /** Inclusive start (IST midnight) as an ISO string ending in +05:30. */
  start: string;
  /** Exclusive end (IST midnight) as an ISO string ending in +05:30. */
  end: string;
  /** The period is still running, so it is shown as "so far". */
  so_far: boolean;
}

export interface ReplayTrack {
  song_id: string;
  /** Qualifying plays (>= 30s heard) of this song in the period. */
  plays: number;
  /** Total seconds actually heard for those plays. */
  listened_seconds: number;
  title: string;
  artist: string;
  album: string;
  cover_url: string;
  youtube_id?: string;
  duration: number;
}

export interface ReplayCard extends ReplayPeriod {
  unique_tracks: number;
  /** Top songs, plays descending, at most REPLAY_TOP_TRACKS. */
  tracks: ReplayTrack[];
}

/**
 * A Replay route segment is the card id, e.g. "week:2026-12-07". Returns null
 * for anything that is not a real Replay period, so a hand-typed URL never
 * turns into a database query for an arbitrary kind.
 */
export function parseReplayId(id: string): { kind: ReplayPeriodKind; id: string } | null {
  const kind = id.split(":")[0];
  if (kind === "week" || kind === "month" || kind === "year") return { kind, id };
  return null;
}

/** Shared adapter: API rows and the player both speak about the same song. */
export function replayTrackToTrack(row: ReplayTrack): Track {
  return {
    id: row.song_id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    coverUrl: row.cover_url,
    duration: row.duration,
    youtubeId: row.youtube_id,
  };
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const FULL_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/**
 * "Now" as an IST wall clock. The returned Date holds IST calendar fields in
 * its UTC components, so every helper below reads it through the UTC getters
 * and Date.UTC, and never depends on the server's local timezone.
 */
function istWallClock(nowMs: number): Date {
  return new Date(nowMs + IST_OFFSET_MS);
}

function addDays(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

function startOfMonth(year: number, monthIndex: number): Date {
  return new Date(Date.UTC(year, monthIndex, 1));
}

/** Monday 00:00 IST of the week containing `ist`. */
function startOfWeek(ist: Date): Date {
  const sinceMonday = (ist.getUTCDay() + 6) % 7;
  return addDays(ist, -sinceMonday);
}

/** IST midnight of a calendar date, with the offset Postgres needs to read it. */
function midnightIso(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}T00:00:00+05:30`;
}

function dayLabel(date: Date): string {
  return `${date.getUTCDate()} ${SHORT_MONTHS[date.getUTCMonth()]}`;
}

function rangeLabel(start: Date, endInclusive: Date): string {
  return `${dayLabel(start)} – ${dayLabel(endInclusive)}`;
}

export interface ReplayPeriodOptions {
  /** Completed weeks shown before the current one. */
  weeksBack?: number;
  /** Earlier months shown before the current one. */
  monthsBack?: number;
  /** Earlier years inspected; a card only appears when it is fully covered. */
  yearsBack?: number;
}

/**
 * Builds every candidate period, newest first inside each kind: weeks, then
 * months, then years. The API drops periods without enough unique songs (and
 * years the retained data cannot cover), so empty periods never reach the UI.
 */
export function buildReplayPeriods(
  nowMs: number = Date.now(),
  options: ReplayPeriodOptions = {},
): ReplayPeriod[] {
  const { weeksBack = 3, monthsBack = 11, yearsBack = 5 } = options;
  const ist = istWallClock(nowMs);
  const periods: ReplayPeriod[] = [];

  // ── Weeks: Monday–Sunday ──────────────────────────────────────────────────
  const currentWeekStart = startOfWeek(ist);
  for (let index = 0; index <= weeksBack; index += 1) {
    const start = addDays(currentWeekStart, -7 * index);
    const end = addDays(start, 7);
    const soFar = index === 0;
    const endInclusive = soFar ? ist : addDays(end, -1);
    periods.push({
      id: `week:${midnightIso(start).slice(0, 10)}`,
      kind: "week",
      label: soFar ? "This Week" : index === 1 ? "Last Week" : `Week of ${dayLabel(start)}`,
      range_label: rangeLabel(start, endInclusive),
      start: midnightIso(start),
      end: midnightIso(end),
      so_far: soFar,
    });
  }

  // ── Months ────────────────────────────────────────────────────────────────
  for (let index = 0; index <= monthsBack; index += 1) {
    const start = startOfMonth(ist.getUTCFullYear(), ist.getUTCMonth() - index);
    const end = startOfMonth(start.getUTCFullYear(), start.getUTCMonth() + 1);
    const soFar = index === 0;
    const endInclusive = soFar ? ist : addDays(end, -1);
    periods.push({
      id: `month:${start.getUTCFullYear()}-${pad2(start.getUTCMonth() + 1)}`,
      kind: "month",
      label: `${FULL_MONTHS[start.getUTCMonth()]} Replay`,
      range_label: rangeLabel(start, endInclusive),
      start: midnightIso(start),
      end: midnightIso(end),
      so_far: soFar,
    });
  }

  // ── Years ─────────────────────────────────────────────────────────────────
  for (let index = 0; index <= yearsBack; index += 1) {
    const year = ist.getUTCFullYear() - index;
    const start = startOfMonth(year, 0);
    const end = startOfMonth(year + 1, 0);
    const soFar = index === 0;
    const endInclusive = soFar ? ist : new Date(Date.UTC(year, 11, 31));
    periods.push({
      id: `year:${year}`,
      kind: "year",
      label: `${year} Replay`,
      range_label: rangeLabel(start, endInclusive),
      start: midnightIso(start),
      end: midnightIso(end),
      so_far: soFar,
    });
  }

  return periods;
}

/**
 * A year card may only carry a "2026 Replay" label when the stored events
 * actually reach back to 1 January.
 *
 * Raw events are swept after EVENT_RETENTION_DAYS (180), so a year card built
 * from five months of data would be a false claim. When this returns false the
 * year card is dropped instead of relabelled.
 */
export function isFullyCovered(
  period: ReplayPeriod,
  earliestEventAtMs: number | null | undefined,
): boolean {
  if (typeof earliestEventAtMs !== "number" || !Number.isFinite(earliestEventAtMs)) return false;
  return earliestEventAtMs <= Date.parse(period.start);
}

/** Groups cards for the three horizontal rows, dropping empty groups. */
export function groupReplayCards<T extends { kind: ReplayPeriodKind }>(
  cards: T[],
): { kind: ReplayPeriodKind; title: string; cards: T[] }[] {
  return (
    [
      { kind: "week" as const, title: "Weekly Replay" },
      { kind: "month" as const, title: "Monthly Replay" },
      { kind: "year" as const, title: "Yearly Replay" },
    ]
      .map((group) => ({ ...group, cards: cards.filter((card) => card.kind === group.kind) }))
      .filter((group) => group.cards.length > 0)
  );
}
