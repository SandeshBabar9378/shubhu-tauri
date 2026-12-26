"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Loader2, X } from "lucide-react";
import { showSettingSaved } from "@/lib/settingsFeedback";
import { shareUrl } from "@/lib/shareLinks";
import { usePlayer } from "@/context/PlayerContext";
import type { ShareMode } from "@/lib/types";

interface SharePlaylistDialogProps {
  open: boolean;
  playlistId: string;
  playlistName: string;
  onClose: () => void;
}

export function SharePlaylistDialog(props: SharePlaylistDialogProps) {
  if (!props.open || typeof document === "undefined") return null;
  return <ShareDialog key={props.playlistId} {...props} />;
}

function ShareDialog({ playlistId, playlistName, onClose }: SharePlaylistDialogProps) {
  const { refreshLibrary } = usePlayer();
  const [token, setToken] = useState<string | null>(null);
  const [mode, setMode] = useState<ShareMode>("one_way");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmTwoWay, setConfirmTwoWay] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setLoading(true);
    });
    fetch(`/api/playlists/${encodeURIComponent(playlistId)}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "open" }),
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as {
          token?: string | null;
          mode?: string | null;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || "Could not open share settings");
        if (!cancelled) {
          setToken(data.token ?? null);
          setMode(data.mode === "two_way" ? "two_way" : "one_way");
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [playlistId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [busy, onClose]);

  const applyMode = async (next: ShareMode) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/playlists/${encodeURIComponent(playlistId)}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mode", mode: next }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: string | null;
        mode?: string | null;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Could not update the link");
      setToken(data.token ?? null);
      setMode(data.mode === "two_way" ? "two_way" : next);
      setConfirmTwoWay(false);
      void refreshLibrary();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update the link");
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = () => {
    if (busy) return;
    if (mode === "two_way") {
      void applyMode("one_way");
    } else if (!confirmTwoWay) {
      setConfirmTwoWay(true);
    }
  };

  const handleCopy = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(shareUrl(token));
      setCopied(true);
      showSettingSaved("Link copy ho gaya", 3000);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Copy nahi hua. Link select karke copy karo.");
    }
  };

  const isTwoWay = mode === "two_way";
  const link = token ? shareUrl(token) : "";

  return createPortal(
    <div
      className="fixed inset-0 z-[230] flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={() => !busy && onClose()}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Share playlist"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[90vh] w-full flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#0f0e13] shadow-2xl sm:max-w-lg sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-bold text-white">Share playlist</h2>
            <p className="mt-0.5 truncate text-xs text-neutral-400">{playlistName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="shrink-0 cursor-pointer rounded-full p-1.5 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-neutral-400">
              <Loader2 className="h-4 w-4 animate-spin" /> Link check ho raha hai…
            </div>
          ) : (
            <>
              <button
                type="button"
                role="switch"
                aria-checked={isTwoWay}
                onClick={handleToggle}
                disabled={busy}
                className={`flex w-full items-start justify-between gap-3 rounded-2xl border p-3 text-left transition-all cursor-pointer disabled:opacity-60 ${
                  isTwoWay
                    ? "border-emerald-400/70 bg-emerald-500/[0.08] ring-1 ring-emerald-500/30"
                    : "border-neutral-800 bg-neutral-950/40 hover:border-neutral-700"
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold text-white">
                    Everyone can edit
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-neutral-400">
                    {isTwoWay
                      ? "Link wale sab gaane add, remove ya reorder kar sakte hain."
                      : "Sirf aap edit karte ho aur playlist link walo ke saath sync rehti hai."}
                  </span>
                </span>
                <span
                  className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${
                    isTwoWay ? "bg-emerald-500" : "bg-neutral-700"
                  }`}
                  aria-hidden="true"
                >
                  <span
                    className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                      isTwoWay ? "translate-x-[22px]" : "translate-x-0.5"
                    }`}
                  />
                </span>
              </button>

              {confirmTwoWay && (
                <div className="mt-3 rounded-2xl border border-amber-400/30 bg-amber-400/[0.07] p-3.5">
                  <p className="text-[13px] font-semibold text-amber-100">
                    Everyone edit on karna hai?
                  </p>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[11px] leading-snug text-amber-100/80">
                    <li>Jo bhi is link se playlist kholega, wo gaane add ya remove kar sakta hai.</li>
                    <li>Wo gaane reorder bhi kar sakta hai.</li>
                  </ul>
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmTwoWay(false)}
                      disabled={busy}
                      className="flex-1 cursor-pointer rounded-full border border-white/15 bg-white/[0.03] py-2 text-xs font-semibold text-neutral-200 hover:bg-white/10 disabled:opacity-40"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void applyMode("two_way")}
                      disabled={busy}
                      className="flex flex-[1.4] cursor-pointer items-center justify-center gap-1.5 rounded-full bg-amber-400 py-2 text-xs font-semibold text-black hover:bg-amber-300 disabled:opacity-40"
                    >
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      Confirm
                    </button>
                  </div>
                </div>
              )}

              {error && (
                <p role="alert" className="mt-3 rounded-lg border border-red-400/20 bg-red-400/10 px-3 py-2 text-xs text-red-200">
                  {error}
                </p>
              )}

              {token ? (
                <div className="mt-4">
                  <div className="flex items-center rounded-xl border border-neutral-800 bg-neutral-950/60 p-2">
                    <input
                      readOnly
                      value={link}
                      onFocus={(event) => event.currentTarget.select()}
                      className="min-w-0 flex-1 bg-transparent px-1 text-xs text-neutral-200 outline-none"
                      aria-label="Shareable link"
                    />
                  </div>
                  <div className="mt-3 flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={onClose}
                      disabled={busy}
                      className="flex-1 cursor-pointer rounded-full border border-white/15 bg-white/[0.03] py-2.5 text-sm font-semibold text-neutral-200 hover:bg-white/10 disabled:opacity-40"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopy()}
                      disabled={busy}
                      className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-emerald-500 py-2.5 text-sm font-semibold text-black hover:bg-emerald-400 disabled:opacity-40"
                    >
                      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                      {copied ? "Copied" : "Copy link"}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="mt-4 text-[11px] leading-snug text-neutral-500">
                  Link nahi ban paaya. Dubara try karo.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
