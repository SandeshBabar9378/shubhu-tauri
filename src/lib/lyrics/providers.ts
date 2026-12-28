import type { ParsedTtmlLyrics } from "@/lib/lyrics/ttml";

/**
 * Shared lyrics provider metadata and the normalized result shape.
 *
 * Every provider adapter converts its own response into `ParsedTtmlLyrics`,
 * so the renderer and the karaoke helpers never depend on provider formats.
 */

export type LyricsProviderId =
  | "better-lyrics"
  | "unison"
  | "binilyrics"
  | "better-lyrics-qq"
  | "lrclib"
  | "netease"
  | "kugou"
  | "better-lyrics-kugou";

export type LyricsSyncType = "word" | "line" | "plain";

export interface LyricsProviderInfo {
  id: LyricsProviderId;
  label: string;
  formats: string;
  note: string;
}

export const LYRICS_PROVIDERS: Record<LyricsProviderId, LyricsProviderInfo> = {
  "better-lyrics": {
    id: "better-lyrics",
    label: "Better Lyrics",
    formats: "Syllable · TTML",
    note: "Cached tracks load without a key",
  },
  unison: {
    id: "unison",
    label: "Unison",
    formats: "Word / Line · TTML",
    note: "Community synced · attribution shown",
  },
  binilyrics: {
    id: "binilyrics",
    label: "BiniLyrics",
    formats: "Word / Line · TTML",
    note: "No key needed",
  },
  "better-lyrics-qq": {
    id: "better-lyrics-qq",
    label: "QQ Music (Portato)",
    formats: "Word · QRC",
    note: "Needs API key for uncached tracks",
  },
  lrclib: {
    id: "lrclib",
    label: "LRCLIB",
    formats: "Line · LRC / Plain",
    note: "No key needed",
  },
  netease: {
    id: "netease",
    label: "NetEase Cloud Music",
    formats: "Line · LRC",
    note: "Public endpoint",
  },
  kugou: {
    id: "kugou",
    label: "KuGou (direct)",
    formats: "Line · LRC",
    note: "Public endpoint",
  },
  "better-lyrics-kugou": {
    id: "better-lyrics-kugou",
    label: "KuGou (Legato)",
    formats: "Line · LRC",
    note: "Needs API key for uncached tracks",
  },
};

export const DEFAULT_PROVIDER_ORDER: LyricsProviderId[] = [
  "better-lyrics",
  "unison",
  "binilyrics",
  "better-lyrics-qq",
  "lrclib",
  "netease",
  "kugou",
  "better-lyrics-kugou",
];

/** Word/syllable-capable providers in priority order, used for upgrades. */
export const WORD_PROVIDER_ORDER: LyricsProviderId[] = DEFAULT_PROVIDER_ORDER.filter((id) =>
  ["better-lyrics", "unison", "binilyrics", "better-lyrics-qq"].includes(id),
);

export function isLyricsProviderId(value: unknown): value is LyricsProviderId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(LYRICS_PROVIDERS, value);
}

export interface LyricsQuery {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  videoId?: string | null;
}

export interface LyricsAttribution {
  text: string;
  url?: string;
  submitter?: string;
  submitterUrl?: string;
}

export interface ResolvedLyricsPayload {
  provider: LyricsProviderId;
  providerLabel: string;
  lyrics: ParsedTtmlLyrics;
  syncType: LyricsSyncType;
  attribution?: LyricsAttribution;
  fetchedAt: number;
}

export interface ProviderAttempt {
  provider: LyricsProviderId;
  reason: string;
  /** `error` means the provider failed (network / timeout); `miss` means it answered with no usable lyrics. */
  kind?: "miss" | "error";
}
