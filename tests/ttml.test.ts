import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as nodeModule from "node:module";

// Load the TypeScript sources directly. `node --test` strips the types, and
// this hook resolves the `@/` alias used by the karaoke helpers.
const rootDir = process.cwd();

type RegisterHooksFn = (hooks: {
  resolve: (
    specifier: string,
    context: unknown,
    nextResolve: (specifier: string, context: unknown) => unknown,
  ) => unknown;
}) => void;

const registerHooks = (nodeModule as unknown as { registerHooks?: RegisterHooksFn }).registerHooks;
if (typeof registerHooks === "function") {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@/")) {
        const rel = specifier.slice(2);
        const resolvedUrl = pathToFileURL(path.join(rootDir, "src", `${rel}.ts`)).href;
        return { url: resolvedUrl, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const ttmlPath = pathToFileURL(path.join(rootDir, "src", "lib", "lyrics", "ttml.ts")).href;
const karaokePath = pathToFileURL(path.join(rootDir, "src", "lib", "lyrics", "karaoke.ts")).href;

const { parseTtml, parseTtmlTime, isRtlLanguage, TtmlParseError } = await import(ttmlPath);
const { getPartFills, getLineFill, findActiveLineIndex, isPastLastLine } = await import(karaokePath);

function fixture(name: string): string {
  const file = path.join(rootDir, "tests", "fixtures", "ttml", name);
  const payload = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(typeof payload.ttml, "string", `${name} should contain TTML`);
  return payload.ttml;
}

// ─── Time expressions ──────────────────────────────────────────────────────

test("TTML time expressions parse without inventing values", () => {
  assert.equal(parseTtmlTime("0.451"), 451);
  assert.equal(parseTtmlTime("1.5s"), 1500);
  assert.equal(parseTtmlTime("250ms"), 250);
  assert.equal(parseTtmlTime("01:02.500"), 62500);
  assert.equal(parseTtmlTime("1:02:03.000"), 3723000);
  assert.equal(parseTtmlTime("2:33.181"), 153181);
  assert.equal(parseTtmlTime(""), null);
  assert.equal(parseTtmlTime(null), null);
  assert.equal(parseTtmlTime("not a time"), null);
});

// ─── Real provider documents ───────────────────────────────────────────────

test("English word-level TTML keeps syllable parts and line boundaries", () => {
  const lyrics = parseTtml(fixture("en-word.json"));

  assert.equal(lyrics.language, "en");
  assert.equal(lyrics.timingMode, "Word");
  assert.equal(lyrics.timing, "word");
  assert.equal(lyrics.isWordSynced, true);
  assert.equal(lyrics.durationMs, 153181);
  assert.equal(lyrics.lyricOffsetMs, null);
  assert.equal(lyrics.lines.length, 36);
  assert.equal(lyrics.untimedLines.length, 0);

  const first = lyrics.lines[0];
  assert.equal(first.key, "L1");
  assert.equal(first.startMs, 0);
  assert.equal(first.endMs, 1539);
  assert.equal(first.text, "I lo—");
  assert.equal(first.songPart, "Intro");
  assert.equal(first.hasWordTiming, true);
  assert.equal(first.parts.length, 3);
  assert.equal(first.parts[0].text, "I");
  assert.equal(first.parts[0].startMs, 0);
  assert.equal(first.parts[0].endMs, 451);
  assert.equal(first.parts[1].text, " ");
  assert.equal(first.parts[1].timed, false);
  assert.equal(first.parts[2].text, "lo—");
  assert.equal(first.parts[2].startMs, 451);
});

test("Japanese word-level TTML preserves CJK text and lyric offset metadata", () => {
  const lyrics = parseTtml(fixture("ja-word.json"));

  assert.equal(lyrics.language, "ja");
  assert.equal(lyrics.isWordSynced, true);
  assert.equal(lyrics.lyricOffsetMs, 58);
  assert.deepEqual(lyrics.agents.map((agent: { id: string }) => agent.id).sort(), ["v1", "v2000"]);
  assert.equal(lyrics.lines.length, 74);

  const first = lyrics.lines[0];
  assert.equal(first.text, "無敵の笑顔で荒らすメディア");
  assert.equal(first.parts.length, 6);
  assert.equal(first.parts.every((part: { timed: boolean }) => part.timed), true);
  assert.equal(first.parts[0].startMs, 589);
  assert.equal(first.parts[5].endMs, 3197);
});

test("Hindi line-level TTML stays line-synced and keeps its metadata", () => {
  const lyrics = parseTtml(fixture("hi-line.json"));

  assert.equal(lyrics.language, "en");
  assert.equal(lyrics.timingMode, "Line");
  assert.equal(lyrics.timing, "line");
  assert.equal(lyrics.isWordSynced, false);
  assert.equal(lyrics.lyricOffsetMs, 7444);
  assert.deepEqual(lyrics.songwriters, ["Mithoon"]);
  assert.equal(lyrics.lines.length, 36);

  const first = lyrics.lines[0];
  assert.equal(first.text, "Hum tere bin ab reh nahi sakte");
  assert.equal(first.startMs, 10228);
  assert.equal(first.endMs, 15128);
  assert.equal(first.songPart, "Verse");
  assert.equal(first.hasWordTiming, false);
  assert.equal(first.parts.length, 1);
  assert.equal(first.parts[0].timed, false);
});

// ─── Translations, transliterations, background vocals ─────────────────────

const RICH_TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" itunes:timing="Word" xml:lang="hi">
  <head>
    <metadata>
      <ttm:agent type="person" xml:id="v1"><ttm:name type="full">Singer</ttm:name></ttm:agent>
      <iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal">
        <translations>
          <translation xml:lang="en"><text for="L1">You are my everything</text></translation>
        </translations>
        <transliterations>
          <transliteration xml:lang="hi-Latn">
            <text for="L1"><span begin="1.0" end="1.5">tum</span><span begin="1.5" end="2.0">hi</span><span begin="2.0" end="2.5">ho</span></text>
          </transliteration>
        </transliterations>
        <audio lyricOffset="1.25" role="spatial"/>
      </iTunesMetadata>
    </metadata>
  </head>
  <body dur="12.0s">
    <div itunes:songPart="Verse">
      <p begin="1.0" end="2.5" itunes:key="L1" ttm:agent="v1"><span begin="1.0" end="1.5">तुम</span><span begin="1.5" end="2.0">ही</span><span begin="2.0" end="2.5">हो</span></p>
      <p begin="3.0" end="4.5" itunes:key="L1"><span begin="3.0" end="3.5">तुम</span><span begin="3.5" end="4.5" ttm:role="x-bg"><span begin="3.5" end="4.0">(हो)</span><span begin="4.0" end="4.5">(हो)</span></span></p>
      <p>This line has no timing</p>
    </div>
  </body>
</tt>`;

test("translations, romanization and background vocals map by itunes:key", () => {
  const lyrics = parseTtml(RICH_TTML);

  assert.equal(lyrics.language, "hi");
  assert.equal(lyrics.lyricOffsetMs, 1250);
  assert.equal(lyrics.agents[0].name, "Singer");
  assert.deepEqual(lyrics.untimedLines, ["This line has no timing"]);

  assert.equal(lyrics.lines.length, 2);
  const [first, second] = lyrics.lines;

  // A repeated chorus key receives the same translation.
  assert.equal(first.translations.en, "You are my everything");
  assert.equal(second.translations.en, "You are my everything");

  assert.equal(first.romanization, "tumhiho");
  assert.equal(first.romanizationLanguage, "hi-Latn");
  assert.equal(first.timedRomanization.length, 3);
  assert.equal(first.timedRomanization[1].startMs, 1500);

  // Background vocals keep their parts and line text.
  assert.equal(second.text, "तुम(हो)(हो)");
  assert.equal(second.parts.length, 3);
  assert.equal(second.parts[1].isBackground, true);
  assert.equal(second.parts[1].startMs, 3500);
  assert.equal(second.parts[2].isBackground, true);
});

// ─── Failure modes ─────────────────────────────────────────────────────────

test("malformed TTML throws rather than returning empty lyrics", () => {
  assert.throws(() => parseTtml(""), TtmlParseError);
  assert.throws(() => parseTtml("<tt><body><p>oops</body></tt>"), TtmlParseError);
  assert.throws(() => parseTtml("<html><body/></html>"), TtmlParseError);
});

test("documents without timing never produce invented timestamps", () => {
  const lyrics = parseTtml(
    "<tt xml:lang=\"en\"><body><p>Just words</p><p>No clock</p></body></tt>",
  );
  assert.equal(lyrics.lines.length, 0);
  assert.deepEqual(lyrics.untimedLines, ["Just words", "No clock"]);
  assert.equal(lyrics.isWordSynced, false);
  assert.equal(lyrics.durationMs, 0);
});

test("RTL languages are recognised from the document language", () => {
  assert.equal(isRtlLanguage("ar"), true);
  assert.equal(isRtlLanguage("ur-PK"), true);
  assert.equal(isRtlLanguage("he"), true);
  assert.equal(isRtlLanguage("hi"), false);
  assert.equal(isRtlLanguage(null), false);
});

// ─── Karaoke fill maths ────────────────────────────────────────────────────

const LINE = {
  id: "L1",
  key: "L1",
  startMs: 1000,
  endMs: 4000,
  text: "na ma",
  agent: "v1",
  songPart: null,
  hasWordTiming: true,
  translations: {},
  romanization: null,
  romanizationLanguage: null,
  timedRomanization: [],
  parts: [
    { text: "na", startMs: 1000, endMs: 2000, timed: true, isBackground: false },
    { text: " ", startMs: null, endMs: null, timed: false, isBackground: false },
    { text: "ma", startMs: 2000, endMs: 4000, timed: true, isBackground: false },
  ],
};

test("part fills advance left to right and spaces follow the previous word", () => {
  assert.deepEqual(getPartFills(LINE, 500), [0, 0, 0]);
  assert.deepEqual(getPartFills(LINE, 1000), [0, 0, 0]);
  const half = getPartFills(LINE, 1500);
  assert.deepEqual(half, [0.5, 0.5, 0]);
  assert.deepEqual(getPartFills(LINE, 2000), [1, 1, 0]);
  const later = getPartFills(LINE, 3000);
  assert.deepEqual(later, [1, 1, 0.5]);
  assert.deepEqual(getPartFills(LINE, 4000), [1, 1, 1]);
  assert.deepEqual(getPartFills(LINE, 9000), [1, 1, 1]);
});

test("line-level documents fill the whole line across their real window", () => {
  const LINE_LEVEL = {
    ...LINE,
    hasWordTiming: false,
    parts: [{ text: "Hum tere bin", startMs: null, endMs: null, timed: false, isBackground: false }],
  };

  assert.deepEqual(getPartFills(LINE_LEVEL, 0), [0]);
  assert.deepEqual(getPartFills(LINE_LEVEL, 1750), [0.25]);
  assert.deepEqual(getPartFills(LINE_LEVEL, 2500), [0.5]);
  assert.deepEqual(getPartFills(LINE_LEVEL, 4000), [1]);
});

test("line fill and active line lookup follow real begin/end times", () => {
  assert.equal(getLineFill(LINE, 0), 0);
  assert.equal(getLineFill(LINE, 2500), 0.5);
  assert.equal(getLineFill(LINE, 9000), 1);

  const lines = [
    { ...LINE, id: "A", startMs: 0, endMs: 4000 },
    { ...LINE, id: "B", startMs: 5000, endMs: 8000 },
    { ...LINE, id: "C", startMs: 10000, endMs: 12000 },
  ];

  assert.equal(findActiveLineIndex(lines, -1), -1);
  assert.equal(findActiveLineIndex(lines, 0), 0);
  assert.equal(findActiveLineIndex(lines, 4999), 0);
  assert.equal(findActiveLineIndex(lines, 5000), 1);
  assert.equal(findActiveLineIndex(lines, 11000), 2);
  assert.equal(findActiveLineIndex(lines, 99999), 2);
  assert.equal(isPastLastLine(lines, 11000), false);
  assert.equal(isPastLastLine(lines, 13000), true);
});
