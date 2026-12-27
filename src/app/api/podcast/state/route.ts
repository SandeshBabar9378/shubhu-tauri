import { NextRequest, NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/db";
import { resolveUserId, rethrowPrerenderSignal } from "@/lib/auth";
import type { Track } from "@/lib/types";
import { PODCAST_HISTORY_LIMIT, type PodcastProgressEntry } from "@/lib/podcastState";

const str = (value: unknown, max = 500) => (typeof value === "string" ? value.slice(0, max) : "");

function cleanEpisode(raw: unknown): Track | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const id = str(value.id, 200);
  const title = str(value.title, 500);
  if (!id || !title) return null;
  return {
    id,
    title,
    artist: str(value.artist, 500) || "Podcast",
    album: str(value.album, 500),
    coverUrl: str(value.coverUrl, 1000),
    duration: Number.isFinite(Number(value.duration)) ? Math.max(0, Math.round(Number(value.duration))) : 0,
    youtubeId: str(value.youtubeId, 32) || undefined,
    isPodcast: true,
    podcastShowId: str(value.podcastShowId, 200) || undefined,
    podcastShowTitle: str(value.podcastShowTitle, 500) || undefined,
    podcastShowThumbnail: str(value.podcastShowThumbnail, 1000) || undefined,
    podcastAuthor: str(value.podcastAuthor, 500) || undefined,
    podcastMeta: str(value.podcastMeta, 300) || undefined,
  };
}

function cleanEntry(raw: unknown): PodcastProgressEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const episode = cleanEpisode(value.episode);
  if (!episode) return null;
  const position = Number(value.position);
  const playedAt = Number(value.playedAt);
  return {
    episode,
    position: Number.isFinite(position) ? Math.max(0, Math.round(position)) : 0,
    playedAt: Number.isFinite(playedAt) ? playedAt : Date.now(),
  };
}

interface LastRow {
  episode: Track;
  position: number;
  updated_at: number;
}

interface HistoryRow {
  episode: Track;
  position: number;
  last_played_at: number;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const claimedId = searchParams.get("userId");
  try {
    const userId = await resolveUserId(req, claimedId ?? undefined);
    if (!userId) return NextResponse.json({ lastPlayed: null, history: [] });

    const [lastRows, historyRows] = await Promise.all([
      query<LastRow>(
        "SELECT episode, position, updated_at FROM podcast_last_played WHERE user_id = $1",
        [userId],
      ),
      query<HistoryRow>(
        "SELECT episode, position, last_played_at FROM podcast_history WHERE user_id = $1 ORDER BY last_played_at DESC LIMIT $2",
        [userId, PODCAST_HISTORY_LIMIT],
      ),
    ]);

    const lastRow = lastRows[0];
    const lastEpisode = lastRow ? cleanEpisode(lastRow.episode) : null;
    const lastPlayed: PodcastProgressEntry | null =
      lastRow && lastEpisode ? { episode: lastEpisode, position: lastRow.position || 0, playedAt: lastRow.updated_at || 0 } : null;

    const history: PodcastProgressEntry[] = [];
    for (const row of historyRows) {
      const episode = cleanEpisode(row.episode);
      if (episode) history.push({ episode, position: row.position || 0, playedAt: row.last_played_at || 0 });
    }

    return NextResponse.json({ lastPlayed, history });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("[api/podcast/state] GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
    const userId = await resolveUserId(req, body.userId);
    if (!userId) return NextResponse.json({ success: true, ignored: true });
    const action = str(body.action, 40);
    const now = Date.now();

    if (action === "record_play") {
      const entry = cleanEntry({ episode: body.episode, position: body.position, playedAt: body.playedAt ?? now });
      if (!entry) return NextResponse.json({ error: "episode required" }, { status: 400 });
      await withTransaction(async (tx) => {
        await tx.query(
          `INSERT INTO podcast_history (user_id, episode_id, episode, position, last_played_at)
           VALUES ($1, $2, $3::jsonb, $4, $5)
           ON CONFLICT (user_id, episode_id) DO UPDATE SET
             episode = EXCLUDED.episode,
             position = EXCLUDED.position,
             last_played_at = EXCLUDED.last_played_at`,
          [userId, entry.episode.id, JSON.stringify(entry.episode), entry.position, entry.playedAt],
        );
        await tx.query(
          `INSERT INTO podcast_last_played (user_id, episode_id, episode, position, updated_at)
           VALUES ($1, $2, $3::jsonb, $4, $5)
           ON CONFLICT (user_id) DO UPDATE SET
             episode_id = EXCLUDED.episode_id,
             episode = EXCLUDED.episode,
             position = EXCLUDED.position,
             updated_at = EXCLUDED.updated_at`,
          [userId, entry.episode.id, JSON.stringify(entry.episode), entry.position, entry.playedAt],
        );
        await tx.query(
          `DELETE FROM podcast_history WHERE user_id = $1 AND episode_id NOT IN (
             SELECT episode_id FROM podcast_history WHERE user_id = $1 ORDER BY last_played_at DESC LIMIT $2
           )`,
          [userId, PODCAST_HISTORY_LIMIT],
        );
      });
      return NextResponse.json({ success: true });
    }

    if (action === "progress") {
      const episodeId = str(body.episodeId, 200);
      if (!episodeId) return NextResponse.json({ error: "episodeId required" }, { status: 400 });
      const positionValue = Number(body.position);
      const position = Number.isFinite(positionValue) ? Math.max(0, Math.round(positionValue)) : 0;
      const playedAtValue = Number(body.playedAt);
      const playedAt = Number.isFinite(playedAtValue) ? playedAtValue : now;
      await withTransaction(async (tx) => {
        await tx.query(
          "UPDATE podcast_history SET position = $1, last_played_at = GREATEST(last_played_at, $2) WHERE user_id = $3 AND episode_id = $4",
          [position, playedAt, userId, episodeId],
        );
        // Progress only updates Continue Listening when it is still that episode.
        await tx.query(
          "UPDATE podcast_last_played SET position = $1, updated_at = GREATEST(updated_at, $2) WHERE user_id = $3 AND episode_id = $4",
          [position, playedAt, userId, episodeId],
        );
      });
      return NextResponse.json({ success: true });
    }

    if (action === "sync") {
      const lastRaw = body.lastPlayed;
      const last = cleanEntry(lastRaw);
      const history = (Array.isArray(body.history) ? body.history : [])
        .map(cleanEntry)
        .filter((entry): entry is PodcastProgressEntry => entry !== null)
        .slice(0, PODCAST_HISTORY_LIMIT);
      await withTransaction(async (tx) => {
        for (const entry of history) {
          await tx.query(
            `INSERT INTO podcast_history (user_id, episode_id, episode, position, last_played_at)
             VALUES ($1, $2, $3::jsonb, $4, $5)
             ON CONFLICT (user_id, episode_id) DO UPDATE SET
               episode = EXCLUDED.episode,
               position = CASE WHEN EXCLUDED.last_played_at >= podcast_history.last_played_at THEN EXCLUDED.position ELSE podcast_history.position END,
               last_played_at = GREATEST(podcast_history.last_played_at, EXCLUDED.last_played_at)`,
            [userId, entry.episode.id, JSON.stringify(entry.episode), entry.position, entry.playedAt],
          );
        }
        if (last) {
          await tx.query(
            `INSERT INTO podcast_last_played (user_id, episode_id, episode, position, updated_at)
             VALUES ($1, $2, $3::jsonb, $4, $5)
             ON CONFLICT (user_id) DO UPDATE SET
               episode_id = EXCLUDED.episode_id,
               episode = EXCLUDED.episode,
               position = CASE WHEN EXCLUDED.updated_at >= podcast_last_played.updated_at THEN EXCLUDED.position ELSE podcast_last_played.position END,
               updated_at = GREATEST(podcast_last_played.updated_at, EXCLUDED.updated_at)
             WHERE EXCLUDED.updated_at >= podcast_last_played.updated_at OR podcast_last_played.user_id = $1`,
            [userId, last.episode.id, JSON.stringify(last.episode), last.position, last.playedAt],
          );
        }
      });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("[api/podcast/state] POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
