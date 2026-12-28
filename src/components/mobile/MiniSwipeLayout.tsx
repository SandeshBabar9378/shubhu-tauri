"use client";
import React, { useRef, useState } from "react";
import { usePlayer } from "@/context/PlayerContext";
import { applyStableArtworkFallback, getStableTrackArtworkUrl } from "@/lib/artwork";
import { miniSwipeCommit } from "@/lib/miniSwipe";
import type { Track } from "@/lib/types";

export function MiniSwipeLayout({ cover,title,artist,onOpen,round,children,className,playing }: { cover:string;title:string;artist:string;onOpen:()=>void;round?:boolean;children:React.ReactNode;className:string;playing?:boolean }) {
  const { currentTrack, getMiniSwipeTargets, commitMiniSwipe } = usePlayer();
  const [x,setX] = useState(0);
  const [dragging,setDragging] = useState(false);
  const [adjacent,setAdjacent] = useState<{prev:Track|null;next:Track|null}>({prev:null,next:null});
  const gesture = useRef<{id:number;x:number;y:number;dx:number;horizontal:boolean;prev:Track|null;next:Track|null;trackId?:string}|null>(null);
  const suppress = useRef(false);
  const clip = useRef<HTMLButtonElement>(null);
  const end = (e:React.PointerEvent, cancelled=false) => {
    const g=gesture.current;if(!g||g.id!==e.pointerId)return;
    gesture.current=null;setDragging(false);setX(0);
    if(!g.horizontal)return;
    suppress.current=true;
    const target=miniSwipeCommit(g.dx,clip.current?.clientWidth??200,cancelled,g);
    if(target&&g.trackId) commitMiniSwipe(target,g.trackId);
    setTimeout(()=>{suppress.current=false},0);
  };
  const panel = (a:string,t:string,b:string,offset:number) => <div className="absolute inset-0 flex items-center gap-3 overflow-hidden" style={{transform:"translateX("+offset+"px)",transition:dragging?"none":"transform 220ms ease-out"}}>
    <img src={a} alt="" onError={e=>applyStableArtworkFallback(e.currentTarget)} className={round?"shubhu-og-minibar-cover h-11 w-11 rounded-full object-cover shrink-0":"h-[46px] w-[46px] rounded-[11px] object-cover shrink-0"}/>
    <div className="min-w-0 flex-1"><p className={round?"shubhu-og-minibar-title truncate font-semibold leading-tight text-white":"truncate text-[13.5px] font-semibold leading-tight text-white"}>{t}</p><p className={round?"shubhu-og-minibar-artist mt-0.5 truncate text-[12px] text-neutral-400":"mt-0.5 truncate text-[11px] text-neutral-400"}>{b}</p></div>
  </div>;
  const width=clip.current?.clientWidth??200;
  return <div className={className} data-playing={playing?"true":"false"} style={{touchAction:"pan-y"}}
    onPointerDown={e=>{
      if(localStorage.getItem("shubhu_mini_swipe")==="0"||!currentTrack||!e.isPrimary||e.button!==0)return;
      const {prev:previous,next}=getMiniSwipeTargets();
      gesture.current={id:e.pointerId,x:e.clientX,y:e.clientY,dx:0,horizontal:false,prev:previous,next,trackId:currentTrack.id};
      setAdjacent({prev:previous,next});
    }}
    onPointerMove={e=>{const g=gesture.current;if(!g||g.id!==e.pointerId)return;const dx=e.clientX-g.x,dy=e.clientY-g.y;
      if(!g.horizontal){if(Math.abs(dy)>8&&Math.abs(dy)>Math.abs(dx)){gesture.current=null;return}if(Math.abs(dx)<8)return;g.horizontal=true;e.currentTarget.setPointerCapture(e.pointerId);setDragging(true)}
      g.dx=dx;setX((dx<0&&!g.next)||(dx>0&&!g.prev)?dx*.12:Math.max(-width,Math.min(width,dx)));
    }}
    onPointerUp={e=>end(e)} onPointerCancel={e=>end(e,true)} onLostPointerCapture={e=>end(e,true)}
    onClickCapture={e=>{if(suppress.current){e.preventDefault();e.stopPropagation()}}}>
    <button type="button" onClick={onOpen} aria-label="Open player" className="min-w-0 flex-1 text-left overflow-hidden relative h-[46px] shubhu-mini-swipe-viewport" ref={clip}>
      {panel(cover,title,artist,x)}
      {adjacent.prev&&panel(getStableTrackArtworkUrl(adjacent.prev,"hq"),adjacent.prev.title,adjacent.prev.artist,x-width)}
      {adjacent.next&&panel(getStableTrackArtworkUrl(adjacent.next,"hq"),adjacent.next.title,adjacent.next.artist,x+width)}
    </button>
    {children}
  </div>
}
