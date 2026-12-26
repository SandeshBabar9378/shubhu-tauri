import { NextRequest, NextResponse } from "next/server";
import { clientIp, rateLimited } from "@/lib/auth";
import { normaliseDisplayName, normaliseRoomCode } from "@/lib/jam";

/**
 * Shared plumbing for the two join entry points:
 *   POST /api/jam/join            by code alone (the UI's normal path)
 *   POST /api/jam/[id]/join       by code inside a known party
 *
 * A room code is a join code, not a credential, so two independent throttles
 * guard the lookup: a hard cap on attempts from one address, and a slower
 * failure budget that only bites once somebody is actually guessing.
 */

export const JOIN_ATTEMPTS = 12;
export const JOIN_WINDOW_MS = 5 * 60 * 1000;
export const JOIN_FAILURES = 6;
export const JOIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;

/** Client IP for logging/throttling; never returned to the caller. */
export function joinIp(req: NextRequest): string {
  return clientIp(req);
}

/** Null means "go ahead"; otherwise this response should be returned as-is. */
export function joinAttemptLimit(req: NextRequest): NextResponse | null {
  if (rateLimited(`jam-join:${joinIp(req)}`, JOIN_ATTEMPTS, JOIN_WINDOW_MS)) {
    return NextResponse.json(
      { error: "Too many join attempts. Try again in a few minutes." },
      { status: 429 },
    );
  }
  return null;
}

/** Counts one failed guess and locks the address out when the budget is spent. */
export function joinMissLimit(req: NextRequest): NextResponse {
  if (rateLimited(`jam-join-miss:${joinIp(req)}`, JOIN_FAILURES, JOIN_FAILURE_WINDOW_MS)) {
    return NextResponse.json(
      { error: "Too many incorrect codes. Try again later." },
      { status: 429 },
    );
  }
  return NextResponse.json({ error: "That room code is wrong or has expired." }, { status: 404 });
}

export type JoinBody = {
  code: string;
  displayName: string;
};

/** Validates the public part of a join request. */
export function readJoinBody(raw: unknown):
  | { ok: true; body: JoinBody }
  | { ok: false; response: NextResponse } {
  const input = (raw ?? {}) as { code?: unknown; displayName?: unknown };

  const code = normaliseRoomCode(input.code);
  if (!code) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Enter the six-digit party code." },
        { status: 400 },
      ),
    };
  }

  const displayName = normaliseDisplayName(input.displayName);
  if (!displayName) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Enter a name of at least 2 characters." },
        { status: 400 },
      ),
    };
  }

  return { ok: true, body: { code, displayName } };
}
