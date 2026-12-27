import { NextRequest, NextResponse } from "next/server";
import { rethrowPrerenderSignal } from "@/lib/auth";
import { searchRadioStations } from "@/lib/radio/search";

/**
 * GET /api/radio/search?q=<text>
 *
 * Searches all stations (catalog + every country on Radio Browser). The
 * user's active page filters are ignored by design.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q") || "";
  try {
    const stations = await searchRadioStations(q);
    return NextResponse.json(
      { query: q, stations },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("[api/radio/search] failed:", err);
    return NextResponse.json({ ok: false, error: "radio_search_failed" }, { status: 500 });
  }
}
