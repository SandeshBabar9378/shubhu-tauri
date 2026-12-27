import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as nodeModule from "node:module";

// Load the TypeScript sources directly. `node --test` strips the types, and
// this hook resolves the `@/` alias used inside the parsers.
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
        return {
          url: pathToFileURL(path.join(rootDir, "src", `${rel}.ts`)).href,
          shortCircuit: true,
        };
      }
      return nextResolve(specifier, context);
    },
  });
}

const parsersPath = pathToFileURL(path.join(rootDir, "src", "lib", "lyrics", "parsers.ts")).href;
const karaokePath = pathToFileURL(path.join(rootDir, "src", "lib", "lyrics", "karaoke.ts")).href;

const {
  parseLrcToLyrics,
  parseQrcToLyrics,
  parsePlainToLyrics,
  parseLyricsContent,
  sniffLyricsFormat,
} = await import(parsersPath);
const { getPartFills } = await import(karaokePath);

test("line-level LRC keeps line timing and splits words for display", () => {
  const lyrics = parseLrcToLyrics(
    "[ar:Paradox]\n[ti:Jaadugar]\n[00:01.00]Pehla line\n[00:05.50]Doosra line",
  );

  assert.equal(lyrics.isWordSynced, false);
  assert.equal(lyrics.timing, "line");
  assert.equal(lyrics.lines.length, 2);
  assert.equal(lyrics.lines[0].startMs, 1000);
  assert.equal(lyrics.lines[0].endMs, 5500);
  assert.equal(lyrics.lines[0].text, "Pehla line");
  assert.equal(lyrics.lines[0].parts.length, 2);
  assert.equal(lyrics.lines[0].parts[0].timed, false);
  assert.equal(lyrics.lines[1].startMs, 5500);
  assert.equal(lyrics.lines[1].endMs, 10500);
});

test("enhanced LRC word tags become timed word parts", () => {
  const lyrics = parseLrcToLyrics(
    "[00:01.00]<00:01.00>Hello <00:01.50>world <00:02.00>\n[00:03.00]next",
  );

  assert.equal(lyrics.isWordSynced, true);
  assert.equal(lyrics.timing, "word");
  assert.equal(lyrics.lines.length, 2);
  const first = lyrics.lines[0];
  assert.equal(first.text, "Hello world ");
  assert.equal(first.parts.length, 2);
  assert.equal(first.parts[0].startMs, 1000);
  assert.equal(first.parts[0].endMs, 1500);
  assert.equal(first.parts[1].startMs, 1500);
  assert.equal(first.parts[1].endMs, 2000);
  assert.equal(first.endMs, 3000);
});

test("LRC line end uses the supplied duration when it is the last line", () => {
  const lyrics = parseLrcToLyrics("[00:10.00]Last line", { durationMs: 180000 });
  assert.equal(lyrics.lines.length, 1);
  assert.equal(lyrics.lines[0].startMs, 10000);
  assert.equal(lyrics.lines[0].endMs, 180000);
  assert.equal(lyrics.durationMs, 180000);
});

test("repeated timestamps on one LRC line create separate lines", () => {
  const lyrics = parseLrcToLyrics("[00:10.00][00:30.00]Chorus");
  assert.equal(lyrics.lines.length, 2);
  assert.equal(lyrics.lines[0].startMs, 10000);
  assert.equal(lyrics.lines[1].startMs, 30000);
});

test("QRC keeps absolute word timings", () => {
  const lyrics = parseQrcToLyrics(
    "[ti:Jaadugar]\n[1000,2000]Tu(1000,400) hi(1400,600)\n[3500,1500]Jaadugar(3500,800)",
  );

  assert.equal(lyrics.isWordSynced, true);
  assert.equal(lyrics.lines.length, 2);
  const first = lyrics.lines[0];
  assert.equal(first.startMs, 1000);
  assert.equal(first.text, "Tu hi");
  assert.equal(first.parts.length, 2);
  assert.equal(first.parts[0].startMs, 1000);
  assert.equal(first.parts[0].endMs, 1400);
  assert.equal(first.parts[1].startMs, 1400);
  assert.equal(first.parts[1].endMs, 2000);
  assert.equal(lyrics.lines[1].parts[0].endMs, 4300);
});

test("LRC without timestamps falls back to plain lines, never fake sync", () => {
  const lyrics = parseLrcToLyrics("[ar:X]\nline one\nline two");
  assert.equal(lyrics.lines.length, 0);
  assert.deepEqual(lyrics.untimedLines, ["line one", "line two"]);
  assert.equal(lyrics.isWordSynced, false);
});

test("plain parser keeps lines untimed", () => {
  const lyrics = parsePlainToLyrics("\nFirst\n\nSecond\n");
  assert.equal(lyrics.lines.length, 0);
  assert.deepEqual(lyrics.untimedLines, ["First", "Second"]);
  assert.equal(lyrics.durationMs, 0);
});

test("line-level LRC words fill left to right across the line window", () => {
  const lyrics = parseLrcToLyrics("[00:00.00]Hum tere bin");
  const line = lyrics.lines[0];
  assert.deepEqual(getPartFills(line, 0), [0, 0, 0]);
  const half = getPartFills(line, 2500);
  assert.equal(half[0], 1);
  assert.ok(half[1] > 0 && half[1] < 1);
  assert.equal(half[2], 0);
  assert.deepEqual(getPartFills(line, 5000), [1, 1, 1]);
});

test("format sniffing and dispatch pick the right parser", () => {
  assert.equal(sniffLyricsFormat("<tt xmlns=\"x\"><body/></tt>"), "ttml");
  assert.equal(sniffLyricsFormat("[1000,2000]Tu(1000,400)"), "qrc");
  assert.equal(sniffLyricsFormat("[00:12.34]line"), "lrc");
  assert.equal(sniffLyricsFormat("just words"), "plain");

  const plain = parseLyricsContent("just words", "plain");
  assert.deepEqual(plain.untimedLines, ["just words"]);
});
