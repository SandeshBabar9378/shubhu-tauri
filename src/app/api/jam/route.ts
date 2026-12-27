import { NextRequest, NextResponse } from "next/server";
import { resolveUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { normaliseJamName } from "@/lib/jam";
import {
  createJam,
  ensureProfile,
  getActiveJamForUser,
  isRealtimeConfigured,
} from "@/lib/jamServer";

/**
 * GET  /api/jam?id=…      the party this identity is currently in, if any
 * POST /api/jam           create a party and return its first room code
 */

export async function GET(req: NextRequest) {
  // Touch request data before the try block (see rethrowPrerenderSignal).
  const claimedId = new URL(req.url).searchParams.get("id");
  try {
    const userId = await resolveUserId(req, claimedId);
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }

    const active = await getActiveJamForUser(userId);
    return NextResponse.json({ jam: active, realtime: isRealtimeConfigured() });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /jam GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { id?: unknown; name?: unknown };
    const userId = await resolveUserId(req, body.id);
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }
    if (!isRealtimeConfigured()) {
      // Without a key the party still works: the client falls back to a short
      // polling loop. A key only upgrades delivery from ~2.5s to instant.
      console.warn("[jam] ABLY_API_KEY is not set; parties will poll for state.");
    }

    const existing = await getActiveJamForUser(userId);
    if (existing) {
      return NextResponse.json(
        { error: "You are already in a listening party.", jam: existing },
        { status: 409 },
      );
    }

    const profile = await ensureProfile(userId);
    const created = await createJam(
      { userId, displayName: profile.displayName, avatar: profile.avatar },
      normaliseJamName(body.name),
    );

    return NextResponse.json({
      jamId: created.jamId,
      roomCode: created.code.code,
      roomCodeExpiresAt: created.code.expiresAt,
    });
  } catch (err) {
    console.error("API /jam POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
