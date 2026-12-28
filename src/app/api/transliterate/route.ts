import { NextRequest, NextResponse } from "next/server";
import {
  callGemini,
  geminiErrorResponse,
  parseJsonArrayText,
} from "@/lib/gemini/geminiServer";

interface TransliterateRequestBody {
  lines?: string[];
}

const TRANSLITERATE_MODELS = ["gemini-3.5-flash", "gemini-3.5-flash-lite"];

export async function POST(req: NextRequest) {
  let body: TransliterateRequestBody;
  try {
    body = (await req.json()) as TransliterateRequestBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const lines = Array.isArray(body?.lines) ? body.lines : [];
  if (lines.length === 0) {
    return NextResponse.json({ transliterations: {} });
  }

  const prompt = `You are a transliterator for song lyrics.
You are given a JSON array of lyric lines written in Roman script.
For each line:
- If the line is Hindi / Urdu / Hinglish / Punjabi in Roman script, provide its phonetic transliteration in Devanagari script.
- If the line is strictly English (or non-Hindi words/sound effects/empty), return an empty string "".
- Return ONLY a JSON array of strings matching the length of the input.`;

  try {
    const result = await callGemini({
      req,
      models: TRANSLITERATE_MODELS,
      timeoutMs: 20_000,
      body: {
        contents: [
          {
            parts: [{ text: `${prompt}\n${JSON.stringify(lines)}` }],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
        },
      },
    });

    console.log(`[transliterate] Gemini HTTP status: ${result.status}`);

    if (!result.ok) return geminiErrorResponse(result);

    const parsed = parseJsonArrayText(result.text);
    if (!Array.isArray(parsed)) {
      console.error("[transliterate] Failed to parse JSON response from Gemini");
      return NextResponse.json({ transliterations: {} });
    }

    const transliterations: Record<string, string> = {};
    lines.forEach((line, idx) => {
      const value = typeof parsed[idx] === "string" ? parsed[idx].trim() : "";
      if (value) {
        // If the model returned the exact same text as the input for a roman line,
        // treat it as a failure, do not cache/return it, and log the failure.
        if (value.toLowerCase() === line.toLowerCase()) {
          console.log(`transliteration returned original text for line ${idx}`);
        } else {
          transliterations[line] = value;
        }
      }
    });

    return NextResponse.json({ transliterations });
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(`[transliterate] Exception: ${errMsg}`);
    return NextResponse.json({ transliterations: {} });
  }
}
