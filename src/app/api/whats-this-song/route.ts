import { NextRequest, NextResponse } from "next/server";

/**
 * "What's this song?" — identifies a song from a short recording where the
 * listener hums, whistles, sings (even with wrong words) or speaks the lyrics.
 *
 * The browser records a few seconds, converts it to 16 kHz mono WAV and posts
 * the base64 audio here. Gemini listens to the clip and returns the most likely
 * song; the client then resolves it to a real playable track through the
 * existing /api/search endpoint. Audio is never stored.
 */

interface IdentifyBody {
  audioBase64?: unknown;
  mimeType?: unknown;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { code?: number; message?: string; status?: string };
}

interface IdentifyResult {
  matched: boolean;
  title: string;
  artist: string;
  confidence: number;
  heard: string;
  alternatives: { title: string; artist: string }[];
}

const MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash"];
const REQUEST_TIMEOUT_MS = 18_000;
const MAX_AUDIO_CHARS = 8_000_000;
const ALLOWED_MIME = new Set([
  "audio/wav",
  "audio/mpeg",
  "audio/ogg",
  "audio/mp4",
  "audio/aac",
  "audio/flac",
  "audio/webm",
]);

const PROMPT = `You are a music recognition assistant. The attached audio is a short phone recording of a person trying to identify a song. They may be humming the melody, whistling, singing with wrong or phonetic lyrics, speaking lyrics, tapping the rhythm, or making any sound they remember from the song. The song can be from any language or region (Hindi, Punjabi, English, Bollywood, regional Indian, international, etc.).

Task: identify the song they are trying to find.

Rules:
- Think about the melody, rhythm, and any words you hear. Wrong or phonetic words still count as clues for the real song.
- Use your knowledge of songs, lyrics, and popular melodies.
- If the words are distorted, consider what real lyric or song they sound like.
- Be honest: if the audio has no recognizable song, set "matched" to false.
- "title" is the real song title, "artist" is the singer/artist/band.
- "confidence" is a number from 0 to 1.
- "heard" is a very short note of what you heard (for example: "hummed tune" or "sung words").
- "alternatives" lists up to 3 other plausible songs with title and artist.

Return ONLY a valid JSON object in exactly this shape:
{"matched": true, "title": "Song title", "artist": "Artist name", "confidence": 0.8, "heard": "short note", "alternatives": [{"title": "Other song", "artist": "Other artist"}]}`;

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function parseJsonObject(raw: string): unknown {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizeResult(value: unknown): IdentifyResult | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const title = text(record.title, 160);
  const artist = text(record.artist, 160);
  const matched = record.matched === true && title.length > 0;
  const rawConfidence = Number(record.confidence);
  const confidence = Number.isFinite(rawConfidence)
    ? Math.max(0, Math.min(1, rawConfidence > 1 ? rawConfidence / 100 : rawConfidence))
    : 0;
  const rawAlternatives = Array.isArray(record.alternatives) ? record.alternatives : [];
  const alternatives: { title: string; artist: string }[] = [];
  for (const item of rawAlternatives.slice(0, 3)) {
    if (!item || typeof item !== "object") continue;
    const alt = item as Record<string, unknown>;
    const altTitle = text(alt.title, 160);
    if (!altTitle) continue;
    alternatives.push({ title: altTitle, artist: text(alt.artist, 160) });
  }
  return {
    matched,
    title,
    artist,
    confidence,
    heard: text(record.heard, 120),
    alternatives,
  };
}

async function recognize(
  audioBase64: string,
  mimeType: string,
  apiKey: string,
): Promise<IdentifyResult | null> {
  for (const model of MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: PROMPT },
                {
                  inline_data: {
                    mime_type: mimeType,
                    data: audioBase64,
                  },
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: "application/json",
          },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!res.ok) continue;

      const data = (await res.json()) as GeminiResponse;
      const rawText = data?.candidates?.[0]?.content?.parts
        ?.map((part) => part?.text ?? "")
        .join("")
        .trim();
      if (!rawText) continue;

      const parsed = normalizeResult(parseJsonObject(rawText));
      if (parsed) return parsed;
    } catch {
      // Network error or timeout: try the next model.
    }
  }
  return null;
}

export async function POST(req: NextRequest) {
  let body: IdentifyBody;
  try {
    body = (await req.json()) as IdentifyBody;
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  const audioBase64 = typeof body?.audioBase64 === "string" ? body.audioBase64 : "";
  if (audioBase64.length < 1000) {
    return NextResponse.json({ error: "audio_too_short" }, { status: 400 });
  }
  if (audioBase64.length > MAX_AUDIO_CHARS) {
    return NextResponse.json({ error: "audio_too_large" }, { status: 413 });
  }

  const requestedMime = typeof body?.mimeType === "string" ? body.mimeType.toLowerCase() : "audio/wav";
  const mimeType = ALLOWED_MIME.has(requestedMime) ? requestedMime : "audio/wav";

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.log("[whats-this-song] disabled: no API key");
    return NextResponse.json({ error: "disabled" }, { status: 503 });
  }

  const startedAt = Date.now();
  const result = await recognize(audioBase64, mimeType, apiKey);
  if (!result) {
    return NextResponse.json({ error: "recognize_failed" }, { status: 502 });
  }

  console.log(
    `[whats-this-song] matched=${result.matched} confidence=${result.confidence.toFixed(2)} ms=${Date.now() - startedAt}`,
  );
  return NextResponse.json(result);
}
