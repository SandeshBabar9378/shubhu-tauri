import { NextRequest, NextResponse } from "next/server";
import { resolveUserId } from "@/lib/auth";
import { isValidJamId } from "@/lib/jam";
import { getMembership, kickMember, leaveJam, listMembers } from "@/lib/jamServer";

/**
 * GET    /api/jam/[id]/members           current member list
 * DELETE /api/jam/[id]/members?userId=…  host removes a guest
 * PATCH  /api/jam/[id]/members           leave the party
 */

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const claimedId = new URL(req.url).searchParams.get("id");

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
    return NextResponse.json({ members: await listMembers(id) });
  } catch (err) {
    console.error("API /jam/[id]/members GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const url = new URL(req.url);
    const target = url.searchParams.get("userId");

    if (!isValidJamId(id)) {
      return NextResponse.json({ error: "Unknown party" }, { status: 404 });
    }
    const userId = await resolveUserId(req, url.searchParams.get("id"));
    if (!userId) {
      return NextResponse.json({ error: "A device id or session is required" }, { status: 401 });
    }
    if (!target) {
      return NextResponse.json({ error: "userId is required" }, { status: 400 });
    }

    const result = await kickMember(id, userId, target);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 403 });
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("API /jam/[id]/members DELETE error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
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

    await leaveJam(id, userId);
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("API /jam/[id]/members PATCH error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
