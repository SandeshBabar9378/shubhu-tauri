import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as nodeModule from "node:module";

// Load the server module directly. `node --test` strips types; the hook
// resolves the `@/` alias used by the shared API types (type-only import).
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

const serverPath = pathToFileURL(
  path.join(rootDir, "src", "lib", "lyrics", "betterLyricsServer.ts"),
).href;
const { fetchBetterLyrics } = await import(serverPath);

const query = { title: "Tum Hi Ho", artist: "Arijit Singh", album: "Aashiqui 2", durationSec: 262 };

interface FetchCall {
  url: string;
  init: RequestInit;
}
let calls: FetchCall[] = [];
const realFetch = globalThis.fetch;

function stubFetch(handler: (call: FetchCall) => Response | Promise<Response>) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
}

function restore() {
  globalThis.fetch = realFetch;
}

test.afterEach(restore);

test("sends every provider parameter, URL-encoded, from the server", async () => {
  stubFetch(
    () =>
      new Response(JSON.stringify({ ttml: "<tt><body><p begin='0' end='1'>hi</p></body></tt>", score: 91 }), {
        status: 200,
        headers: { "x-cache-status": "HIT", "x-auth-mode": "public" },
      }),
  );
  const previousKey = process.env.BETTER_LYRICS_API_KEY;
  delete process.env.BETTER_LYRICS_API_KEY;

  const result = await fetchBetterLyrics(query);

  assert.equal(result.kind, "ok");
  assert.equal(result.kind === "ok" && result.cacheStatus, "HIT");
  assert.equal(result.kind === "ok" && result.authMode, "public");
  assert.equal(result.kind === "ok" && result.score, 91);

  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, "https://api.betterlyrics.org/getLyrics");
  assert.equal(url.searchParams.get("s"), "Tum Hi Ho");
  assert.equal(url.searchParams.get("a"), "Arijit Singh");
  assert.equal(url.searchParams.get("al"), "Aashiqui 2");
  assert.equal(url.searchParams.get("d"), "262");
  // The key never exists in the browser; the header is added only on the server.
  assert.equal((calls[0].init.headers as Record<string, string>)["X-API-Key"], undefined);

  if (previousKey !== undefined) process.env.BETTER_LYRICS_API_KEY = previousKey;
});

test("adds the API key header when the server has one configured", async () => {
  stubFetch(() => new Response(JSON.stringify({ ttml: "<tt><body/></tt>" }), { status: 200 }));
  const previousKey = process.env.BETTER_LYRICS_API_KEY;
  process.env.BETTER_LYRICS_API_KEY = "test-key";

  await fetchBetterLyrics(query);
  assert.equal((calls[0].init.headers as Record<string, string>)["X-API-Key"], "test-key");

  if (previousKey === undefined) delete process.env.BETTER_LYRICS_API_KEY;
  else process.env.BETTER_LYRICS_API_KEY = previousKey;
});

test("rounds the duration and omits it when unknown", async () => {
  stubFetch(() => new Response(JSON.stringify({ ttml: "<tt><body/></tt>" }), { status: 200 }));
  await fetchBetterLyrics({ ...query, durationSec: 262.49 });
  await fetchBetterLyrics({ ...query, durationSec: 0 });

  const first = new URL(calls[0].url);
  const second = new URL(calls[1].url);
  assert.equal(first.searchParams.get("d"), "262");
  assert.equal(second.searchParams.has("d"), false);
});

test("missing metadata never reaches the provider", async () => {
  stubFetch(() => {
    throw new Error("should not be called");
  });
  const result = await fetchBetterLyrics({ title: "  ", artist: "", album: "", durationSec: 0 });
  assert.equal(result.kind, "bad_request");
  assert.equal(result.status, 400);
  assert.equal(calls.length, 0);
});

test("401, 404, 422, 429 and 503 become typed results, not exceptions", async () => {
  const cases: Array<[number, string, Record<string, string>]> = [
    [401, "auth_required", { "content-type": "application/json" }],
    [404, "not_found", { "content-type": "application/json" }],
    [422, "bad_request", { "content-type": "text/plain" }],
    [429, "rate_limited", { "content-type": "text/plain", "retry-after": "12" }],
    [503, "unavailable", { "content-type": "text/plain" }],
  ];

  for (const [status, kind, headers] of cases) {
    stubFetch(
      () =>
        new Response(
          headers["content-type"] === "application/json"
            ? JSON.stringify({ error: "upstream", message: "upstream says no" })
            : "plain text failure",
          { status, headers },
        ),
    );
    const result = await fetchBetterLyrics(query);
    assert.equal(result.kind, kind, `${status} should map to ${kind}`);
    assert.equal(result.kind !== "ok" && result.status, status);
  }
});

test("rate limiting keeps Retry-After and rate-limit type", async () => {
  stubFetch(
    () =>
      new Response("slow down", {
        status: 429,
        headers: { "retry-after": "12", "x-ratelimit-type": "burst" },
      }),
  );
  const result = await fetchBetterLyrics(query);
  assert.equal(result.kind, "rate_limited");
  assert.equal(result.kind !== "ok" && result.retryAfterSec, 12);
  assert.equal(result.kind !== "ok" && result.rateLimitType, "burst");
});

test("a 200 with no TTML is treated as unavailable", async () => {
  stubFetch(() => new Response(JSON.stringify({ score: 1 }), { status: 200 }));
  const result = await fetchBetterLyrics(query);
  assert.equal(result.kind, "unavailable");
  assert.equal(result.status, 502);
});

test("a 200 with unreadable JSON is treated as unavailable", async () => {
  stubFetch(() => new Response("<html>not json</html>", { status: 200 }));
  const result = await fetchBetterLyrics(query);
  assert.equal(result.kind, "unavailable");
});

test("network failures are reported, not thrown", async () => {
  stubFetch(() => {
    throw new TypeError("fetch failed");
  });
  const result = await fetchBetterLyrics(query);
  assert.equal(result.kind, "network_error");
  assert.equal(result.status, 0);
});

test("a request that outlives its timeout aborts as a network error", async () => {
  stubFetch(
    (call) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = call.init.signal as AbortSignal | undefined;
        signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      }),
  );

  const result = await fetchBetterLyrics(query, { timeoutMs: 25 });
  assert.equal(result.kind, "network_error");
  assert.match(result.kind !== "ok" ? result.message : "", /timed out/i);
});
