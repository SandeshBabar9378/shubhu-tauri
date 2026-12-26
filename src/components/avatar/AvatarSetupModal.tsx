"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Sparkles, X } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { AvatarStudio } from "@/components/avatar/AvatarStudio";

/**
 * First-time avatar setup. Shows once per profile, until the user finishes it
 * (with zero to six saved avatars). The finished flag lives on the profile in
 * the database, not in component state, so it never reappears on reload or on
 * another device.
 */
export function AvatarSetupModal() {
  const { user, completeAvatarSetup } = usePlayer();
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  // Only an explicit `false` from the profile starts setup. `undefined` means
  // the cached profile has not loaded the new fields yet, so nothing flashes.
  const open = Boolean(user?.id) && user?.avatarSetupDone === false && !dismissed;

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  const finish = async () => {
    if (busy) return;
    setBusy(true);
    await completeAvatarSetup();
    setBusy(false);
    setDismissed(true);
  };

  return createPortal(
    <div className="fixed inset-0 z-[320] flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Set up your avatar"
        className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#0f0e13] shadow-2xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-emerald-400">
              <Sparkles className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-white">Make it yours</h2>
              <p className="mt-0.5 text-xs text-neutral-400">
                Roll a face you like and save up to six. You can finish with none and change this
                later in Settings.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void finish()}
            disabled={busy}
            aria-label="Close"
            className="grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-full text-neutral-400 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <AvatarStudio variant="setup" />
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={() => void finish()}
            disabled={busy}
            className="min-h-10 cursor-pointer rounded-full px-3 text-xs font-semibold text-neutral-400 transition-colors hover:text-white disabled:opacity-50"
          >
            {busy ? "Saving…" : "Skip for now"}
          </button>
          <button
            type="button"
            onClick={() => void finish()}
            disabled={busy}
            className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full bg-emerald-500 px-5 text-sm font-bold text-black transition-colors hover:bg-emerald-400 disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Finish setup
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
