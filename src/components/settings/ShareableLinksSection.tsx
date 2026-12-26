"use client";

import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link2, Loader2, Trash2, X } from "lucide-react";
import { showSettingSaved } from "@/lib/settingsFeedback";
import { shareUrl } from "@/lib/shareLinks";

interface ShareLinkRow {
  id: string;
  name: string;
  token: string;
}

export function ShareableLinksSection() {
  const [links, setLinks] = useState<ShareLinkRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState<ShareLinkRow | null>(null);

  const loadLinks = useCallback(async () => {
    try {
      const res = await fetch("/api/playlists/shared-links", { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        links?: ShareLinkRow[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Could not load links");
      setLinks(Array.isArray(data.links) ? data.links : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load links");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLinks();
    // The page renders a mobile and a desktop copy; keep them in sync.
    const onChanged = () => void loadLinks();
    window.addEventListener("share-links-changed", onChanged);
    return () => window.removeEventListener("share-links-changed", onChanged);
  }, [loadLinks]);

  const stopLink = async (row: ShareLinkRow) => {
    const res = await fetch(`/api/playlists/${encodeURIComponent(row.id)}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "stop" }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error || "Could not stop the link");
    }
    setLinks((current) => current.filter((item) => item.id !== row.id));
    setStopping(null);
    window.dispatchEvent(new Event("share-links-changed"));
    showSettingSaved("Shareable link band ho gaya", 3000);
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-4 text-sm text-neutral-400">
        <Loader2 className="h-4 w-4 animate-spin" /> Links load ho rahe hain…
      </div>
    );
  }

  if (error) {
    return <p className="rounded-xl border border-red-400/20 bg-red-400/10 p-3 text-xs text-red-200">{error}</p>;
  }

  if (links.length === 0) {
    return (
      <p className="rounded-xl border border-neutral-800/80 bg-neutral-950/40 p-3 text-xs leading-relaxed text-neutral-400">
        Abhi koi 2-way shareable link nahi hai. Kisi playlist par Share dabao aur “Everyone edit” chuno.
      </p>
    );
  }

  return (
    <>
      <div className="space-y-2">
        {links.map((row) => (
          <div
            key={row.id}
            className="flex items-center gap-3 rounded-2xl border border-neutral-800/80 bg-neutral-950/40 p-3"
          >
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-neutral-800 bg-neutral-900/60 text-emerald-300">
              <Link2 className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-semibold text-white">{row.name}</p>
              <p className="mt-0.5 truncate font-mono text-[10px] text-neutral-500">{shareUrl(row.token)}</p>
            </div>
            <button
              type="button"
              onClick={() => setStopping(row)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-red-400/30 bg-red-400/10 px-3 py-1.5 text-[11px] font-semibold text-red-200 transition-colors hover:bg-red-400/20 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Stop
            </button>
          </div>
        ))}
      </div>

      {stopping && typeof document !== "undefined"
        ? createPortal(
            <StopLinkDialog
              row={stopping}
              onCancel={() => setStopping(null)}
              onConfirm={() => stopLink(stopping)}
            />,
            document.body,
          )
        : null}
    </>
  );
}

function StopLinkDialog({
  row,
  onCancel,
  onConfirm,
}: {
  row: ShareLinkRow;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (!checked || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not stop the link");
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[240] flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={() => !busy && onCancel()}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Stop shareable link"
        onClick={(event) => event.stopPropagation()}
        className="w-full rounded-t-3xl border border-white/10 bg-[#0f0e13] p-5 shadow-2xl sm:max-w-sm sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-bold text-white">Link band karna hai?</h3>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            aria-label="Close"
            className="cursor-pointer rounded-full p-1 text-neutral-400 hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-neutral-400">
          “{row.name}” ka shareable link band ho jayega. Editors ki library se reference hat jayega.
        </p>

        <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-neutral-800 bg-neutral-950/50 p-3">
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
            className="mt-0.5 h-4 w-4 accent-emerald-500"
          />
          <span className="text-[11px] leading-snug text-neutral-300">Main samajhta hoon</span>
        </label>

        {error && <p className="mt-2 text-xs text-red-300">{error}</p>}

        <div className="mt-4 flex items-center gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="flex-1 cursor-pointer rounded-full border border-white/15 bg-white/[0.03] py-2.5 text-sm font-semibold text-neutral-200 hover:bg-white/10 disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={!checked || busy}
            className="flex flex-[1.4] cursor-pointer items-center justify-center gap-2 rounded-full bg-red-500 py-2.5 text-sm font-semibold text-white hover:bg-red-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}
