import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as nodeModule from "node:module";

// Load the resolver directly with the `@/` alias hook, and stub `fetch` so the
// provider order, fallback and per-song override are tested without the network.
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

const resolverPath = pathToFileURL(
  path.join(rootDir, "src", "lib", "lyrics", "lyricsServer.ts"),
).href;
const { resolveLyrics } = await import(resolverPath);

let calls: string[] = [];
const realFetch = globalThis.fetch;

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    return handler(url, init);
  }) as typeof fetch;
}

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("falls through to the next provider when one has no lyrics", async () => {
  stubFetch((url) => {
    if (url.includes("unison.betterlyrics.org")) {
      return new Response(JSON.stringify({ success: false, error: "Lyrics not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("lrclib.net/api/get")) {
      return new Response(
        JSON.stringify({
          trackName: "X",
          artistName: "Y",
          syncedLyrics: "[00:01.00]Hello\n[00:02.00]World",
          plainLyrics: "Hello\nWorld",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("no", { status: 404 });
  });

  const result = await resolveLyrics(
    { title: "X", artist: "Y", durationSec: 100 },
    { order: ["unison", "lrclib"] },
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payload.provider, "lrclib");
  assert.equal(result.payload.syncType, "line");
  assert.equal(result.payload.lyrics.lines.length, 2);
  assert.equal(result.payload.lyrics.lines[0].startMs, 1000);
  assert.equal(result.payload.attribution?.text, "Lyrics from LRCLIB");
  assert.ok(calls.some((url) => url.includes("unison.betterlyrics.org")));
  assert.ok(calls.some((url) => url.includes("lrclib.net")));
});

test("a per-song source override tries only that provider and keeps attribution", async () => {
  stubFetch((url) => {
    if (url.includes("unison.betterlyrics.org")) {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            videoId: "abc123",
            keyId: "u1",
            displayName: "Tester",
            format: "ttml",
            lyrics:
              '<tt xml:lang="en" xmlns="http://www.w3.org/ns/ttml"><body><p begin="1.0" end="2.0"><span begin="1.0" end="1.5">Hi </span><span begin="1.5" end="2.0">there</span></p></body></tt>',
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("no", { status: 404 });
  });

  const result = await resolveLyrics(
    { title: "X", artist: "Y", videoId: "abc123" },
    { provider: "unison", order: ["lrclib", "unison"] },
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payload.provider, "unison");
  assert.equal(result.payload.syncType, "word");
  assert.equal(result.payload.lyrics.isWordSynced, true);
  assert.equal(result.payload.attribution?.text, "Lyrics from Unison");
  assert.equal(result.payload.attribution?.url, "https://unison.betterlyrics.org/song/abc123");
  assert.equal(result.payload.attribution?.submitter, "Tester");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("unison.betterlyrics.org"));
});

test("reports every failed provider when none returns lyrics", async () => {
  stubFetch(
    () =>
      new Response(JSON.stringify({ error: "API key required" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
  );

  const result = await resolveLyrics(
    { title: "X", artist: "Y" },
    { order: ["better-lyrics", "better-lyrics-qq"] },
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(
    result.attempts.map((attempt: { provider: string }) => attempt.provider),
    ["better-lyrics", "better-lyrics-qq"],
  );
});

test("prefers word-synced lyrics from a later provider over a line-synced match", async () => {
  stubFetch((url) => {
    if (url.includes("lrclib.net/api/get")) {
      return new Response(
        JSON.stringify({
          trackName: "X",
          artistName: "Y",
          syncedLyrics: "[00:01.00]Hello\n[00:02.00]World",
          plainLyrics: "Hello\nWorld",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("unison.betterlyrics.org")) {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            videoId: "abc123",
            format: "ttml",
            lyrics:
              '<tt xml:lang="en" xmlns="http://www.w3.org/ns/ttml"><body><p begin="1.0" end="2.0"><span begin="1.0" end="1.5">Hi </span><span begin="1.5" end="2.0">there</span></p></body></tt>',
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("no", { status: 404 });
  });

  const result = await resolveLyrics(
    { title: "X", artist: "Y", durationSec: 100 },
    { order: ["lrclib", "unison"] },
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payload.provider, "unison");
  assert.equal(result.payload.syncType, "word");
  assert.equal(result.payload.lyrics.isWordSynced, true);
  assert.ok(calls.some((url) => url.includes("lrclib.net")));
  assert.ok(calls.some((url) => url.includes("unison.betterlyrics.org")));
});

test("returns line-synced lyrics without trying providers that cannot add word timing", async () => {
  stubFetch((url) => {
    if (url.includes("lrclib.net/api/get")) {
      return new Response(
        JSON.stringify({
          trackName: "X",
          artistName: "Y",
          syncedLyrics: "[00:01.00]Hello\n[00:02.00]World",
          plainLyrics: "Hello\nWorld",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("no", { status: 404 });
  });

  const result = await resolveLyrics(
    { title: "X", artist: "Y", durationSec: 100 },
    { order: ["lrclib", "netease"] },
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payload.provider, "lrclib");
  assert.equal(result.payload.syncType, "line");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("lrclib.net"));
});

test("keeps plain lyrics as fallback while checking later providers for timed lyrics", async () => {
  stubFetch((url) => {
    if (url.includes("unison.betterlyrics.org")) {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            videoId: "abc123",
            format: "plain",
            lyrics: "Hello\nWorld",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("lrclib.net/api/get")) {
      return new Response(
        JSON.stringify({
          trackName: "X",
          artistName: "Y",
          syncedLyrics: "[00:01.00]Hello\n[00:02.00]World",
          plainLyrics: "Hello\nWorld",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("no", { status: 404 });
  });

  const timed = await resolveLyrics(
    { title: "X", artist: "Y", durationSec: 100 },
    { order: ["unison", "lrclib"] },
  );

  assert.equal(timed.ok, true);
  if (!timed.ok) return;
  assert.equal(timed.payload.provider, "lrclib");
  assert.equal(timed.payload.syncType, "line");

  stubFetch((url) => {
    if (url.includes("unison.betterlyrics.org")) {
      return new Response(
        JSON.stringify({
          success: true,
          data: { videoId: "abc123", format: "plain", lyrics: "Hello\nWorld" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("no", { status: 404 });
  });

  const plain = await resolveLyrics(
    { title: "X", artist: "Y" },
    { order: ["unison", "lrclib"] },
  );

  assert.equal(plain.ok, true);
  if (!plain.ok) return;
  assert.equal(plain.payload.provider, "unison");
  assert.equal(plain.payload.syncType, "plain");
  assert.equal(plain.payload.lyrics.untimedLines.length, 2);
});

test("BiniLyrics result is fetched from the returned TTML file", async () => {
  stubFetch((url) => {
    if (url.startsWith("https://lyrics-api.binimum.org/")) {
      return new Response(
        JSON.stringify({
          total: 1,
          results: [
            {
              track_name: "X",
              artist_name: "Y",
              duration: 100,
              timing_type: "word",
              lyricsUrl: "https://lrc.red/s/ABC.ttml",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === "https://lrc.red/s/ABC.ttml") {
      return new Response(
        '<tt xml:lang="en" xmlns="http://www.w3.org/ns/ttml"><body><p begin="0" end="2"><span begin="0" end="1">One </span><span begin="1" end="2">two</span></p></body></tt>',
        { status: 200, headers: { "content-type": "application/xml" } },
      );
    }
    return new Response("no", { status: 404 });
  });

  const result = await resolveLyrics({ title: "X", artist: "Y", durationSec: 100 }, { provider: "binilyrics" });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payload.provider, "binilyrics");
  assert.equal(result.payload.syncType, "word");
  assert.equal(result.payload.attribution?.text, "Lyrics from BiniLyrics");
});
