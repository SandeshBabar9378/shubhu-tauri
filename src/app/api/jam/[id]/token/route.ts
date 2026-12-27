import { NextRequest, NextResponse } from "next/server";
import { resolveUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { isValidJamId } from "@/lib/jam";
import { createJamToken, isRealtimeConfigured } from "@/lib/jamServer";

/**
 * POST /api/jam/[id]/token  → an Ably TokenRequest scoped to one party.
 *
 * Every member, host included, receives subscribe-only capabilities. Mutations
 * go through /actions, never through the socket, so a token cannot be used to
 * forge playback, chat or control events.
 */

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as { id?: unknown };

    if (!isValidJamId(id)) {
      return NextResponse.json({ error: "Unknown party" }, { status: 404 });
    }
    if (!isRealtimeConfigured()) {
      return NextResponse.json(
        { error: "Listening parties are not configured on this server." },
        { status: 503 },
      );
    }

    const userId = await resolveUserId(req, body.id);
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }

    const tokenRequest = await createJamToken(id, userId);
    if (!tokenRequest) {
      return NextResponse.json({ error: "You are not in this party." }, { status: 403 });
    }

    return NextResponse.json({ tokenRequest });
  } catch (err) {
    console.error("API /jam/[id]/token POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
