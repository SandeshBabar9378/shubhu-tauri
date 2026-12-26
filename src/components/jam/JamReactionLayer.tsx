"use client";

import React from "react";
import { useJam } from "@/context/JamContext";

/**
 * Floating reactions. Each emoji rises above the phone chrome (or the desktop
 * player bar) for a few seconds, with the sender's name under it. The layer is
 * never interactive, so it can sit over the whole app without blocking a tap.
 */

function offsetFor(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) % 1000;
  return (hash % 56) - 28;
}

export function JamReactionLayer() {
  const { jam, reactions } = useJam();
  if (!jam || reactions.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed bottom-[calc(var(--mobile-chrome-height)+0.75rem)] right-3 z-[45] h-44 w-28 sm:bottom-32 sm:right-6"
      aria-hidden="true"
    >
      {reactions.map((reaction) => (
        <span
          key={reaction.id}
          className="shubhu-jam-reaction absolute bottom-0 right-2 flex flex-col items-center"
          style={{ marginRight: offsetFor(reaction.id) }}
        >
          <span className="text-[34px] leading-none drop-shadow-[0_2px_6px_rgba(0,0,0,0.6)]">
            {reaction.emoji}
          </span>
          <span className="mt-1 max-w-[92px] truncate rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-medium text-white">
            {reaction.name}
          </span>
        </span>
      ))}
    </div>
  );
}
