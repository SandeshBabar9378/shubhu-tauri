"use client";

import React from "react";
import { Folder, MoreVertical } from "lucide-react";

interface FolderCardProps {
  folderId: string;
  name: string;
  count: number;
  /** Up to four covers for the 2×2 collage; empty shows the folder glyph. */
  covers: string[];
  onOpen: () => void;
  /** Opens the folder actions menu (reorder / delete) at the pointer. */
  onMenu: (x: number, y: number) => void;
}

/**
 * One folder in the Library. Sized like a playlist card (3-up on 375px) and
 * always a real <button>, so tap and keyboard activation both open it.
 */
export function FolderCard({ folderId, name, count, covers, onOpen, onMenu }: FolderCardProps) {
  return (
    <div className="group relative min-w-0" data-library-folder-id={folderId}>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open folder ${name}`}
        className="flex w-full flex-col rounded-lg border border-neutral-800/40 bg-neutral-900/60 p-2.5 text-left transition-colors hover:border-neutral-700/60 hover:bg-neutral-800/80 sm:rounded-xl sm:p-4"
      >
        <span className="mb-2 flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg bg-[rgba(var(--theme-accent-rgb),0.14)] sm:mb-4 sm:rounded-xl">
          {covers.length > 0 ? (
            <span className="grid h-full w-full grid-cols-2 grid-rows-2">
              {[0, 1, 2, 3].map((index) =>
                covers[index] ? (
                  <img
                    key={index}
                    src={covers[index]}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span key={index} className="bg-[rgba(var(--theme-accent-rgb),0.1)]" />
                ),
              )}
            </span>
          ) : (
            <Folder className="h-10 w-10 text-[var(--theme-accent)] sm:h-14 sm:w-14" />
          )}
        </span>
        <span className="w-full truncate text-[13px] font-semibold text-white sm:text-base">{name}</span>
        <span className="w-full truncate text-[11px] text-neutral-400 sm:text-xs">
          {count} {count === 1 ? "item" : "items"}
        </span>
      </button>

      {/* 44×44 hit area; separate from the card button so it is valid HTML. */}
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          onMenu(rect.right - 8, rect.bottom + 6);
        }}
        aria-label={`Folder actions for ${name}`}
        title="Folder actions"
        className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-lg text-neutral-300 transition-colors hover:bg-black/50 hover:text-white focus-visible:bg-black/50 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
      >
        <MoreVertical className="h-4 w-4" />
      </button>
    </div>
  );
}
