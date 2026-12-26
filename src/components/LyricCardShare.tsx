"use client";

import React, { useEffect, useRef, useState } from "react";
import { Check, Copy, Download, Loader2, X } from "lucide-react";
import {
  buildSongShareUrl,
  renderLyricCard,
  type LyricCardFormat,
  type LyricCardStyle,
} from "@/lib/lyricCard";

export interface LyricCardData {
  /** Previous / current / next lyric lines (up to 3). */
  lines: string[];
  activeIndex?: number;
  title: string;
  artist: string;
  artworkUrl?: string | null;
  /** YouTube id used to build the "?song=&t=" deep link. */
  videoId?: string | null;
  /** Playback second the card was captured at. */
  atSeconds?: number;
}

interface LyricCardShareProps {
  data: LyricCardData | null;
  onClose: () => void;
}

/**
 * Spotify-style share sheet: big preview of the exact PNG that will be
 * shared/downloaded, plus a copyable link that opens the song at the
 * captured second on Shubhu. The only dependencies are the app's own
 * canvas renderer and the Web Share / clipboard APIs.
 */
export function LyricCardShare({ data, onClose }: LyricCardShareProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [format, setFormat] = useState<LyricCardFormat>("story");
  // The lyric card needs words; the cover card works for every song, so it is
  // the default when this track has no lyrics.
  const [style, setStyle] = useState<LyricCardStyle>("shubhu");
  const requestRef = useRef(0);
  const hasLyrics = (data?.lines ?? []).some((line) => line && line.trim().length > 0);

  useEffect(() => {
    if (!hasLyrics) setStyle("spotify");
  }, [hasLyrics]);

  const shareLink =
    data?.videoId && typeof window !== "undefined"
      ? buildSongShareUrl(window.location.origin, data.videoId, data.atSeconds || 0)
      : null;

  useEffect(() => {
    if (!data) return;
    const request = ++requestRef.current;
    let objectUrl: string | null = null;
    setError(null);
    setLinkCopied(false);
    setBlob(null);
    setUrl(null);

    renderLyricCard({
      lines: data.lines,
      style,
      activeIndex: data.activeIndex,
      title: data.title,
      artist: data.artist,
      artworkUrl: data.artworkUrl,
      logoUrl: "/icons/shubhu-logo.png",
      format,
    })
      .then((png) => {
        if (requestRef.current !== request) return;
        objectUrl = URL.createObjectURL(png);
        setBlob(png);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (requestRef.current === request) {
          setError("Card nahi ban paya. Dobara try karo.");
        }
      });

    return () => {
      requestRef.current += 1;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [data, format, style]);

  useEffect(() => {
    if (!data) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [data, onClose]);

  if (!data) return null;

  const fileName = `shubhu-${data.title || "lyric"}-${style}-${format}.png`.replace(
    /[\\/:*?"<>|]/g,
    "-",
  );

  const handleDownload = () => {
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleCopyLink = async () => {
    if (!shareLink) return;
    try {
      await navigator.clipboard.writeText(shareLink);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2500);
    } catch {
      // Clipboard can be unavailable on insecure origins; the link stays
      // visible in the sheet so it can be copied by hand.
    }
  };

  const handleShare = async () => {
    if (!blob) return;
    setBusy(true);
    try {
      // Copy the song link first: Instagram Story only accepts the picture, so
      // the user can paste this link into a link sticker and make it tappable.
      if (shareLink && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(shareLink);
          setLinkCopied(true);
          setTimeout(() => setLinkCopied(false), 4000);
        } catch {
          // The sheet still shows the link if the clipboard is blocked.
        }
      }
      const file = new File([blob], fileName, { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) {
        const quote = (data.lines[data.activeIndex ?? 0] || "").trim();
        await navigator.share({
          files: [file],
          title: data.title,
          text: shareLink
            ? quote
              ? `“${quote}” — ${data.title} on Shubhu`
              : `${data.title} — ${data.artist} on Shubhu`
            : undefined,
          url: shareLink || undefined,
        });
        return;
      }
      // Desktop Chrome: copy the image itself; the link is one click away.
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        setLinkCopied(true);
        setTimeout(() => setLinkCopied(false), 2500);
        return;
      }
      handleDownload();
    } catch {
      // User cancelled the share sheet, or the browser refused.
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto bg-black/85 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Share lyric card"
    >
      <div
        className="my-auto w-full max-w-md rounded-3xl border border-white/10 bg-neutral-900 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-display text-lg font-bold text-white">Share this moment</h2>
          <button
            onClick={onClose}
            className="cursor-pointer rounded-full bg-white/5 p-2 text-neutral-300 transition-colors hover:bg-white/15 hover:text-white"
            title="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mb-2 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setStyle("shubhu")}
            disabled={!hasLyrics}
            title={hasLyrics ? "Lyrics ke saath" : "Is gaane ke lyrics nahi mile"}
            className={`cursor-pointer rounded-xl px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              style === "shubhu"
                ? "bg-white text-black"
                : "bg-white/5 text-neutral-300 hover:bg-white/10 hover:text-white"
            }`}
          >
            Lyrics card
          </button>
          <button
            type="button"
            onClick={() => setStyle("spotify")}
            className={`cursor-pointer rounded-xl px-3 py-2 text-xs font-semibold transition-colors ${
              style === "spotify"
                ? "bg-white text-black"
                : "bg-white/5 text-neutral-300 hover:bg-white/10 hover:text-white"
            }`}
          >
            Cover card
          </button>
        </div>

        <div className="mb-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setFormat("story")}
            className={`cursor-pointer rounded-xl px-3 py-2 text-xs font-semibold transition-colors ${
              format === "story"
                ? "bg-white text-black"
                : "bg-white/5 text-neutral-300 hover:bg-white/10 hover:text-white"
            }`}
          >
            Story 9:16
          </button>
          <button
            type="button"
            onClick={() => setFormat("square")}
            className={`cursor-pointer rounded-xl px-3 py-2 text-xs font-semibold transition-colors ${
              format === "square"
                ? "bg-white text-black"
                : "bg-white/5 text-neutral-300 hover:bg-white/10 hover:text-white"
            }`}
          >
            Post 1:1
          </button>
        </div>

        <div
          className={
            format === "story"
              ? "relative mx-auto w-[224px] overflow-hidden rounded-2xl bg-neutral-800 sm:w-[248px]"
              : "relative aspect-square overflow-hidden rounded-2xl bg-neutral-800"
          }
        >
          {error ? (
            <p className="px-6 py-10 text-center text-sm text-neutral-400">{error}</p>
          ) : url ? (
            <a
              href={shareLink || undefined}
              target="_blank"
              rel="noopener noreferrer"
              className="block"
              aria-label="Open this song on Shubhu"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={url}
                alt="Lyric card preview"
                className={format === "story" ? "h-auto w-full" : "h-full w-full object-cover"}
              />
              {shareLink && (
                <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 bg-gradient-to-t from-black/80 to-transparent px-3 pb-2.5 pt-8 text-[11px] font-medium text-white">
                  Tap to play on Shubhu
                </span>
              )}
            </a>
          ) : (
            <div className="flex flex-col items-center gap-3 py-16 text-neutral-400">
              <Loader2 className="h-8 w-8 animate-spin" />
              <p className="text-xs">Card ban raha hai…</p>
            </div>
          )}
        </div>

        {shareLink && (
          <div className="mt-4 flex items-center gap-2 rounded-xl bg-black/40 px-3 py-2.5">
            <span className="min-w-0 flex-1 truncate text-xs text-neutral-400">{shareLink}</span>
            <button
              onClick={handleCopyLink}
              className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-white/20"
            >
              {linkCopied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {linkCopied ? "Copied" : "Copy link"}
            </button>
          </div>
        )}

        <div className="mt-4 flex gap-3">
          <button
            onClick={handleShare}
            disabled={!blob || busy}
            className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-emerald-500 px-4 py-3 text-sm font-semibold text-black transition-all hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Share card
          </button>
          <button
            onClick={handleDownload}
            disabled={!url}
            className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-white/10 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download className="h-4 w-4" /> Download
          </button>
        </div>

        <p className="mt-3 text-center text-[11px] leading-relaxed text-neutral-500">
          {hasLyrics
            ? "Share card dabane par song link bhi copy hota hai. Instagram Story me link sticker me paste karo, phir card tap karne par "
            : "Is gaane ke lyrics nahi mile, isliye cover card bana hai. Share card dabane par song link bhi copy hota hai. Instagram Story me link sticker me paste karo, phir card tap karne par "}
          {data.title} wahi second se Shubhu par khulega.
        </p>
      </div>
    </div>
  );
}
