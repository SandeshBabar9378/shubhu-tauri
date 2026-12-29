import { NextResponse } from "next/server";
import { geminiErrorResponse, testGeminiKey } from "@/lib/gemini/geminiServer";

export async function POST(req: Request) {
  const result = await testGeminiKey(req);
  if (!result.ok) return geminiErrorResponse(result);
  return NextResponse.json({
    ok: true,
    provider: result.keySource,
    model: result.model,
    message:
      result.keySource === "custom"
        ? "Your Gemini API key works."
        : "Shubhu's default Gemini API works.",
  });
}
