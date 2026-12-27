/**
 * Unit tests for mobile home layout, shared card tokens, horizontal rows,
 * aspect ratio, truncate classes, and bottom padding wrapper.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");
const TOKENS_PATH = path.join(ROOT_DIR, "src/lib/home-tokens.ts");
const RECENTLY_PLAYED_PATH = path.join(ROOT_DIR, "src/components/home/RecentlyPlayed.tsx");
const ON_REPEAT_PATH = path.join(ROOT_DIR, "src/components/home/OnRepeat.tsx");
const COMMUNITY_PATH = path.join(ROOT_DIR, "src/components/home/CommunityPlaylists.tsx");
const NEW_RELEASES_PATH = path.join(ROOT_DIR, "src/components/home/NewReleases.tsx");
const BECAUSE_YOU_LISTENED_PATH = path.join(ROOT_DIR, "src/components/home/BecauseYouListened.tsx");
const TRENDING_NOW_PATH = path.join(ROOT_DIR, "src/components/home/TrendingNow.tsx");
const POPULAR_ARTISTS_PATH = path.join(ROOT_DIR, "src/components/home/PopularArtists.tsx");
const MOBILE_HOME_PATH = path.join(ROOT_DIR, "src/components/home/MobileHome.tsx");

test("mobile design tokens file exports standard tokens", () => {
  assert.ok(fs.existsSync(TOKENS_PATH), "home-tokens.ts should exist");
  const content = fs.readFileSync(TOKENS_PATH, "utf8");

  assert.match(content, /horizontalCard:\s*"w-\[140px\] shrink-0"/, "Token has shrink-0 and w-[140px]");
  assert.match(content, /horizontalRow:\s*"flex gap-3 overflow-x-auto px-4 pb-2 scrollbar-hide"/, "Token has flex overflow-x-auto gap-3");
  assert.match(content, /imageContainer:\s*"aspect-square w-full overflow-hidden rounded-xl bg-neutral-900 border border-white\/10"/, "Token has aspect-square");
  assert.match(content, /titleText:\s*"block truncate text-\[12px\] font-semibold text-white"/, "Title truncate token exists");
  assert.match(content, /subtitleText:\s*"block truncate text-\[11px\] text-white\/60"/, "Subtitle truncate token exists");
  assert.match(content, /bottomPadding:\s*"pb-6"/, "Clean bottom padding token exists");
});

test("horizontal section components use shared tokens and shrink-0", () => {
  const horizontalFiles = [
    { name: "RecentlyPlayed", path: RECENTLY_PLAYED_PATH },
    { name: "OnRepeat", path: ON_REPEAT_PATH },
    { name: "CommunityPlaylists", path: COMMUNITY_PATH },
    { name: "NewReleases", path: NEW_RELEASES_PATH },
    { name: "BecauseYouListened", path: BECAUSE_YOU_LISTENED_PATH },
    { name: "TrendingNow", path: TRENDING_NOW_PATH },
  ];

  for (const { name, path: filePath } of horizontalFiles) {
    const code = fs.readFileSync(filePath, "utf8");
    assert.match(code, /MOBILE_HOME_TOKENS/, `${name} should import MOBILE_HOME_TOKENS`);
    assert.match(code, /MOBILE_HOME_TOKENS\.horizontalRow/, `${name} should use horizontalRow token`);
    assert.match(code, /MOBILE_HOME_TOKENS\.(horizontalCard|sectionSpacing)/, `${name} should use shared card or spacing token`);
    assert.match(code, /MOBILE_HOME_TOKENS\.imageContainer/, `${name} should use imageContainer token for aspect-square`);
    assert.match(code, /MOBILE_HOME_TOKENS\.titleText/, `${name} should use titleText token`);
    assert.match(code, /MOBILE_HOME_TOKENS\.subtitleText/, `${name} should use subtitleText token`);
  }
});

test("popular artists section uses shared tokens and circle aspect-square", () => {
  const code = fs.readFileSync(POPULAR_ARTISTS_PATH, "utf8");
  assert.match(code, /MOBILE_HOME_TOKENS\.horizontalRow/, "PopularArtists should use horizontalRow token");
  assert.match(code, /MOBILE_HOME_TOKENS\.artistCard/, "PopularArtists should use artistCard token");
  assert.match(code, /MOBILE_HOME_TOKENS\.artistImageContainer/, "PopularArtists should use artistImageContainer token");
});

test("MobileHome has unified bottom padding wrapper and horizontal row token", () => {
  const code = fs.readFileSync(MOBILE_HOME_PATH, "utf8");
  assert.match(code, /MOBILE_HOME_TOKENS\.bottomPadding/, "MobileHome wrapper has bottomPadding token");
  assert.doesNotMatch(code, /pb-56/, "MobileHome should not have hardcoded pb-56 empty block");
  assert.match(code, /MOBILE_HOME_TOKENS\.horizontalRow/, "Made for you uses horizontalRow token");
});

test("new mobile Home includes every requested discovery shelf", () => {
  const code = fs.readFileSync(MOBILE_HOME_PATH, "utf8");
  for (const name of [
    "RecentlyPlayed",
    "OnRepeat",
    "CommunityPlaylists",
    "NewReleases",
    "TrendingNow",
    "PopularArtists",
  ]) {
    assert.match(code, new RegExp(`import \\{ ${name} \\}`), `${name} is imported by the new Home`);
    assert.match(code, new RegExp(`<${name}\\b`), `${name} is rendered by the new Home`);
  }
});

test("phone surfaces follow the active theme instead of hardcoded violet", () => {
  const home = fs.readFileSync(MOBILE_HOME_PATH, "utf8");
  assert.doesNotMatch(
    home,
    /#(?:b9a3f5|a999c9|b7a8d6|d9c9ff|211632)\b/i,
    "Mobile Home must not paint its own violet palette",
  );
  assert.match(home, /var\(--theme-accent\)/, "Accent controls use the theme accent");

  const css = fs.readFileSync(path.join(ROOT_DIR, "src/app/globals.css"), "utf8");
  const dockStart = css.indexOf(".shubhu-glow-dock");
  const dockEnd = css.indexOf(".shubhu-app-header", dockStart);
  assert.ok(dockStart >= 0 && dockEnd > dockStart, "Phone dock rules exist");
  const dockCss = css.slice(dockStart, dockEnd);
  assert.match(dockCss, /var\(--mobile-nav-bg\)/, "Dock background follows the theme");
  assert.doesNotMatch(dockCss, /rgba\(167,\s*139,\s*250/, "No hardcoded violet dock border");
});
