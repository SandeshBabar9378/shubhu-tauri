/** Windows hosts use Webpack to avoid Turbopack's NTFS junction dependency. */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webpack=process.platform==="win32" || process.env.SHUBHU_WEBPACK_BUILD==="1";
const nextBin=createRequire(import.meta.url).resolve("next/dist/bin/next");
const args=[nextBin,"build",...(webpack?["--webpack"]:[])];
const result=spawnSync(process.execPath,args,{cwd:root,stdio:"inherit",env:{...process.env,...(webpack?{SHUBHU_WEBPACK_BUILD:"1"}:{})}});
process.exit(result.status??1);
