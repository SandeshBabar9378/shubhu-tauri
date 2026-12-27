import { NextRequest, NextResponse } from "next/server";
import { rateLimited, resolveUserId } from "@/lib/auth";
import { isValidJamId, JAM_REACTIONS } from "@/lib/jam";
import { sendReaction } from "@/lib/jamServer";

/**
 * POST /api/jam/[id]/reactions  { id, emoji }
 *
 * A quick reaction ("❤️", "🔥"). The server checks membership and publishes it
 * to the control channel, so it appears on every member's screen at once.
 * Nothing is stored.
 */

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as { id?: unknown; emoji?: unknown };

    if (!isValidJamId(id)) {
      return NextResponse.json({ error: "Unknown party" }, { status: 404 });
    }
    const userId = await resolveUserId(req, body.id);
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }
    if (rateLimited(`jam-react:${id}:${userId}`, 60, 60 * 1000)) {
      return NextResponse.json({ error: "Slow down a moment." }, { status: 429 });
    }

    const outcome = await sendReaction(id, userId, body.emoji);
    if (!outcome.ok) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }
    return NextResponse.json({ reaction: outcome.reaction, allowed: JAM_REACTIONS });
  } catch (err) {
    console.error("API /jam/[id]/reactions POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
