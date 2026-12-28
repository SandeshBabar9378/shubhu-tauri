import { buildFallbackTranscripts, isValidTranscriptList } from "@/lib/transcript";
import { geminiErrorMessage, GeminiKeyError, geminiFetch } from "@/lib/gemini/geminiClient";

/**
 * Shared client helpers for the Roman transcript feature.
 *
 * These deliberately use the exact same endpoint and cache key as the
 * full-screen (laptop) lyrics view, so a transcript fetched in one place is
 * immediately available in the other. Original lyrics and Roman transcripts are
 * cached separately. The request goes through the central Gemini provider
 * helper so a custom key is used consistently and never silently replaced by
 * the shared API.
 */
const cacheKey = (songId: string) => `lyrics-roman-v2_${songId}`;

export interface TranscriptResult {
  transcriptions: string[] | null;
  disabled: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export function readCachedTranscripts(songId: string, lines: string[]): string[] | null {
  if (typeof window === "undefined") return null;
  try {
    const cached = localStorage.getItem(cacheKey(songId));
    if (!cached) return null;
    const parsed: unknown = JSON.parse(cached);
    if (isValidTranscriptList(lines, parsed)) return parsed;
    localStorage.removeItem(cacheKey(songId));
  } catch {
    // Ignore malformed or unavailable storage.
  }
  return null;
}

export function writeCachedTranscripts(songId: string, transcriptions: string[]): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(cacheKey(songId), JSON.stringify(transcriptions));
  } catch {
    // Ignore storage quota errors.
  }
}

export async function loadTranscripts(
  songId: string,
  lines: string[],
): Promise<TranscriptResult> {
  const cached = readCachedTranscripts(songId, lines);
  if (cached) return { transcriptions: cached, disabled: false };

  try {
    const res = await geminiFetch("/api/transcribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ songId, lines }),
    });
    const data: { transcriptions?: unknown; error?: string; code?: string; message?: string } | null = res.ok
      ? await res.json()
      : await res.json().catch(() => null);

    if (
      !res.ok ||
      data?.error === "transcription disabled: no API key" ||
      data?.code === "missing_shared_key" ||
      data?.code === "missing_custom_key" ||
      data?.code === "invalid_key" ||
      data?.code === "quota_exceeded" ||
      data?.code === "rate_limited"
    ) {
      const code = data?.code || data?.error || "unavailable";
      if (data?.error === "transcription disabled: no API key" || code === "missing_shared_key") {
        return { transcriptions: null, disabled: true, errorCode: "missing_shared_key", errorMessage: geminiErrorMessage("missing_shared_key") };
      }
      return {
        transcriptions: null,
        disabled: false,
        errorCode: code,
        errorMessage: geminiErrorMessage(code, data?.message),
      };
    }

    if (isValidTranscriptList(lines, data?.transcriptions)) {
      writeCachedTranscripts(songId, data.transcriptions);
      return { transcriptions: data.transcriptions, disabled: false };
    }
  } catch (error) {
    if (error instanceof GeminiKeyError) {
      return {
        transcriptions: null,
        disabled: false,
        errorCode: error.code,
        errorMessage: error.message,
      };
    }
    // Network errors fall through to the local Latin fallback below.
  }

  return { transcriptions: buildFallbackTranscripts(lines), disabled: false };
}
