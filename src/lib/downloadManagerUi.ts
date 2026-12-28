/**
 * Pure UI rules for the Downloads management page: rows, filters, visible
 * bulk actions and which ids a retry action may target. Keeping this free of
 * React lets the same rules be covered by regression tests.
 */
import type { DownloadJob, DownloadRecordMeta, DownloadStatus } from "./downloadManager";

export const DOWNLOAD_FILTERS = ["All", "Queued", "Paused", "Completed", "Cancelled"] as const;
export type DownloadFilter = (typeof DOWNLOAD_FILTERS)[number];

export interface DownloadUiRow {
  id: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  duration: number;
  status: DownloadStatus;
  loaded: number;
  total: number;
  error?: string;
}

export interface BulkDownloadActions {
  pauseAll: boolean;
  resumeAll: boolean;
  retryAll: boolean;
  cancelAll: boolean;
}

const RANK: Record<DownloadStatus, number> = {
  downloading: 0,
  publishing: 0,
  queued: 1,
  "waiting-network": 1,
  paused: 2,
  failed: 3,
  unavailable: 3,
  cancelled: 4,
  completed: 5,
};

export function isQueuedOrActiveStatus(status: DownloadStatus): boolean {
  return status === "queued" || status === "waiting-network" || status === "downloading" || status === "publishing";
}

export function isFilter(value: unknown): value is DownloadFilter {
  return typeof value === "string" && (DOWNLOAD_FILTERS as readonly string[]).includes(value);
}

/**
 * Combines persistent queue jobs (including cancelled ones) with stored audio
 * records that no longer have a queue job (completed history). Rows are sorted
 * active → queued → paused → failed → cancelled → completed.
 */
export function buildDownloadRows(
  jobs: Array<Pick<DownloadJob, "id" | "title" | "artist" | "album" | "coverUrl" | "duration" | "status" | "loaded" | "total" | "error">>,
  records: Array<Partial<DownloadRecordMeta> & { id: string }>,
): DownloadUiRow[] {
  const map = new Map<string, DownloadUiRow>();
  for (const job of jobs) {
    map.set(job.id, {
      id: job.id,
      title: job.title || job.id,
      artist: job.artist || "",
      album: job.album || "",
      coverUrl: job.coverUrl || "",
      duration: Number(job.duration) || 0,
      status: job.status,
      loaded: Number(job.loaded) || 0,
      total: Number(job.total) || 0,
      error: job.error,
    });
  }
  for (const record of records) {
    if (map.has(record.id)) continue;
    const size = Number(record.size) || 0;
    map.set(record.id, {
      id: record.id,
      title: record.title || record.id,
      artist: record.artist || "",
      album: record.album || "",
      coverUrl: record.coverUrl || "",
      duration: Number(record.duration) || 0,
      status: "completed",
      loaded: size,
      total: size,
    });
  }
  return [...map.values()].sort((a, b) => RANK[a.status] - RANK[b.status]);
}

export function filterDownloadRows<T extends Pick<DownloadUiRow, "status">>(rows: T[], filter: DownloadFilter): T[] {
  switch (filter) {
    case "Queued":
      return rows.filter((row) => isQueuedOrActiveStatus(row.status));
    case "Paused":
      return rows.filter((row) => row.status === "paused");
    case "Completed":
      return rows.filter((row) => row.status === "completed");
    case "Cancelled":
      return rows.filter((row) => row.status === "cancelled");
    default:
      return rows;
  }
}

export function downloadFilterCounts(rows: Array<Pick<DownloadUiRow, "status">>): Record<DownloadFilter, number> {
  const counts: Record<DownloadFilter, number> = {
    All: rows.length,
    Queued: 0,
    Paused: 0,
    Completed: 0,
    Cancelled: 0,
  };
  for (const row of rows) {
    if (isQueuedOrActiveStatus(row.status)) counts.Queued++;
    else if (row.status === "paused") counts.Paused++;
    else if (row.status === "completed") counts.Completed++;
    else if (row.status === "cancelled") counts.Cancelled++;
  }
  return counts;
}

/**
 * Context-aware bulk buttons. Each filter only shows its own allowed actions:
 *  - All: Pause All (active/queued), Resume All (paused), Retry All (cancelled
 *    or retryable failed), plus Cancel All when unfinished work exists.
 *  - Queued: Pause All only. Paused: Resume All only. Completed: none.
 *  - Cancelled: Retry All only (for retryable cancelled downloads).
 * `canRetry` should be the real manager's canRetry check (or an equivalent).
 */
export function bulkActionsForFilter(
  filter: DownloadFilter,
  rows: Array<Pick<DownloadUiRow, "id" | "status">>,
  canRetry: (id: string) => boolean,
): BulkDownloadActions {
  const none: BulkDownloadActions = { pauseAll: false, resumeAll: false, retryAll: false, cancelAll: false };
  const activeOrQueued = rows.some((row) => isQueuedOrActiveStatus(row.status));
  const paused = rows.some((row) => row.status === "paused");
  const retryableCancelled = rows.some((row) => row.status === "cancelled" && canRetry(row.id));
  const retryableFailed = rows.some((row) => row.status === "failed" && canRetry(row.id));
  switch (filter) {
    case "All":
      return {
        pauseAll: activeOrQueued,
        resumeAll: paused,
        retryAll: retryableCancelled || retryableFailed,
        cancelAll: activeOrQueued || paused,
      };
    case "Queued":
      return { ...none, pauseAll: activeOrQueued };
    case "Paused":
      return { ...none, resumeAll: paused };
    case "Cancelled":
      return { ...none, retryAll: retryableCancelled };
    case "Completed":
    default:
      return none;
  }
}

/** Ids a Retry All click may target for the selected filter. */
export function retryIdsForFilter(
  filter: DownloadFilter,
  rows: Array<Pick<DownloadUiRow, "id" | "status">>,
  canRetry: (id: string) => boolean,
): string[] {
  if (filter === "All") {
    return rows
      .filter((row) => (row.status === "cancelled" || row.status === "failed") && canRetry(row.id))
      .map((row) => row.id);
  }
  if (filter === "Cancelled") {
    return rows.filter((row) => row.status === "cancelled" && canRetry(row.id)).map((row) => row.id);
  }
  return [];
}
