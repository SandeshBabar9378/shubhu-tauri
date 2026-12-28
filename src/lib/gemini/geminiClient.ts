/**
 * Central Gemini provider selection for all browser features.
 *
 * Default: the app's shared server-side Gemini configuration. The shared key
 * never reaches the browser.
 * Custom: the user's own API key, stored in platform secure storage when
 * available. It is sent to the backend only for the current request in a
 * header, never in a URL and never written to localStorage.
 */

export type GeminiProviderId = "default" | "custom";

export const GEMINI_PROVIDER_STORAGE_KEY = "shubhu_gemini_provider_v1";
const SECURE_SECRET_NAME = "shubhu_gemini_api_key";
export const GEMINI_KEY_HEADER = "x-shubhu-gemini-key";
export const GEMINI_PROVIDER_HEADER = "x-shubhu-gemini-provider";

export interface GeminiKeyErrorInfo {
  code: "missing_custom_key";
  message: string;
}

export class GeminiKeyError extends Error {
  code: "missing_custom_key";
  constructor(message: string) {
    super(message);
    this.name = "GeminiKeyError";
    this.code = "missing_custom_key";
  }
}

interface NativeSecureStorageBridge {
  secureSetSecret?(name: string, value: string): string;
  secureGetSecret?(name: string): string;
  secureDeleteSecret?(name: string): string;
}

function getBridge(): NativeSecureStorageBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { ShubhuNative?: NativeSecureStorageBridge }).ShubhuNative;
  if (!bridge) return null;
  if (
    typeof bridge.secureSetSecret !== "function" ||
    typeof bridge.secureGetSecret !== "function" ||
    typeof bridge.secureDeleteSecret !== "function"
  ) {
    return null;
  }
  return bridge;
}

/** True when the current platform can persist the key in secure storage. */
export function hasSecureGeminiStorage(): boolean {
  return getBridge() !== null;
}

let sessionKey: string | null = null;
let loaded = false;
let loadPromise: Promise<void> | null = null;

export function getGeminiProvider(): GeminiProviderId {
  if (typeof window === "undefined") return "default";
  try {
    return window.localStorage.getItem(GEMINI_PROVIDER_STORAGE_KEY) === "custom" ? "custom" : "default";
  } catch {
    return "default";
  }
}

export function setGeminiProvider(provider: GeminiProviderId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(GEMINI_PROVIDER_STORAGE_KEY, provider === "custom" ? "custom" : "default");
  } catch {
    // Preference cannot be saved; the in-memory provider still applies via events.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("shubhu-gemini-provider-change"));
  }
}

function parseNativeResult(raw: string): { ok: boolean; value?: string; error?: string } {
  try {
    const parsed = JSON.parse(raw) as { ok?: boolean; value?: string; error?: string };
    return { ok: parsed.ok === true, value: typeof parsed.value === "string" ? parsed.value : undefined, error: parsed.error };
  } catch {
    return { ok: false, error: "Invalid secure storage response" };
  }
}

/** Loads the custom key from secure storage into memory once. */
export function ensureGeminiKeyLoaded(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const bridge = getBridge();
    if (bridge) {
      try {
        const parsed = parseNativeResult(bridge.secureGetSecret!(SECURE_SECRET_NAME));
        if (parsed.ok && parsed.value) sessionKey = parsed.value;
      } catch {
        // Secure storage is unavailable; custom key stays unset.
      }
    }
    loaded = true;
  })();
  return loadPromise;
}

export function getCachedCustomKey(): string | null {
  return sessionKey;
}

export function setSessionCustomKey(key: string): void {
  sessionKey = key.trim() || null;
}

export interface SaveKeyResult {
  ok: boolean;
  persisted: boolean;
  error?: string;
}

/**
 * Saves the key. On platforms with secure storage it persists across restarts;
 * otherwise it is kept in memory for this session only and the caller is told
 * that persistence is unavailable (no insecure storage fallback).
 */
export async function saveCustomGeminiKey(rawKey: string): Promise<SaveKeyResult> {
  const key = rawKey.trim();
  if (!key) return { ok: false, persisted: false, error: "Enter a Gemini API key." };
  await ensureGeminiKeyLoaded();
  const bridge = getBridge();
  if (!bridge) {
    sessionKey = key;
    return { ok: true, persisted: false, error: "secure_storage_unavailable" };
  }
  try {
    const parsed = parseNativeResult(bridge.secureSetSecret!(SECURE_SECRET_NAME, key));
    if (!parsed.ok) return { ok: false, persisted: false, error: parsed.error || "Secure storage could not save the key." };
    const verify = parseNativeResult(bridge.secureGetSecret!(SECURE_SECRET_NAME));
    if (!verify.ok || verify.value !== key) {
      return { ok: false, persisted: false, error: "Secure storage could not verify the saved key." };
    }
    sessionKey = key;
    return { ok: true, persisted: true };
  } catch {
    return { ok: false, persisted: false, error: "Secure storage could not save the key." };
  }
}

export async function removeCustomGeminiKey(): Promise<{ ok: boolean; error?: string }> {
  await ensureGeminiKeyLoaded();
  sessionKey = null;
  const bridge = getBridge();
  if (!bridge) return { ok: true };
  try {
    const parsed = parseNativeResult(bridge.secureDeleteSecret!(SECURE_SECRET_NAME));
    return { ok: parsed.ok, error: parsed.error };
  } catch {
    return { ok: false, error: "Secure storage could not remove the key." };
  }
}

export async function loadStoredCustomKey(): Promise<string | null> {
  await ensureGeminiKeyLoaded();
  return sessionKey;
}

/** Request headers for the selected provider. Empty for the shared provider. */
export function getGeminiRequestHeaders(): Record<string, string> {
  if (getGeminiProvider() !== "custom") return {};
  const headers: Record<string, string> = { [GEMINI_PROVIDER_HEADER]: "custom" };
  if (sessionKey) headers[GEMINI_KEY_HEADER] = sessionKey;
  return headers;
}

/** Adds the selected provider headers. Custom mode never calls the shared API. */
export async function withGeminiHeaders(init: RequestInit = {}): Promise<RequestInit> {
  await ensureGeminiKeyLoaded();
  const provider = getGeminiProvider();
  if (provider === "custom" && !sessionKey) {
    throw new GeminiKeyError("Add your Gemini API key in Settings → AI Assistant, or switch to Shubhu's default API.");
  }
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(getGeminiRequestHeaders())) headers.set(name, value);
  return { ...init, headers };
}

/** fetch() for Gemini-powered backend routes with central provider routing. */
export async function geminiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const withHeaders = await withGeminiHeaders(init);
  return fetch(input, withHeaders);
}

export interface GeminiErrorBody {
  error?: string;
  code?: string;
  message?: string;
}

/** Human-readable message for a Gemini error code from the backend. */
export function geminiErrorMessage(code: string | undefined, fallback?: string): string {
  switch (code) {
    case "missing_custom_key":
      return "Add your Gemini API key in Settings → AI Assistant.";
    case "invalid_key":
      return "Your Gemini API key is not valid. Check the key and try again.";
    case "quota_exceeded":
      return "Gemini quota is finished for this key. Try later or use another key.";
    case "rate_limited":
      return "Too many Gemini requests. Wait a moment and try again.";
    case "timeout":
      return "Gemini took too long to answer. Try again.";
    case "unavailable":
      return "Gemini is not available right now. Try again later.";
    case "missing_shared_key":
      return "Shubhu's AI service is not configured. Add your own Gemini key in Settings → AI Assistant.";
    default:
      return fallback || "The AI request failed.";
  }
}
