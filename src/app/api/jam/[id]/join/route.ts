import { NextRequest, NextResponse } from "next/server";
import { resolveUserId } from "@/lib/auth";
import { isValidJamId } from "@/lib/jam";
import { joinAttemptLimit, joinMissLimit, readJoinBody } from "@/lib/jamHttp";
import { ensureProfile, getSnapshot, joinJam } from "@/lib/jamServer";

/**
 * POST /api/jam/[id]/join  { code, displayName, id? }
 *
 * The same join as /api/jam/join, but for a caller that already knows which
 * party it is aiming at (an invite link). The code still has to match.
 */

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    const limited = joinAttemptLimit(req);
    if (limited) return limited;

    if (!isValidJamId(id)) {
      return NextResponse.json({ error: "That room code is wrong or has expired." }, { status: 404 });
    }

    const userId = await resolveUserId(req, body.id);
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }

    const parsed = readJoinBody(body);
    if (!parsed.ok) return joinMissLimit(req);

    const profile = await ensureProfile(userId);
    const outcome = await joinJam({
      code: parsed.body.code,
      userId,
      displayName: parsed.body.displayName,
      avatar: profile.avatar,
    });

    if (!outcome.ok) {
      if (outcome.status === 404) return joinMissLimit(req);
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }
    if (outcome.jamId !== id) {
      return NextResponse.json({ error: "That room code is wrong or has expired." }, { status: 404 });
    }

    const snapshot = await getSnapshot(outcome.jamId, userId);
    return NextResponse.json({ jam: snapshot, member: outcome.member });
  } catch (err) {
    console.error("API /jam/[id]/join POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
