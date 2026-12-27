import { NextRequest, NextResponse } from "next/server";
import { rethrowPrerenderSignal } from "@/lib/auth";

/**
 * Same-origin HLS relay for official broadcasters whose CDNs don't send CORS
 * headers (e.g. AIR's CloudFront distribution). Strictly limited to an
 * allowlist of known official/curated hosts; never a general proxy.
 *
 *   GET /api/radio/stream?url=<encoded https url>
 *
 * Playlists (.m3u8) are rewritten so every segment/key URI also goes through
 * this route. Media segments are piped straight through with Range support.
 */

const ALLOWED_HOSTS = new Set([
  "d3r9rhourdc02u.cloudfront.net", // Prasar Bharati / AIR official directory
  "feeds.intoday.in", // Aaj Tak official HLS
  "air.pc.cdn.bitgravity.com", // AIR push streams
  "airhlspush.pc.cdn.bitgravity.com",
  "radio.wavespb.com", // Akashvani / AIR HLS
]);

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Range, Content-Type",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Content-Type",
};

function errorJson(error: string, status: number) {
  return NextResponse.json({ ok: false, error }, { status, headers: CORS_HEADERS });
}

function parseAllowed(raw: string | null): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    if (url.port && url.port !== "443") return null;
    if (!ALLOWED_HOSTS.has(url.hostname.toLowerCase())) return null;
    return url;
  } catch {
    return null;
  }
}

function proxied(absolute: string): string {
  return `/api/radio/stream?url=${encodeURIComponent(absolute)}`;
}

function rewritePlaylist(text: string, baseUrl: string): string {
  const base = new URL(baseUrl);
  const resolve = (ref: string): string | null => {
    try {
      const abs = new URL(ref, base);
      if (abs.protocol !== "https:") return null;
      return abs.toString();
    } catch {
      return null;
    }
  };
  const route = (ref: string): string => {
    const abs = resolve(ref);
    if (!abs) return ref;
    const parsed = new URL(abs);
    if (ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) return proxied(abs);
    return abs;
  };
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (_m, ref: string) => `URI="${route(ref)}"`);
      }
      return route(trimmed);
    })
    .join("\n");
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req: NextRequest) {
  const raw = new URL(req.url).searchParams.get("url");
  const target = parseAllowed(raw);
  if (!target) return errorJson("stream_not_allowed", 400);

  try {
    const range = req.headers.get("range");
    const upstream = await fetch(target.toString(), {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "ShubhuRadio/1.0 (HLS relay)",
        Accept: "*/*",
        ...(range ? { Range: range } : {}),
      },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    if (!upstream.ok && upstream.status !== 206) {
      return errorJson("upstream_unavailable", 502);
    }
    const finalUrl = upstream.url && upstream.url.startsWith("https://") ? upstream.url : target.toString();
    const contentType = (upstream.headers.get("content-type") || "").toLowerCase();
    const looksPlaylist = /mpegurl|m3u8/.test(contentType) || /\.m3u8$/i.test(target.pathname);

    if (looksPlaylist) {
      const text = await upstream.text();
      if (!text.trimStart().startsWith("#EXTM3U")) {
        return errorJson("invalid_playlist", 502);
      }
      const rewritten = rewritePlaylist(text, finalUrl);
      return new NextResponse(rewritten, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    const headers: Record<string, string> = {
      ...CORS_HEADERS,
      "Content-Type": upstream.headers.get("content-type") || "application/octet-stream",
      "Cache-Control": "no-store",
    };
    const len = upstream.headers.get("content-length");
    if (len) headers["Content-Length"] = len;
    const cr = upstream.headers.get("content-range");
    if (cr) headers["Content-Range"] = cr;
    const ar = upstream.headers.get("accept-ranges");
    if (ar) headers["Accept-Ranges"] = ar;

    return new NextResponse(upstream.body, {
      status: upstream.status === 206 ? 206 : 200,
      headers,
    });
  } catch (err) {
    rethrowPrerenderSignal(err);
    return errorJson("stream_proxy_failed", 502);
  }
}
