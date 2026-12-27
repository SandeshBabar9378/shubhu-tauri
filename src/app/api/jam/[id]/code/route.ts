import { NextRequest, NextResponse } from "next/server";
import { rateLimited, resolveUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { isValidJamId } from "@/lib/jam";
import { ensureRoomCode, getJamRow, getMembership, rotateRoomCodeNow } from "@/lib/jamServer";

/**
 * GET  /api/jam/[id]/code   any member reads the current code and its deadline
 * POST /api/jam/[id]/code   host rotates the code immediately
 *
 * Every member sees the code, so anyone in the party can invite a friend.
 * Only the host may force a new one.
 */

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const claimedId = new URL(req.url).searchParams.get("id");
  try {
    if (!isValidJamId(id)) {
      return NextResponse.json({ error: "Unknown party" }, { status: 404 });
    }
    const userId = await resolveUserId(req, claimedId);
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }

    const jam = await getJamRow(id);
    if (!jam || jam.status !== "active") {
      return NextResponse.json({ error: "This party has ended." }, { status: 410 });
    }
    const membership = await getMembership(id, userId);
    if (!membership || membership.status !== "active") {
      return NextResponse.json({ error: "You are not in this party." }, { status: 403 });
    }

    const code = await ensureRoomCode(id);
    return NextResponse.json({
      roomCode: code.code,
      roomCodeExpiresAt: code.expiresAt,
      now: Date.now(),
    });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /jam/[id]/code GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as { id?: unknown };

    if (!isValidJamId(id)) {
      return NextResponse.json({ error: "Unknown party" }, { status: 404 });
    }
    const userId = await resolveUserId(req, body.id);
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }
    if (rateLimited(`jam-code:${id}:${userId}`, 8, 60 * 1000)) {
      return NextResponse.json({ error: "Slow down a moment." }, { status: 429 });
    }

    const code = await rotateRoomCodeNow(id, userId);
    if (!code) {
      return NextResponse.json({ error: "Only the host can rotate the room code." }, { status: 403 });
    }
    return NextResponse.json({ roomCode: code.code, roomCodeExpiresAt: code.expiresAt });
  } catch (err) {
    console.error("API /jam/[id]/code POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
