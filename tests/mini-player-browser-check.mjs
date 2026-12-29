import assert from "node:assert/strict";

const OG = ".shubhu-og-minibar";
const STANDARD = ".shubhu-mobile-mini-bar";
const META = ".shubhu-mini-swipe-content";
const NEXT = 'button[aria-label="Next"]';
const COVER = ".shubhu-mini-art";
const TITLE = ".shubhu-mini-meta";
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const select = selector => `document.querySelector(${JSON.stringify(selector)})`;

export async function checkMiniPlayerSwipes({ send, evaluate, until }) {
  const touch = (type, point) => send("Input.dispatchTouchEvent", {
    type,
    touchPoints: point ? [point] : [],
  });
  const box = selector => evaluate(`(() => {
    const r = ${select(selector)}.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  })()`);
  const center = async selector => {
    const r = await box(selector);
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  async function tap(selector) {
    await touch("touchStart", await center(selector));
    await delay(40);
    await touch("touchEnd");
  }
  async function drag(selector, dx, dy, { beforeRelease, hold = 0 } = {}) {
    const start = await center(selector);
    await touch("touchStart", start);
    for (const ratio of [0.3, 0.65, 1]) {
      await delay(20);
      await touch("touchMove", { x: start.x + ratio * dx, y: start.y + ratio * dy });
    }
    try {
      if (beforeRelease) await beforeRelease();
      if (hold) await delay(hold);
    } finally {
      await touch("touchEnd");
    }
  }
  const title = name => until(`navigator.mediaSession.metadata?.title === "Fixture ${name}"`);
  const press = (root, label) => `${root} button[aria-label="${label}"]`;
  const visible = selector => until(`!!${select(selector)}?.getClientRects().length`);
  const settled = root => until(`${select(`${root} ${META}`)}?.style.transform === ""`);

  await visible(OG);
  await delay(550);
  assert.match(await evaluate(`getComputedStyle(${select(OG)}).touchAction`), /pan-y/);
  assert.equal(await evaluate(`${select(OG)}.classList.contains("is-compact")`), false);
  const originalButton = await box(`${OG} ${NEXT}`);
  const originalBar = await box(OG);
  await drag(`${OG} ${NEXT}`, -90, 0, { beforeRelease: async () => {
    await until(`${select(`${OG} ${META}`)}?.style.transform === "translateX(-90px)"`);
    for (const [selector, original] of [[`${OG} ${NEXT}`, originalButton], [OG, originalBar]]) {
      const measured = await box(selector);
      for (const key of Object.keys(original)) {
        assert.ok(Math.abs(measured[key] - original[key]) < 0.5, `${selector} shifted on ${key}`);
      }
    }
  } });
  await title("Three");
  await settled(OG);
  await drag(`${OG} ${COVER}`, 90, 0);
  await title("One");
  await settled(OG);

  await drag(`${OG} ${TITLE}`, -24, 0, { hold: 130 });
  await settled(OG);
  await drag(`${OG} ${COVER}`, 12, -80);
  await delay(250);
  assert.equal(await evaluate("navigator.mediaSession.metadata?.title"), "Fixture One");
  assert.equal(await evaluate("!!document.querySelector('.shubhu-mp-root')"), false);

  await tap(press(OG, "Pause"));
  await visible(press(OG, "Play"));
  await tap(press(OG, "Play"));
  await visible(press(OG, "Pause"));
  await tap(`${OG} ${NEXT}`);
  await title("Three");
  await drag(`${OG} ${COVER}`, 80, 0);
  await title("One");
  await settled(OG);
  await delay(300);
  await tap(`${OG} ${COVER}`);
  await visible(".shubhu-mp-root");
  await visible('.shubhu-mp-root button[aria-label="Close player"]');
  await tap('.shubhu-mp-root button[aria-label="Close player"]');
  await visible(OG);

  await drag(`${OG} ${NEXT}`, -90, 0);
  await drag(`${OG} ${NEXT}`, -90, 0);
  await title("Three");
  await settled(OG);
  assert.equal(await evaluate("navigator.mediaSession.metadata?.title"), "Fixture Three");

  // Make the existing page scrollable so the real OG dock enters its compact state.
  await evaluate(`(() => {
    const main = document.querySelector("main.wrap");
    const spacer = document.createElement("div");
    spacer.style.height = "2400px";
    main.append(spacer);
    main.scrollTop = 30;
  })()`);
  await delay(80);
  await evaluate('document.querySelector("main.wrap").scrollTop = 150');
  await visible(`${OG}.is-compact`);
  await delay(360);
  await drag(`${OG} ${COVER}`, 80, 0);
  await title("One");
  await settled(OG);
  await drag(`${OG} ${NEXT}`, -80, 0);
  await title("Three");
  await settled(OG);

  await evaluate(`(() => {
    localStorage.setItem("shubhu_theme", "aurora");
    window.dispatchEvent(new StorageEvent("storage", { key: "shubhu_theme", newValue: "aurora" }));
  })()`);
  await visible(STANDARD);
  await drag(`${STANDARD} ${NEXT}`, -85, 0);
  await title("Four");
  await settled(STANDARD);

  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await drag(`${STANDARD} ${COVER}`, 82, 0, { beforeRelease: async () => {
    assert.equal(await evaluate(`${select(`${STANDARD} ${META}`)}.style.transform`), "");
  } });
  await title("Three");

  await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await send("Page.navigate", { url: "http://127.0.0.1:3197/settings" });
  await until("document.readyState === 'complete' && document.documentElement.hasAttribute('data-shubhu-offline')");
  const setting = '[role="switch"][aria-label="Mini player swipe gestures"]';
  await until(`${select(setting)}?.getAttribute("aria-checked") === "true"`);
  await evaluate(`${select(setting)}.click()`, true);
  await until(`${select(setting)}?.getAttribute("aria-checked") === "false"`);
  await until(`!${select(STANDARD)}?.hasAttribute("data-mini-swipe-enabled")`);
  await send("Page.reload");
  await until(`${select(setting)}?.getAttribute("aria-checked") === "false"`);
  await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await send("Page.navigate", { url: "http://127.0.0.1:3197/" });
  const collection = "[...document.querySelectorAll('h3')].find(el => el.textContent === 'Smoke Partial Collection')";
  await until(`!!(${collection})`);
  await evaluate(`(${collection}).click()`);
  await until("!!document.querySelector('[aria-label=\"Play Fixture One\"]')");
  await evaluate("document.querySelector('[aria-label=\"Play Fixture One\"]').click()", true);
  await title("One");
  await visible(STANDARD);
  await until(`!${select(STANDARD)}?.hasAttribute("data-mini-swipe-enabled")`);
  const disabledTitle = await evaluate(`${select(`${STANDARD} ${TITLE}`)}.textContent`);
  await drag(`${STANDARD} ${TITLE}`, 90, 0);
  await delay(260);
  assert.equal(await evaluate(`${select(`${STANDARD} ${TITLE}`)}.textContent`), disabledTitle);
  await evaluate(`(() => {
    localStorage.setItem("shubhu_theme", "og");
    window.dispatchEvent(new StorageEvent("storage", { key: "shubhu_theme", newValue: "og" }));
  })()`);
  await visible(OG);
  assert.equal(await evaluate(`${select(OG)}.hasAttribute("data-mini-swipe-enabled")`), false);

  console.log("Mini player touch swipes passed in the full OG, compact OG, and standard layouts. Verified taps, rapid gestures, vertical and incomplete gestures, reduced motion, and the persisted setting.");
}
