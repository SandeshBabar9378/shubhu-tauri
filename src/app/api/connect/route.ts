import { NextRequest, NextResponse } from "next/server";
import { getSessionUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { isDeviceOnline, normaliseDeviceId, normaliseDeviceName } from "@/lib/connect";
import { listDevices, saveHeartbeat } from "@/lib/connectServer";
import type { Track } from "@/lib/types";

/**
 * GET  /api/connect  → the signed-in account's devices.
 * POST /api/connect  → one heartbeat from this device.
 *
 * Guests get `signedIn: false` and an empty list: cross-device playback needs
 * an account, because a per-device guest id is not shared with anyone else.
 */

export async function GET(req: NextRequest) {
  try {
    const userId = await getSessionUserId(req);
    if (!userId) {
      return NextResponse.json({ signedIn: false, devices: [] });
    }
    const devices = await listDevices(userId);
    return NextResponse.json({
      signedIn: true,
      devices: devices.map((device) => ({ ...device, isOnline: isDeviceOnline(device) })),
    });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /connect GET error:", err);
    return NextResponse.json({ signedIn: false, devices: [], error: "Unavailable" }, { status: 500 });
  }
}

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
      return NextResponse.json({ signedIn: false, devices: [] });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const deviceId = normaliseDeviceId(body.deviceId);
    if (!deviceId) {
      return NextResponse.json({ error: "A valid device id is required" }, { status: 400 });
    }
    const name = normaliseDeviceName(body.name) ?? "This device";
    const position = Number(body.position);
    const duration = Number(body.duration);

    const devices = await saveHeartbeat({
      userId,
      deviceId,
      name,
      platform: typeof body.platform === "string" ? body.platform : "",
      output: typeof body.output === "string" ? body.output : "",
      isActive: body.isActive === true,
      isPlaying: body.isPlaying === true,
      track: cleanTrack(body.track),
      position: Number.isFinite(position) ? position : 0,
      duration: Number.isFinite(duration) ? duration : 0,
    });

    return NextResponse.json({
      signedIn: true,
      devices: devices.map((device) => ({
        ...device,
        isOnline: isDeviceOnline(device),
        isSelf: device.deviceId === deviceId,
      })),
    });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /connect POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
