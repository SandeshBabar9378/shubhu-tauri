import type { Track } from "./types";

export function miniSwipeTargets(queue: Track[], currentIndex: number, offline: boolean, localIds: ReadonlySet<string>, shuffle: boolean, shuffledOrder: boolean, repeat: boolean, random = Math.random) {
  const playable = (track: Track) => !offline || localIds.has(track.id);
  const previous = queue.slice(0, Math.max(0,currentIndex)).reverse().find(playable) ?? null;
  const candidates = queue.filter((t,i)=>i!==currentIndex&&playable(t));
  const sequential = queue.slice(currentIndex+1).find(playable);
  const next = shuffle && !shuffledOrder ? candidates[Math.floor(random()*candidates.length)] ?? null : sequential ?? ((repeat || (shuffle && shuffledOrder)) ? candidates[0] ?? null : null);
  return { prev:previous, next };
}

export function miniSwipeCommit(dx: number, width: number, cancelled: boolean, targets: {prev:Track|null;next:Track|null}) {
  if (cancelled || Math.abs(dx)<Math.min(85,Math.max(50,width*.25))) return null;
  return dx<0?targets.next:targets.prev;
}
