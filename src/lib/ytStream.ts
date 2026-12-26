// Resolves a direct audio stream URL for a YouTube video via the InnerTube
// player endpoint. Shared by /api/stream (returns the URL), /api/download
// (proxies bytes) and the Tauri Android native player (resolves on-device via
// the native HTTP plugin so the URL is IP-bound to the phone).

const YT_ANDROID_VERSION = "20.10.38";
export const YT_ANDROID_UA = `com.google.android.youtube/${YT_ANDROID_VERSION} (Linux; U; Android 14) gzip`;

interface PlayerClient {
  headers: Record<string, string>;
  context: Record<string, unknown>;
}

// The Android client is still served direct audio URLs as of 2026, but the
// edge occasionally rejects a single client version/IP pair. The iOS client
// is a compatible fallback that returns the same adaptive audio formats.
const PLAYER_CLIENTS: PlayerClient[] = [
  {
    headers: {
      "User-Agent": YT_ANDROID_UA,
      "X-YouTube-Client-Name": "3",
      "X-YouTube-Client-Version": YT_ANDROID_VERSION,
    },
    context: {
      client: {
        clientName: "ANDROID",
        clientVersion: YT_ANDROID_VERSION,
        androidSdkVersion: 34,
        osName: "Android",
        osVersion: "14",
        userAgent: YT_ANDROID_UA,
        hl: "en",
        gl: "US",
      },
    },
  },
  {
    headers: {
      "User-Agent": "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)",
      "X-YouTube-Client-Name": "5",
      "X-YouTube-Client-Version": "20.10.4",
    },
    context: {
      client: {
        clientName: "IOS",
        clientVersion: "20.10.4",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        osName: "iPhone OS",
        osVersion: "18.1.0.22B83",
        hl: "en",
        gl: "US",
      },
    },
  },
];

export type StreamQuality = "low" | "medium" | "high";
export const DEFAULT_STREAM_QUALITY: StreamQuality = "medium";

/** Missing or unknown values always mean medium, matching the saved default. */
export function parseStreamQuality(value: string | null | undefined): StreamQuality {
  return value === "low" || value === "medium" || value === "high" ? value : DEFAULT_STREAM_QUALITY;
}

export type StreamResult =
  | { status: "error" }
  | {
      status: "ok";
      streamUrl: string | null;
      mimeType?: string;
      bitrate?: number;
      itag?: number;
      quality: StreamQuality;
    };

interface YtFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  /** InnerTube reports this in bits per second. */
  bitrate?: number;
  /** Some responses only report this, in kilobits per second. */
  audioBitrate?: number;
}

function formatBps(format: YtFormat): number {
  if (typeof format.bitrate === "number" && format.bitrate > 0) return format.bitrate;
  if (typeof format.audioBitrate === "number" && format.audioBitrate > 0) {
    return format.audioBitrate * 1000;
  }
  return 0;
}

// 32–48 kbps is the Opus/AAC floor (itag 249 ~50 kbps and itag 139/140 cuts
// land near 48–128 kbps, so this band keeps Low genuinely small). If YouTube
// offers nothing in this band we still take the lowest playable audio format.
const LOW_TARGET_MIN_BPS = 32_000;
const LOW_TARGET_MAX_BPS = 48_000;

// Medium aims for the everyday ~128 kbps sweet spot (itags 140/251 are 128 and
// ~130 kbps); the band is wide enough to still match when a source reports a
// slightly different bitrate.
const MEDIUM_TARGET_MIN_BPS = 96_000;
const MEDIUM_TARGET_MAX_BPS = 160_000;

/**
 * Picks the audio format closest to a target bitrate band. When nothing lands
 * inside the band we take the closest bitrate below it, then the closest above,
 * so a quality request never silently falls back to the largest stream.
 */
function selectBitrateBand(formats: YtFormat[], min: number, max: number): YtFormat | undefined {
  const playable = formats.filter((format) => format.url && formatBps(format) > 0);
  if (playable.length === 0) return undefined;

  const inBand = playable.filter((format) => {
    const bps = formatBps(format);
    return bps >= min && bps <= max;
  });
  const candidates =
    inBand.length > 0
      ? inBand
      : [...playable].sort((a, b) => {
          const aBps = formatBps(a);
          const bBps = formatBps(b);
          const aDistance = aBps < min ? min - aBps : aBps > max ? aBps - max : 0;
          const bDistance = bBps < min ? min - bBps : bBps > max ? bBps - max : 0;
          return aDistance - bDistance;
        }).slice(0, 1);

  // AAC in MP4 is the safest bet across browsers; Opus/WebM is the fallback.
  return [...candidates].sort((a, b) => {
    const aMp4 = a.mimeType?.startsWith("audio/mp4") ? 0 : 1;
    const bMp4 = b.mimeType?.startsWith("audio/mp4") ? 0 : 1;
    return aMp4 - bMp4 || formatBps(a) - formatBps(b);
  })[0];
}

export type StreamFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Pick<Response, "ok" | "status" | "json">>;

async function fetchPlayerFormats(
  videoId: string,
  fetchImpl: StreamFetch,
): Promise<YtFormat[] | null> {
  let anyOk = false;
  for (const client of PLAYER_CLIENTS) {
    try {
      const ytResponse = await fetchImpl("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...client.headers,
        },
        body: JSON.stringify({
          context: client.context,
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      });
      if (!ytResponse.ok) continue;
      anyOk = true;
      const data = (await ytResponse.json()) as {
        streamingData?: { adaptiveFormats?: YtFormat[]; formats?: YtFormat[] };
      };
      const allFormats: YtFormat[] = [
        ...(data?.streamingData?.adaptiveFormats || []),
        ...(data?.streamingData?.formats || []),
      ];
      const playable = allFormats.filter(
        (f) => typeof f?.mimeType === "string" && f.mimeType.startsWith("audio/") && f.url,
      );
      if (playable.length > 0) return allFormats;
    } catch {
      // Try the next client.
    }
  }
  return anyOk ? [] : null;
}

/**
 * Same resolution logic, but with an injectable fetch. The Tauri Android
 * shell passes the native HTTP fetch (not subject to CORS/origin limits) so
 * the googlevideo URL is minted for the phone's own IP and ExoPlayer can play
 * it directly, while the web server keeps using global fetch.
 */
export async function resolveAudioStreamWithFetch(
  videoId: string,
  options: { preferMp4?: boolean; quality?: StreamQuality } = {},
  fetchImpl: StreamFetch = fetch,
): Promise<StreamResult> {
  const quality = parseStreamQuality(options.quality);

  const allFormats = await fetchPlayerFormats(videoId, fetchImpl);
  if (allFormats === null) return { status: "error" };

  // Audio formats with a direct playable URL, best bitrate first.
  const audioFormats = allFormats
    .filter((f) => typeof f?.mimeType === "string" && f.mimeType.startsWith("audio/") && f.url)
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

  if (quality === "low" || quality === "medium") {
    const band =
      quality === "low"
        ? selectBitrateBand(audioFormats, LOW_TARGET_MIN_BPS, LOW_TARGET_MAX_BPS)
        : selectBitrateBand(audioFormats, MEDIUM_TARGET_MIN_BPS, MEDIUM_TARGET_MAX_BPS);
    if (band?.url) {
      return {
        status: "ok",
        streamUrl: band.url,
        mimeType: band.mimeType,
        bitrate: band.bitrate,
        itag: band.itag,
        quality,
      };
    }
  } else {
    // AAC in MP4 plays in every browser; WebM/Opus does not play in older Safari.
    // This is the original high-quality selection, unchanged.
    const best = options.preferMp4
      ? (audioFormats.find((f) => f.mimeType?.startsWith("audio/mp4")) ?? audioFormats[0])
      : audioFormats[0];

    if (best?.url) {
      return {
        status: "ok",
        streamUrl: best.url,
        mimeType: best.mimeType,
        bitrate: best.bitrate,
        itag: best.itag,
        quality,
      };
    }
  }

  const fallback = allFormats.find((f) => f?.url);
  if (fallback?.url) {
    return {
      status: "ok",
      streamUrl: fallback.url,
      mimeType: fallback.mimeType,
      itag: fallback.itag,
      quality,
    };
  }

  // Signature-ciphered streams: the client falls back to the YouTube iframe.
  return { status: "ok", streamUrl: null, quality };
}

export async function resolveAudioStream(
  videoId: string,
  options: { preferMp4?: boolean; quality?: StreamQuality } = {},
): Promise<StreamResult> {
  return resolveAudioStreamWithFetch(videoId, options, fetch);
}
