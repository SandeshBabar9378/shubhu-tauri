import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const rootDir = process.cwd();
const sidecarPath = pathToFileURL(path.join(rootDir, "src", "lib", "lyrics", "lyricsSidecar.ts")).href;
const prefsPath = pathToFileURL(path.join(rootDir, "src", "lib", "lyrics", "offlineLyricsPrefs.ts")).href;
const {
  LYRICS_SIDECAR_FORMAT,
  LYRICS_SIDECAR_SCHEMA_VERSION,
  buildOfflineLyricsSidecar,
  buildRecordingKey,
  parseLyricsSidecar,
  serializeLyricsSidecar,
  sidecarToLyricLines,
  sidecarToParsedLyrics,
}: {
  LYRICS_SIDECAR_FORMAT: string;
  LYRICS_SIDECAR_SCHEMA_VERSION: number;
  buildOfflineLyricsSidecar: (track: Record<string, unknown>, payload: unknown, romanizedLines?: string[] | null) => Record<string, unknown>;
  buildRecordingKey: (input: Record<string, unknown>) => string;
  parseLyricsSidecar: (raw: string) => Record<string, any> | null;
  serializeLyricsSidecar: (sidecar: Record<string, unknown>) => string;
  sidecarToLyricLines: (sidecar: Record<string, any>) => Array<{ time: number; text: string }>;
  sidecarToParsedLyrics: (sidecar: Record<string, any>) => Record<string, any>;
} = await import(sidecarPath);
const { isDownloadLyricsWithSongsEnabled }: { isDownloadLyricsWithSongsEnabled: () => boolean } = await import(prefsPath);

const track = {
  id: "vid-1",
  title: "Tum Hi Ho",
  artist: "Arijit Singh",
  album: "Aashiqui 2",
  duration: 261,
  youtubeId: "vid-1",
};

const payload = {
  provider: "binilyrics",
  providerLabel: "BiniLyrics",
  syncType: "word",
  fetchedAt: 1,
  lyrics: {
    language: "hi",
    timing: "word",
    isWordSynced: true,
    timingMode: "Word",
    durationMs: 261000,
    lyricOffsetMs: null,
    songwriters: ["Mithoon"],
    agents: [],
    untimedLines: [],
    lines: [
      {
        id: "L1",
        key: "1",
        startMs: 1000,
        endMs: 5000,
        text: "तुम मेरे साथ हो",
        agent: null,
        songPart: null,
        hasWordTiming: true,
        parts: [
          { text: "तुम ", startMs: 1000, endMs: 2000, timed: true, isBackground: false },
          { text: "मेरे ", startMs: 2000, endMs: 3500, timed: true, isBackground: false },
          { text: "साथ हो", startMs: 3500, endMs: 5000, timed: true, isBackground: false },
        ],
        translations: { en: "You are with me" },
        romanization: "Tum mere saath ho",
        romanizationLanguage: "hi-Latn",
        timedRomanization: [],
      },
      {
        id: "L2",
        key: "2",
        startMs: 6000,
        endMs: 9000,
        text: "तुम मेरे साथ हो",
        agent: null,
        songPart: null,
        hasWordTiming: false,
        parts: [{ text: "तुम मेरे साथ हो", startMs: null, endMs: null, timed: false, isBackground: false }],
        translations: {},
        romanization: null,
        romanizationLanguage: null,
        timedRomanization: [],
      },
    ],
  },
};

test("lyrics sidecar round-trips identity, timestamps, translations and romanization", () => {
  const sidecar = buildOfflineLyricsSidecar(track, payload, ["Tum mere saath ho", "Tum mere saath ho"]);
  assert.equal(sidecar.format, LYRICS_SIDECAR_FORMAT);
  assert.equal(sidecar.schemaVersion, LYRICS_SIDECAR_SCHEMA_VERSION);
  assert.equal(sidecar.recordingKey, buildRecordingKey({ ...track, durationSec: track.duration }));
  assert.deepEqual(sidecar.romanizedLines, ["Tum mere saath ho", "Tum mere saath ho"]);

  const parsed = parseLyricsSidecar(serializeLyricsSidecar(sidecar));
  assert.ok(parsed);
  assert.equal(parsed?.songId, "vid-1");
  assert.equal(parsed?.videoId, "vid-1");
  assert.equal(parsed?.lines[0].startMs, 1000);
  assert.equal(parsed?.lines[0].parts[0].startMs, 1000);
  assert.equal(parsed?.lines[0].translations.en, "You are with me");
  assert.equal(parsed?.lines[0].romanization, "Tum mere saath ho");
  assert.deepEqual(parsed?.romanizedLines, ["Tum mere saath ho", "Tum mere saath ho"]);

  const normalized = sidecarToParsedLyrics(parsed!);
  assert.equal(normalized.lines[0].parts[0].timed, true);
  assert.equal(normalized.lines[1].hasWordTiming, false);
  // No timestamps are invented for untimed lines.
  assert.equal(normalized.lines[1].parts[0].startMs, null);
  assert.equal(normalized.lines[1].parts[0].timed, false);
  const lyricLines = sidecarToLyricLines(parsed!);
  assert.equal(lyricLines[0].time, 1);
  assert.equal(lyricLines[1].text, "तुम मेरे साथ हो");
});

test("lyrics sidecar rejects foreign, malformed and wrong-version files", () => {
  assert.equal(parseLyricsSidecar("not json"), null);
  assert.equal(parseLyricsSidecar(JSON.stringify({ format: "other", schemaVersion: 1 })), null);
  const sidecar = buildOfflineLyricsSidecar(track, payload);
  const wrongVersion = { ...sidecar, schemaVersion: 99 };
  assert.equal(parseLyricsSidecar(JSON.stringify(wrongVersion)), null);
});

test("recording identity distinguishes different versions", () => {
  const original = buildRecordingKey({ ...track, durationSec: track.duration });
  const remix = buildRecordingKey({ ...track, title: "Tum Hi Ho (Remix)", durationSec: track.duration });
  const longer = buildRecordingKey({ ...track, durationSec: 320 });
  assert.notEqual(original, remix);
  assert.notEqual(original, longer);
  assert.equal(original, buildRecordingKey({ ...track, title: "  tum   hi ho ", durationSec: track.duration }));
});

test("download lyrics with songs preference defaults to OFF", () => {
  assert.equal(isDownloadLyricsWithSongsEnabled(), false);
});
