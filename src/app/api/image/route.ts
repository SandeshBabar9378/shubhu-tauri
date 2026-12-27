import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";

const MIN_SIZE = 48;
const MAX_SIZE = 1280;
const MAX_CACHE_ENTRIES = 300;
const FETCH_TIMEOUT_MS = 8000;

interface CachedImage {
  buffer: Buffer;
  contentType: string;
}

const imageCache = new Map<string, CachedImage>();

function getCached(key: string): CachedImage | undefined {
  const hit = imageCache.get(key);
  if (!hit) return undefined;
  // Refresh LRU position
  imageCache.delete(key);
  imageCache.set(key, hit);
  return hit;
}

function setCached(key: string, value: CachedImage): void {
  if (imageCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = imageCache.keys().next().value;
    if (oldestKey !== undefined) imageCache.delete(oldestKey);
  }
  imageCache.set(key, value);
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  // Block private IPv4 ranges (10.x, 172.16-31.x, 192.168.x, 169.254.x)
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

async function fetchUpstreamOnce(url: string, headers: Record<string, string>): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, headers });
    if (res.ok) return res;
    // Fallback for YouTube thumbnails when maxresdefault/sddefault is missing (404)
    if (url.includes("i.ytimg.com/vi/")) {
      const fallbacks = [
        url.replace(/\/(maxresdefault|sddefault)\.(jpg|webp)/, "/hqdefault.jpg"),
        url.replace(/\/(maxresdefault|sddefault|hqdefault)\.(jpg|webp)/, "/mqdefault.jpg"),
      ];
      for (const fallbackUrl of fallbacks) {
        if (fallbackUrl === url) continue;
        const fbRes = await fetch(fallbackUrl, { signal: controller.signal, headers });
        if (fbRes.ok) return fbRes;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchUpstreamImage(url: string): Promise<Response | null> {
  // YouTube's signed pl_c podcast covers 404 unless the request carries
  // music.youtube.com Referer/Origin (verified live: bare fetchers 404,
  // with those headers 200). Only send them to Google image hosts.
  let hostname = "";
  try {
    hostname = new URL(url).hostname;
  } catch {
    hostname = "";
  }
  const isGoogleImageHost =
    hostname === "i.ytimg.com" ||
    hostname.endsWith(".googleusercontent.com") ||
    hostname === "googleusercontent.com";
  const headers: Record<string, string> = {
    "User-Agent": "Mozilla/5.0 (compatible; ShubhuMusic/1.0)",
    Accept: "image/webp,image/avif,image/*,*/*;q=0.8",
  };
  if (isGoogleImageHost) {
    headers.Referer = "https://music.youtube.com/";
    headers.Origin = "https://music.youtube.com";
  }
  // Google image hosts occasionally answer 429/5xx on the first try.
  // Retry twice with a short pause before giving up, so podcast covers do
  // not briefly fall back to the generic placeholder.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = await fetchUpstreamOnce(url, headers);
    if (res) return res;
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
  }
  return null;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const rawUrl = searchParams.get("url")?.trim() || "";
  const rawSize = Number(searchParams.get("size") || "120");
  const rawQuality = Number(searchParams.get("q") || "75");

  if (!rawUrl) {
    return NextResponse.json({ error: "url parameter is required" }, { status: 400 });
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return NextResponse.json({ error: "Invalid url" }, { status: 400 });
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return NextResponse.json({ error: "Unsupported protocol" }, { status: 400 });
  }

  if (isBlockedHostname(parsed.hostname)) {
    return NextResponse.json({ error: "Blocked host" }, { status: 403 });
  }

  const size = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(Number.isFinite(rawSize) ? rawSize : 120)));
  const quality = Math.min(95, Math.max(30, Math.round(Number.isFinite(rawQuality) ? rawQuality : 75)));
  const cacheKey = `${parsed.toString()}|w=${size}|q=${quality}`;

  const cached = getCached(cacheKey);
  if (cached) {
    return new NextResponse(new Uint8Array(cached.buffer), {
      status: 200,
      headers: {
        "Content-Type": cached.contentType,
        "Access-Control-Allow-Origin": "*",
        "Content-Length": String(cached.buffer.byteLength),
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
        "X-Image-Cache": "HIT",
      },
    });
  }

  const upstream = await fetchUpstreamImage(parsed.toString());
  if (!upstream) {
    return NextResponse.json({ error: "Upstream image fetch failed" }, { status: 502 });
  }

  try {
    const inputBuffer = Buffer.from(await upstream.arrayBuffer());
    const outputBuffer = await sharp(inputBuffer)
      .resize({ width: size, withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();

    const entry: CachedImage = {
      buffer: outputBuffer,
      contentType: "image/webp",
    };
    setCached(cacheKey, entry);

    return new NextResponse(new Uint8Array(outputBuffer), {
      status: 200,
      headers: {
        "Content-Type": "image/webp",
        "Access-Control-Allow-Origin": "*",
        "Content-Length": String(outputBuffer.byteLength),
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
        "X-Image-Cache": "MISS",
      },
    });
  } catch {
    return NextResponse.json({ error: "Image processing failed" }, { status: 500 });
  }
}
