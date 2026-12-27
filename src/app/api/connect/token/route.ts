import { NextRequest, NextResponse } from "next/server";
import { getSessionUserId, rethrowPrerenderSignal } from "@/lib/auth";
import { createConnectToken, isConnectRealtimeConfigured } from "@/lib/connectServer";

/** POST /api/connect/token → subscribe-only Ably token for this account. */
export async function POST(req: NextRequest) {
  try {
    const userId = await getSessionUserId(req);
    if (!userId) {
      return NextResponse.json({ error: "A session is required" }, { status: 401 });
    }
    if (!isConnectRealtimeConfigured()) {
      return NextResponse.json({ tokenRequest: null, live: false });
    }
    const tokenRequest = await createConnectToken(userId);
    if (!tokenRequest) {
      return NextResponse.json({ tokenRequest: null, live: false });
    }
    return NextResponse.json({ tokenRequest, live: true });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /connect/token POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
