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
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Park outside the project so type-checking and Turbopack never scan the
// shelved route files while the static export builds.
const hold = path.join(os.tmpdir(), `shubhu-offline-hold-${process.pid}`);

const PARKED_DIRS = [
  "src/app/api",
  "src/app/p",
  "src/app/(app)/album",
  "src/app/(app)/artist",
  "src/app/(app)/playlist",
  "src/app/(app)/podcast",
  "src/app/(app)/mix",
  "src/app/(app)/replay",
  "src/app/(app)/u",
];

if (existsSync(hold)) rmSync(hold, { recursive: true, force: true });
mkdirSync(hold, { recursive: true });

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
  PARKED_DIRS.forEach((relative, index) => {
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
    env: { ...process.env, OFFLINE_BUILD: "1" },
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
console.log("Offline static bundle ready in out/");
