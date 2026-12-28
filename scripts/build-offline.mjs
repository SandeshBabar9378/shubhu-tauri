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
import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, realpathSync, lstatSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Park inside this project, in the ignored node_modules tree. This avoids
// scanning parked TS files and never changes the surrounding directories.
const hold = mkdtempSync(path.join(root, "node_modules", ".shubhu-offline-"));
const realRoot = realpathSync(root);
function assertWithinProject(target) {
  const resolved = realpathSync(target);
  const relative = path.relative(realRoot, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Unsafe temporary path: " + target);
}
assertWithinProject(hold);
const nextDir = path.join(root, ".next");
const savedNext = path.join(hold, "production-next");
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
let nextPrepared = false;
const restore = () => {
  // Restore every source regardless of build success. If any restore fails,
  // retain the holding directory instead of risking loss of source files.
  for (const entry of [...moved].reverse()) {
    if (!existsSync(entry.parked)) continue;
    mkdirSync(path.dirname(entry.original), { recursive: true });
    renameSync(entry.parked, entry.original);
  }
  if (nextPrepared && existsSync(nextDir)) {
    assertWithinProject(nextDir);
    if (lstatSync(nextDir).isSymbolicLink()) throw new Error("Refusing to replace linked .next");
    renameSync(nextDir, path.join(hold, "offline-next"));
  }
  if (existsSync(savedNext)) renameSync(savedNext, nextDir);
  assertWithinProject(hold);
  rmSync(hold, { recursive: true, force: true });
};

let exitCode = 1;
try {
  // Stale dev route types still point at the parked files; clear them first.
  if (existsSync(nextDir)) {
    assertWithinProject(nextDir);
    if (lstatSync(nextDir).isSymbolicLink()) throw new Error("Refusing to move linked .next");
    renameSync(nextDir, savedNext);
  }
  // Only remove build output if the original .next was safely parked (or
  // absent). An early failure moving .next must not destroy the original.
  nextPrepared = true;
  SERVER_ENTRIES.forEach((relative, index) => {
    const original = path.join(root, relative);
    if (!existsSync(original)) return;
    const parked = path.join(hold, `${index}-${path.basename(relative)}`);
    assertWithinProject(original);
    renameSync(original, parked);
    moved.push({ original, parked });
  });

  const nextBin = path.join(root, "scripts", "build-frontend.mjs");
  const result = spawnSync(process.execPath, [nextBin], {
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
