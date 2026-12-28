/**
 * Builds the static offline bundle that is embedded in the Android/Tauri app.
 *
 * The normal Vercel build (`npm run build`) keeps every API route and dynamic
 * route. A static export cannot contain request-time route handlers or unknown
 * dynamic segments, so this script temporarily parks those directories while
 * `next build` runs with OFFLINE_BUILD=1. The shell (/) is exported and the
 * Tauri-aware router renders detail screens from that single entry point.
 *
 * Everything is restored in a finally block, so a failed build never leaves
 * the working tree half-moved.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Park outside the project so type-checking and Turbopack never scan the
// shelved route files while the static export builds.
// Keep the temporary directory on the same volume so renames also work on Windows.
const hold = mkdtempSync(path.join(path.dirname(root), ".shubhu-offline-"));

const SERVER_ENTRIES = [
  "src/app/api",
  "src/app/p/[token]/page.tsx",
  "src/app/(app)/album/[id]/page.tsx",
  "src/app/(app)/artist/[id]/page.tsx",
  "src/app/(app)/playlist/[id]/page.tsx",
  "src/app/(app)/podcast/[id]/page.tsx",
  "src/app/(app)/podcast/category/[slug]/page.tsx",
  "src/app/(app)/podcast/podcaster/[name]/page.tsx",
  "src/app/(app)/podcast/trending-episodes/page.tsx",
  "src/app/(app)/mix/[id]/page.tsx",
  "src/app/(app)/replay/[id]/page.tsx",
  "src/app/(app)/u/[slug]/page.tsx",
];

const moved = [];
const restore = () => {
  for (const entry of moved.reverse()) {
    if (!existsSync(entry.parked)) continue;
    mkdirSync(path.dirname(entry.original), { recursive: true });
    renameSync(entry.parked, entry.original);
  }
  rmSync(hold, { recursive: true, force: true });
};

let exitCode = 1;
try {
  // Stale dev route types still point at the parked files; clear them first.
  rmSync(path.join(root, ".next"), { recursive: true, force: true });
  SERVER_ENTRIES.forEach((relative, index) => {
    const original = path.join(root, relative);
    if (!existsSync(original)) return;
    const parked = path.join(hold, `${index}-${path.basename(relative)}`);
    renameSync(original, parked);
    moved.push({ original, parked });
  });

  const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
  const result = spawnSync(process.execPath, [nextBin, "build"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, OFFLINE_BUILD: "1", NEXT_PUBLIC_SHUBHU_BUNDLED: "1" },
  });
  exitCode = result.status ?? 1;
} finally {
  restore();
}

if (exitCode !== 0) process.exit(exitCode);

const outIndex = path.join(root, "out", "index.html");
if (!existsSync(outIndex)) {
  console.error("Offline build finished but out/index.html was not produced.");
  process.exit(1);
}
// Android init creates the platform resources from the Tauri template. Copy
// the committed launcher variants before Gradle packages the generated project.
const androidResources = path.join(root, "src-tauri", "gen", "android", "app", "src", "main", "res");
if (existsSync(androidResources)) {
  cpSync(path.join(root, "src-tauri", "icons", "android"), androidResources, { recursive: true });
}
console.log("Offline static bundle ready in out/");
