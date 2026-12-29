/**
 * Offline `.lyrics.json` sidecar format.
 *
 * One lightweight JSON file sits next to the audio file in the same collection
 * folder. It reuses the normalized `ParsedTtmlLyrics` shape so the existing
 * karaoke renderer can display it without a second lyrics engine. No timestamp
 * is ever fabricated here: line/word times are copied unchanged from the
 * resolved provider payload.
 */

import type { ParsedTtmlLyrics, TtmlAgent, TtmlLine, TtmlPart } from "@/lib/lyrics/ttml";
import type { LyricsProviderId, LyricsSyncType, ResolvedLyricsPayload } from "@/lib/lyrics/providers";

export const LYRICS_SIDECAR_SCHEMA_VERSION = 1;
export const LYRICS_SIDECAR_FORMAT = "shubhu-lyrics";
export const LYRICS_SIDECAR_EXTENSION = ".lyrics.json";

export interface SidecarLine {
  id: string;
  key: string | null;
  startMs: number;
  endMs: number;
  text: string;
  agent: string | null;
  songPart: string | null;
  parts: TtmlPart[];
  hasWordTiming: boolean;
  translations: Record<string, string>;
  romanization: string | null;
  romanizationLanguage: string | null;
  timedRomanization: TtmlPart[];
}

export interface OfflineLyricsSidecar {
  schemaVersion: typeof LYRICS_SIDECAR_SCHEMA_VERSION;
  format: typeof LYRICS_SIDECAR_FORMAT;
  songId: string;
  videoId: string | null;
  /** Stable recording identity from title + artist + album + duration. */
  recordingKey: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  provider: LyricsProviderId | string;
  providerLabel: string;
  syncType: LyricsSyncType;
  language: string;
  timing: "word" | "line";
  isWordSynced: boolean;
  timingMode: string | null;
  durationMs: number;
  lyricOffsetMs: number | null;
  songwriters: string[];
  agents: TtmlAgent[];
  lines: SidecarLine[];
  untimedLines: string[];
  /** Romanized lyric lines when available (same order as `lines`). */
  romanizedLines?: string[];
  generatedAt: number;
}

export interface SidecarTrackInfo {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  duration?: number;
  youtubeId?: string;
}

function normalizeText(value: string | undefined | null): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Stable identity for this exact song recording. */
export function buildRecordingKey(input: {
  title: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  videoId?: string | null;
}): string {
  const title = normalizeText(input.title);
  const artist = normalizeText(input.artist);
  const album = normalizeText(input.album);
  const duration = Math.max(0, Math.round(input.durationSec ?? 0));
  return `${title}|${artist}|${album}|${duration || "unknown"}`;
}

function clonePart(part: TtmlPart): TtmlPart {
  return {
    text: part.text,
    startMs: Number.isFinite(part.startMs) ? part.startMs : null,
    endMs: Number.isFinite(part.endMs) ? part.endMs : null,
    timed: part.timed === true && Number.isFinite(part.startMs),
    isBackground: part.isBackground === true,
    ...(typeof part.explicit === "boolean" ? { explicit: part.explicit } : {}),
  };
}

function cloneLine(line: TtmlLine): SidecarLine {
  return {
    id: line.id,
    key: line.key ?? null,
    startMs: line.startMs,
    endMs: line.endMs,
    text: line.text,
    agent: line.agent ?? null,
    songPart: line.songPart ?? null,
    parts: (line.parts ?? []).map(clonePart),
    hasWordTiming: line.hasWordTiming === true,
    translations: { ...(line.translations ?? {}) },
    romanization: line.romanization ?? null,
    romanizationLanguage: line.romanizationLanguage ?? null,
    timedRomanization: (line.timedRomanization ?? []).map(clonePart),
  };
}

export function buildOfflineLyricsSidecar(
  track: SidecarTrackInfo,
  payload: ResolvedLyricsPayload,
  romanizedLines?: string[] | null,
): OfflineLyricsSidecar {
  const lyrics = payload.lyrics;
  const durationSec = Math.max(0, Math.round(track.duration ?? 0));
  const sidecar: OfflineLyricsSidecar = {
    schemaVersion: LYRICS_SIDECAR_SCHEMA_VERSION,
    format: LYRICS_SIDECAR_FORMAT,
    songId: track.id,
    videoId: track.youtubeId ?? null,
    recordingKey: buildRecordingKey({
      title: track.title,
      artist: track.artist,
      album: track.album,
      durationSec,
      videoId: track.youtubeId ?? null,
    }),
    title: track.title,
    artist: track.artist ?? "",
    album: track.album ?? "",
    durationSec,
    provider: payload.provider,
    providerLabel: payload.providerLabel,
    syncType: payload.syncType,
    language: lyrics.language,
    timing: lyrics.timing,
    isWordSynced: lyrics.isWordSynced,
    timingMode: lyrics.timingMode ?? null,
    durationMs: lyrics.durationMs,
    lyricOffsetMs: lyrics.lyricOffsetMs ?? null,
    songwriters: [...(lyrics.songwriters ?? [])],
    agents: (lyrics.agents ?? []).map((agent) => ({ ...agent })),
    lines: lyrics.lines.map(cloneLine),
    untimedLines: [...(lyrics.untimedLines ?? [])],
    generatedAt: Date.now(),
  };
  if (Array.isArray(romanizedLines) && romanizedLines.some((line) => typeof line === "string")) {
    sidecar.romanizedLines = lyrics.lines.map((_, index) => romanizedLines[index] ?? "");
  }
  return sidecar;
}

export function serializeLyricsSidecar(sidecar: OfflineLyricsSidecar): string {
  return JSON.stringify(sidecar);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizePart(raw: unknown): TtmlPart | null {
  if (!raw || typeof raw !== "object") return null;
  const part = raw as Partial<TtmlPart>;
  if (typeof part.text !== "string") return null;
  const startMs = isFiniteNumber(part.startMs) ? part.startMs : null;
  const endMs = isFiniteNumber(part.endMs) ? part.endMs : null;
  return {
    text: part.text,
    startMs,
    endMs,
    timed: part.timed === true && startMs !== null,
    isBackground: part.isBackground === true,
    ...(typeof part.explicit === "boolean" ? { explicit: part.explicit } : {}),
  };
}

/** Parses and validates a sidecar. Returns null for malformed/foreign files. */
export function parseLyricsSidecar(raw: string): OfflineLyricsSidecar | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const value = parsed as Partial<OfflineLyricsSidecar>;
  if (value.format !== LYRICS_SIDECAR_FORMAT) return null;
  if (value.schemaVersion !== LYRICS_SIDECAR_SCHEMA_VERSION) return null;
  if (typeof value.songId !== "string" || !Array.isArray(value.lines)) return null;
  if (!Array.isArray(value.untimedLines)) return null;
  const lines: SidecarLine[] = [];
  for (const rawLine of value.lines) {
    if (!rawLine || typeof rawLine !== "object") return null;
    const line = rawLine as Partial<SidecarLine>;
    if (typeof line.text !== "string" || !isFiniteNumber(line.startMs) || !isFiniteNumber(line.endMs)) {
      return null;
    }
    if (line.endMs < line.startMs) return null;
    const parts = Array.isArray(line.parts)
      ? line.parts.map(normalizePart).filter((part): part is TtmlPart => part !== null)
      : [];
    const timedRomanization = Array.isArray(line.timedRomanization)
      ? line.timedRomanization.map(normalizePart).filter((part): part is TtmlPart => part !== null)
      : [];
    lines.push({
      id: typeof line.id === "string" ? line.id : `line-${lines.length}`,
      key: typeof line.key === "string" ? line.key : null,
      startMs: line.startMs,
      endMs: line.endMs,
      text: line.text,
      agent: typeof line.agent === "string" ? line.agent : null,
      songPart: typeof line.songPart === "string" ? line.songPart : null,
      parts,
      hasWordTiming: line.hasWordTiming === true || parts.some((part) => part.timed),
      translations:
        line.translations && typeof line.translations === "object"
          ? Object.fromEntries(
              Object.entries(line.translations).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            )
          : {},
      romanization: typeof line.romanization === "string" ? line.romanization : null,
      romanizationLanguage: typeof line.romanizationLanguage === "string" ? line.romanizationLanguage : null,
      timedRomanization,
    });
  }
  return {
    schemaVersion: LYRICS_SIDECAR_SCHEMA_VERSION,
    format: LYRICS_SIDECAR_FORMAT,
    songId: value.songId,
    videoId: typeof value.videoId === "string" ? value.videoId : null,
    recordingKey: typeof value.recordingKey === "string" ? value.recordingKey : "",
    title: typeof value.title === "string" ? value.title : "",
    artist: typeof value.artist === "string" ? value.artist : "",
    album: typeof value.album === "string" ? value.album : "",
    durationSec: isFiniteNumber(value.durationSec) ? value.durationSec : 0,
    provider: typeof value.provider === "string" ? value.provider : "unknown",
    providerLabel: typeof value.providerLabel === "string" ? value.providerLabel : "Lyrics",
    syncType:
      value.syncType === "word" || value.syncType === "line" || value.syncType === "plain"
        ? value.syncType
        : "plain",
    language: typeof value.language === "string" ? value.language : "",
    timing: value.timing === "word" ? "word" : "line",
    isWordSynced: value.isWordSynced === true,
    timingMode: typeof value.timingMode === "string" ? value.timingMode : null,
    durationMs: isFiniteNumber(value.durationMs) ? value.durationMs : 0,
    lyricOffsetMs: isFiniteNumber(value.lyricOffsetMs) ? value.lyricOffsetMs : null,
    songwriters: Array.isArray(value.songwriters)
      ? value.songwriters.filter((item): item is string => typeof item === "string")
      : [],
    agents: Array.isArray(value.agents)
      ? value.agents
          .filter((item): item is TtmlAgent => Boolean(item && typeof item === "object"))
          .map((item) => ({ id: String(item.id ?? ""), type: item.type ?? null, name: item.name ?? null }))
      : [],
    lines,
    untimedLines: value.untimedLines.filter((item): item is string => typeof item === "string"),
    romanizedLines: Array.isArray(value.romanizedLines)
      ? value.romanizedLines.map((item) => (typeof item === "string" ? item : ""))
      : undefined,
    generatedAt: isFiniteNumber(value.generatedAt) ? value.generatedAt : 0,
  };
}

/** Converts a sidecar back into the shared normalized lyrics structure. */
export function sidecarToParsedLyrics(sidecar: OfflineLyricsSidecar): ParsedTtmlLyrics {
  return {
    language: sidecar.language,
    timing: sidecar.isWordSynced ? "word" : "line",
    isWordSynced: sidecar.isWordSynced,
    timingMode: sidecar.timingMode,
    durationMs: sidecar.durationMs,
    lyricOffsetMs: sidecar.lyricOffsetMs,
    songwriters: [...sidecar.songwriters],
    agents: sidecar.agents.map((agent) => ({ ...agent })),
    lines: sidecar.lines.map((line, index) => ({
      id: line.id || `sidecar-${index}`,
      key: line.key,
      startMs: line.startMs,
      endMs: line.endMs,
      text: line.text,
      agent: line.agent,
      songPart: line.songPart,
      parts: line.parts.map(clonePart),
      hasWordTiming: line.hasWordTiming,
      translations: { ...line.translations },
      romanization: line.romanization,
      romanizationLanguage: line.romanizationLanguage,
      timedRomanization: line.timedRomanization.map(clonePart),
    })),
    untimedLines: [...sidecar.untimedLines],
  };
}

export function sidecarToResolvedPayload(sidecar: OfflineLyricsSidecar): ResolvedLyricsPayload {
  return {
    provider: sidecar.provider as ResolvedLyricsPayload["provider"],
    providerLabel: sidecar.providerLabel,
    lyrics: sidecarToParsedLyrics(sidecar),
    syncType: sidecar.syncType,
    attribution: { text: "Offline lyrics" },
    fetchedAt: sidecar.generatedAt || Date.now(),
  };
}

/** Line-level rows for the compact player renderer. Uses real line times only. */
export function sidecarToLyricLines(sidecar: OfflineLyricsSidecar): Array<{ time: number; text: string }> {
  return sidecar.lines
    .filter((line) => line.text.trim().length > 0)
    .map((line) => ({ time: line.startMs / 1000, text: line.text }));
}
