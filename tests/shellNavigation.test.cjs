/**
 * Unit tests for origin-aware shell navigation.
 *
 * The pure helpers are compiled to .tmp-carousel by the npm test script, so
 * these tests exercise the same code AppShell uses for every Back control.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  DEFAULT_SHELL_VIEW,
  DOWNLOADS_DEEP_LINK, OPEN_DOWNLOADS_EVENT, consumeDownloadsHref, requestDownloadsOpen,
  routeContext, enterRoute, leaveRoute,
  getBackLabel,
  getBackTarget,
  parseShellNav,
  popView,
  pushView,
  viewLabel,
} = require("../.tmp-carousel/shellNavigation.js");

test("entering a shell view remembers the opener", () => {
  const home = { currentView: "home", stack: [] };
  const liked = pushView(home, "liked");
  assert.equal(liked.currentView, "liked");
  assert.deepEqual(liked.stack, ["home"]);
  assert.equal(getBackTarget(liked), "home");
  assert.equal(getBackLabel(liked), "Back to Home");
});

test("back returns to the exact opener, not a hard-coded Library", () => {
  const library = pushView({ currentView: "home", stack: [] }, "library");
  const downloads = pushView(library, "downloads");
  assert.equal(getBackLabel(downloads), "Back to Library");
  assert.deepEqual(popView(downloads), library);

  const search = pushView({ currentView: "home", stack: [] }, "search");
  const recent = pushView(search, "recent");
  assert.equal(getBackLabel(recent), "Back to Search");
  assert.deepEqual(popView(recent), search);
});

test("moving between sub-screens keeps a stack that unwinds step by step", () => {
  let state = { currentView: "home", stack: [] };
  for (const view of ["liked", "recent", "downloads", "playlist:abc"]) {
    state = pushView(state, view);
  }
  assert.equal(state.currentView, "playlist:abc");
  state = popView(state);
  assert.equal(state.currentView, "downloads");
  state = popView(state);
  assert.equal(state.currentView, "recent");
  state = popView(state);
  assert.equal(state.currentView, "liked");
  state = popView(state);
  assert.equal(state.currentView, "home");
  assert.equal(getBackLabel(state), "Back to Home");
});

test("navigating to the current view is a no-op on the stack", () => {
  const state = { currentView: "liked", stack: ["home"] };
  assert.equal(pushView(state, "liked"), state);
});

test("an empty stack falls back to Home", () => {
  assert.deepEqual(popView({ currentView: "liked", stack: [] }), {
    currentView: DEFAULT_SHELL_VIEW,
    stack: [],
  });
});

test("stored navigation state is restored and invalid data is ignored", () => {
  assert.deepEqual(parseShellNav(JSON.stringify({ currentView: "liked", stack: ["home"] })), {
    currentView: "liked",
    stack: ["home"],
  });
  assert.deepEqual(parseShellNav("not json"), { currentView: DEFAULT_SHELL_VIEW, stack: [] });
  assert.deepEqual(parseShellNav(JSON.stringify({ currentView: 7, stack: [null, "home"] })), {
    currentView: DEFAULT_SHELL_VIEW,
    stack: [],
  });
});

test("labels cover local playlists and unknown views", () => {
  assert.equal(viewLabel("playlist:123"), "Playlist");
  assert.equal(viewLabel("unexpected"), "Home");
});

 test("switching top-level destinations discards chronological tab history", () => {
  let nav = { currentView: "home", stack: [] };
  for (const view of ["library", "settings", "search"]) nav = pushView(nav, view);
  assert.deepEqual(nav, { currentView: "search", stack: ["home"] });
  assert.deepEqual(popView(nav), { currentView: "home", stack: [] });
});
test("nested route context returns through artist, album, playlist then shell", () => {
  let nav = routeContext(null, "/");
  for (const href of ["/artist/a", "/album/b", "/playlist/c"]) nav = enterRoute(nav, href);
  assert.deepEqual(nav.paths, ["/", "/artist/a", "/album/b", "/playlist/c"]);
  nav = leaveRoute(nav); assert.equal(nav.paths.at(-1), "/album/b");
  nav = leaveRoute(nav); assert.equal(nav.paths.at(-1), "/artist/a");
  nav = leaveRoute(nav); assert.equal(nav.paths.at(-1), "/");
});
test("main routes reset context, direct routes and reload are safe", () => {
  let nav = routeContext(null, "/playlist/direct");
  assert.deepEqual(leaveRoute(nav).paths, ["/"]);
  nav = enterRoute(nav, "/settings");
  assert.deepEqual(nav.paths, ["/", "/settings"]);
  nav = enterRoute(nav, "/"); nav = enterRoute(nav, "/album/next");
  assert.deepEqual(routeContext(JSON.stringify(nav), "/album/next"), nav);
  assert.deepEqual(routeContext(JSON.stringify(nav), "/artist/other").paths, ["/", "/artist/other"]);
});

test("upgraded session with old main-tab history restores only the current context", () => {
  assert.deepEqual(parseShellNav(JSON.stringify({ currentView: "playlist:x", stack: ["home", "library", "settings", "search", "liked"] })), { currentView: "playlist:x", stack: ["home", "search", "liked"] });
});

test("Downloads links open only the root shell and are consumed once", () => {
  assert.equal(consumeDownloadsHref("/", "?view=downloads"), "/");
  assert.equal(consumeDownloadsHref("/index.html", "?view=downloads&source=notification"), "/index.html?source=notification");
  assert.equal(consumeDownloadsHref("/", ""), null);
  assert.equal(consumeDownloadsHref("/settings", "?view=downloads"), null);
  assert.equal(consumeDownloadsHref("/", "?view=other"), null);
  const nav = pushView(parseShellNav(null), "downloads");
  assert.equal(nav.currentView, "downloads");
  assert.equal(popView(nav).currentView, "home");
});

test("warm notification dispatches to the live shell without reloading", () => {
  const target = new EventTarget();
  let opened = 0;
  target.location = { assign() { assert.fail("Warm notification reloaded the page"); } };
  target.addEventListener(OPEN_DOWNLOADS_EVENT, event => { event.preventDefault(); opened++; });
  requestDownloadsOpen(target);
  assert.equal(opened, 1);
});

test("cold notification retains its target in a URL until the shell mounts", () => {
  const target = new EventTarget();
  const destinations = [];
  target.location = { assign(url) { destinations.push(url); } };
  requestDownloadsOpen(target);
  assert.deepEqual(destinations, [DOWNLOADS_DEEP_LINK]);
  const href = new URL(destinations[0], "http://tauri.localhost");
  assert.equal(consumeDownloadsHref(href.pathname, href.search), "/");
});
