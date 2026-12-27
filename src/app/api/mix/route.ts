import { NextRequest, NextResponse } from "next/server";
import { resolveUserId } from "@/lib/auth";
import { query } from "@/lib/db";
import { getDefaultArtworkFallbackUrl } from "@/lib/artwork";
import { CURATED_TRACKS } from "@/lib/musicProvider";
import { isValidVideoId } from "@/lib/videoId";
import { isDownloadTestTrackId } from "@/lib/testDownloadProvider";
import { loadLikedFeatures, loadMostPlayed } from "@/lib/recommender/store";
import type { TrackFeature } from "@/lib/recommender/types";
import type { Track } from "@/lib/types";
import { buildOgMixes, dedupeOgTracks } from "@/lib/ogHome";

const MIX_IDS = new Set(["supermix", "mix-1", "mix-2", "mix-3"]);

function featureToTrack(feature: TrackFeature): Track {
  const youtubeId = isValidVideoId(feature.youtubeId) ? feature.youtubeId : undefined;
  return {
    id: youtubeId || feature.songId,
    title: feature.title || "Unknown track",
    artist: feature.artist || "Unknown Artist",
    album: feature.album || "",
    coverUrl: feature.coverUrl || getDefaultArtworkFallbackUrl(),
    duration: feature.duration > 0 ? feature.duration : 180,
    youtubeId,
  };
}

type HistoryRow = {
  song_id: string;
  title: string;
  artist: string;
  album: string | null;
  cover_url: string | null;
  duration: number | null;
  youtube_id: string | null;
};

function historyRowToTrack(row: HistoryRow): Track {
  const youtubeId = row.youtube_id && isValidVideoId(row.youtube_id) ? row.youtube_id : undefined;
  return {
    id: youtubeId || row.song_id,
    title: row.title || "Unknown track",
    artist: row.artist || "Unknown Artist",
    album: row.album || "",
    coverUrl: row.cover_url || getDefaultArtworkFallbackUrl(),
    duration: row.duration && row.duration > 0 ? row.duration : 180,
    youtubeId,
  };
}

export async function GET(req: NextRequest) {
  const params = new URL(req.url).searchParams;
  const id = (params.get("id") ?? "").trim();
  const claimedId = params.get("userId");
  const wantsAll = params.get("all") === "1" || !id;
  if (!wantsAll && !MIX_IDS.has(id)) {
    return NextResponse.json({ error: "Unknown mix" }, { status: 404 });
  }

  let personalTracks: Track[] = [];
  try {
    const userId = await resolveUserId(req, claimedId);
    if (userId) {
      const [most, liked, history] = await Promise.all([
        loadMostPlayed(userId, 48).catch(() => [] as TrackFeature[]),
        loadLikedFeatures(userId).catch(() => [] as TrackFeature[]),
        query<HistoryRow>(
          `SELECT song_id, title, artist, album, cover_url, duration, youtube_id
             FROM listening_history
            WHERE user_id = $1
            ORDER BY id DESC
            LIMIT 50`,
          [userId],
        ).catch(() => [] as HistoryRow[]),
      ]);
      personalTracks = dedupeOgTracks([
        ...history.map(historyRowToTrack),
        ...liked.map(featureToTrack),
        ...most.map(featureToTrack),
      ]).filter(
        (track) => !isDownloadTestTrackId(track.id) && !isDownloadTestTrackId(track.youtubeId),
      );
    }
  } catch {
    // Database/network trouble: the curated pool below still serves the mix.
  }

  const pool = dedupeOgTracks([...personalTracks, ...CURATED_TRACKS]);
  const mixes = buildOgMixes(pool);
  if (wantsAll) {
    return NextResponse.json({ mixes });
  }
  const mix = mixes.find((item) => item.id === id) ?? null;
  if (!mix) {
    return NextResponse.json({ error: "Mix not found" }, { status: 404 });
  }
  return NextResponse.json({ mix });
}
