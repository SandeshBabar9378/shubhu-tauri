import { NextRequest, NextResponse } from "next/server";
import { rateLimited, resolveUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { isValidJamId, normaliseJamMessage } from "@/lib/jam";
import { addMessage, getMembership, getSnapshot } from "@/lib/jamServer";

/**
 * GET  /api/jam/[id]/messages   recent chat history
 * POST /api/jam/[id]/messages   send a message (persisted, then broadcast)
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
    if (!snapshot) {
      return NextResponse.json({ error: "This party no longer exists." }, { status: 404 });
    }
    return NextResponse.json({ messages: snapshot.messages });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /jam/[id]/messages GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as { id?: unknown; body?: unknown };

    if (!isValidJamId(id)) {
      return NextResponse.json({ error: "Unknown party" }, { status: 404 });
    }
    const userId = await resolveUserId(req, body.id);
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }
    if (rateLimited(`jam-chat:${id}:${userId}`, 6, 10 * 1000)) {
      return NextResponse.json({ error: "Slow down a moment." }, { status: 429 });
    }

    const text = normaliseJamMessage(body.body);
    if (!text) {
      return NextResponse.json({ error: "Say something first." }, { status: 400 });
    }

    const message = await addMessage(id, userId, text);
    if (!message) {
      return NextResponse.json({ error: "You are not in this party." }, { status: 403 });
    }
    return NextResponse.json({ message });
  } catch (err) {
    console.error("API /jam/[id]/messages POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
