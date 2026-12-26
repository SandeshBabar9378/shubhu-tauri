"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Folder, FolderMinus, FolderPlus, Loader2, X } from "lucide-react";
import { FOLDER_NAME_MAX, type LibraryFolder } from "@/lib/libraryFolders";

interface FolderSheetProps {
  open: boolean;
  itemName: string;
  folders: LibraryFolder[];
  /** Folder the item currently lives in, if any. */
  currentFolderId: string | null;
  busy: boolean;
  onClose: () => void;
  onMove: (folderId: string) => void;
  onCreate: (name: string) => void;
  onRemove: () => void;
}

/**
 * Copy-to-folder sheet. On phones it is a bottom sheet above the navigation;
 * from sm up the same content is a centred dialog. Every row is ≥44px tall.
 *
 * The body only exists while the sheet is open, so the "new folder" form
 * always starts clean without resetting state from an effect.
 */
export function FolderSheet(props: FolderSheetProps) {
  return props.open ? <FolderSheetBody {...props} /> : null;
}

function FolderSheetBody({
  itemName,
  folders,
  currentFolderId,
  busy,
  onClose,
  onMove,
  onCreate,
  onRemove,
}: Omit<FolderSheetProps, "open">) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const trimmed = name.trim();

  // The sheet sits on <body>: the app shell's overflow box would otherwise
  // clip it and paint it under the player and the sidebar.
  return createPortal(
    <div
      className="fixed inset-0 z-[1300] flex items-end justify-center bg-black/70 sm:items-center sm:p-4"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Copy to folder"
        className="w-full max-w-md overflow-y-auto overscroll-contain rounded-t-2xl border border-white/10 bg-[#191922] px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-2 text-white shadow-2xl sm:rounded-2xl sm:px-5 sm:py-4"
        style={{ maxHeight: "min(86dvh, 640px)" }}
      >
        <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-white/20 sm:hidden" aria-hidden="true" />

        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold">Copy to folder</h2>
            <p className="truncate text-xs text-neutral-400">{itemName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-2 space-y-1">
          {folders.length === 0 && (
            <p className="px-1 py-3 text-xs text-neutral-400">No folders yet — create one below.</p>
          )}
          {folders.map((folder) => {
            const current = folder.id === currentFolderId;
            return (
              <button
                key={folder.id}
                type="button"
                disabled={busy || current}
                onClick={() => onMove(folder.id)}
                className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm transition-colors ${
                  current
                    ? "bg-[rgba(var(--theme-accent-rgb),0.14)] text-[var(--theme-accent-strong)]"
                    : "text-white hover:bg-white/10"
                }`}
              >
                <Folder className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                <span className="text-[11px] text-neutral-400">{folder.items.length}</span>
                {current && <Check className="h-4 w-4 shrink-0" />}
              </button>
            );
          })}
        </div>

        {currentFolderId && (
          <button
            type="button"
            disabled={busy}
            onClick={onRemove}
            className="mt-2 flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-rose-300 transition-colors hover:bg-rose-500/10"
          >
            <FolderMinus className="h-4 w-4 shrink-0" />
            Remove from folder
          </button>
        )}

        <div className="mt-3 border-t border-white/10 pt-3">
          {creating ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (trimmed && !busy) onCreate(trimmed);
              }}
              className="flex items-center gap-2"
            >
              <input
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={FOLDER_NAME_MAX}
                placeholder="Folder name"
                aria-label="New folder name"
                className="h-11 min-w-0 flex-1 rounded-xl border border-white/15 bg-black/40 px-3 text-sm text-white outline-none focus:border-[var(--theme-accent)]"
              />
              <button
                type="submit"
                disabled={!trimmed || busy}
                className="flex h-11 shrink-0 items-center justify-center rounded-xl bg-[var(--theme-accent)] px-4 text-sm font-semibold text-[var(--theme-accent-contrast)] transition-opacity disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Create"}
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-white transition-colors hover:bg-white/10"
            >
              <FolderPlus className="h-4 w-4 shrink-0" />
              New folder
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
