"use client";

import React, { useState } from "react";
import { FolderPlus, Loader2, X } from "lucide-react";
import { FOLDER_NAME_MAX } from "@/lib/libraryFolders";

interface CreateFolderModalProps {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onCreate: (name: string) => void;
}

/**
 * Standalone "New folder" dialog for the Library's + menu. The body only
 * mounts while the dialog is open, so every open starts with a clean input.
 */
export function CreateFolderModal(props: CreateFolderModalProps) {
  return props.open ? <CreateFolderModalBody {...props} /> : null;
}

function CreateFolderModalBody({ busy, onClose, onCreate }: Omit<CreateFolderModalProps, "open">) {
  const [name, setName] = useState("");
  const trimmed = name.trim();

  return (
    <div
      className="fixed inset-0 z-[1300] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Create folder"
        className="w-full max-w-md rounded-2xl border border-neutral-800 bg-neutral-900 p-6 text-white shadow-2xl animate-in fade-in zoom-in-95 duration-150"
      >
        <div className="mb-6 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-400">
              <FolderPlus className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-lg font-bold">Create folder</h2>
              <p className="text-xs text-neutral-400">Group playlists and albums in one place</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2 -mt-2 flex h-10 w-10 items-center justify-center rounded-full text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed && !busy) onCreate(trimmed);
          }}
          className="space-y-4"
        >
          <div>
            <label
              htmlFor="library-folder-name"
              className="mb-2 block text-xs font-semibold uppercase tracking-wider text-neutral-400"
            >
              Folder name
            </label>
            <input
              id="library-folder-name"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={FOLDER_NAME_MAX}
              placeholder="e.g. Late night drive"
              className="w-full rounded-lg border border-neutral-800 bg-neutral-950 px-4 py-2.5 text-sm text-white transition-colors focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm text-neutral-400 transition-colors hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!trimmed || busy}
              className="flex items-center gap-1.5 rounded-full bg-[var(--theme-accent)] px-6 py-2 text-sm font-semibold text-[var(--theme-accent-contrast)] shadow-lg transition-all hover:scale-[1.02] disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FolderPlus className="h-4 w-4" />}
              {busy ? "Creating…" : "Create"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default CreateFolderModal;
