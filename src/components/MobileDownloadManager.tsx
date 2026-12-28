"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, MoreHorizontal, Pause, Play, RotateCcw, Check, Clock, LoaderCircle, Trash2, X } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { downloadManager, type DownloadStatus } from "@/lib/downloadManager";
import {
  DOWNLOAD_FILTERS,
  buildDownloadRows,
  bulkActionsForFilter,
  downloadFilterCounts,
  filterDownloadRows,
  isFilter,
  isQueuedOrActiveStatus,
  retryIdsForFilter,
  type DownloadFilter,
  type DownloadUiRow,
} from "@/lib/downloadManagerUi";
import type { Track } from "@/lib/types";
import { applyStableArtworkFallback } from "@/lib/artwork";

const FILTER_KEY = "shubhu_download_filter";

function statusLabel(job: DownloadUiRow): string {
  const percent = job.status === "completed" ? 100 : job.total > 0 ? Math.min(99, Math.round((job.loaded / job.total) * 100)) : null;
  switch (job.status) {
    case "downloading":
      return percent === null ? "Downloading…" : `Downloading ${percent}%`;
    case "publishing":
      return "Saving audio…";
    case "queued":
      return "Queued";
    case "waiting-network":
      return "Waiting for eligible network";
    case "paused":
      return percent === null ? "Paused" : `Paused · ${percent}%`;
    case "failed":
      return job.error || "Failed";
    case "unavailable":
      return job.error || "Unavailable";
    case "cancelled":
      return "Cancelled";
    case "completed":
      return "Downloaded";
    default:
      return job.status;
  }
}

function canCancelStatus(status: DownloadStatus): boolean {
  return status === "paused" || (isQueuedOrActiveStatus(status) && status !== "publishing");
}

export function MobileDownloadManager({ onBack }: { onBack: () => void }) {
  const { downloadJobs, downloadRecords, playTrack, retryDownload, retryDownloads, deleteDownloadedAudio } = usePlayer();
  const [filter, setFilter] = useState<DownloadFilter>(() => {
    try {
      const value = localStorage.getItem(FILTER_KEY);
      return isFilter(value) ? value : "All";
    } catch {
      return "All";
    }
  });
  const [menu, setMenu] = useState<string | null>(null);
  const filterRowRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLButtonElement>(null);

  // Keep the selected filter visible on narrow screens (including when the
  // saved filter is restored after launch).
  useEffect(() => {
    const row = filterRowRef.current;
    const tab = activeTabRef.current;
    if (!row || !tab) return;
    const target = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
    row.scrollTo({ left: Math.max(0, target), behavior: "smooth" });
  }, [filter]);

  const rows = useMemo(() => buildDownloadRows(downloadJobs, downloadRecords), [downloadJobs, downloadRecords]);
  const counts = useMemo(() => downloadFilterCounts(rows), [rows]);
  const shown = useMemo(() => filterDownloadRows(rows, filter), [rows, filter]);
  const localIds = useMemo(() => new Set(downloadRecords.map((record) => record.id)), [downloadRecords]);
  const playableQueue = useMemo(() => rows.filter((row) => localIds.has(row.id)) as unknown as Track[], [rows, localIds]);
  const bulk = useMemo(
    () => bulkActionsForFilter(filter, rows, (id) => downloadManager.canRetry(id)),
    [filter, rows],
  );
  const retryIds = useMemo(
    () => retryIdsForFilter(filter, rows, (id) => downloadManager.canRetry(id)),
    [filter, rows],
  );
  const showBulk = bulk.pauseAll || bulk.resumeAll || bulk.retryAll || bulk.cancelAll;

  const selectFilter = (next: DownloadFilter) => {
    setFilter(next);
    setMenu(null);
    try {
      localStorage.setItem(FILTER_KEY, next);
    } catch {
      // Filter preference is optional.
    }
  };

  const bulkButtonClass =
    "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-white/15 bg-white/[0.03] px-4 py-2 text-sm font-medium text-white/90 transition-colors hover:bg-white/10";

  return (
    <div
      data-testid="downloads-page"
      className="mx-auto w-full min-w-0 max-w-4xl overflow-x-hidden px-0 pt-3 pb-24 text-white sm:px-2 sm:pt-6"
    >
      <header className="mb-3 flex items-center gap-3">
        <button aria-label="Back to Library" onClick={onBack} className="rounded-full bg-white/10 p-2">
          <ArrowLeft size={20} />
        </button>
        <h1 className="text-2xl font-bold">Downloads</h1>
      </header>

      {/* Single non-wrapping row; scrolls horizontally with a hidden scrollbar. */}
      <div
        ref={filterRowRef}
        role="tablist"
        aria-label="Download filters"
        data-testid="download-filters"
        className="scrollbar-none mb-4 flex w-full max-w-full flex-nowrap items-center gap-2 overflow-x-auto whitespace-nowrap pb-0.5"
      >
        {DOWNLOAD_FILTERS.map((item) => {
          const selected = item === filter;
          return (
            <button
              key={item}
              ref={selected ? activeTabRef : undefined}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-pressed={selected}
              onClick={() => selectFilter(item)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium transition-colors ${
                selected ? "bg-white text-black" : "bg-white/10 text-white/90"
              }`}
            >
              <span>{item}</span>
              <span
                data-testid={`filter-count-${item.toLowerCase()}`}
                className={`text-[11px] tabular-nums ${selected ? "text-black/55" : "text-white/45"}`}
              >
                {counts[item]}
              </span>
            </button>
          );
        })}
      </div>

      {showBulk && (
        <div
          data-testid="download-bulk-actions"
          className="scrollbar-none mb-4 flex w-full max-w-full flex-nowrap items-center gap-2 overflow-x-auto whitespace-nowrap pb-0.5"
        >
          {bulk.pauseAll && (
            <button type="button" onClick={() => downloadManager.pauseAll()} className={bulkButtonClass}>
              <Pause size={15} /> Pause All
            </button>
          )}
          {bulk.resumeAll && (
            <button type="button" onClick={() => downloadManager.resumeAll()} className={bulkButtonClass}>
              <Play size={15} /> Resume All
            </button>
          )}
          {bulk.retryAll && (
            <button type="button" onClick={() => retryDownloads(retryIds)} className={bulkButtonClass}>
              <RotateCcw size={15} /> Retry All
            </button>
          )}
          {bulk.cancelAll && (
            <button
              type="button"
              onClick={() => downloadManager.cancelAll()}
              className={`${bulkButtonClass} border-red-400/25 text-red-200 hover:bg-red-400/10`}
            >
              <X size={15} /> Cancel All
            </button>
          )}
        </div>
      )}

      {!shown.length && <p className="py-12 text-center text-sm text-neutral-400">No downloads in this filter.</p>}

      <div className="divide-y divide-white/10">
        {shown.map((job) => {
          const percent = job.status === "downloading" && job.total > 0 ? Math.min(99, Math.round((job.loaded / job.total) * 100)) : null;
          const isPaused = job.status === "paused";
          const isPublishing = job.status === "publishing";
          const isCompleted = job.status === "completed";
          const isCancelled = job.status === "cancelled";
          const isRetryable = job.status === "failed" || job.status === "unavailable" || isCancelled;
          const canCancel = canCancelStatus(job.status);
          const local = localIds.has(job.id);
          const track = job as unknown as Track;
          const actionLabel = isPaused ? "Resume" : canCancel ? "Pause" : isCancelled ? "Retry" : "Retry";

          return (
            <div key={job.id} data-status={job.status} className="relative flex items-center gap-2 py-3 sm:gap-3">
              <button
                type="button"
                disabled={!local}
                onClick={() => void playTrack(track, playableQueue)}
                className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
              >
                <img
                  src={job.coverUrl}
                  alt=""
                  onError={(event) => applyStableArtworkFallback(event.currentTarget)}
                  className="h-12 w-12 shrink-0 rounded-md bg-neutral-800 object-cover"
                />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{job.title}</span>
                  <span className="block truncate text-xs text-neutral-400">{job.artist}</span>
                  <span className={`block truncate text-xs ${isCancelled ? "text-red-300/80" : "text-neutral-400"}`}>
                    {statusLabel(job)}
                  </span>
                </span>
              </button>

              <button
                type="button"
                disabled={isPublishing || isCompleted}
                aria-label={`${actionLabel} ${job.title}`}
                title={actionLabel}
                onClick={() => {
                  if (isPaused) downloadManager.resume(job.id);
                  else if (canCancel) downloadManager.pause(job.id);
                  else if (isRetryable) retryDownload(job.id);
                }}
                className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/15 disabled:opacity-70"
              >
                {isCompleted ? (
                  <Check size={18} className="text-emerald-400" />
                ) : isPaused ? (
                  <Play size={16} />
                ) : isPublishing ? (
                  <LoaderCircle size={18} className="animate-spin" />
                ) : job.status === "downloading" ? (
                  <>
                    <svg viewBox="0 0 36 36" className={`absolute inset-0 ${percent === null ? "animate-spin" : ""}`}>
                      <circle
                        cx="18"
                        cy="18"
                        r="16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        pathLength="100"
                        strokeDasharray={`${percent ?? 25} 100`}
                        transform="rotate(-90 18 18)"
                      />
                    </svg>
                    <Pause size={14} />
                  </>
                ) : isRetryable ? (
                  <RotateCcw size={17} />
                ) : (
                  <Clock size={17} />
                )}
              </button>

              {isCancelled && (
                <button
                  type="button"
                  aria-label={`Remove record for ${job.title}`}
                  title="Remove record"
                  onClick={() => {
                    setMenu(null);
                    downloadManager.removeCancelledRecord(job.id);
                  }}
                  className="shrink-0 rounded-full p-2 text-neutral-400 hover:text-red-300"
                >
                  <X size={16} />
                </button>
              )}

              <button
                type="button"
                aria-label={`More actions for ${job.title}`}
                onClick={() => setMenu(menu === job.id ? null : job.id)}
                className="shrink-0 p-2"
              >
                <MoreHorizontal size={20} />
              </button>

              {menu === job.id && (
                <div className="absolute right-0 top-14 z-30 min-w-44 rounded-xl border border-white/10 bg-neutral-800 p-1 shadow-xl">
                  {canCancel && (
                    <button
                      type="button"
                      className="block w-full p-3 text-left text-sm"
                      onClick={() => {
                        downloadManager.cancel(job.id);
                        setMenu(null);
                      }}
                    >
                      Cancel download
                    </button>
                  )}
                  {isCancelled && (
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 p-3 text-left text-sm"
                      onClick={() => {
                        setMenu(null);
                        downloadManager.removeCancelledRecord(job.id);
                      }}
                    >
                      <X size={15} /> Remove record
                    </button>
                  )}
                  {local && (
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 p-3 text-left text-sm text-red-300"
                      onClick={() => {
                        setMenu(null);
                        if (window.confirm("Delete this downloaded audio from this device?")) void deleteDownloadedAudio(track);
                      }}
                    >
                      <Trash2 size={15} /> Delete download
                    </button>
                  )}
                  {isRetryable && !isCancelled && (
                    <button
                      type="button"
                      className="block w-full p-3 text-left text-sm"
                      onClick={() => {
                        retryDownload(job.id);
                        setMenu(null);
                      }}
                    >
                      Retry
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
