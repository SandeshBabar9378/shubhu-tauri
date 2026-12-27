import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";

/**
 * Song counts for playlist cards on a public artist page.
 *
 * Playlists picked through the editor are stored as a snapshot, and older rows
 * have no track count at all — the page then showed "0 songs" for a playlist
 * that clearly has music. This route resolves those gaps: the local library
 * first (saved playlists and Shubhu playlists), then a lightweight YouTube
 * Music header lookup. Results are cached in memory so repeated visits are free.
 */

const BROWSE_URL = "https://music.youtube.com/youtubei/v1/browse";
const REQUEST_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Referer: "https://music.youtube.com/",
  Origin: "https://music.youtube.com",
};
const REQUEST_CONTEXT = {
  client: {
    clientName: "WEB_REMIX",
    clientVersion: "1.20240101.01.00",
    hl: "en",
    gl: "US",
  },
};
const CACHE_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5_000;

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null ? (value as JsonObject) : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function runsText(value: unknown): string {
  return asArray(asObject(value)?.runs)
    .map((run) => asString(asObject(run)?.text))
    .join("")
    .trim();
}

/** Reads "42 songs" / "1,204 tracks" out of a playlist header. */
function countFromBrowse(data: unknown): number {
  const root = asObject(data);
  const contents = asObject(root?.contents);
  const twoColumn = asObject(contents?.twoColumnBrowseResultsRenderer);
  const tabs = asArray(twoColumn?.tabs);
  const tabContent = asObject(asObject(tabs[0])?.tabRenderer)?.content;
  const sectionList = asObject(asObject(tabContent)?.sectionListRenderer);
  const sections = asArray(sectionList?.contents);
  const base = asObject(sections[0]);
  const editableHeader = asObject(base?.musicEditablePlaylistDetailHeaderRenderer);
  const detailHeader = asObject(asObject(editableHeader?.header)?.musicDetailHeaderRenderer);
  const responsiveHeader =
    asObject(base?.musicResponsiveHeaderRenderer) ??
    asObject(asObject(editableHeader?.header)?.musicResponsiveHeaderRenderer);
  const musicHeader = asObject(asObject(root?.header)?.musicHeaderRenderer);
  const header = responsiveHeader || musicHeader;

  const candidates = [
    runsText(asObject(header?.secondSubtitle)),
    runsText(asObject(detailHeader?.secondSubtitle)),
    runsText(asObject(musicHeader?.secondSubtitle)),
  ].join(" ");

  const match = candidates.match(/(\d[\d,]*)\s+(?:tracks?|songs?)/i);
  return match ? Number(match[1].replace(/,/g, "")) || 0 : 0;
}

const countCache = new Map<string, { count: number; at: number }>();

function readCache(id: string): number | null {
  const hit = countCache.get(id);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    countCache.delete(id);
    return null;
  }
  return hit.count;
}

async function youtubeCount(id: string): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(BROWSE_URL, {
      method: "POST",
      headers: REQUEST_HEADERS,
      body: JSON.stringify({ context: REQUEST_CONTEXT, browseId: id.startsWith("VL") ? id : `VL${id}` }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return 0;
    return countFromBrowse(await res.json());
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ counts: {} });
  }

  const raw = Array.isArray(body.ids) ? body.ids : [];
  const ids = Array.from(
    new Set(
      raw
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter((value) => /^[A-Za-z0-9_-]{6,120}$/.test(value)),
    ),
  ).slice(0, 24);

  if (ids.length === 0) return NextResponse.json({ counts: {} });

  const counts: Record<string, number> = {};
  const pending: string[] = [];

  for (const id of ids) {
    const cached = readCache(id);
    if (cached !== null) counts[id] = cached;
    else pending.push(id);
  }

  // Local library counts are instant and authoritative for our own playlists.
  if (pending.length > 0) {
    try {
      const [saved, localPlaylists] = await Promise.all([
        query<{ playlist_id: string; track_count: number }>(
          `SELECT playlist_id, track_count FROM saved_playlists
            WHERE playlist_id = ANY($1::text[])`,
          [pending],
        ),
        query<{ id: string; count: number }>(
          `SELECT p.id, COUNT(ps.id)::int AS count
             FROM playlists p
             LEFT JOIN playlist_songs ps ON ps.playlist_id = p.id
            WHERE p.id = ANY($1::text[])
            GROUP BY p.id`,
          [pending],
        ),
      ]);
      for (const row of localPlaylists) {
        if (row.count > 0) counts[row.id] = row.count;
      }
      for (const row of saved) {
        if (counts[row.playlist_id] === undefined && row.track_count > 0) {
          counts[row.playlist_id] = row.track_count;
        }
      }
    } catch {
      // A missing optional table must not stop the YouTube lookup below.
    }
  }

  const remote = pending.filter((id) => counts[id] === undefined);
  const lookedUp = await Promise.all(
    remote.map(async (id) => ({ id, count: await youtubeCount(id) })),
  );
  for (const { id, count } of lookedUp) {
    if (count > 0) {
      counts[id] = count;
      countCache.set(id, { count, at: Date.now() });
    }
  }

  return NextResponse.json({ counts });
}
