import { NextRequest, NextResponse } from "next/server";
import { resolveUserId } from "@/lib/auth";
import {
  joinAttemptLimit,
  joinMissLimit,
  readJoinBody,
} from "@/lib/jamHttp";
import { ensureProfile, getSnapshot, joinJam } from "@/lib/jamServer";

/**
 * POST /api/jam/join  { code, displayName, id? }
 *
 * The normal join path: the guest only knows a code, so the server locates the
 * party itself. Codes are unique across active parties, so a lookup is a single
 * indexed read guarded by the shared join throttles.
 */

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    const limited = joinAttemptLimit(req);
    if (limited) return limited;

    const userId = await resolveUserId(req, body.id);
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }

    const parsed = readJoinBody(body);
    if (!parsed.ok) {
      // A well-formed body with a dead code still counts as a miss.
      return joinMissLimit(req);
    }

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

    const snapshot = await getSnapshot(outcome.jamId, userId);
    return NextResponse.json({ jam: snapshot, member: outcome.member });
  } catch (err) {
    console.error("API /jam/join POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
