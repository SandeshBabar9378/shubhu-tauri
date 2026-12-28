/**
 * Central server-side Gemini gateway.
 *
 * - Default provider uses process.env.GEMINI_API_KEY (never exposed to clients).
 * - Custom provider reads the key from the per-request header only, never
 *   stores it, and never falls back to the shared key.
 * - Shared usage is rate limited per client and identical requests are
 *   deduplicated and cached briefly.
 * - API keys are never logged and never placed in URLs.
 */

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

export type GeminiKeySource = "shared" | "custom";

export type GeminiErrorCode =
  | "missing_custom_key"
  | "missing_shared_key"
  | "invalid_key"
  | "quota_exceeded"
  | "rate_limited"
  | "timeout"
  | "unavailable"
  | "bad_response";

export interface GeminiKeyConfig {
  key: string | null;
  source: GeminiKeySource;
  error?: "missing_custom_key" | "missing_shared_key";
}

export function resolveGeminiKey(req?: Request): GeminiKeyConfig {
  const headers = req?.headers;
  const declaredProvider = headers?.get("x-shubhu-gemini-provider")?.trim().toLowerCase();
  const customKey = headers?.get("x-shubhu-gemini-key")?.trim();
  if (declaredProvider === "custom" || customKey) {
    if (!customKey) return { key: null, source: "custom", error: "missing_custom_key" };
    return { key: customKey, source: "custom" };
  }
  const shared = process.env.GEMINI_API_KEY?.trim();
  if (!shared) return { key: null, source: "shared", error: "missing_shared_key" };
  return { key: shared, source: "shared" };
}

export const GEMINI_ERROR_STATUS: Record<GeminiErrorCode, number> = {
  missing_custom_key: 400,
  missing_shared_key: 503,
  invalid_key: 401,
  quota_exceeded: 429,
  rate_limited: 429,
  timeout: 504,
  unavailable: 502,
  bad_response: 502,
};

export const GEMINI_ERROR_MESSAGES: Record<GeminiErrorCode, string> = {
  missing_custom_key: "Add your Gemini API key in Settings → AI Assistant.",
  missing_shared_key: "Shubhu's AI service is not configured. Add your own Gemini key in Settings → AI Assistant.",
  invalid_key: "The Gemini API key is not valid.",
  quota_exceeded: "Gemini quota is finished for this key.",
  rate_limited: "Too many Gemini requests. Wait a moment and try again.",
  timeout: "Gemini took too long to answer.",
  unavailable: "Gemini is not available right now.",
  bad_response: "Gemini returned an invalid response.",
};

// ─── Shared usage rate limiting ─────────────────────────────────────────────

const RATE_WINDOW_MS = 60_000;
const SHARED_REQUESTS_PER_WINDOW = 40;
const MAX_RATE_KEYS = 2000;
const rateBuckets = new Map<string, number[]>();

function clientKey(req?: Request): string {
  const headers = req?.headers;
  const forwarded = headers?.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers?.get("x-real-ip")?.trim() || "local";
}

function checkSharedRateLimit(req?: Request): boolean {
  const now = Date.now();
  const key = clientKey(req);
  const bucket = (rateBuckets.get(key) ?? []).filter((at) => now - at < RATE_WINDOW_MS);
  if (bucket.length >= SHARED_REQUESTS_PER_WINDOW) {
    rateBuckets.set(key, bucket);
    return false;
  }
  bucket.push(now);
  rateBuckets.set(key, bucket);
  if (rateBuckets.size > MAX_RATE_KEYS) {
    const oldest = rateBuckets.keys().next().value;
    if (oldest !== undefined) rateBuckets.delete(oldest);
  }
  return true;
}

// ─── Response cache + in-flight deduplication ──────────────────────────────

interface CachedGeminiResponse {
  expiresAt: number;
  text: string;
  status: number;
}

const MAX_CACHE_ENTRIES = 300;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const responseCache = new Map<string, CachedGeminiResponse>();
const inFlight = new Map<string, Promise<GeminiCallResult>>();

function requestHash(model: string, body: unknown): string {
  return createHash("sha256").update(model).update("\n").update(JSON.stringify(body)).digest("hex");
}

function pruneCache(): void {
  if (responseCache.size <= MAX_CACHE_ENTRIES) return;
  const now = Date.now();
  for (const [key, entry] of responseCache) {
    if (entry.expiresAt <= now) responseCache.delete(key);
  }
  while (responseCache.size > MAX_CACHE_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    if (oldest === undefined) break;
    responseCache.delete(oldest);
  }
}

// ─── Gemini call ────────────────────────────────────────────────────────────

export interface GeminiCallOptions {
  req?: Request;
  /** JSON request body without the model name (contents, generationConfig, …). */
  body: Record<string, unknown>;
  models: string[];
  timeoutMs?: number;
  cacheTtlMs?: number;
}

export type GeminiCallResult =
  | { ok: true; text: string; status: number; keySource: GeminiKeySource; model: string }
  | { ok: false; status: number; code: GeminiErrorCode; message: string; keySource: GeminiKeySource };

interface RawGeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  error?: { code?: number; message?: string; status?: string };
}

function classifyUpstreamError(status: number, rawBody: string): GeminiErrorCode {
  const text = rawBody.toLowerCase();
  if (
    status === 401 ||
    status === 403 ||
    text.includes("api_key_invalid") ||
    text.includes("api key not valid") ||
    text.includes("invalid api key") ||
    (status === 400 && text.includes("api key"))
  ) {
    return "invalid_key";
  }
  if (status === 429) {
    if (text.includes("resource_exhausted") || text.includes("quota")) return "quota_exceeded";
    return "rate_limited";
  }
  if (status === 504 || status === 408) return "timeout";
  if (status >= 500) return "unavailable";
  return "bad_response";
}

async function performGeminiCall(
  opts: GeminiCallOptions,
  keyConfig: GeminiKeyConfig,
): Promise<GeminiCallResult> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  let lastCode: GeminiErrorCode = "unavailable";
  let lastStatus = 502;
  const apiKey = keyConfig.key!;

  for (const model of opts.models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(opts.body),
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      if (!res.ok) {
        const raw = await res.text().catch(() => "");
        lastStatus = res.status;
        let code = classifyUpstreamError(res.status, raw);
        // Unknown model -> try the next configured model.
        if (res.status === 404 && opts.models.length > 1) {
          lastCode = "unavailable";
          continue;
        }
        // Invalid key or quota failure will fail the same way on every model.
        if (code === "invalid_key" || code === "quota_exceeded") {
          return {
            ok: false,
            status: GEMINI_ERROR_STATUS[code],
            code,
            message: GEMINI_ERROR_MESSAGES[code],
            keySource: keyConfig.source,
          };
        }
        lastCode = code;
        continue;
      }
      const data = (await res.json()) as RawGeminiResponse;
      const text = data?.candidates?.[0]?.content?.parts
        ?.map((part) => part.text ?? "")
        .join("")
        .trim();
      if (!text) {
        // Safety filters can return no text; try the next model.
        lastCode = "bad_response";
        lastStatus = 200;
        continue;
      }
      return { ok: true, text, status: res.status, keySource: keyConfig.source, model };
    } catch (error) {
      const isTimeout =
        error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
      lastCode = isTimeout ? "timeout" : "unavailable";
      lastStatus = isTimeout ? 504 : 502;
    }
  }

  return {
    ok: false,
    status: GEMINI_ERROR_STATUS[lastCode] ?? lastStatus,
    code: lastCode,
    message: GEMINI_ERROR_MESSAGES[lastCode] ?? GEMINI_ERROR_MESSAGES.unavailable,
    keySource: keyConfig.source,
  };
}

export async function callGemini(opts: GeminiCallOptions): Promise<GeminiCallResult> {
  const keyConfig = resolveGeminiKey(opts.req);
  if (!keyConfig.key) {
    const code: GeminiErrorCode = keyConfig.error ?? "missing_shared_key";
    return {
      ok: false,
      status: GEMINI_ERROR_STATUS[code],
      code,
      message: GEMINI_ERROR_MESSAGES[code],
      keySource: keyConfig.source,
    };
  }

  if (keyConfig.source === "shared" && !checkSharedRateLimit(opts.req)) {
    return {
      ok: false,
      status: 429,
      code: "rate_limited",
      message: GEMINI_ERROR_MESSAGES.rate_limited,
      keySource: "shared",
    };
  }

  // Cache/dedupe identical requests. The cache key never contains the API key.
  const ttl = opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const hash = requestHash(opts.models[0], opts.body);
  const cacheKey = `${keyConfig.source}:${hash}`;
  if (ttl > 0) {
    const cached = responseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ok: true, text: cached.text, status: cached.status, keySource: keyConfig.source, model: opts.models[0] };
    }
    if (cached) responseCache.delete(cacheKey);
  }

  const pendingKey = `${keyConfig.source}:${hash}`;
  const pending = inFlight.get(pendingKey);
  if (pending) return pending;

  const work = performGeminiCall(opts, keyConfig).then((result) => {
    if (result.ok && ttl > 0) {
      responseCache.set(cacheKey, {
        expiresAt: Date.now() + ttl,
        text: result.text,
        status: result.status,
      });
      pruneCache();
    }
    return result;
  });
  inFlight.set(pendingKey, work);
  void work.finally(() => {
    inFlight.delete(pendingKey);
  });
  return work;
}

/** Parses a Gemini JSON array response, tolerating markdown fences. */
export function parseJsonArrayText(raw: string): unknown[] | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  try {
    const parsed: unknown = JSON.parse(cleaned);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Parses a Gemini JSON object response, tolerating markdown fences. */
export function parseJsonObjectText(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  try {
    const parsed: unknown = JSON.parse(cleaned);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function geminiErrorResponse(result: Extract<GeminiCallResult, { ok: false }>): NextResponse {
  return NextResponse.json(
    { error: result.code, code: result.code, message: result.message },
    { status: result.status },
  );
}

/** Test a custom key with a minimal supported Gemini request. */
export async function testGeminiKey(
  req: Request,
  models: string[] = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash"],
): Promise<GeminiCallResult> {
  return callGemini({
    req,
    models,
    timeoutMs: 12_000,
    cacheTtlMs: 0,
    body: {
      contents: [{ parts: [{ text: "Reply with the single word OK." }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 8 },
    },
  });
}
