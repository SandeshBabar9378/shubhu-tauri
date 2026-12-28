"use client";
import { Check, Clock, Download, LoaderCircle, RotateCcw, Pause, Play } from "lucide-react";
import { useDownload } from "@/hooks/useDownload";
import { usePlayer } from "@/context/PlayerContext";
import { downloadManager, resolveTrackDownloadSource, type DownloadGroupInfo } from "@/lib/downloadManager";
import type { Track } from "@/lib/types";

export function DownloadIndicator({ track, group, manifest }: { track: Track; group?: DownloadGroupInfo; manifest?: Track[] }) {
  const dl = useDownload(track, group, manifest);
  if (!resolveTrackDownloadSource(track) && !dl.offline && !dl.job) return null;
  const failed = dl.publicIncomplete || dl.status === "failed" || dl.status === "cancelled" || dl.status === "unavailable" || !!dl.error;
  const progress = dl.job?.status === "downloading" ? dl.progress : undefined;
  const done = dl.offline && dl.groupStored && dl.status !== "paused" && !failed && !dl.busy;
  return <button type="button" data-swipe-ignore="true" aria-label={dl.label} title={dl.label}
    disabled={done || dl.status === "publishing"} className={`relative shrink-0 flex items-center justify-center w-7 h-7 rounded-full ${done ? "text-emerald-400" : "text-neutral-400"}`}
    onClick={e => { e.stopPropagation(); if (dl.busy) downloadManager.pause(track.id); else void dl.toggle(); }}>
    {dl.status === "paused" ? <Play size={16}/> : dl.status === "queued" || dl.status === "waiting-network" ? <Clock size={16}/> : dl.status === "publishing" ? <LoaderCircle size={17} className="animate-spin"/> :
     dl.status === "downloading" ? progress === undefined ? <LoaderCircle size={19} className="animate-spin"/> :
       <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" opacity=".2" strokeWidth="2"/><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" pathLength="100" strokeDasharray={`${Math.min(99, progress * 100)} 100`} transform="rotate(-90 12 12)"/></svg> :
     failed ? <RotateCcw size={16} className="text-amber-400"/> : done ? <Check size={17}/> : <Download size={16}/>}
  </button>;
}

/** Uses the same jobs/records for every collection; no simulated progress or duplicate queue. */
export function CollectionDownloadButton({ tracks, group, className = "", onNotice }: {tracks: Track[]; group: DownloadGroupInfo; className?: string; onNotice?: (message: string) => void}) {
  const { downloadTracks, downloadJobs, downloadRecords, downloadCollections, offlineIds, cancelDownload } = usePlayer();
  const ids = new Set(tracks.map(t => t.id));
  const eligible = tracks.filter(t => resolveTrackDownloadSource(t) || offlineIds.has(t.id) || downloadRecords.some(r => r.id === t.id));
  const pending = downloadJobs.filter(j => ids.has(j.id) && ["queued", "downloading", "publishing", "paused", "waiting-network"].includes(j.status));
  const android = typeof window !== "undefined" && "ShubhuNative" in window;
  const completeTrack = (t: Track) => { const record = downloadRecords.find(r => r.id === t.id); return !!record && (record.publicStorage?.status === "published" || (!android && !record.publicStorage)); };
  const remaining = eligible.filter(t => !completeTrack(t) && !pending.some(j => j.id === t.id));
  const complete = eligible.length > 0 && eligible.every(completeTrack);
  const cancellable = pending.filter(j => (j.groupId === group.id || j.groupIds?.includes(group.id)) && j.status !== "publishing");
  const label = remaining.length ? pending.length ? "Download remaining tracks" : "Download" : pending.length ? cancellable.length ? "Cancel pending downloads" : "Downloading" : complete ? "Downloaded" : "Download";
  return <button type="button" className={className} aria-label={label} title={label} disabled={!eligible.length || (!remaining.length && !cancellable.length)}
    onClick={() => { if (!remaining.length && pending.length) { downloadManager.cancelGroup(group.id); return; } void downloadTracks(eligible, group).then(r => onNotice?.(r.batchId === "cancelled" ? "Download cancelled" : r.batchId === "permission-denied" ? "Storage permission not granted" : r.added.length ? `Queued ${r.added.length} tracks` : r.unavailable.length ? "No downloadable tracks" : "Already downloaded or queued")); }}>
    {remaining.length ? <Download className="w-5 h-5"/> : pending.length ? <LoaderCircle className="w-5 h-5 animate-spin"/> : complete ? <Check className="w-5 h-5"/> : <Download className="w-5 h-5"/>}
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
