import { NextRequest, NextResponse } from "next/server";
import { resolveUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";
import {
  REPLAY_MIN_LISTENED_SECONDS,
  REPLAY_MIN_UNIQUE_TRACKS,
  REPLAY_TOP_TRACKS,
  buildReplayPeriods,
  isFullyCovered,
  type ReplayCard,
  type ReplayPeriod,
  type ReplayPeriodKind,
  type ReplayTrack,
} from "@/lib/replay";

/**
 * Replay is calendar-based over `listening_events`.
 *
 * There is no `listened_seconds` column in this schema, so one play is one
 * play key: `instance_id` when present (the `play` row opens it and the
 * matching `complete`/`skip` row closes it), otherwise a per-row fallback key
 * so legacy rows without an instance never collapse into a single play.
 * `MAX(position_seconds)` across a play is what was really heard, and
 * `MIN(created_at)` is when the play started — that timestamp decides which
 * calendar period the play belongs to, so a play that crosses midnight is
 * counted exactly once.
 *
 * The minimum listened-seconds rule and the unique-track rule are display
 * filters here only. Nothing is deleted, updated or migrated.
 */
const REPLAY_SQL = `
WITH periods AS (
  SELECT * FROM unnest($2::text[], $3::timestamptz[], $4::timestamptz[]) AS p(id, starts_at, ends_at)
),
plays AS (
  SELECT COALESCE(e.instance_id::text, 'legacy_' || e.id::text) AS play_key,
         e.song_id,
         MAX(e.position_seconds) AS listened_seconds,
         MIN(e.created_at) AS started_at
    FROM listening_events e
   WHERE e.user_id = $1
     AND e.event IN ('play', 'complete', 'skip')
     AND e.created_at >= $5::timestamptz
     AND e.created_at < $6::timestamptz
   GROUP BY COALESCE(e.instance_id::text, 'legacy_' || e.id::text), e.song_id
),
qualified AS (
  SELECT p.id AS period_id, pl.song_id, pl.listened_seconds, pl.started_at
    FROM plays pl
    JOIN periods p
      ON pl.started_at >= p.starts_at
     AND pl.started_at < p.ends_at
   WHERE pl.listened_seconds >= $8
),
agg AS (
  SELECT period_id,
         song_id,
         COUNT(*)::int AS plays,
         SUM(listened_seconds)::int AS listened_seconds,
         MAX(started_at) AS last_played_at
    FROM qualified
   GROUP BY period_id, song_id
),
ranked AS (
  SELECT a.period_id,
         a.song_id,
         a.plays,
         a.listened_seconds,
         COUNT(*) OVER (PARTITION BY a.period_id)::int AS unique_tracks,
         ROW_NUMBER() OVER (
           PARTITION BY a.period_id
           ORDER BY a.plays DESC, a.last_played_at DESC, a.song_id
         ) AS rn
    FROM agg a
)
SELECT r.period_id,
       r.song_id,
       r.plays,
       r.listened_seconds,
       r.unique_tracks,
       r.rn,
       f.title,
       f.artist,
       f.album,
       f.cover_url,
       f.youtube_id,
       f.duration
  FROM ranked r
  LEFT JOIN track_features f ON f.song_id = r.song_id
 WHERE r.rn <= $7
 ORDER BY r.period_id, r.rn
`;

const PERIOD_KINDS: ReplayPeriodKind[] = ["week", "month", "year"];

interface ReplayRow {
  period_id: string;
  song_id: string;
  plays: number;
  listened_seconds: number;
  unique_tracks: number;
  rn: number;
  title: string | null;
  artist: string | null;
  album: string | null;
  cover_url: string | null;
  youtube_id: string | null;
  duration: number | null;
}

function json(payload: unknown, status = 200) {
  return NextResponse.json(payload, {
    status,
    // Personal listening data: never shared cache.
    headers: { "Cache-Control": "private, no-store", Vary: "Cookie" },
  });
}

function toTrack(row: ReplayRow): ReplayTrack {
  return {
    song_id: row.song_id,
    plays: row.plays,
    listened_seconds: row.listened_seconds,
    // A song can be in the event log without a catalog row; never render a
    // blank card, fall back to a readable label and let the client use its
    // placeholder artwork.
    title: row.title || "Unknown track",
    artist: row.artist || "Unknown Artist",
    album: row.album || "",
    cover_url: row.cover_url || "",
    youtube_id: row.youtube_id || undefined,
    duration: row.duration ?? 0,
  };
}

async function loadRows(
  userId: string,
  periods: ReplayPeriod[],
  limit: number,
): Promise<ReplayRow[]> {
  if (periods.length === 0) return [];
  const ids = periods.map((period) => period.id);
  const starts = periods.map((period) => period.start);
  const ends = periods.map((period) => period.end);
  // Every boundary carries the same +05:30 suffix, so string order is time order.
  const spanStart = starts.reduce((min, value) => (value < min ? value : min));
  const spanEnd = ends.reduce((max, value) => (value > max ? value : max));
  const clampedLimit = Math.max(1, Math.min(REPLAY_TOP_TRACKS, Math.round(limit)));

  return query<ReplayRow>(REPLAY_SQL, [
    userId,
    ids,
    starts,
    ends,
    spanStart,
    spanEnd,
    clampedLimit,
    REPLAY_MIN_LISTENED_SECONDS,
  ]);
}

/** Start of the retained event history, used to keep year labels honest. */
async function loadEarliestEventAt(userId: string): Promise<number | null> {
  const row = await queryOne<{ first_event: Date | string | null }>(
    "SELECT min(created_at) AS first_event FROM listening_events WHERE user_id = $1",
    [userId],
  );
  if (!row?.first_event) return null;
  const value = row.first_event instanceof Date ? row.first_event.getTime() : Date.parse(row.first_event);
  return Number.isFinite(value) ? value : null;
}

/**
 * GET /api/replay                 → every period kind
 * GET /api/replay?period=week     → weeks only (month / year likewise)
 *
 * Identity comes from the session cookie alone; a `user_id` query parameter is
 * never read. Guests (no session) get an empty payload — Replay is account-only.
 */
export async function GET(req: NextRequest) {
  try {
    // Unknown kinds are a bad request for everyone, signed in or not.
    const requested = req.nextUrl.searchParams.get("period");
    if (requested !== null && !PERIOD_KINDS.includes(requested as ReplayPeriodKind)) {
      return json({ error: "invalid_period", allowed: PERIOD_KINDS }, 400);
    }

    // Same identity rule as the rest of the app: a valid session always wins,
    // otherwise a guest may only identify as a guest id (`device_…`/`user_…`).
    // An account id sent by a guest is rejected, so one account can never read
    // another account's history through this parameter.
    const userId = await resolveUserId(req, req.nextUrl.searchParams.get("user_id"));
    if (!userId) return json({ periods: [] });
    const kinds = requested ? [requested as ReplayPeriodKind] : PERIOD_KINDS;
    const periods = buildReplayPeriods(Date.now()).filter((period) => kinds.includes(period.kind));

    // Only needed for year labels; skipped entirely for week/month requests.
    const earliestEventAt = kinds.includes("year") ? await loadEarliestEventAt(userId) : null;

    const rows = await loadRows(userId, periods, REPLAY_TOP_TRACKS);
    const byPeriod = new Map<string, ReplayRow[]>();
    for (const row of rows) {
      const list = byPeriod.get(row.period_id);
      if (list) list.push(row);
      else byPeriod.set(row.period_id, [row]);
    }

    const cards: ReplayCard[] = [];
    for (const period of periods) {
      const periodRows = byPeriod.get(period.id);
      if (!periodRows || periodRows.length === 0) continue;
      const uniqueTracks = periodRows[0].unique_tracks;
      if (uniqueTracks < REPLAY_MIN_UNIQUE_TRACKS) continue;
      // A year label is only true when the retained events reach 1 January.
      if (period.kind === "year" && !isFullyCovered(period, earliestEventAt)) continue;
      cards.push({
        ...period,
        unique_tracks: uniqueTracks,
        tracks: periodRows.map(toTrack),
      });
    }

    return json({ periods: cards });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("[api/replay] error:", err);
    return json({ periods: [], error: "replay_failed" }, 500);
  }
}
