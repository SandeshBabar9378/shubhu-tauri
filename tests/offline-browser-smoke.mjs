// Run against a local production Next.js server and a disposable headless
// Chromium profile. The test intercepts external and API requests and only
// writes synthetic recordings into the test profile's IndexedDB.
// Pass --mini-swipes to exercise touch gestures and preference persistence.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkMiniPlayerSwipes } from "./mini-player-browser-check.mjs";

const testSwipes = process.argv.includes("--mini-swipes");
const testControls = process.argv.includes("--controls");
const captures = process.env.SHUBHU_SCREENSHOTS_DIR;
async function capture(name) {
  if (!captures) return;
  await mkdir(captures, { recursive: true });
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(join(captures, `${name}.png`), Buffer.from(data, "base64"));
}

const [{ webSocketDebuggerUrl }] = await (await fetch("http://127.0.0.1:9316/json/list")).json();
const socket = new WebSocket(webSocketDebuggerUrl);
await new Promise(resolve => socket.onopen = resolve);
let id = 0;
const pending = new Map();
const errors = [];
const streamRequests = [];
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
  if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description);
  if (message.method === "Network.requestWillBeSent" && /\/api\/(stream|download|next)\b/.test(message.params.request.url)) {
    streamRequests.push(message.params.request.url);
  }
};
async function send(method, params = {}) {
  const response = new Promise(resolve => pending.set(++id, resolve));
  socket.send(JSON.stringify({ id, method, params }));
  const message = await response;
  if (message.error) throw Error(JSON.stringify(message.error));
  return message.result;
}
async function evaluate(expression, userGesture = false) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description);
  return result.result.value;
}
async function until(expression) {
  for (let n = 0; n < 180; n++) {
    try {
      if (await evaluate(expression)) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(`Timed out: ${expression}\n${errors.join("\n")}`);
}
try {
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await send("Network.setBlockedURLs", { urls: ["https://*", "*://127.0.0.1:3197/api/*"] });
  await send("Page.enable");
  await send("Emulation.setEmulatedMedia", { features: [] });
  // The smoke test owns a disposable Chromium profile and must not reuse
  // the service worker or fixtures of a previous build.
  await send("Storage.clearDataForOrigin", { origin: "http://127.0.0.1:3197", storageTypes: "all" });
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send("Page.navigate", { url: "http://127.0.0.1:3197/" });
  await until("document.readyState === 'complete' && !!navigator.serviceWorker.controller");
  await evaluate(`(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("shubhu-offline", 3);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const audio = new ArrayBuffer(44 + ${testSwipes ? 1920000 : 32000});
    const bytes = new Uint8Array(audio);
    const format = new DataView(audio);
    const four = (offset, value) => bytes.set(new TextEncoder().encode(value), offset);
    four(0, "RIFF"); format.setUint32(4, bytes.length - 8, true);
    four(8, "WAVE"); four(12, "fmt "); format.setUint32(16, 16, true);
    format.setUint16(20, 1, true); format.setUint16(22, 1, true);
    format.setUint32(24, 8000, true); format.setUint32(28, 16000, true);
    format.setUint16(32, 2, true); format.setUint16(34, 16, true);
    four(36, "data"); format.setUint32(40, bytes.length - 44, true);
    const artworkBlob = new Blob([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfpoAAAAASUVORK5CYII="), c => c.charCodeAt(0))], { type: "image/png" });
    const tracks = ["One", "Unavailable", "Three"${testSwipes ? ', "Four"' : ""}].map(title => ({ id: title.toLowerCase(), title: "Fixture " + title, artist: "Synthetic", album: "Test", coverUrl: "", duration: ${testSwipes ? 120 : 2} }));
    await new Promise((resolve, reject) => {
      const tx = db.transaction(["collections", "audio"], "readwrite");
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      for (const track of tracks.filter(t => t.id !== "unavailable")) tx.objectStore("audio").put({
        ...track,
        localArtwork: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="' + (track.id === "one" ? "orchid" : "teal") + '"/></svg>'),
        savedAt: Date.now(), blob: new Blob([audio], { type: "audio/wav" }), size: bytes.length, mimeType: "audio/wav",
      });
      tx.objectStore("collections").put({
        id: "playlist:partial", name: "Smoke Partial Collection", kind: "playlist", artworkBlob,
        trackIds: tracks.map(t => t.id), trackMetas: tracks, createdAt: 1, updatedAt: 1, sourceManifest: true,
      });
      tx.objectStore("collections").put({
        id: "playlist:empty", name: "Smoke Unavailable Collection", kind: "playlist",
        trackIds: [tracks[1].id], trackMetas: [tracks[1]], createdAt: 1, updatedAt: 1, sourceManifest: true,
      });
    });
    db.close();
    if (${testSwipes}) {
      localStorage.setItem("shubhu_theme", "og");
      localStorage.removeItem("shubhu_mini_player_swipe");
    }
    sessionStorage.setItem("shubhu_shell_nav_v1", JSON.stringify({ currentView: "library", stack: ["home"] }));
    return true;
  })()`);
  await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await send("Page.reload");
  await until("document.body?.innerText.includes('Smoke Partial Collection')");
  assert.equal(await evaluate("document.body.innerText.includes('Smoke Unavailable Collection')"), false);
  for (const label of ["All", "Playlists", "Mix", "Artists", "Albums"]) {
    assert.equal(await evaluate(`[...document.querySelectorAll('main button')].some(button => button.textContent.trim() === ${JSON.stringify(label)})`), true);
  }
  assert.equal(await evaluate(`getComputedStyle(document.querySelector(".shubhu-app-header")).display`), "none");
  assert.equal(await evaluate(`[...document.querySelectorAll('button[aria-label="Settings"]')].some(button => button.getClientRects().length)`), true);
  await capture("offline-library-390");
  const mobileTab = label => evaluate(`[...document.querySelectorAll('nav[aria-label="Mobile navigation"] button')].find(button => (button.getAttribute("aria-label") || button.innerText.trim()) === ${JSON.stringify(label)}).click()`);
  await mobileTab("Home");
  await until("document.body.innerText.includes('On This Device') && document.body.innerText.includes('Fixture One')");
  await capture("offline-home-390");
  await mobileTab("Search");
  await until("[...document.querySelectorAll('input[type=search]')].some(input => input.getClientRects().length)");
  await evaluate(`(() => {
    const input = [...document.querySelectorAll('input[type=search]')].find(el => el.getClientRects().length);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "synthet");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await until("document.body.innerText.includes('Fixture One')");
  await capture("offline-search-390");
  await mobileTab("Library");
  await until("document.body.innerText.includes('Smoke Partial Collection')");
  assert.equal(await evaluate("!!document.querySelector('[aria-label=\"Available offline\"]') && [...document.images].some(img => img.src.startsWith('blob:') && img.naturalWidth > 0)"), true);
  await evaluate(`(async () => {
    window.fixtureAudio = await new Promise((resolve, reject) => {
      const request = indexedDB.open("shubhu-offline", 3);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("audio", "readwrite");
        const store = tx.objectStore("audio");
        const rows = store.getAll();
        rows.onsuccess = () => store.clear();
        tx.oncomplete = () => { db.close(); resolve(rows.result); };
        tx.onerror = () => reject(tx.error);
      };
      request.onerror = () => reject(request.error);
    });
    document.dispatchEvent(new Event("visibilitychange"));
    return true;
  })()`);
  await until("!document.querySelector('[aria-label=\"Available offline\"]')");
  await evaluate(`(async () => {
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("shubhu-offline", 3);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("audio", "readwrite");
        for (const row of window.fixtureAudio) tx.objectStore("audio").put(row);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      request.onerror = () => reject(request.error);
    });
    document.dispatchEvent(new Event("visibilitychange"));
    return true;
  })()`);
  await until("!!document.querySelector('[aria-label=\"Available offline\"]')");
  await evaluate("[...document.querySelectorAll('h3')].find(el => el.textContent === 'Smoke Partial Collection').click()");
  await until("!!document.querySelector('[aria-label=\"Play Fixture One\"]')");
  assert.equal(await evaluate("document.body.innerText.includes('Fixture Unavailable')"), false);
  assert.equal(await evaluate(`(() => {
    const artwork = [...document.querySelectorAll(".shubhu-map-row-art img")].map(image => image.getAttribute("src"));
    return artwork.length >= 2 && artwork[0] !== artwork[1] &&
      artwork.slice(0, 2).every(src => src?.startsWith("data:image/"));
  })()`), true);
  for (const width of [320, 360, 375, 390, 412, 1280]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width < 640 });
    await until(`innerWidth === ${width}`);
    assert.equal(await evaluate(`(() => {
      const actions = document.querySelector(".shubhu-map-ts-actions");
      return !actions || [...actions.querySelectorAll("button")].every(button => {
        const rect = button.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth + 1;
      });
    })()`), true);
    await capture(`offline-collection-${width}`);
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await evaluate("document.querySelector('[aria-label=\"Play Fixture One\"]').click()", true);
  await until("navigator.mediaSession.metadata?.title === 'Fixture One'");
  if (testSwipes) {
    await checkMiniPlayerSwipes({ send, evaluate, until });
  } else {
    await until("navigator.mediaSession.metadata?.title === 'Fixture Three'");
    await new Promise(resolve => setTimeout(resolve, 2600));
    assert.equal(await evaluate("navigator.mediaSession.metadata?.title"), "Fixture Three");
    console.log("Offline root reload, IndexedDB artwork, collection filtering, ordered auto-next and finite queue passed.");
  }
  assert.deepEqual(streamRequests, []);
  if (testControls) {
    const setup = await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      const original = window.fetch.bind(window);
      window.fetch = (input, options) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.pathname === "/api/health") return Promise.resolve(Response.json({ ok: true }));
        if (url.pathname === "/api/playlist") return Promise.resolve(Response.json({
          id: "smoke-control", title: "Smoke Controls", author: "Synthetic", thumbnail: "/placeholder.svg",
          trackCount: 1, tracks: [
            { videoId: "TestTrack01", title: "Control Fixture", artist: "Synthetic", album: "Test", duration: 2 },
          ],
        }));
        if (url.pathname !== "/api/download") return original(input, options);
        const audio = new ArrayBuffer(32044);
        const bytes = new Uint8Array(audio);
        const header = new DataView(audio);
        const text = (offset, value) => bytes.set(new TextEncoder().encode(value), offset);
        text(0, "RIFF"); header.setUint32(4, bytes.length - 8, true);
        text(8, "WAVE"); text(12, "fmt "); header.setUint32(16, 16, true);
        header.setUint16(20, 1, true); header.setUint16(22, 1, true);
        header.setUint32(24, 8000, true); header.setUint32(28, 16000, true);
        header.setUint16(32, 2, true); header.setUint16(34, 16, true);
        text(36, "data"); header.setUint32(40, bytes.length - 44, true);
        let offset = 0;
        const body = new ReadableStream({
          async pull(controller) {
            await new Promise(resolve => setTimeout(resolve, 125));
            if (options?.signal?.aborted) { controller.error(new DOMException("Aborted", "AbortError")); return; }
            const end = Math.min(offset + 1000, bytes.length);
            controller.enqueue(bytes.subarray(offset, end));
            offset = end;
            if (offset === bytes.length) controller.close();
          },
        });
        return Promise.resolve(new Response(body, { headers: {
          "Content-Type": "audio/wav", "Content-Length": String(bytes.length),
        } }));
      };
    })()` });
    await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await send("Page.navigate", { url: "http://127.0.0.1:3197/playlist/smoke-control" });
    await until(`document.querySelector(".shubhu-map-ts-actions button[aria-label=Download]")?.disabled === false`);
    const action = (label, method) => `document.querySelector('.shubhu-map-ts-actions button[aria-label="${label}"]')${method}`;
    const clickAction = label => evaluate(action(label, ".click()"), true);
    await clickAction("Download");
    await until(action("Pause collection download", " != null"));
    await capture("online-controls-downloading-390");
    await clickAction("Pause collection download");
    await until(action("Resume collection download", " != null"));
    for (const width of [320, 360, 375, 390, 412]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: true });
      await until(`innerWidth === ${width}`);
      assert.equal(await evaluate(`(() => {
        const actions = document.querySelector(".shubhu-map-ts-actions");
        const buttons = [...actions.querySelectorAll("button")];
        const boxes = buttons.map(button => button.getBoundingClientRect());
        const foreground = actions.querySelector("button[aria-label='Resume collection download'] svg.lucide-play");
        return buttons.length === 4 && boxes.every((box, i) => box.left >= 0 && box.right <= innerWidth + 1 &&
          (!i || boxes[i-1].right <= box.left)) && foreground?.getBoundingClientRect().width === 9;
      })()`), true);
      await capture(`online-controls-paused-${width}`);
    }
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 844, deviceScaleFactor: 1, mobile: false });
    await until("innerWidth === 1280");
    assert.equal(await evaluate(`(() => {
      const play = document.querySelector('button[aria-label="Play Playlist"]')?.getBoundingClientRect();
      const download = [...document.querySelectorAll('button[aria-label="Resume collection download"]')]
        .find(button => button.getClientRects().length)?.getBoundingClientRect();
      return !!play?.width && !!download?.width && play.right <= download.left;
    })()`), true);
    await capture("online-controls-paused-1280");
    await send("Emulation.setDeviceMetricsOverride", { width: 412, height: 844, deviceScaleFactor: 1, mobile: true });
    assert.notEqual(await evaluate("navigator.mediaSession.metadata?.title"), "Control Fixture");
    await clickAction("Resume collection download");
    await until(action("Downloaded", " != null"));
    await capture("online-controls-completed-412");
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: setup.identifier });
    console.log("Online collection download, pause, resume, completion, and independent playback controls passed.");
  }
} finally {
  socket.close();
}
