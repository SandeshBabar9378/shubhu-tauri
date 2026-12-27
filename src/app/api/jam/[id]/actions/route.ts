import { NextRequest, NextResponse } from "next/server";
import { rateLimited, resolveUserId } from "@/lib/auth";
import { isValidJamId, normaliseJamAction } from "@/lib/jam";
import { applyJamAction } from "@/lib/jamServer";

/**
 * POST /api/jam/[id]/actions  { ...JamAction }
 *
 * The only way any member changes playback or the queue. The server serialises
 * the action on the jam row, applies it, bumps `version` and publishes the
 * committed result over Ably. Actions that arrive against a stale version are
 * rejected with the current state so the client can re-sync instead of
 * clobbering somebody else's change.
 */

const ACTION_LIMIT = 25;
const ACTION_WINDOW_MS = 5000;

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    if (!isValidJamId(id)) {
      return NextResponse.json({ error: "Unknown party" }, { status: 404 });
    }

    const userId = await resolveUserId(req, body.id);
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }

    if (rateLimited(`jam-action:${id}:${userId}`, ACTION_LIMIT, ACTION_WINDOW_MS)) {
      return NextResponse.json({ error: "Slow down a moment." }, { status: 429 });
    }

    const parsed = normaliseJamAction(body);
    if (!("action" in parsed)) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    const outcome = await applyJamAction(id, userId, parsed.action);
    if (outcome.ok) {
      return NextResponse.json({ state: outcome.patch });
    }
    if (outcome.code === "conflict") {
      return NextResponse.json({ state: outcome.patch, conflict: true }, { status: 409 });
    }
    const status = outcome.code === "not_found" ? 404 : outcome.code === "ended" ? 410 : 403;
    return NextResponse.json({ error: outcome.error }, { status });
  } catch (err) {
    console.error("API /jam/[id]/actions POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
