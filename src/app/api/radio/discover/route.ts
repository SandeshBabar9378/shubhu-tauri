import { NextRequest, NextResponse } from "next/server";
import { rethrowPrerenderSignal, resolveUserId } from "@/lib/auth";
import { buildRadioDiscovery } from "@/lib/radio/discover";
import { parseLanguageQuery } from "@/lib/radio/options";
import { getRadioState } from "@/lib/radio/state";

/**
 * GET /api/radio/discover
 *
 * Query params (all optional):
 *   userId   guest device id (ignored when a session cookie is present)
 *   country  2-letter country code override
 *   state    state name override (only meaningful for countries with states)
 *   langs    comma-separated language keys override; empty string = none
 *
 * When overrides are omitted the identity's persisted Radio preferences are
 * used. The response shape is described by RadioDiscoveryResponse.
 */
export async function GET(req: NextRequest) {
  const params = new URL(req.url).searchParams;
  const claimedId = params.get("userId");
  try {
    const userId = await resolveUserId(req, claimedId);
    const state = userId ? await getRadioState(userId) : null;

    const countryParam = params.get("country");
    const stateParam = params.has("state") ? params.get("state") : undefined;
    const langsParam = params.has("langs") ? parseLanguageQuery(params.get("langs")) : undefined;

    const discovery = await buildRadioDiscovery({
      userId,
      state,
      query: {
        countryCode: countryParam || undefined,
        state: stateParam === undefined ? undefined : stateParam,
        languages: langsParam,
      },
    });

    return NextResponse.json(discovery, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("[api/radio/discover] failed:", err);
    return NextResponse.json({ ok: false, error: "radio_discovery_failed" }, { status: 500 });
  }
}
