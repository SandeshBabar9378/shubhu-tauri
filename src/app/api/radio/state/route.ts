import { NextRequest, NextResponse } from "next/server";
import { rethrowPrerenderSignal, resolveUserId, rateLimited } from "@/lib/auth";
import { emptyRadioState } from "@/lib/radio/types";
import {
  addRadioFavorite,
  getRadioState,
  recordRadioPlayed,
  removeRadioFavorite,
  saveRadioPreferences,
  setRadioFeedback,
} from "@/lib/radio/state";

function bad(error: string, status = 400) {
  return NextResponse.json({ ok: false, error }, { status });
}

/**
 * Radio state for the resolved identity (account session wins, otherwise the
 * guest's device id). GET never writes; POST applies one action and returns
 * the fresh state so the client mirror stays exact.
 */
export async function GET(req: NextRequest) {
  const claimedId = new URL(req.url).searchParams.get("userId");
  try {
    const userId = await resolveUserId(req, claimedId);
    if (!userId) {
      return NextResponse.json({ ok: false, error: "userId required", state: emptyRadioState() }, { status: 200 });
    }
    const state = await getRadioState(userId);
    return NextResponse.json({ ok: true, state, guest: userId.startsWith("device_") });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("[api/radio/state] GET failed:", err);
    return NextResponse.json({ ok: false, error: "radio_state_unavailable" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return bad("invalid_json");
  }
  if (!body || typeof body !== "object") return bad("invalid_body");

  try {
    const userId = await resolveUserId(req, body.userId);
    if (!userId) return bad("userId required");
    if (rateLimited(`radio-state:${userId}`, 240, 60_000)) return bad("rate_limited", 429);

    const action = typeof body.action === "string" ? body.action : "";

    if (action === "save_preferences") {
      const prefs = body.preferences && typeof body.preferences === "object"
        ? (body.preferences as Record<string, unknown>)
        : body;
      await saveRadioPreferences(userId, {
        countryCode: prefs.countryCode,
        state: prefs.state,
        preferredLanguages: prefs.preferredLanguages,
        onboardingComplete: prefs.onboardingComplete,
      });
    } else if (action === "add_favorite") {
      const ok = await addRadioFavorite(userId, body.station);
      if (!ok) return bad("invalid_station");
    } else if (action === "remove_favorite") {
      if (typeof body.stationId !== "string") return bad("stationId required");
      await removeRadioFavorite(userId, body.stationId);
    } else if (action === "record_played") {
      const ok = await recordRadioPlayed(userId, body.station, body.at);
      if (!ok) return bad("invalid_station");
    } else if (action === "set_feedback") {
      if (typeof body.stationId !== "string") return bad("stationId required");
      const verdict = await setRadioFeedback(userId, body.stationId, body.verdict);
      if (verdict === "invalid") return bad("invalid_feedback");
    } else {
      return bad("unknown_action");
    }

    const state = await getRadioState(userId);
    return NextResponse.json({ ok: true, state });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("[api/radio/state] POST failed:", err);
    return NextResponse.json({ ok: false, error: "radio_state_unavailable" }, { status: 500 });
  }
}
