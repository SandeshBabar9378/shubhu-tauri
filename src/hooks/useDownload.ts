"use client";

import { useCallback, useEffect, useState } from "react";
import { usePlayer } from "@/context/PlayerContext";
import { downloadCompletionLabel, downloadManager, type DownloadJob, type DownloadStatus } from "@/lib/downloadManager";
import { downloadByteProgress } from "@/lib/downloadOutcome";
import type { Track } from "@/lib/types";

/**
 * Download state + action for one track, shared by every menu that offers it.
 * Progress and status come from the real byte stream in DownloadManager.
 */
export function useDownload(track: Track | null) {
  const {
    offlineIds,
    downloads,
    downloadProgress,
    downloadJobs,
    downloadRecords,
    downloadTrack,
    removeDownload,
    cancelDownload,
    retryDownload,
  } = usePlayer();
  const [localError, setLocalError] = useState<string | null>(null);

  const id = track?.id;
  const durableRecord = downloadRecords.find(item => item.id === id);
  const offline = id ? offlineIds.has(id) : false;
  const inList = id ? downloads.some((item) => item.id === id) : false;
  const job: DownloadJob | undefined = id ? downloadJobs.find((item) => item.id === id) : undefined;
  const publicStorage = job?.publicStorage ?? durableRecord?.publicStorage;
  const completionLabel = downloadCompletionLabel(publicStorage);
  const status: DownloadStatus | undefined = job?.status && ["queued", "downloading", "publishing", "paused"].includes(job.status)
    ? job.status : durableRecord?.playable === false ? "failed" : job?.status ?? (offline ? "completed" : undefined);
  const busy = status === "queued" || status === "downloading" || status === "publishing";
  const publicIncomplete = offline && (publicStorage?.status === "failed" || publicStorage?.status === "app-only" || (!publicStorage && typeof window !== "undefined" && "ShubhuNative" in window));
  const streamProgress = (job?.status === "downloading" || job?.status === "paused") && job.total > 0
    ? downloadByteProgress(job.loaded, job.total)
    : undefined;
  const progress = streamProgress ?? (id ? downloadProgress[id] : undefined);
  const error = (job?.status === "failed" || job?.status === "cancelled" || job?.status === "unavailable")
    ? job.error ?? null
    : localError;

  useEffect(() => {
    if (!localError) return;
    const timer = setTimeout(() => setLocalError(null), 3500);
    return () => clearTimeout(timer);
  }, [localError]);

  const label = status === "publishing"
    ? "Preparing public copy…"
    : status === "paused"
      ? "Resume download"
    : publicIncomplete && !busy
      ? "Saved offline · retry public copy"
    : error
    ? error
    : status === "queued"
      ? "Queued · pause download"
      : busy
        ? job?.status === "downloading" && job.total === 0
          ? `Pause download · ${((job.loaded || 0) / (1024 * 1024)).toFixed(1)} MB`
          : `Pause download · ${Math.round((progress ?? 0) * 100)}%`
        : status === "failed"
          ? "Retry download"
          : offline
            ? "Downloaded — tap to remove"
            : inList
              ? "Download to this device"
              : "Download";

  /** Returns a short message for toast-style UIs, or null if nothing to say. */
  const toggle = useCallback(async (): Promise<string | null> => {
    if (!track || status === "publishing") return null;
    if (busy || status === "paused") {
      return downloadManager.setPaused(track.id, status !== "paused")
        ? status === "paused" ? "Download resumed" : "Download paused"
        : null;
    }
    if (publicIncomplete) {
      const result = await downloadTrack(track);
      return result.ok ? "Retrying public copy" : result.error || "Could not retry public copy";
    }
    if (offline) {
      await removeDownload(track);
      return "Download removed";
    }
    if (status === "failed" || status === "cancelled") {
      if (id && retryDownload(id)) return "Retrying download";
    }
    setLocalError(null);
    const result = await downloadTrack(track);
    if (!result.ok) {
      setLocalError(result.error || "Download failed");
      return result.error || "Download failed";
    }
    return "Download started";
  }, [busy, id, offline, publicIncomplete, removeDownload, downloadTrack, retryDownload, status, track]);

  const cancel = useCallback(() => {
    return id ? cancelDownload(id) : false;
  }, [cancelDownload, id]);

  const retry = useCallback(() => {
    setLocalError(null);
    return id ? retryDownload(id) : false;
  }, [id, retryDownload]);

  const clearError = useCallback(() => setLocalError(null), []);
  const removeFromList = useCallback(async () => {
    if (track) await removeDownload(track);
  }, [removeDownload, track]);

  return {
    label,
    offline,
    inList,
    busy,
    progress,
    error,
    status,
    job,
    completionLabel,
    publicIncomplete,
    toggle,
    cancel,
    retry,
    clearError,
    removeFromList,
  };
}
