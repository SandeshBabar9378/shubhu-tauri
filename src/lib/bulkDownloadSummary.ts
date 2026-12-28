import type { Track } from "./types";
import type { DownloadGroupInfo, DownloadSnapshot } from "./downloadManager";

export function bulkDownloadSummary(tracks: Track[], snapshot: DownloadSnapshot, group?: DownloadGroupInfo) {
  const unique = [...new Map(tracks.map(t => [t.id, t])).values()];
  const records = new Map(snapshot.records.map(r => [r.id, r]));
  const complete = unique.filter(t => records.has(t.id));
  const pending = unique.filter(t => snapshot.jobs.some(j => j.id === t.id && ["queued","downloading","publishing","paused","waiting-network"].includes(j.status)));
  const missing = unique.filter(t => !records.has(t.id) && !pending.some(p => p.id === t.id));
  const reuse = complete.filter(t => typeof window !== "undefined" && "ShubhuNative" in window && (group ? records.get(t.id)?.publicCopies?.[group.id]?.status !== "published" : records.get(t.id)?.publicStorage?.status !== "published")).length;
  return { total: unique.length, completed: complete.length, remaining: missing.length, pending: pending.length, reuse, size: missing.every(t => (t.fileSize ?? 0) > 0) ? missing.reduce((n,t) => n + t.fileSize!, 0) : null };
}

export async function confirmBulkDownload(tracks: Track[], group: DownloadGroupInfo, snapshot: DownloadSnapshot): Promise<boolean> {
  const info = bulkDownloadSummary(tracks, snapshot, group);
  if (!info.remaining && !info.reuse) return true;
  if (typeof document === "undefined") return false;
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "fixed inset-0 m-auto w-[min(90vw,360px)] rounded-2xl border border-white/10 bg-neutral-900 p-5 text-white shadow-xl backdrop:bg-black/70";
    const heading = document.createElement("h2");
    heading.className = "text-xl font-bold mb-4";
    heading.textContent = group.title;
    dialog.append(heading);
    for (const [label, value] of [
      ["Total songs", info.total], ["Already downloaded", info.completed], ["Remaining songs", info.remaining], ["Already queued", info.pending], ["Reuse local audio", info.reuse], ["Estimated additional network size", info.size === null ? "Size unavailable" : (info.size / 1048576).toFixed(1) + " MB"],
    ]) {
      const row = document.createElement("div"); row.className = "flex justify-between gap-3 text-sm text-neutral-300 py-2";
      const key = document.createElement("span"); key.textContent = String(label);
      const val = document.createElement("strong"); val.textContent = String(value);
      row.append(key,val); dialog.append(row);
    }
    const actions = document.createElement("div"); actions.className = "flex gap-3 mt-5";
    let settled = false;
    const finish = (yes: boolean) => { if (settled) return; settled = true; dialog.close(); dialog.remove(); resolve(yes); };
    const cancel = document.createElement("button"); cancel.className = "flex-1 rounded-full border border-white/15 py-3"; cancel.textContent = "Cancel"; cancel.onclick = () => finish(false);
    const download = document.createElement("button"); download.className = "flex-1 rounded-full bg-white text-black font-semibold py-3"; download.textContent = "Download " + (info.remaining + info.reuse) + " songs"; download.onclick = () => finish(true);
    actions.append(cancel,download); dialog.append(actions);
    dialog.addEventListener("cancel", e => { e.preventDefault(); finish(false); });
    document.body.append(dialog); dialog.showModal();
  });
}
