import { NextRequest, NextResponse } from "next/server";

/**
 * Resolves a shared song link (`/?song=<videoId>&t=<seconds>`) back to a single
 * track the player can start. YouTube's oEmbed has no duration, so the metadata
 * comes from the same InnerTube player endpoint the stream route already uses.
 */

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export async function GET(req: NextRequest) {
  let videoId = "";
  try {
    videoId = new URL(req.url).searchParams.get("videoId") || "";
  } catch {
    videoId = "";
  }

  if (!VIDEO_ID.test(videoId)) {
    return NextResponse.json({ error: "videoId is required" }, { status: 400 });
  }

  try {
    const res = await fetch(
      "https://www.youtube.com/youtubei/v1/player?fields=videoDetails(title,author,lengthSeconds)",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: "WEB",
              clientVersion: "2.20240401.00.00",
              hl: "en",
              gl: "US",
            },
          },
          videoId,
        }),
      },
    );

    if (!res.ok) {
      return NextResponse.json({ error: "Could not load this song" }, { status: 502 });
    }

    const data = await res.json();
    const details = data?.videoDetails;
    const title = typeof details?.title === "string" ? details.title : "";
    if (!title) {
      return NextResponse.json({ error: "Song not found" }, { status: 404 });
    }

    return NextResponse.json({
      id: videoId,
      videoId,
      title,
      artist: typeof details?.author === "string" ? details.author : "Unknown artist",
      album: "",
      coverUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      duration: Number(details?.lengthSeconds) || 0,
    });
  } catch {
    return NextResponse.json({ error: "Could not load this song" }, { status: 502 });
  }
}
