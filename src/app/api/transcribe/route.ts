import { NextRequest, NextResponse } from "next/server";
import {
  buildFallbackTranscripts,
  hasNonLatinLetters,
  isValidTranscript,
  isValidTranscriptList,
} from "@/lib/transcript";
import {
  callGemini,
  geminiErrorResponse,
  parseJsonArrayText,
  type GeminiCallResult,
} from "@/lib/gemini/geminiServer";

interface TranscribeRequestBody {
  songId?: string;
  lines?: string[];
}

// Flash-lite models answered fastest and most reliably for short phonetic
// transcriptions. The first available model wins.
const TRANSCRIBE_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];

async function requestTranscription(
  lines: string[],
  req: NextRequest,
  attempt = 0,
): Promise<GeminiCallResult> {
  const prompt = `You are a phonetic lyrics transcriber.
You are given a JSON array of song lyric lines (which may be in Gurmukhi, Devanagari, Urdu, Arabic, or Hinglish, or already in English letters).
Task: Transcribe each line phonetically into English letters (Roman script / Latin alphabet), keeping the original Hindi, Punjabi, or Urdu words exactly as they sound.
Write natural, everyday Hinglish spelling, the way these lyrics are normally typed online - not a character-by-character academic transliteration.
Examples:
- "ਅੱਖੀਆਂ ਗੁਲਾਬ" -> "Akhiyaan gulaab"
- "दिल को तुमसे प्यार हुआ" -> "Dil ko tumse pyar hua"
- "ਸੋਹਣੀਏ ਤੂੰ ਲੱਗੇ ਮੈਨੂੰ ਚੰਨ ਵਰਗੀ" -> "Sohniye tu lagge mainu chann vargi"
- "पहली बार हुआ" -> "Pehli baar hua"
- "मेरी जां कहो मैं क्या करूं" -> "Meri jaan kaho main kya karun"

Strict Rules:
- DO NOT translate the meaning. Keep the words and pronunciation as sung in the song.
- If a line is already written in English letters (Latin alphabet), keep it exactly as is.
- If a line is in Gurmukhi, Devanagari, Urdu, or any non-Latin script, transcribe it into English letters. NEVER return the original non-Latin script.
- Preserve the exact order and total line count. The output MUST be a JSON array of exactly ${lines.length} strings.
- Output format: return ONLY a valid raw JSON array of strings: ["line 1", "line 2", ...]. Do not include markdown codeblocks or explanations.`;

  return callGemini({
    req,
    models: TRANSCRIBE_MODELS,
    timeoutMs: 20_000,
    cacheTtlMs: attempt === 0 ? 30 * 60 * 1000 : 0,
    body: {
      contents: [
        {
          parts: [{ text: `${prompt}\n\nInput lines to transcribe:\n${JSON.stringify(lines)}` }],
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
  let body: TranscribeRequestBody;
  try {
    body = (await req.json()) as TranscribeRequestBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const songId = body?.songId || "unknown";
  const lines = Array.isArray(body?.lines) ? body.lines.filter((line) => typeof line === "string") : [];
  if (lines.length === 0) {
    return NextResponse.json({ transcriptions: [] });
  }

  try {
    // Timed blank lines are common in LRC files. Sending them to Gemini can make
    // the model collapse the array and shift every index, so transcribe only the
    // non-empty lines and re-insert blanks afterwards.
    const sourceLines = lines.filter((line) => line.trim().length > 0);
    if (sourceLines.length === 0) {
      console.log(`[transcribe] songId: ${songId}, lines: ${lines.length}, transcribed: 0, status: 200`);
      return NextResponse.json({ transcriptions: lines.map(() => "") });
    }

    const first = await requestTranscription(sourceLines, req);
    if (!first.ok) return geminiErrorResponse(first);
    let status = first.status;
    const parsedFirst = parseJsonArrayText(first.text);
    let parsed = Array.isArray(parsedFirst) && parsedFirst.every((item) => typeof item === "string")
      ? (parsedFirst as string[])
      : null;
    let valid = isValidTranscriptList(sourceLines, parsed);

    // If the model returned the original script (or an incomplete list),
    // treat it as a failure and retry exactly once.
    if (!valid) {
      const retry = await requestTranscription(sourceLines, req, 1);
      status = retry.ok ? retry.status : 0;
      if (retry.ok) {
        const parsedRetry = parseJsonArrayText(retry.text);
        if (Array.isArray(parsedRetry) && isValidTranscriptList(sourceLines, parsedRetry)) {
          parsed = parsedRetry as string[];
          valid = true;
        }
      }
    }

    // Never show the original script in the big line: per-line fallback to a
    // local Roman transcription when Gemini still failed for that line.
    const fallback = buildFallbackTranscripts(sourceLines);
    const transcribedLines: string[] = sourceLines.map((originalLine, index) => {
      const candidate = parsed?.[index]?.trim();
      if (candidate && isValidTranscript(originalLine, candidate)) return candidate;
      if (!hasNonLatinLetters(originalLine) && originalLine.trim()) return originalLine;
      return fallback[index];
    });

    let cursor = 0;
    const transcriptions: string[] = lines.map((line) => {
      if (!line.trim()) return "";
      const value = transcribedLines[cursor];
      cursor += 1;
      return value;
    });

    const transcribedCount = transcriptions.reduce(
      (count, value, index) => (value.trim() !== lines[index].trim() ? count + 1 : count),
      0
    );

    // One line per request: song id, number of lines, number transcribed,
    // Gemini HTTP status. Never log lyric text.
    console.log(
      `[transcribe] songId: ${songId}, lines: ${lines.length}, transcribed: ${transcribedCount}, status: ${status}${valid ? "" : " (fallback)"}`
    );

    return NextResponse.json({ transcriptions });
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(`[transcribe] Exception: ${errMsg}`);
    console.log(`[transcribe] songId: ${songId}, lines: ${lines.length}, transcribed: 0, status: 0`);
    return NextResponse.json({ transcriptions: buildFallbackTranscripts(lines), error: errMsg });
  }
}
