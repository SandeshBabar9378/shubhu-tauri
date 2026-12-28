// Run against a local production Next.js server and a disposable headless
// Chromium profile. The test intercepts external and API requests and only
// writes synthetic recordings into the test profile's IndexedDB.
// Pass --mini-swipes to exercise touch gestures and preference persistence.
import assert from "node:assert/strict";
import { checkMiniPlayerSwipes } from "./mini-player-browser-check.mjs";

const testSwipes = process.argv.includes("--mini-swipes");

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
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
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
        ...track, savedAt: Date.now(), blob: new Blob([audio], { type: "audio/wav" }), size: bytes.length, mimeType: "audio/wav",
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
  await evaluate("document.querySelector('[aria-label=\"Play Fixture One\"]').click()");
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
} finally {
  socket.close();
}
