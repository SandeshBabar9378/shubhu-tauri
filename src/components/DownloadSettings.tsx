"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { DOWNLOADS_DEEP_LINK, requestDownloadsOpen } from "@/lib/shellNavigation";
import { usePlayer } from "@/context/PlayerContext";
import { getDownloadNetworkPolicy, setDownloadNetworkPolicy, type DownloadNetworkPolicy } from "@/lib/downloadManager";

export function DownloadSettings() {
  const { downloadRecords } = usePlayer();
  const [policy, setPolicy] = useState<DownloadNetworkPolicy>("both");
  const [auto, setAuto] = useState(false);
  useEffect(() => { setPolicy(getDownloadNetworkPolicy()); setAuto(localStorage.getItem("shubhu_auto_download_likes")==="1"); }, []);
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
    <Link href={DOWNLOADS_DEEP_LINK} onClick={event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      requestDownloadsOpen(window);
    }} className="block text-white font-medium py-2">Manage downloads ›</Link>
  </div>
}
