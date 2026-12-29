import { NextRequest, NextResponse } from "next/server";
import {
  callGemini,
  geminiErrorResponse,
  parseJsonArrayText,
  type GeminiCallResult,
} from "@/lib/gemini/geminiServer";

interface TranslateRequestBody {
  songId?: string;
  lines?: string[];
}

const TRANSLATE_MODELS = ["gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite"];

async function requestTranslation(
  lines: string[],
  req: NextRequest,
  attempt = 0,
): Promise<GeminiCallResult> {
  const prompt = `You are a professional music lyric translator.
You are given a JSON array of song lyric lines (which may be in Punjabi, Hindi, Urdu, Hinglish, Spanish, or other languages, or already English).
Task: Translate every single line into natural, meaningful, poetic English.
Strict Rules:
- If a line is already in natural English, keep it as is.
- If a line is in any other language or script (such as Gurmukhi, Devanagari, Urdu, Arabic, Roman/Hinglish, etc.), translate its meaning into natural English. NEVER return the original non-English script as the translation.
- Preserve the exact order and line count. The output MUST be a JSON array of exactly ${lines.length} strings.
- Output format: return ONLY a raw JSON array of strings: ["line 1", "line 2", ...]. Do not include markdown codeblocks or explanations.`;

  return callGemini({
    req,
    models: TRANSLATE_MODELS,
    timeoutMs: 20_000,
    cacheTtlMs: attempt === 0 ? 30 * 60 * 1000 : 0,
    body: {
      contents: [
        {
          parts: [{ text: `${prompt}\n\nInput lines to translate:\n${JSON.stringify(lines)}` }],
        },
      ],
      generationConfig: {
        temperature: attempt === 0 ? 0.1 : 0.25,
        responseMimeType: "application/json",
      },
    },
  });
}

export async function POST(req: NextRequest) {
  let body: TranslateRequestBody;
  try {
    body = (await req.json()) as TranslateRequestBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const songId = body?.songId || "unknown";
  const lines = Array.isArray(body?.lines) ? body.lines : [];
  if (lines.length === 0) {
    return NextResponse.json({ translations: [] });
  }

  try {
    const first = await requestTranslation(lines, req);
    if (!first.ok) return geminiErrorResponse(first);
    let status = first.status;
    const firstArray = parseJsonArrayText(first.text);
    let parsed = Array.isArray(firstArray) ? (firstArray as string[]) : null;

    // Retry once if invalid or if all non-ASCII lines were returned unchanged.
    let needsRetry = !parsed || parsed.length !== lines.length;
    if (!needsRetry && parsed) {
      const identicalCount = lines.filter((l, i) => l.trim().length > 0 && l.trim() === parsed?.[i]?.trim()).length;
      const hasNonAscii = lines.some((l) => /[^\u0000-\u007F]/.test(l));
      if (hasNonAscii && identicalCount === lines.length) {
        needsRetry = true;
      }
    }

    if (needsRetry) {
      const retry = await requestTranslation(lines, req, 1);
      if (retry.ok) {
        status = retry.status;
        const retryArray = parseJsonArrayText(retry.text);
        if (Array.isArray(retryArray) && retryArray.length === lines.length) {
          parsed = retryArray as string[];
        }
      }
    }

    const translations: string[] = [];
    let translatedCount = 0;

    lines.forEach((originalLine, idx) => {
      const translated = parsed?.[idx]?.trim();
      if (!translated) {
        translations.push(originalLine);
      } else {
        translations.push(translated);
        if (translated !== originalLine) {
          translatedCount++;
        }
      }
    });

    // Required logging: song id, number of lines, number translated, Gemini HTTP status. Never log lyric text.
    console.log(`[translate] songId: ${songId}, lines: ${lines.length}, translated: ${translatedCount}, status: ${status}`);

    return NextResponse.json({ translations });
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(`[translate] Exception: ${errMsg}`);
    return NextResponse.json({ translations: lines, error: errMsg });
  }
}
