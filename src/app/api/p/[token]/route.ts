import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { query, queryOne, withTransaction, type Queryable } from "@/lib/db";
import {
  getSessionUserId,
  resolveUserId,
  rethrowPrerenderSignal,
} from "@/lib/auth";

interface SharedPlaylistRow {
  id: string;
  user_id: string;
  name: string;
  share_mode: string;
  share_token: string;
  username: string | null;
}

interface SongRow {
  song_id: string;
  title: string;
  artist: string;
  album: string | null;
  cover_url: string | null;
  duration: number | null;
  youtube_id: string | null;
}

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.slice(0, max) : "");

function cleanTrack(t: unknown) {
  if (!t || typeof t !== "object") return null;
  const o = t as Record<string, unknown>;
  const id = str(o.id, 200);
  if (!id || typeof o.title !== "string" || typeof o.artist !== "string") return null;
  return {
    id,
    title: str(o.title),
    artist: str(o.artist),
    album: str(o.album),
    coverUrl: str(o.coverUrl, 1000),
    duration: Number.isFinite(Number(o.duration)) ? Math.max(0, Math.round(Number(o.duration))) : 0,
    youtubeId: str(o.youtubeId, 32) || undefined,
  };
}

async function loadByToken(token: string): Promise<SharedPlaylistRow | undefined> {
  return queryOne<SharedPlaylistRow>(
    `SELECT p.id, p.user_id, p.name, p.share_mode, p.share_token, u.username
       FROM playlists p
       LEFT JOIN users u ON u.id = p.user_id
      WHERE p.share_token = $1 AND p.share_mode IS NOT NULL`,
    [token],
  );
}

async function loadTracks(db: Queryable, playlistId: string) {
  return db.query<SongRow>(
    `SELECT song_id, title, artist, album, cover_url, duration, youtube_id
       FROM playlist_songs
      WHERE playlist_id = $1
      ORDER BY added_at ASC, id ASC
      LIMIT 500`,
    [playlistId],
  );
}

function toTrack(row: SongRow) {
  return {
    videoId: row.youtube_id ?? row.song_id,
    title: row.title,
    artist: row.artist,
    album: row.album ?? "",
    thumbnail: row.cover_url ?? "",
    duration: row.duration ?? 0,
  };
}

async function isCollaborator(playlistId: string, userId: string): Promise<boolean> {
  return Boolean(
    await queryOne("SELECT 1 FROM playlist_collaborators WHERE playlist_id = $1 AND user_id = $2", [
      playlistId,
      userId,
    ]),
  );
}

async function canEditPlaylist(playlist: SharedPlaylistRow, userId: string): Promise<boolean> {
  if (playlist.user_id === userId) return true;
  if (playlist.share_mode !== "two_way") return false;
  return isCollaborator(playlist.id, userId);
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await params;
    const playlist = await loadByToken(token);
    if (!playlist) return NextResponse.json({ error: "Playlist not found" }, { status: 404 });

    const claimedId = req.nextUrl.searchParams.get("userId");
    const viewerId = await resolveUserId(req, claimedId);
    const sessionId = await getSessionUserId(req);

    // Opening a two-way link makes a signed-in viewer a collaborator.
    if (sessionId && sessionId !== playlist.user_id && playlist.share_mode === "two_way") {
      await query(
        `INSERT INTO playlist_collaborators (playlist_id, user_id)
         VALUES ($1, $2) ON CONFLICT (playlist_id, user_id) DO NOTHING`,
        [playlist.id, sessionId],
      );
    }

    const isOwner = viewerId === playlist.user_id;
    const collaborator = viewerId ? await isCollaborator(playlist.id, viewerId) : false;
    const canEdit = isOwner || (playlist.share_mode === "two_way" && collaborator);
    // Legacy "simple" links now use the default owner-edit share behaviour.
    const mode = playlist.share_mode === "two_way" ? "two_way" : "one_way";

    const savedCopy = viewerId
      ? await queryOne<{ id: string }>(
          "SELECT id FROM playlists WHERE user_id = $1 AND shared_from_id = $2 LIMIT 1",
          [viewerId, playlist.id],
        )
      : undefined;

    const seen = viewerId
      ? await queryOne("SELECT 1 FROM playlist_seen WHERE user_id = $1 AND playlist_id = $2", [
          viewerId,
          playlist.id,
        ])
      : undefined;

    const songs = await loadTracks({ query, queryOne }, playlist.id);
    const shouldPrompt = Boolean(viewerId) && !isOwner && !savedCopy && !seen;

    return NextResponse.json({
      id: playlist.id,
      token: playlist.share_token,
      name: playlist.name,
      ownerName: playlist.username ?? "Shubhu",
      mode,
      tracks: songs.map(toTrack),
      trackCount: songs.length,
      isOwner,
      canEdit,
      isSaved: Boolean(savedCopy),
      savedCopyId: savedCopy?.id ?? null,
      shouldPrompt,
    });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /p/[token] GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await params;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const playlist = await loadByToken(token);
    if (!playlist) return NextResponse.json({ error: "Playlist not found" }, { status: 404 });

    const action = body.action;
    const sessionId = await getSessionUserId(req);
    const viewerId = await resolveUserId(req, body.userId);

    if (action === "seen") {
      if (!viewerId) return NextResponse.json({ error: "userId required" }, { status: 401 });
      await query(
        `INSERT INTO playlist_seen (user_id, playlist_id)
         VALUES ($1, $2) ON CONFLICT (user_id, playlist_id) DO NOTHING`,
        [viewerId, playlist.id],
      );
      return NextResponse.json({ success: true });
    }

    if (action === "save") {
      if (!sessionId) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

      const existing = await queryOne<{ id: string }>(
        "SELECT id FROM playlists WHERE user_id = $1 AND shared_from_id = $2 LIMIT 1",
        [sessionId, playlist.id],
      );
      if (existing) {
        await query(
          `INSERT INTO playlist_seen (user_id, playlist_id)
           VALUES ($1, $2) ON CONFLICT (user_id, playlist_id) DO NOTHING`,
          [sessionId, playlist.id],
        );
        return NextResponse.json({ success: true, playlistId: existing.id });
      }

      const copyId = "pl_" + crypto.randomBytes(6).toString("hex");
      await withTransaction(async (tx) => {
        await tx.query(
          `INSERT INTO playlists (id, user_id, name, description, cover_url, shared_from_id)
           VALUES ($1, $2, $3, NULL, NULL, $4)`,
          [copyId, sessionId, playlist.name.slice(0, 100), playlist.id],
        );
        await tx.query(
          `INSERT INTO playlist_songs (playlist_id, song_id, title, artist, album, cover_url, duration, youtube_id, added_at)
           SELECT $1, song_id, title, artist, album, cover_url, duration, youtube_id, added_at
             FROM playlist_songs WHERE playlist_id = $2
           ON CONFLICT (playlist_id, song_id) DO NOTHING`,
          [copyId, playlist.id],
        );
        await tx.query(
          `INSERT INTO playlist_seen (user_id, playlist_id)
           VALUES ($1, $2) ON CONFLICT (user_id, playlist_id) DO NOTHING`,
          [sessionId, playlist.id],
        );
      });
      return NextResponse.json({ success: true, playlistId: copyId });
    }

    if (action === "add" || action === "remove" || action === "reorder") {
      if (!sessionId) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
      if (!(await canEditPlaylist(playlist, sessionId))) {
        return NextResponse.json({ error: "You cannot edit this playlist" }, { status: 403 });
      }

      if (action === "add") {
        const track = cleanTrack(body.track);
        if (!track) return NextResponse.json({ error: "track required" }, { status: 400 });
        if (track.youtubeId) {
          await query(
            "DELETE FROM playlist_songs WHERE playlist_id = $1 AND youtube_id = $2 AND song_id <> $3",
            [playlist.id, track.youtubeId, track.id],
          );
        }
        await query(
          `INSERT INTO playlist_songs (playlist_id, song_id, title, artist, album, cover_url, duration, youtube_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (playlist_id, song_id) DO NOTHING`,
          [
            playlist.id,
            track.id,
            track.title,
            track.artist,
            track.album,
            track.coverUrl,
            track.duration,
            track.youtubeId ?? null,
          ],
        );
        return NextResponse.json({ success: true });
      }

      if (action === "remove") {
        const trackId = str(body.trackId, 200);
        if (!trackId) return NextResponse.json({ error: "trackId required" }, { status: 400 });
        // Last write wins: a row that is already gone is still a success.
        // The client sends the YouTube id, so match either column.
        await query(
          "DELETE FROM playlist_songs WHERE playlist_id = $1 AND (song_id = $2 OR youtube_id = $2)",
          [playlist.id, trackId],
        );
        return NextResponse.json({ success: true });
      }

      const trackIds = Array.isArray(body.trackIds)
        ? body.trackIds.filter((id): id is string => typeof id === "string").slice(0, 500)
        : [];
      if (trackIds.length === 0) {
        return NextResponse.json({ error: "trackIds required" }, { status: 400 });
      }
      await withTransaction(async (tx) => {
        for (let index = 0; index < trackIds.length; index += 1) {
          await tx.query(
            `UPDATE playlist_songs
                SET added_at = now() - interval '1 hour' + ($3 * interval '1 millisecond')
              WHERE playlist_id = $1 AND (song_id = $2 OR youtube_id = $2)`,
            [playlist.id, trackIds[index], index],
          );
        }
      });
      const songs = await loadTracks({ query, queryOne }, playlist.id);
      return NextResponse.json({ success: true, tracks: songs.map(toTrack) });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (err) {
    console.error("API /p/[token] POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
