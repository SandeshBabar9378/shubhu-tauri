import { NextRequest, NextResponse } from "next/server";
import { getSessionUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { normaliseDeviceId } from "@/lib/connect";
import { takePendingCommands } from "@/lib/connectServer";

/** GET /api/connect/commands?deviceId=… → commands waiting for this device. */
export async function GET(req: NextRequest) {
  try {
    const userId = await getSessionUserId(req);
    const deviceId = normaliseDeviceId(new URL(req.url).searchParams.get("deviceId"));
    if (!userId) return NextResponse.json({ commands: [] });
    if (!deviceId) return NextResponse.json({ error: "Unknown device" }, { status: 400 });

    const commands = await takePendingCommands(userId, deviceId);
    return NextResponse.json({ commands });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /connect/commands GET error:", err);
    return NextResponse.json({ commands: [] }, { status: 500 });
  }
}
