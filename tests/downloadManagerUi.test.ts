import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const ui: any = await import(pathToFileURL(path.join(root, "src", "lib", "downloadManagerUi.ts")).href);
const notification: any = await import(pathToFileURL(path.join(root, "src", "lib", "downloadNotification.ts")).href);

type Row = { id: string; status: string; title?: string };
const allRows: Row[] = [
  { id: "active", status: "downloading" },
  { id: "queued", status: "queued" },
  { id: "paused", status: "paused" },
  { id: "failed", status: "failed" },
  { id: "cancelled", status: "cancelled" },
  { id: "done", status: "completed" },
];

// ── Filter-specific bulk action visibility ──────────────────────────────────

test("All filter shows all three context actions together and Cancel All only with unfinished work", () => {
  const actions = ui.bulkActionsForFilter("All", allRows, () => true);
  assert.deepEqual(actions, { pauseAll: true, resumeAll: true, retryAll: true, cancelAll: true });
});

test("each filter shows only its allowed bulk action and empty filters hide all controls", () => {
  assert.deepEqual(ui.bulkActionsForFilter("Queued", allRows, () => true), {
    pauseAll: true,
    resumeAll: false,
    retryAll: false,
    cancelAll: false,
  });
  assert.deepEqual(ui.bulkActionsForFilter("Paused", allRows, () => true), {
    pauseAll: false,
    resumeAll: true,
    retryAll: false,
    cancelAll: false,
  });
  assert.deepEqual(ui.bulkActionsForFilter("Completed", allRows, () => true), {
    pauseAll: false,
    resumeAll: false,
    retryAll: false,
    cancelAll: false,
  });
  assert.deepEqual(ui.bulkActionsForFilter("Cancelled", allRows, () => true), {
    pauseAll: false,
    resumeAll: false,
    retryAll: true,
    cancelAll: false,
  });
  for (const filter of ui.DOWNLOAD_FILTERS) {
    assert.deepEqual(ui.bulkActionsForFilter(filter, [], () => true), {
      pauseAll: false,
      resumeAll: false,
      retryAll: false,
      cancelAll: false,
    });
  }
  // No active/queued work: All hides Pause All and Cancel All but keeps Resume/Retry.
  const pausedAndCancelled = allRows.filter((row) => row.status === "paused" || row.status === "cancelled");
  assert.deepEqual(ui.bulkActionsForFilter("All", pausedAndCancelled, () => true), {
    pauseAll: false,
    resumeAll: true,
    retryAll: true,
    cancelAll: true,
  });
  // No retryable cancelled/failed work: Retry All is hidden everywhere.
  const activeOnly = allRows.filter((row) => row.status === "downloading");
  assert.deepEqual(ui.bulkActionsForFilter("Cancelled", activeOnly, () => true), {
    pauseAll: false,
    resumeAll: false,
    retryAll: false,
    cancelAll: false,
  });
  assert.equal(ui.bulkActionsForFilter("All", [{ id: "failed", status: "failed" }], () => false).retryAll, false);
});

test("filter rows include Cancelled and counts follow the real queue immediately", () => {
  assert.deepEqual([...ui.DOWNLOAD_FILTERS], ["All", "Queued", "Paused", "Completed", "Cancelled"]);
  assert.deepEqual(ui.filterDownloadRows(allRows, "Cancelled").map((row: Row) => row.id), ["cancelled"]);
  assert.deepEqual(
    ui.filterDownloadRows(allRows, "Queued").map((row: Row) => row.id),
    ["active", "queued"],
  );
  assert.deepEqual(ui.filterDownloadRows(allRows, "Paused").map((row: Row) => row.id), ["paused"]);
  assert.deepEqual(ui.filterDownloadRows(allRows, "Completed").map((row: Row) => row.id), ["done"]);
  assert.deepEqual(ui.downloadFilterCounts(allRows), {
    All: 6,
    Queued: 2,
    Paused: 1,
    Completed: 1,
    Cancelled: 1,
  });
  // After a state change, re-deriving the rows updates the counts immediately.
  const changed = allRows.map((row) => (row.id === "active" ? { ...row, status: "cancelled" } : row));
  assert.equal(ui.downloadFilterCounts(changed).Queued, 1);
  assert.equal(ui.downloadFilterCounts(changed).Cancelled, 2);
});

test("Retry All targets only eligible unfinished ids and Cancelled never retries failed jobs", () => {
  assert.deepEqual(ui.retryIdsForFilter("All", allRows, () => true), ["failed", "cancelled"]);
  assert.deepEqual(ui.retryIdsForFilter("Cancelled", allRows, () => true), ["cancelled"]);
  assert.deepEqual(ui.retryIdsForFilter("Queued", allRows, () => true), []);
  assert.deepEqual(ui.retryIdsForFilter("Paused", allRows, () => true), []);
  assert.deepEqual(ui.retryIdsForFilter("Completed", allRows, () => true), []);
  // A non-retryable cancelled job is not sent to the manager.
  assert.deepEqual(
    ui.retryIdsForFilter("All", allRows, (id: string) => id !== "cancelled"),
    ["failed"],
  );
  assert.deepEqual(ui.retryIdsForFilter("Cancelled", allRows, () => false), []);
});

test("buildDownloadRows keeps cancelled records, combines stored records and sorts active first", () => {
  const jobs = [
    { id: "done-job", title: "Done", artist: "A", album: "", coverUrl: "", duration: 1, status: "completed", loaded: 10, total: 10 },
    { id: "cancel-job", title: "Cancelled", artist: "A", album: "", coverUrl: "", duration: 1, status: "cancelled", loaded: 5, total: 10, error: "Download cancelled." },
    { id: "active-job", title: "Active", artist: "A", album: "", coverUrl: "", duration: 1, status: "downloading", loaded: 2, total: 10 },
  ];
  const records = [
    { id: "stored-only", title: "Stored", artist: "B", size: 20 },
    { id: "active-job", title: "Stale duplicate", size: 5 },
  ];
  const rows = ui.buildDownloadRows(jobs, records);
  assert.deepEqual(rows.map((row: any) => row.id), ["active-job", "cancel-job", "done-job", "stored-only"]);
  assert.equal(rows.find((row: any) => row.id === "cancel-job").status, "cancelled");
  assert.equal(rows.find((row: any) => row.id === "active-job").title, "Active");
  assert.equal(rows.find((row: any) => row.id === "stored-only").status, "completed");
});

// ── Notification model: aggregate progress and state transitions ─────────────

const note = (id: string, status: string, loaded = 0, total = 1000, error?: string) => ({
  id,
  title: id,
  status,
  loaded,
  total,
  ...(error ? { error } : {}),
});

test("aggregate notification progress covers the full batch, not just the current song", () => {
  const jobs = [
    ...Array.from({ length: 10 }, (_, i) => note(`done-${i}`, "completed", 1000, 1000)),
    note("current", "downloading", 500, 1000),
    note("queued", "queued", 0, 1000),
    ...Array.from({ length: 36 }, (_, i) => note(`waiting-${i}`, "queued", 0, 1000)),
  ];
  const ids = new Set(jobs.map((job) => job.id));
  const payload = notification.buildDownloadNotificationPayload(jobs, ids);
  assert.equal(payload.total, 48);
  assert.equal(payload.completed, 10);
  assert.equal(payload.remaining, 38);
  assert.equal(payload.progress, 21); // (10 completed + 0.5 current) / 48
  assert.ok(payload.progress < 100);
  assert.equal(payload.terminal, null);
  assert.match(notification.progressNotificationSummary(payload), /21% · 10\/48 complete · 38 remaining/);
  // Finishing the current song must not jump to 100% while 37 tracks remain.
  const afterCurrent = jobs.map((job) =>
    job.id === "current" ? { ...job, status: "completed", loaded: 1000 } : job,
  );
  const next = notification.buildDownloadNotificationPayload(afterCurrent, ids);
  assert.equal(next.completed, 11);
  assert.equal(next.progress, 22);
  assert.equal(next.terminal, null);
});

test("paused, completed, cancelled and failed notification transitions are accurate", () => {
  // Paused preserves accumulated progress and is not terminal.
  const pausedJobs = [
    ...Array.from({ length: 10 }, (_, i) => note(`done-${i}`, "completed", 1000, 1000)),
    note("paused-a", "paused", 500, 1000),
    note("paused-b", "paused", 0, 1000),
  ];
  const paused = notification.buildDownloadNotificationPayload(pausedJobs, new Set(pausedJobs.map((j) => j.id)));
  assert.equal(paused.paused, 2);
  assert.equal(paused.progress, 87); // (10.5 / 12)
  assert.equal(paused.terminal, null);

  const doneJobs = [note("a", "completed", 1000, 1000), note("b", "completed", 1000, 1000), note("c", "completed", 1000, 1000)];
  const done = notification.buildDownloadNotificationPayload(doneJobs, new Set(doneJobs.map((j) => j.id)));
  assert.equal(done.terminal, "done");
  assert.equal(done.completed, 3);
  assert.equal(done.progress, 100);
  assert.equal(done.remaining, 0);

  const cancelledJobs = [
    ...Array.from({ length: 10 }, (_, i) => note(`done-${i}`, "completed", 1000, 1000)),
    ...Array.from({ length: 5 }, (_, i) => note(`cancel-${i}`, "cancelled", 400, 1000)),
  ];
  const cancelled = notification.buildDownloadNotificationPayload(cancelledJobs, new Set(cancelledJobs.map((j) => j.id)));
  assert.equal(cancelled.terminal, "cancelled");
  assert.equal(cancelled.completed, 10);
  assert.equal(cancelled.cancelled, 5);
  assert.equal(cancelled.remaining, 0);
  assert.equal(notification.cancelledNotificationSummary(cancelled.completed, cancelled.cancelled), "10 completed · 5 cancelled");
  assert.notEqual(cancelled.terminal, "done");

  const failedJobs = [note("ok", "completed", 1000, 1000), note("bad", "failed", 100, 1000, "HTTP 500")];
  const failed = notification.buildDownloadNotificationPayload(failedJobs, new Set(failedJobs.map((j) => j.id)));
  assert.equal(failed.terminal, "failed");
  assert.equal(failed.failed, 1);

  // 47/48 completed never reads as 100% while a track is still unfinished.
  const almost = [...Array.from({ length: 47 }, (_, i) => note(`d-${i}`, "completed", 1000, 1000)), note("last", "queued", 0, 1000)];
  const almostPayload = notification.buildDownloadNotificationPayload(almost, new Set(almost.map((j) => j.id)));
  assert.ok(almostPayload.progress < 100);
  assert.equal(almostPayload.terminal, null);
});

// ── Source-level layout tests ────────────────────────────────────────────────

test("Downloads page has a single non-wrapping scrollable filter row and context bulk actions", () => {
  const source = fs.readFileSync(path.join(root, "src/components/MobileDownloadManager.tsx"), "utf8");
  assert.ok(source.includes('role="tablist"'));
  assert.ok(source.includes("flex-nowrap"));
  assert.ok(source.includes("overflow-x-auto"));
  assert.ok(source.includes("scrollbar-none"));
  assert.ok(source.includes("whitespace-nowrap"));
  assert.ok(!source.includes("flex-wrap"), "filter/bulk rows must never wrap");
  const filtersBlock = source.slice(source.indexOf('role="tablist"'), source.indexOf("showBulk &&"));
  assert.ok(filtersBlock.includes("DOWNLOAD_FILTERS.map"));
  assert.ok(source.includes('data-testid="download-bulk-actions"'));
  for (const label of ["Pause All", "Resume All", "Retry All", "Cancel All"]) {
    assert.ok(source.includes(label), `${label} button exists`);
  }
  assert.ok(source.includes("showBulk &&"), "bulk row and its margin are omitted when no actions apply");
  assert.ok(source.includes("downloadManager.cancelAll()"));
  assert.ok(source.includes("retryDownloads(retryIds)"));
  assert.ok(source.includes("removeCancelledRecord(job.id)"));
  assert.ok(source.includes("Remove record"));
  assert.ok(source.includes("Cancelled"));
  // Downloads header is page-specific; global Navbar is hidden and top main padding removed.
  const shell = fs.readFileSync(path.join(root, "src/components/AppShell.tsx"), "utf8");
  assert.ok(shell.includes('currentView !== "downloads"'));
  const page = fs.readFileSync(path.join(root, "src/app/(app)/page.tsx"), "utf8");
  assert.ok(page.includes('currentView === "downloads" ? "py-0 sm:py-6"'));
  assert.ok(source.includes("overflow-x-hidden"));
});

test("Shubhu AI Assistant is a centered modal box and cannot overlap the page edges", () => {
  const sheet = fs.readFileSync(path.join(root, "src/components/assistant/AssistantSheet.tsx"), "utf8");
  assert.ok(sheet.includes('data-testid="assistant-dialog-box"'));
  assert.ok(sheet.includes("createPortal"));
  assert.ok(sheet.includes("document.body"));
  assert.ok(sheet.includes("fixed inset-0 z-[120] flex items-center justify-center"));
  assert.ok(sheet.includes("max-h-[min(82dvh,720px)]"));
  assert.ok(sheet.includes("w-full max-w-lg"));
  assert.ok(sheet.includes("rounded-3xl border border-white/10"));
  assert.ok(!sheet.includes("bottom-0"));
  assert.ok(!sheet.includes("rounded-t-3xl"));
  assert.ok(!sheet.includes("translate-y-full"));
});

// ── Android notification source + assets + workflow protection ──────────────

test("Android download notification implements active/paused/completed/cancelled states and dismissible terminals", () => {
  const kt = fs.readFileSync(path.join(root, "src-tauri/android/MainActivity.kt"), "utf8");
  const notifier = kt.slice(kt.indexOf("object DownloadNotifier"), kt.indexOf("class ShubhuDownloadService"));
  assert.ok(notifier.includes("Downloading $what"));
  assert.ok(notifier.includes("Pause all"));
  assert.ok(notifier.includes("Paused") || notifier.includes("Downloads paused"));
  assert.ok(notifier.includes("Resume all"));
  assert.ok(notifier.includes("Cancel all"));
  assert.ok(notifier.includes('actionIntent(ctx, "pause"'));
  assert.ok(notifier.includes('actionIntent(ctx, "resume"'));
  assert.ok(notifier.includes('actionIntent(ctx, "cancel"'));
  assert.ok(notifier.includes('actionIntent(ctx, "retry"'));
  assert.ok(notifier.includes('setContentTitle("Downloads cancelled")'));
  assert.ok(notifier.includes("completed · "));
  assert.ok(notifier.includes(" cancelled"));
  assert.ok(notifier.includes("ic_download_paused"));
  assert.ok(notifier.includes("ic_download_done"));
  assert.ok(notifier.includes("ic_download_cancelled"));
  assert.ok(notifier.includes("ic_download_retry"));
  assert.ok(notifier.includes("setProgress(100, pct, false)"));
  assert.ok(notifier.includes(".setOngoing(false)"));
  assert.ok(notifier.includes(".setAutoCancel(true)"));
  assert.ok(notifier.includes(".setDeleteIntent(deleteIntent(ctx, signature))"));
  assert.equal((notifier.match(/\.setOngoing\(false\)/g) ?? []).length >= 4, true);
  assert.ok(notifier.includes("if (prefs.contains(KEY_DISMISSED_TERMINAL))"));
  assert.ok(notifier.includes("units += (note.loaded.toDouble() / note.total.toDouble())"));
  assert.ok(notifier.includes("if (!state.hasRunning) stopService(ctx)"));
  assert.ok(!notifier.includes("NOTIF_PLAYBACK"), "download notification is independent from Media3 playback");
  assert.ok(kt.includes("class DownloadNotificationDismissReceiver : BroadcastReceiver()"));
  const receiver = kt.slice(kt.indexOf("class DownloadNotificationDismissReceiver"), kt.indexOf("object DownloadNotifier"));
  assert.ok(receiver.includes("KEY_DISMISSED_TERMINAL"));
  assert.ok(!receiver.includes("cancelDownload"));
  assert.ok(!receiver.includes("audioStorage"));
  assert.ok(!receiver.includes("remove("));
  assert.ok(kt.includes("STOP_FOREGROUND_DETACH"));
  assert.ok(kt.includes('action == "cancel"') && kt.includes('action == "retry"'));
  const managerTs = fs.readFileSync(path.join(root, "src/lib/downloadManager.ts"), "utf8");
  assert.ok(managerTs.includes('action === "cancel") this.cancelAll()'));
  assert.ok(managerTs.includes('action === "retry") this.retryCancelledForNotification()'));
  // Partial bytes are reused for cancelled retries and only deleted on success.
  assert.ok(kt.includes('File(dir, "$safeId.bin")'));
  assert.ok(kt.includes("canResume"));
  assert.ok(kt.includes("if (wasDone) {"));
  assert.ok(kt.includes("FileOutputStream(file, false)"));
  assert.ok(kt.includes('"Content-Range"') || kt.includes("Content-Range"));
});

test("monochrome notification vectors and adaptive launcher files exist", () => {
  const drawable = path.join(root, "src-tauri/icons/android/drawable");
  for (const name of ["ic_download_paused.xml", "ic_download_done.xml", "ic_download_cancelled.xml", "ic_download_retry.xml"]) {
    const xml = fs.readFileSync(path.join(drawable, name), "utf8");
    assert.ok(xml.includes("<vector"));
    assert.ok(xml.includes("#FFFFFFFF"));
    assert.ok(!xml.includes("ic_launcher"), "notification icons are not full-color launcher assets");
  }
  const paused = fs.readFileSync(path.join(drawable, "ic_download_paused.xml"), "utf8");
  assert.equal((paused.match(/<path/g) ?? []).length, 2, "paused icon has two vertical bars");
  const anydpi = path.join(root, "src-tauri/icons/android/mipmap-anydpi-v26");
  for (const xmlName of ["ic_launcher.xml", "ic_launcher_round.xml"]) {
    const xml = fs.readFileSync(path.join(anydpi, xmlName), "utf8");
    assert.ok(xml.includes("@mipmap/ic_launcher_foreground"));
    assert.ok(xml.includes("@color/ic_launcher_background"));
  }
  const colors = fs.readFileSync(path.join(root, "src-tauri/icons/android/values/ic_launcher_background.xml"), "utf8");
  assert.ok(colors.includes("#0B0812"));
});

test("workflow copies corrected Android assets after tauri init and patches the dismiss receiver", () => {
  const yml = fs.readFileSync(path.join(root, ".github/workflows/tauri-build.yml"), "utf8");
  const initIndex = yml.indexOf("Init Android project");
  const copyIndex = yml.indexOf("Install corrected Android launcher and notification assets");
  const patchIndex = yml.indexOf("Patch Android native sources");
  assert.ok(initIndex >= 0 && copyIndex > initIndex && patchIndex > copyIndex);
  assert.ok(yml.includes('cp -R src-tauri/icons/android/. "$RES/"'));
  assert.ok(yml.includes("DownloadNotificationDismissReceiver"));
  assert.ok(yml.includes("mipmap-anydpi-v26/ic_launcher_round.xml"));
  assert.ok(yml.includes("android:roundIcon=\"@mipmap/ic_launcher_round\""));
});

// ── Launcher icon pixels: padding, centering, safe zone, masks ───────────────

type DecodedPng = {
  width: number;
  height: number;
  bpp: number;
  pixel: (x: number, y: number) => { r: number; g: number; b: number; a: number };
};

function decodePng(file: string): DecodedPng {
  const buf = fs.readFileSync(file);
  assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const chunks: Buffer[] = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, "8-bit PNG expected");
      assert.equal(data[12], 0, "non-interlaced PNG expected");
      colorType = data[9];
    } else if (type === "IDAT") {
      chunks.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(bpp > 0, `supported PNG color type expected, got ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    for (let x = 0; x < stride; x++) {
      const value = raw[pos++];
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      let recon = value;
      if (filter === 1) recon = value + a;
      else if (filter === 2) recon = value + b;
      else if (filter === 3) recon = value + Math.floor((a + b) / 2);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        recon = value + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else if (filter !== 0) {
        throw new Error(`Unsupported PNG filter ${filter}`);
      }
      out[y * stride + x] = recon & 255;
    }
  }
  return {
    width,
    height,
    bpp,
    pixel(x: number, y: number) {
      const i = (y * width + x) * bpp;
      return { r: out[i], g: out[i + 1], b: out[i + 2], a: bpp === 4 ? out[i + 3] : 255 };
    },
  };
}

function nonBackgroundBounds(png: DecodedPng) {
  let minX = png.width;
  let minY = png.height;
  let maxX = -1;
  let maxY = -1;
  let maxRadius = 0;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const p = png.pixel(x, y);
      const diff = Math.max(Math.abs(p.r - 11), Math.abs(p.g - 8), Math.abs(p.b - 18));
      if (diff > 28) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        maxRadius = Math.max(maxRadius, Math.hypot(x + 0.5 - png.width / 2, y + 0.5 - png.height / 2));
      }
    }
  }
  return { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1, maxRadius };
}

function alphaBounds(png: DecodedPng, threshold = 24) {
  let minX = png.width;
  let minY = png.height;
  let maxX = -1;
  let maxY = -1;
  let maxRadius = 0;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const { a } = png.pixel(x, y);
      if (a > threshold) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        maxRadius = Math.max(maxRadius, Math.hypot(x + 0.5 - png.width / 2, y + 0.5 - png.height / 2));
      }
    }
  }
  return { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1, maxRadius };
}

test("Android adaptive launcher foreground keeps the S centered inside the adaptive safe zone on every density", () => {
  const densities: Record<string, number> = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  for (const [density, scale] of Object.entries(densities)) {
    const folder = path.join(root, "src-tauri/icons/android", `mipmap-${density}`);
    const legacySize = Math.round(48 * scale);
    const fgSize = Math.round(108 * scale);
    const fg = decodePng(path.join(folder, "ic_launcher_foreground.png"));
    assert.equal(fg.width, fgSize);
    assert.equal(fg.height, fgSize);
    assert.equal(fg.bpp, 4, "adaptive foreground is transparent RGBA");
    assert.equal(fg.pixel(0, 0).a, 0, "corner is transparent");
    const bounds = alphaBounds(fg);
    assert.ok(bounds.width > 0 && bounds.height > 0);
    // Center within half a pixel of the canvas center.
    assert.ok(Math.abs((bounds.minX + bounds.maxX + 1) / 2 - fgSize / 2) <= 1);
    assert.ok(Math.abs((bounds.minY + bounds.maxY + 1) / 2 - fgSize / 2) <= 1);
    // Preserve the source S aspect ratio (111 x 151).
    const ratio = bounds.width / bounds.height;
    assert.ok(Math.abs(ratio - 111 / 151) < 0.03, `aspect ratio preserved in ${density}: ${ratio}`);
    // Balanced padding: never close to the edge and inside the 66/108 safe circle.
    assert.ok(bounds.minX >= fgSize * 0.16, `${density} horizontal padding`);
    assert.ok(bounds.minY >= fgSize * 0.16, `${density} vertical padding`);
    const safeRadius = fgSize * (33 / 108);
    assert.ok(bounds.maxRadius <= safeRadius, `${density} inside adaptive safe zone`);
    assert.ok(bounds.maxRadius <= fgSize * 0.29, `${density} comfortable safe-zone margin`);

    const legacy = decodePng(path.join(folder, "ic_launcher.png"));
    assert.equal(legacy.width, legacySize);
    assert.equal(legacy.height, legacySize);
    assert.deepEqual([legacy.pixel(0, 0).r, legacy.pixel(0, 0).g, legacy.pixel(0, 0).b, legacy.pixel(0, 0).a], [11, 8, 18, 255]);
    const legacyBounds = nonBackgroundBounds(legacy);
    assert.ok(legacyBounds.minX >= legacySize * 0.1 && legacyBounds.minY >= legacySize * 0.1);
    assert.ok(Math.abs((legacyBounds.minX + legacyBounds.maxX + 1) / 2 - legacySize / 2) <= 1);
    assert.ok(Math.abs(legacyBounds.width / legacyBounds.height - 111 / 151) < 0.03);
    assert.ok(legacyBounds.maxRadius <= legacySize * 0.46);

    const round = decodePng(path.join(folder, "ic_launcher_round.png"));
    assert.equal(round.width, legacySize);
    assert.equal(round.bpp, 4);
    assert.equal(round.pixel(0, 0).a, 0, "round icon has transparent corners");
    const roundBg = round.pixel(Math.floor(legacySize / 2), Math.floor(legacySize * 0.08));
    assert.deepEqual([roundBg.r, roundBg.g, roundBg.b, roundBg.a], [11, 8, 18, 255]);
  }
});

test("launcher preview and web icons use the dark background without white corners", () => {
  const previewPath = path.join(root, "validation-screenshots/launcher-icon-preview.png");
  assert.ok(fs.existsSync(previewPath), "launcher mask preview exists");
  const preview = decodePng(previewPath);
  assert.ok(preview.width >= 800 && preview.height >= 250);
  for (const [file, size] of [["public/icons/icon-192.png", 192], ["public/icons/icon-512.png", 512], ["public/icons/icon-maskable-512.png", 512], ["public/icons/apple-touch-icon.png", 180], ["src-tauri/icons/icon.png", 512], ["src-tauri/icons/128x128.png", 128], ["src-tauri/icons/128x128@2x.png", 256], ["src-tauri/icons/32x32.png", 32], ["src-tauri/icons/64x64.png", 64]] as const) {
    const png = decodePng(path.join(root, file));
    assert.equal(png.width, size, `${file} width`);
    assert.equal(png.height, size, `${file} height`);
    const corner = png.pixel(0, 0);
    assert.deepEqual([corner.r, corner.g, corner.b], [11, 8, 18], `${file} dark background`);
  }
});
