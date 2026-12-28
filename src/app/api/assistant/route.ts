import { NextResponse } from "next/server";
import {
  ASSISTANT_SYSTEM_PROMPT,
  validateAssistantIntent,
} from "@/lib/assistant/intent";
import {
  callGemini,
  geminiErrorResponse,
  parseJsonObjectText,
} from "@/lib/gemini/geminiServer";

const ASSISTANT_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash"];

export async function POST(req: Request) {
  let body: { message?: unknown };
  try {
    body = (await req.json()) as { message?: unknown };
  } catch {
    return NextResponse.json(
      { error: "invalid_body", code: "invalid_body", message: "Invalid JSON body" },
      { status: 400 },
    );
  }

  const message = typeof body?.message === "string" ? body.message.trim().slice(0, 500) : "";
  if (!message) {
    return NextResponse.json(
      { error: "missing_message", code: "missing_message", message: "Enter a command for the assistant." },
      { status: 400 },
    );
  }

  const result = await callGemini({
    req,
    models: ASSISTANT_MODELS,
    timeoutMs: 20_000,
    cacheTtlMs: 0,
    body: {
      contents: [
        {
          parts: [{ text: `${ASSISTANT_SYSTEM_PROMPT}\n\nUser command:\n${JSON.stringify(message)}` }],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
      },
    },
  });
  if (!result.ok) return geminiErrorResponse(result);

  const intent = validateAssistantIntent(parseJsonObjectText(result.text));
  if (!intent) {
    return NextResponse.json(
      {
        error: "bad_response",
        code: "bad_response",
        message: "The assistant returned an invalid command. Try again.",
      },
      { status: 502 },
    );
  }
  return NextResponse.json({ intent });
}
