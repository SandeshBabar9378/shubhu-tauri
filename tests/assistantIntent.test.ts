import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const rootDir = process.cwd();
const intentPath = pathToFileURL(path.join(rootDir, "src", "lib", "assistant", "intent.ts")).href;
const {
  ASSISTANT_ACTION_ALLOWLIST,
  parseAssistantIntentJson,
  parseLocalAssistantCommand,
  validateAssistantIntent,
}: {
  ASSISTANT_ACTION_ALLOWLIST: readonly string[];
  parseAssistantIntentJson: (raw: string) => unknown;
  parseLocalAssistantCommand: (message: string) => unknown;
  validateAssistantIntent: (value: unknown) => Record<string, unknown> | null;
} = await import(intentPath);

test("assistant validates play_query intents and drops invalid fields", () => {
  const intent = validateAssistantIntent({
    action: "play_query",
    query: "  Bollywood chill songs  ",
    mood: "chill",
    language: "bollywood",
    artist: "Arijit Singh",
    count: 500,
    script: "process.exit(1)",
  });
  assert.deepEqual(intent, {
    action: "play_query",
    query: "Bollywood chill songs",
    mood: "chill",
    language: "bollywood",
    artist: "Arijit Singh",
    count: 50,
  });
});

test("assistant rejects unknown actions, bad payloads and non-allowlisted commands", () => {
  assert.equal(validateAssistantIntent(null), null);
  assert.equal(validateAssistantIntent({ action: "run_shell", command: "rm -rf /" }), null);
  assert.equal(validateAssistantIntent({ action: "play_query" }), null);
  assert.equal(validateAssistantIntent({ action: "play_query", query: "x", mood: "hacked" })?.action, "play_query");
  assert.equal(validateAssistantIntent({ action: "playback", command: "delete_everything" }), null);
  assert.equal(validateAssistantIntent({ action: "delete_playlist", playlistName: "" }), null);
  assert.ok(ASSISTANT_ACTION_ALLOWLIST.includes("create_playlist"));
});

test("assistant validates create_playlist and destructive intents", () => {
  const create = validateAssistantIntent({
    action: "create_playlist",
    name: "Gym Mix",
    query: "gym songs",
    count: 20,
    source: "search",
    mood: "gym",
  });
  assert.equal(create?.action, "create_playlist");
  assert.equal(create?.name, "Gym Mix");
  assert.equal(create?.count, 20);
  const del = validateAssistantIntent({ action: "delete_playlist", playlistName: "Old Mix" });
  assert.deepEqual(del, { action: "delete_playlist", playlistName: "Old Mix" });
});

test("assistant parses Gemini JSON output with markdown fences", () => {
  const parsed = parseAssistantIntentJson('```json\n{"action":"play_similar"}\n```');
  assert.deepEqual(parsed, { action: "play_similar" });
  assert.equal(parseAssistantIntentJson("not json"), null);
});

test("local parser handles basic playback and like commands", () => {
  assert.deepEqual(parseLocalAssistantCommand("Next song"), { action: "playback", command: "next" });
  assert.deepEqual(parseLocalAssistantCommand("agli song"), { action: "playback", command: "next" });
  assert.deepEqual(parseLocalAssistantCommand("Previous song"), { action: "playback", command: "previous" });
  assert.deepEqual(parseLocalAssistantCommand("Pause music."), { action: "playback", command: "pause" });
  assert.deepEqual(parseLocalAssistantCommand("Resume music"), { action: "playback", command: "resume" });
  assert.deepEqual(parseLocalAssistantCommand("Shuffle my playlist"), { action: "playback", command: "shuffle" });
  assert.deepEqual(parseLocalAssistantCommand("Like this song"), { action: "like_current" });
});

test("local parser does not swallow natural-language song requests", () => {
  assert.equal(parseLocalAssistantCommand("Kuch Bollywood chill songs lagao"), null);
  assert.equal(parseLocalAssistantCommand("Play downloaded chill songs"), null);
  assert.equal(parseLocalAssistantCommand("Make a romantic playlist"), null);
});
