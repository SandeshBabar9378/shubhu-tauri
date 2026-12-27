import { NextRequest, NextResponse } from "next/server";
import { query, queryOne } from "@/lib/db";
import { getSessionUserId, resolveUserId } from "@/lib/auth";

/**
 * Read-only public view of a library playlist.
 *
 * `/api/playlist` is a YouTube Music proxy for browse ids, so a playlist the
 * user made here (`pl_…`) could not be opened by anyone else — the artist page's
 * playlist rail would be a row of dead links. This returns the same shape
 * PlaylistView already expects, from our own tables, for any local id.
 */
export async function GET(req: NextRequest) {
  let id = "";
  let claimedId: string | null = null;
  try {
    const params = new URL(req.url).searchParams;
    id = params.get("id") ?? "";
    claimedId = params.get("userId");
  } catch {
    id = "";
  }
  if (!/^pl_[a-z0-9]{4,40}$/i.test(id)) {
    return NextResponse.json({ error: "Invalid playlist id" }, { status: 400 });
  }

  const playlist = await queryOne<{
    id: string;
    name: string;
    description: string | null;
    cover_url: string | null;
    username: string | null;
    user_id: string;
    share_token: string | null;
    share_mode: string | null;
  }>(
    `SELECT p.id, p.name, p.description, p.cover_url, p.user_id, p.share_token, p.share_mode, u.username
       FROM playlists p
       LEFT JOIN users u ON u.id = p.user_id
      WHERE p.id = $1`,
    [id],
  );
  if (!playlist) return NextResponse.json({ error: "Playlist not found" }, { status: 404 });

  const songs = await query<{
    song_id: string;
    title: string;
    artist: string;
    album: string;
    cover_url: string | null;
    duration: number;
    youtube_id: string | null;
  }>(
    `SELECT song_id, title, artist, album, cover_url, duration, youtube_id
       FROM playlist_songs
      WHERE playlist_id = $1
      ORDER BY added_at ASC, id ASC
      LIMIT 500`,
    [id],
  );

  const viewerId = (await getSessionUserId(req)) ?? (await resolveUserId(req, claimedId));

  return NextResponse.json({
    id: playlist.id,
    title: playlist.name,
    author: playlist.username ?? "Shubhu",
    thumbnail: playlist.cover_url ?? "",
    ownerId: playlist.user_id,
    isOwner: viewerId === playlist.user_id,
    shareMode: playlist.share_mode
      ? playlist.share_mode === "two_way"
        ? "two_way"
        : "one_way"
      : null,
    shareToken: playlist.share_token,
    trackCount: songs.length,
    tracks: songs.map((song) => ({
      videoId: song.youtube_id ?? song.song_id,
      title: song.title,
      artist: song.artist,
      album: song.album,
      thumbnail: song.cover_url ?? "",
      duration: song.duration ?? 0,
    })),
  });
}
