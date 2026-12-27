/**
 * Reads a public playlist link and returns its songs.
 * Matching to our catalogue happens in the client (one /api/search call per
 * song, batched), so a 50-song import can show live progress.
 */

import { NextRequest, NextResponse } from "next/server";
import { readPlaylist } from "@/lib/playlistImport";
import { clientIp, rateLimited } from "@/lib/auth";

/**
 * One import fetches a remote page and can start 50+ catalogue searches, so
 * each address gets a small budget. A double click still fits.
 */
const IMPORT_LIMIT = 10;
const IMPORT_WINDOW_MS = 60_000;

export async function POST(req: NextRequest) {
  if (rateLimited(`import-playlist:${clientIp(req)}`, IMPORT_LIMIT, IMPORT_WINDOW_MS)) {
    return NextResponse.json(
      { error: "Too many imports. Wait a minute and try again." },
      { status: 429 },
    );
  }

  let input = "";
  try {
    const body = (await req.json()) as { input?: string };
    input = (body.input ?? "").trim();
  } catch {
    input = "";
  }
  if (!input) {
    return NextResponse.json({ error: "Paste a playlist link or a song list." }, { status: 400 });
  }

  try {
    const result = await readPlaylist(input);
    console.log(`[api/import-playlist] source=${result.source} songs=${result.songs.length}`);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Import failed";
    console.error("[api/import-playlist] error:", message);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
