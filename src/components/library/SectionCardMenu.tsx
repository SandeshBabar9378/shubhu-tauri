"use client";

import React from "react";

interface SectionCardMenuProps {
  /** Screen position from the owning reorder hook (already clamped). */
  position: { x: number; y: number } | null;
  name: string;
  pinned: boolean;
  /** Hidden when the card cannot live in a folder (e.g. fixed cards). */
  onCopy?: () => void;
  onPin: () => void;
  onReorder: () => void;
  onClose: () => void;
  menuRef?: React.RefObject<HTMLDivElement | null>;
}

/**
 * Shared menu for Library sections that reorder on their own (folders and the
 * Albums section): copy to a folder, pin, reorder. The Library grid keeps its
 * own longer menu; this one only holds what a section can do.
 */
export function SectionCardMenu({
  position,
  name,
  pinned,
  onCopy,
  onPin,
  onReorder,
  menuRef,
}: SectionCardMenuProps) {
  if (!position) return null;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`${name} actions`}
      className="fixed z-[1200] max-h-[calc(100vh-16px)] w-52 overflow-y-auto rounded-xl border border-white/10 bg-[#1e1e2a] py-1 text-sm text-white shadow-[0_10px_30px_rgba(0,0,0,0.5)]"
      style={{ left: position.x, top: position.y }}
    >
      <p className="truncate px-4 pb-1 pt-1.5 text-[11px] font-semibold text-neutral-400">{name}</p>
      {onCopy && (
        <button
          type="button"
          role="menuitem"
          onClick={onCopy}
          className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
        >
          Copy to folder…
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={onPin}
        className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
      >
        {pinned ? "📌 Unpin" : "📌 Pin to top"}
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={onReorder}
        className="block w-full px-4 py-2.5 text-left hover:bg-white/10"
      >
        ↕ Reorder
      </button>
    </div>
  );
}
