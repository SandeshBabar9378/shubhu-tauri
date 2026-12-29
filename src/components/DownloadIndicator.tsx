"use client";
import { Check, Clock, Download, LoaderCircle, Pause, Play, RotateCcw } from "lucide-react";
import { useState } from "react";
import { useDownload } from "@/hooks/useDownload";
import { usePlayer } from "@/context/PlayerContext";
import { downloadManager, resolveTrackDownloadSource, type DownloadGroupInfo, type DownloadStatus } from "@/lib/downloadManager";
import { downloadByteProgress } from "@/lib/downloadOutcome";
import { selectCollectionTracks } from "@/lib/downloadCollections";
import type { Track } from "@/lib/types";

export function DownloadIndicator({ track, group, manifest }: { track: Track; group?: DownloadGroupInfo; manifest?: Track[] }) {
  const dl = useDownload(track, group, manifest);
  if (!resolveTrackDownloadSource(track) && !dl.offline && !dl.job) return null;
  const failed = dl.publicIncomplete || dl.status === "failed" || dl.status === "cancelled" || dl.status === "unavailable" || !!dl.error;
  const progress = dl.job?.status === "downloading" ? dl.progress : undefined;
  const done = dl.offline && dl.groupStored && dl.status !== "paused" && !failed && !dl.busy;
  return <button type="button" data-swipe-ignore="true" aria-label={dl.label} title={dl.label}
    disabled={done || dl.status === "publishing"} className={`relative shrink-0 flex items-center justify-center w-7 h-7 rounded-full ${done ? "text-emerald-400" : "text-neutral-400"}`}
    onClick={e => { e.stopPropagation(); void dl.toggle(); }}>
    <DownloadControlIcon status={dl.status} progress={dl.progress} complete={done} failed={failed} />
  </button>;
}

export function DownloadControlIcon({ status, progress, complete, failed }: {
  status?: DownloadStatus; progress?: number; complete?: boolean; failed?: boolean;
}) {
  if (status === "publishing") return <LoaderCircle size={18} className="animate-spin" />;
  if (status === "queued" || status === "waiting-network") return <Clock size={17} />;
  if (status === "downloading" || status === "paused") {
    return <span className="relative inline-grid h-6 w-6 shrink-0 place-items-center" aria-hidden="true">
      {progress === undefined ? <LoaderCircle size={22} className={status === "downloading" ? "animate-spin" : "opacity-40"} /> :
          <svg viewBox="0 0 24 24" width="24" height="24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" opacity=".2" strokeWidth="2"/><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" pathLength="100" strokeDasharray={`${Math.min(100, progress * 100)} 100`} transform="rotate(-90 12 12)"/></svg>}
      {status === "paused" ? <Play size={9} className="absolute" fill="currentColor" /> : <Pause size={10} className="absolute" fill="currentColor" />}
    </span>;
  }
  if (failed) return <RotateCcw size={16} className="text-amber-400" />;
  return complete ? <Check size={17} /> : <Download size={17} />;
}

/** Uses the same jobs/records for every collection; no simulated progress or duplicate queue. */
export function CollectionDownloadButton({ tracks, group, className = "", onNotice, loadTracks, showLabel }: {
  tracks?: Track[]; group: DownloadGroupInfo; className?: string; onNotice?: (message: string) => void;
  loadTracks?: () => Promise<Track[]>; showLabel?: boolean;
}) {
  const { downloadTracks, downloadJobs, downloadRecords, downloadCollections } = usePlayer();
  const [starting, setStarting] = useState(false);
  const members = tracks ?? selectCollectionTracks(downloadCollections.find(item => item.id === group.id));
  const records = new Map(downloadRecords.map(record => [record.id, record]));
  const eligible = [...new Map(members.map(track => [track.id, track])).values()].filter(track => resolveTrackDownloadSource(track) || records.has(track.id));
  const ids = new Set(eligible.map(track => track.id));
  const jobs = downloadJobs.filter(job => ids.has(job.id) || downloadManager.hasGroupRequest(group.id, job.id));
  const pending = jobs.filter(job => downloadManager.hasGroupRequest(group.id, job.id));
  const bridge = typeof window === "undefined" ? undefined :
    (window as Window & { ShubhuNative?: { beginCollectionPublish?: unknown } }).ShubhuNative;
  const groupReceipts = typeof bridge?.beginCollectionPublish === "function";
  const groupReceipt = (track: Track) => groupReceipts
    ? records.get(track.id)?.publicCopies?.[group.id] : records.get(track.id)?.publicStorage;
  const completeTrack = (track: Track) => {
    const record = records.get(track.id);
    return !!record && record.playable !== false && (!bridge || groupReceipt(track)?.status === "published");
  };
  const complete = eligible.length > 0 && eligible.every(completeTrack);
  const paused = downloadManager.isGroupPaused(group.id) || (pending.length > 0 && pending.every(job => job.status === "paused"));
  const transferring = pending.filter(job => job.status === "downloading");
  const allPublishing = pending.length > 0 && pending.every(job => job.status === "publishing");
  const failed = !pending.length && (eligible.some(track => groupReceipt(track)?.status === "failed") || jobs.some(job => job.status === "failed" && job.groupId === group.id));
  const progress = eligible.length && !transferring.some(job => !job.total)
    ? (eligible.filter(track => records.has(track.id)).length + pending.reduce((sum, job) =>
      sum + (records.has(job.id) ? 0 : downloadByteProgress(job.loaded, job.total) ?? 0), 0)) / eligible.length
    : undefined;
  const status = paused ? "paused" : allPublishing || starting ? "publishing" : transferring.length ? "downloading" : pending.length ? "queued" : undefined;
  const label = starting ? "Preparing download" : paused ? "Resume collection download" : allPublishing ? "Preparing public copies" : pending.length ? "Pause collection download" : complete ? "Downloaded" : failed ? "Retry collection download" : "Download";
  return <button type="button" className={className} aria-label={label} title={label} disabled={(!eligible.length && !loadTracks && !pending.length) || complete || allPublishing || starting}
    onClick={async (event) => {
      event.stopPropagation();
      if (pending.length) { downloadManager.setGroupPaused(group.id, !paused); return; }
      setStarting(true);
      try {
        const source = loadTracks ? await loadTracks() : members;
        if (!source.length) { onNotice?.("No songs to download"); return; }
        const r = await downloadTracks(source, { ...group, total: group.total || source.length });
        if (r.batchId === "permission-denied") onNotice?.("Storage permission not granted");
        else if (r.unavailable.length === source.length) onNotice?.("No downloadable songs");
      } catch {
        onNotice?.("Couldn't start the download");
      } finally { setStarting(false); }
    }}>
    {showLabel && <span>{label}</span>}
    <DownloadControlIcon status={status} progress={progress} complete={complete} failed={failed} />
  </button>;
}

/** Pending and failed tracks must be visible on Downloads even before they
 * join the offline library. Completed tracks stay in their normal list. */
export function DownloadActivity() {
  const { downloadJobs, downloads } = usePlayer();
  const saved = new Set(downloads.map(t => t.id));
  const jobs = downloadJobs.filter(j => j.status !== "completed" && !saved.has(j.id));
  if (!jobs.length) return null;
  return <div className="mb-3 divide-y divide-white/10">
    {jobs.map(job => <DownloadActivityRow key={job.id} track={job as Track} />)}
  </div>;
}
function DownloadActivityRow({ track }: { track: Track }) {
  const dl = useDownload(track);
  return <div className="flex items-center gap-3 py-2 px-1">
    <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{track.title}</div><div className="truncate text-xs text-neutral-400">{dl.label}</div></div>
    <DownloadIndicator track={track} />
  </div>;
}
