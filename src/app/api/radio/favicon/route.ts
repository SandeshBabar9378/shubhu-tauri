import { NextResponse } from "next/server";
import { rethrowPrerenderSignal } from "@/lib/auth";
import { normalizeFaviconUrl } from "@/lib/radio/normalize";

/**
 * Same-origin proxy for station favicons. Many radio directories block
 * hot-linked images (referrer / CORS checks) or time out slowly from the
 * browser; fetching them here gives a single, cached, reliable image URL.
 *
 * Dead or wrapped favicon URLs are repaired here too: imgproxy-wrapped links
 * are unwrapped to the original image, and stale paths fall back to the
 * site's /favicon.ico or the <link rel="icon"> tag on its homepage.
 */
const ATTEMPT_TIMEOUT_MS = 4500;
const TOTAL_BUDGET_MS = 7500;
const MAX_BYTES = 1_500_000;
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 200;
const BROWSER_HEADERS = {
  Accept: "image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
};

type CachedImage = { body: ArrayBuffer; type: string; at: number };

const cache = new Map<string, CachedImage>();
const failures = new Map<string, number>();

function isAllowedUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function remember(set: Map<string, number>, key: string): void {
  if (set.size >= CACHE_MAX) {
    const oldest = set.keys().next().value;
    if (oldest) set.delete(oldest);
  }
  set.set(key, Date.now());
}

async function fetchImage(url: string, timeoutMs: number): Promise<Omit<CachedImage, "at"> | null> {
  if (timeoutMs <= 0) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(ATTEMPT_TIMEOUT_MS, timeoutMs));
  try {
    const upstream = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: BROWSER_HEADERS,
      cache: "no-store",
    });
    if (!upstream.ok) return null;
    const type = (upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!type.startsWith("image/")) return null;
    const declared = Number(upstream.headers.get("content-length") || 0);
    if (declared > MAX_BYTES) return null;
    const body = await upstream.arrayBuffer();
    if (body.byteLength === 0 || body.byteLength > MAX_BYTES) return null;
    return { body, type };
  } catch (err) {
    rethrowPrerenderSignal(err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchHtml(url: string, timeoutMs: number): Promise<string | null> {
  if (timeoutMs <= 0) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(ATTEMPT_TIMEOUT_MS, timeoutMs));
  try {
    const upstream = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { ...BROWSER_HEADERS, Accept: "text/html,application/xhtml+xml" },
      cache: "no-store",
    });
    if (!upstream.ok) return null;
    const type = (upstream.headers.get("content-type") || "").toLowerCase();
    if (!type.includes("html")) return null;
    return (await upstream.text()).slice(0, 250_000);
  } catch (err) {
    rethrowPrerenderSignal(err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function htmlIconCandidates(html: string, baseUrl: string): string[] {
  const out: string[] = [];
  const linkRe = /<link\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(html)) && out.length < 4) {
    const tag = match[0];
    if (!/rel\s*=\s*["'][^"']*icon[^"']*["']/i.test(tag)) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (!href || href.startsWith("data:")) continue;
    try {
      const abs = new URL(href, baseUrl).toString();
      if (isAllowedUrl(abs) && !out.includes(abs)) out.push(abs);
    } catch {
      // Ignore malformed icon links.
    }
  }
  return out;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const raw = searchParams.get("url") || "";
  if (!isAllowedUrl(raw)) {
    return NextResponse.json({ error: "invalid_url" }, { status: 400 });
  }

  const cached = cache.get(raw);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return new NextResponse(cached.body, {
      status: 200,
      headers: {
        "Content-Type": cached.type,
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
      },
    });
  }

  const failedAt = failures.get(raw);
  if (failedAt && Date.now() - failedAt < NEGATIVE_TTL_MS) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "public, max-age=1800" } });
  }

  const deadline = Date.now() + TOTAL_BUDGET_MS;
  const normalized = normalizeFaviconUrl(raw) || raw;
  const candidates: string[] = [];
  const addCandidate = (url: string | null | undefined) => {
    if (url && isAllowedUrl(url) && !candidates.includes(url)) candidates.push(url);
  };
  addCandidate(normalized);
  addCandidate(raw);

  let base = normalized;
  try {
    const origin = new URL(base).origin;
    addCandidate(`${origin}/favicon.ico`);
    base = `${origin}/`;
  } catch {
    base = normalized;
  }

  let found: Omit<CachedImage, "at"> | null = null;
  for (const candidate of candidates) {
    found = await fetchImage(candidate, deadline - Date.now());
    if (found) break;
  }

  // Last resort: read the site's homepage and use its declared icon.
  if (!found && isAllowedUrl(base) && deadline - Date.now() > 800) {
    const html = await fetchHtml(base, deadline - Date.now());
    if (html) {
      for (const iconUrl of htmlIconCandidates(html, base)) {
        found = await fetchImage(iconUrl, deadline - Date.now());
        if (found) break;
      }
    }
  }

  if (!found) {
    remember(failures, raw);
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "public, max-age=1800" } });
  }

  failures.delete(raw);
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(raw, { ...found, at: Date.now() });

  return new NextResponse(found.body, {
    status: 200,
    headers: {
      "Content-Type": found.type,
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });
}
