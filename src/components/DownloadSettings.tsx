"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { DOWNLOADS_DEEP_LINK, requestDownloadsOpen } from "@/lib/shellNavigation";
import { usePlayer } from "@/context/PlayerContext";
import { downloadManager, getDownloadNetworkPolicy, setDownloadNetworkPolicy, type DownloadNetworkPolicy } from "@/lib/downloadManager";
import { useDownloadLyricsWithSongs } from "@/lib/lyrics/offlineLyricsPrefs";
import type { MissingLyricsSummary } from "@/lib/lyrics/offlineLyricsClient";

export function DownloadSettings() {
  const { downloadRecords } = usePlayer();
  const { enabled: downloadLyrics, setEnabled: setDownloadLyrics } = useDownloadLyricsWithSongs();
  const [policy, setPolicy] = useState<DownloadNetworkPolicy>("both");
  const [auto, setAuto] = useState(false);
  const [swipe, setSwipe] = useState(true);
  const [lyricsBusy, setLyricsBusy] = useState(false);
  const [lyricsProgress, setLyricsProgress] = useState<{ done: number; total: number } | null>(null);
  const [lyricsSummary, setLyricsSummary] = useState<MissingLyricsSummary | null>(null);
  useEffect(() => { setPolicy(getDownloadNetworkPolicy()); setAuto(localStorage.getItem("shubhu_auto_download_likes")==="1"); setSwipe(localStorage.getItem("shubhu_mini_swipe")!=="0"); }, []);
  const handleDownloadMissingLyrics = async () => {
    if (lyricsBusy) return;
    setLyricsBusy(true);
    setLyricsSummary(null);
    setLyricsProgress({ done: 0, total: downloadRecords.length });
    try {
      const summary = await downloadManager.downloadMissingLyrics((done, total) => setLyricsProgress({ done, total }));
      setLyricsSummary(summary);
    } catch {
      setLyricsSummary({ total: downloadRecords.length, processed: 0, saved: 0, sidecarsVerified: 0, sidecarsFailed: 0, failed: 0, skipped: downloadRecords.length, alreadyHave: 0, messages: ["Lyrics could not be downloaded right now."] });
    } finally {
      setLyricsBusy(false);
      setLyricsProgress(null);
    }
  };
  const privateBytes = downloadRecords.reduce((n,r)=>n+r.size,0);
  const publicFiles = new Map(downloadRecords.flatMap(r=>[r.publicStorage,...Object.values(r.publicCopies ?? {})]).filter(r=>r?.status==="published" && r.uri && r.path).map(r=>[r!.uri!, {uri:r!.uri!,path:r!.path!,bytes:r!.bytes??0}]));
  const publicKey = JSON.stringify([...publicFiles.values()]);
  const [publicBytes,setPublicBytes]=useState(0);
  useEffect(()=>{
    const files=JSON.parse(publicKey) as {uri:string;path:string;bytes:number}[];
    const bridge=(window as unknown as {ShubhuNative?:{getManagedDownloadBytes?:(uri:string,path:string)=>number}}).ShubhuNative;
    let total=0;for(const file of files){try{const actual=bridge?.getManagedDownloadBytes?.(file.uri,file.path); total+=actual===undefined?file.bytes:Math.max(0,Number(actual)||0)}catch{}}
    setPublicBytes(total);
  },[publicKey]);
  const format = (n:number) => n>=1073741824?(n/1073741824).toFixed(2)+" GB":(n/1048576).toFixed(1)+" MB";
  return <div className="space-y-4 p-3 text-sm">
    <div><div className="font-medium">Storage used</div><div className="text-neutral-400 mt-1">{format(privateBytes+publicBytes)} · {downloadRecords.length} songs</div><div className="text-xs text-neutral-500">App storage: {format(privateBytes)} · Public music: {format(publicBytes)}</div></div>
    <label className="flex items-center justify-between gap-3"><span>Download using</span><select value={policy} onChange={e=>{const v=e.target.value as DownloadNetworkPolicy;setPolicy(v);setDownloadNetworkPolicy(v)}} className="rounded-lg bg-neutral-800 p-2 text-white"><option value="wifi">Wi-Fi only</option><option value="cellular">Mobile data only</option><option value="both">Wi-Fi and mobile data</option></select></label>
    <label className="flex items-center justify-between gap-3"><span>Automatically download Liked Songs<span className="block mt-1 text-xs text-neutral-400">Download songs automatically when you add them to Liked Songs.</span></span><input type="checkbox" className="w-5 h-5 accent-white" checked={auto} onChange={e=>{setAuto(e.target.checked);localStorage.setItem("shubhu_auto_download_likes",e.target.checked?"1":"0")}}/></label>
    <label className="flex items-center justify-between gap-3"><span>Download lyrics with songs<span className="block mt-1 text-xs text-neutral-400">Automatically save available lyrics for offline playback.</span></span><input type="checkbox" className="w-5 h-5 accent-white" data-setting="download-lyrics-with-songs" checked={downloadLyrics} onChange={e=>setDownloadLyrics(e.target.checked)}/></label>
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={() => void handleDownloadMissingLyrics()}
        disabled={lyricsBusy}
        className="w-full rounded-lg border border-white/10 bg-neutral-900 px-3 py-2 text-left text-sm text-white transition-colors hover:border-white/20 hover:bg-neutral-800 disabled:opacity-60 cursor-pointer"
      >
        {lyricsBusy
          ? `Downloading missing lyrics${lyricsProgress ? ` (${lyricsProgress.done}/${lyricsProgress.total})` : "…"}`
          : "Download missing lyrics"}
      </button>
      <p className="text-xs text-neutral-400">Fetch lyrics for downloaded songs without downloading their audio again.</p>
      {lyricsSummary && (
        <div className="rounded-lg border border-white/10 bg-neutral-950/60 p-2.5 text-xs text-neutral-300 space-y-1">
          <p>
            Saved {lyricsSummary.saved} lyrics · already have {lyricsSummary.alreadyHave} · not found {lyricsSummary.skipped}
            {lyricsSummary.failed > 0 ? ` · failed ${lyricsSummary.failed}` : ""}
          </p>
          {lyricsSummary.sidecarsVerified > 0 && (
            <p className="text-emerald-300">Public lyrics files verified: {lyricsSummary.sidecarsVerified}</p>
          )}
          {lyricsSummary.sidecarsFailed > 0 && (
            <p className="text-amber-300">Public lyrics files not verified: {lyricsSummary.sidecarsFailed}</p>
          )}
          {lyricsSummary.messages.slice(0, 4).map((message, index) => (
            <p key={index} className="text-amber-300/90">{message}</p>
          ))}
        </div>
      )}
    </div>
    <label className="flex items-center justify-between gap-3"><span>Mini player swipe</span><input type="checkbox" checked={swipe} onChange={e=>{setSwipe(e.target.checked);localStorage.setItem("shubhu_mini_swipe",e.target.checked?"1":"0")}}/></label>
    <Link href={DOWNLOADS_DEEP_LINK} onClick={event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      requestDownloadsOpen(window);
    }} className="block text-white font-medium py-2">Manage downloads ›</Link>
  </div>
}
