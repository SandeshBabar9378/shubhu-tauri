"use client";

import { useCallback, useEffect, useState } from "react";
import { usePlayer } from "@/context/PlayerContext";
import { downloadManager, downloadCompletionLabel, type DownloadJob, type DownloadStatus, type DownloadGroupInfo } from "@/lib/downloadManager";
import { downloadByteProgress } from "@/lib/downloadOutcome";
import type { Track } from "@/lib/types";

/**
 * Download state + action for one track, shared by every menu that offers it.
 * Progress and status come from the real byte stream in DownloadManager.
 */
export function useDownload(track: Track | null, group?: DownloadGroupInfo, manifest?: Track[]) {
  const {
    offlineIds,
    downloads,
    downloadProgress,
    downloadJobs,
    downloadRecords,
    downloadTrack, downloadCollections,
    removeDownload,
    removeTrackFromDownloadCollection,
    cancelDownload,
    retryDownload,
  } = usePlayer();
  const [localError, setLocalError] = useState<string | null>(null);

  const id = track?.id;
  const durableRecord = id ? downloadRecords.find(item => item.id === id) : undefined;
  const audioAvailable = Boolean(id && (offlineIds.has(id) || durableRecord && durableRecord.playable !== false));  const groupStored = group && id ? downloadCollections.some(c=>c.id===group.id && c.trackIds.includes(id) && !c.excludedTrackIds?.includes(id)) : true;
  const inList = id ? downloads.some((item) => item.id === id) : false;
  const bridge = typeof window === "undefined" ? undefined :
    (window as Window & { ShubhuNative?: { beginCollectionPublish?: unknown } }).ShubhuNative;
  const collectionPublishing = Boolean(group && typeof bridge?.beginCollectionPublish === "function");
  const groupCopy = group && durableRecord?.publicCopies?.[group.id];
  const offline = audioAvailable && (!collectionPublishing || Boolean(groupCopy));
  const job: DownloadJob | undefined = id && (!group || !collectionPublishing || downloadManager.hasGroupRequest(group.id, id))
    ? downloadJobs.find((item) => item.id === id) : undefined;
  const publicStorage = collectionPublishing ? groupCopy : job?.publicStorage ?? durableRecord?.publicStorage;
  const completionLabel = downloadCompletionLabel(publicStorage);
  const status: DownloadStatus | undefined = job?.status ?? (offline ? "completed" : undefined);
  const busy = status === "queued" || status === "downloading" || status === "publishing" || status === "waiting-network";
  const publicIncomplete = offline && (publicStorage?.status === "failed" || publicStorage?.status === "app-only" || (!publicStorage && typeof window !== "undefined" && "ShubhuNative" in window));
  const streamProgress = job?.status === "downloading" && job.total > 0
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

  const label = status === "paused" ? "Paused — tap to resume" : status === "waiting-network" ? "Waiting for eligible network" : status === "publishing"
    ? "Preparing public copy…"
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
    if (!track) return null;
    if (status === "paused") { downloadManager.resume(track.id); return "Download resumed"; }
    if (busy) { downloadManager.pause(track.id); return "Download paused"; }
    if (publicIncomplete) {
      const result = await downloadTrack(track, group, manifest);
      return result.ok ? "Retrying public copy" : result.error || "Could not retry public copy";
    }
    if (offline && group && !groupStored) { const result=await downloadTrack(track,group,manifest); return result.ok?"Reusing local audio":result.error||"Could not queue song"; }
    if (offline) {
      if (group) await removeTrackFromDownloadCollection(group.id, track.id);
      else await removeDownload(track);
      return "Download removed";
    }
    if (status === "failed" || status === "cancelled") {
      if (id && retryDownload(id)) return "Retrying download";
    }
    setLocalError(null);
    const result = await downloadTrack(track, group, manifest);
    if (!result.ok) {
      setLocalError(result.error || "Download failed");
      return result.error || "Download failed";
    }
    return "Download started";
  }, [busy, group, id, offline, publicIncomplete, removeDownload, removeTrackFromDownloadCollection, downloadTrack, retryDownload, status, track, manifest, groupStored]);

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
    publicIncomplete, groupStored,
    toggle,
    cancel,
    retry,
    clearError,
    removeFromList,
  };
}
