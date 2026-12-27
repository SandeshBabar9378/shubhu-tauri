import { NextRequest, NextResponse } from "next/server";
import { resolveUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { isValidJamId } from "@/lib/jam";
import { endJam, getMembership, getSnapshot } from "@/lib/jamServer";

/**
 * GET    /api/jam/[id]   the authoritative snapshot for a member
 * DELETE /api/jam/[id]   host ends the party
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

    const membership = await getMembership(id, userId);
    if (!membership || membership.status !== "active") {
      return NextResponse.json({ error: "You are not in this party." }, { status: 403 });
    }

    const snapshot = await getSnapshot(id, userId);
    if (!snapshot || snapshot.status !== "active") {
      return NextResponse.json({ error: "This party has ended." }, { status: 404 });
    }

    return NextResponse.json({ jam: snapshot });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /jam/[id] GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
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

    const result = await endJam(id, userId);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 403 });
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("API /jam/[id] DELETE error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
