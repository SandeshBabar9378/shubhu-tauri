import { NextRequest, NextResponse } from "next/server";
import { getSessionUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { isConnectAction, normaliseDeviceId } from "@/lib/connect";
import { enqueueCommand } from "@/lib/connectServer";
import type { Track } from "@/lib/types";

/**
 * POST /api/connect/command
 *
 * Moves playback to another device signed into the same account. The command is
 * persisted, published over Ably, and also polled by the target, so one tap
 * works even if the socket is momentarily down.
 */

function cleanTrack(raw: unknown): Track | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Partial<Track>;
  if (typeof t.id !== "string" || !t.id || typeof t.title !== "string") return null;
  return {
    id: t.id.slice(0, 80),
    title: t.title.slice(0, 300),
    artist: typeof t.artist === "string" ? t.artist.slice(0, 300) : "Unknown artist",
    album: typeof t.album === "string" ? t.album.slice(0, 300) : "",
    coverUrl: typeof t.coverUrl === "string" ? t.coverUrl.slice(0, 800) : "",
    duration: Number.isFinite(Number(t.duration)) ? Math.max(0, Number(t.duration)) : 0,
    ...(typeof t.youtubeId === "string" ? { youtubeId: t.youtubeId.slice(0, 40) } : {}),
    ...(typeof t.artistId === "string" ? { artistId: t.artistId.slice(0, 80) } : {}),
    ...(t.isPodcast === true ? { isPodcast: true } : {}),
  };
}

export async function POST(req: NextRequest) {
  try {
    const userId = await getSessionUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "Sign in on both devices first." }, { status: 401 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const sourceDeviceId = normaliseDeviceId(body.sourceDeviceId);
    const targetDeviceId = normaliseDeviceId(body.targetDeviceId);
    if (!sourceDeviceId || !targetDeviceId) {
      return NextResponse.json({ error: "Unknown device" }, { status: 400 });
    }
    if (!isConnectAction(body.action)) {
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }

    const position = Number(body.position);
    const command = await enqueueCommand({
      userId,
      sourceDeviceId,
      targetDeviceId,
      action: body.action,
      track: cleanTrack(body.track),
      position: Number.isFinite(position) ? position : 0,
      isPlaying: body.isPlaying === true,
    });

    if (!command) {
      return NextResponse.json(
        { error: "That device is offline. Open Shubhu there and try again." },
        { status: 409 },
      );
    }

    return NextResponse.json({ ok: true, command });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /connect/command POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
