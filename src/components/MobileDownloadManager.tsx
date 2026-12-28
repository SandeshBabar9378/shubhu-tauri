"use client";
import { useState, useMemo } from "react";
import { ArrowLeft, MoreHorizontal, Pause, Play, RotateCcw, Check, Clock, LoaderCircle, Trash2 } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { downloadManager, type DownloadJob } from "@/lib/downloadManager";
import type { Track } from "@/lib/types";
import { applyStableArtworkFallback } from "@/lib/artwork";

const filters = ["All", "Queued", "Paused", "Completed"] as const;
type Filter = typeof filters[number];
const rank: Record<string, number> = { downloading:0, publishing:0, queued:1, "waiting-network":1, paused:2, failed:3, unavailable:3, completed:4 };
export function MobileDownloadManager({ onBack }: { onBack: () => void }) {
  const { downloadJobs, downloadRecords, playTrack, retryDownload, deleteDownloadedAudio } = usePlayer();
  const [filter, setFilter] = useState<Filter>(() => { try { const value = localStorage.getItem("shubhu_download_filter"); return filters.includes(value as Filter) ? value as Filter : "All"; } catch { return "All"; } });
  const [menu, setMenu] = useState<string | null>(null);
  const rows = useMemo(() => {
    const map = new Map(downloadJobs.filter(j => j.status !== "cancelled").map(j => [j.id, j]));
    for (const record of downloadRecords) if (!map.has(record.id)) map.set(record.id, { ...record, title: record.title || record.id, artist:record.artist || "", album:record.album || "", coverUrl:record.coverUrl || "", duration:record.duration || 0, loaded:record.size, total:record.size, status:"completed" });
    return [...map.values()].sort((a,b) => (rank[a.status] ?? 5) - (rank[b.status] ?? 5));
  }, [downloadJobs, downloadRecords]);
  const shown = rows.filter(j => filter === "All" || filter === "Queued" && rank[j.status] <= 1 || filter === "Paused" && j.status === "paused" || filter === "Completed" && j.status === "completed");
  return <div className="px-4 pt-5 pb-24 max-w-4xl mx-auto text-white">
    <header className="flex items-center gap-3 mb-5"><button aria-label="Back to Library" onClick={onBack} className="rounded-full p-2 bg-white/10"><ArrowLeft size={20}/></button><h1 className="text-2xl font-bold">Downloads</h1></header>
    <div className="flex flex-wrap gap-2 mb-4">{filters.map(f => <button key={f} aria-pressed={f===filter} onClick={() => {setFilter(f);try {localStorage.setItem("shubhu_download_filter", f)} catch {}}} className={`rounded-full px-4 py-2 text-sm font-medium ${f===filter?"bg-white text-black":"bg-white/10"}`}>{f}</button>)}</div>
    <div className="flex gap-2 mb-4"><button onClick={() => downloadManager.pauseAll()} className="flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-sm"><Pause size={15}/> Pause All</button><button onClick={() => downloadManager.resumeAll()} className="flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-sm"><Play size={15}/> Resume All</button></div>
    {!shown.length && <p className="py-12 text-center text-sm text-neutral-400">No downloads in this filter.</p>}
    <div className="divide-y divide-white/10">{shown.map(job => {
      const percent = job.total > 0 ? Math.min(99, Math.round(job.loaded/job.total*100)) : null;
      const label = job.status === "downloading" ? percent===null?"Downloading…":`Downloading ${percent}%` : job.status === "waiting-network" ? "Waiting for eligible network" : job.status === "publishing" ? "Saving audio…" : job.status === "failed" ? job.error || "Failed" : job.status === "completed" ? "Downloaded" : job.status.charAt(0).toUpperCase()+job.status.slice(1);
      const local = downloadRecords.some(r=>r.id===job.id);
      const track = job as Track;
      const pending = rank[job.status] <= 2;
      return <div key={job.id} className="relative flex items-center gap-3 py-3">
        <button disabled={!local} onClick={() => void playTrack(track, rows.filter(x=>downloadRecords.some(r=>r.id===x.id)) as Track[])} className="flex flex-1 min-w-0 items-center gap-3 text-left">
          <img src={job.coverUrl} alt="" onError={e=>applyStableArtworkFallback(e.currentTarget)} className="w-12 h-12 rounded-md object-cover bg-neutral-800"/>
          <span className="min-w-0"><span className="block truncate font-medium text-sm">{job.title}</span><span className="block truncate text-xs text-neutral-400">{job.artist}</span><span className="block truncate text-xs text-neutral-400">{label}</span></span>
        </button>
        <button disabled={job.status === "publishing" || job.status === "completed"} aria-label={job.status==="paused"?"Resume":pending?"Pause":"Retry"} onClick={()=>job.status==="paused"?downloadManager.resume(job.id):pending?downloadManager.pause(job.id):retryDownload(job.id)} className="w-9 h-9 shrink-0 rounded-full border border-white/15 flex items-center justify-center relative overflow-hidden">
          {job.status==="completed"?<Check size={18} className="text-emerald-400"/>:job.status==="paused"?<Play size={16}/>:job.status==="publishing"?<LoaderCircle size={18} className="animate-spin"/>:job.status==="downloading"?<><svg viewBox="0 0 36 36" className={`absolute inset-0 ${percent===null?"animate-spin":""}`}><circle cx="18" cy="18" r="16" fill="none" stroke="currentColor" strokeWidth="2" pathLength="100" strokeDasharray={`${percent??25} 100`} transform="rotate(-90 18 18)"/></svg><Pause size={14}/></>:pending?<Clock size={17}/>:<RotateCcw size={17}/>}
        </button>
        <button aria-label={`More actions for ${job.title}`} onClick={()=>setMenu(menu===job.id?null:job.id)} className="p-2"><MoreHorizontal size={20}/></button>
        {menu===job.id&&<div className="absolute right-0 top-14 z-30 min-w-44 rounded-xl bg-neutral-800 border border-white/10 shadow-xl p-1">
          {pending && job.status!=="publishing" && <button className="block w-full p-3 text-sm text-left" onClick={()=>{downloadManager.cancel(job.id);setMenu(null)}}>Cancel download</button>}
          {local&&<button className="flex items-center gap-2 w-full p-3 text-sm text-left text-red-300" onClick={()=>{setMenu(null);if(window.confirm("Delete this downloaded audio from this device?"))void deleteDownloadedAudio(track)}}><Trash2 size={15}/>Delete download</button>}
          {!pending&&!local&&<button className="block w-full p-3 text-sm text-left" onClick={()=>{retryDownload(job.id);setMenu(null)}}>Retry</button>}
        </div>}
      </div>
    })}</div>
  </div>
}
