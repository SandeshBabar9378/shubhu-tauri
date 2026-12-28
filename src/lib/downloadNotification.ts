/**
 * Pure model for the Android download notification payload.
 *
 * The manager sends this payload to the native notification bridge. The native
 * side renders it, so progress/counts stay authoritative with the real queue
 * and can be regression-tested without Android.
 */
export interface DownloadNotificationJob {
  id: string;
  title: string;
  status: string;
  loaded: number;
  total: number;
  error?: string;
}

export interface DownloadNotificationItem {
  id: string;
  title: string;
  status: string;
  loaded: number;
  total: number;
  error?: string;
}

export type DownloadTerminalKind = "done" | "cancelled" | "failed" | null;

export interface DownloadNotificationPayload {
  items: DownloadNotificationItem[];
  /** Whole-batch percentage (0..100), never 100 while tracks remain. */
  progress: number;
  /** Completed tracks in this notification's batch. */
  completed: number;
  /** Tracks in active transfer. */
  active: number;
  paused: number;
  waiting: number;
  cancelled: number;
  failed: number;
  /** active + paused + waiting (unfinished work still in the queue). */
  remaining: number;
  total: number;
  /** The terminal notification kind, or null while unfinished work remains. */
  terminal: DownloadTerminalKind;
}

const ACTIVE = new Set(["downloading", "publishing"]);
const WAITING = new Set(["queued", "waiting-network"]);
const FAILED = new Set(["failed", "unavailable"]);

/**
 * Builds the notification payload for a tracked batch.
 * Progress counts one full unit per completed track plus the real partial
 * fraction of every active/paused track, divided by ALL tracks in the batch.
 */
export function buildDownloadNotificationPayload(
  jobs: DownloadNotificationJob[],
  trackedIds: Iterable<string> | Set<string>,
): DownloadNotificationPayload {
  const ids = trackedIds instanceof Set ? trackedIds : new Set(trackedIds);
  const items: DownloadNotificationItem[] = [];
  let completed = 0;
  let active = 0;
  let paused = 0;
  let waiting = 0;
  let cancelled = 0;
  let failed = 0;
  let units = 0;

  for (const job of jobs) {
    if (!ids.has(job.id)) continue;
    const loaded = Number.isFinite(job.loaded) && job.loaded > 0 ? job.loaded : 0;
    const total = Number.isFinite(job.total) && job.total > 0 ? job.total : 0;
    items.push({
      id: job.id,
      title: job.title,
      status: job.status,
      loaded,
      total,
      ...(job.error ? { error: job.error } : {}),
    });
    if (job.status === "completed") {
      completed++;
      units += 1;
    } else if (ACTIVE.has(job.status)) {
      active++;
      if (total > 0) units += Math.min(1, loaded / total);
    } else if (job.status === "paused") {
      paused++;
      if (total > 0) units += Math.min(1, loaded / total);
    } else if (WAITING.has(job.status)) {
      waiting++;
    } else if (job.status === "cancelled") {
      cancelled++;
    } else if (FAILED.has(job.status)) {
      failed++;
    }
  }

  const total = items.length;
  let progress = total > 0 ? Math.floor((units / total) * 100) : 0;
  progress = Math.max(0, Math.min(100, progress));
  // Never signal a false 100% while completed tracks do not cover the batch.
  if (completed < total && progress >= 100) progress = 99;

  const remaining = active + paused + waiting;
  let terminal: DownloadTerminalKind = null;
  if (total > 0 && remaining === 0) {
    if (cancelled > 0) terminal = "cancelled";
    else if (failed > 0) terminal = "failed";
    else if (completed === total) terminal = "done";
  }

  return {
    items,
    progress,
    completed,
    active,
    paused,
    waiting,
    cancelled,
    failed,
    remaining,
    total,
    terminal,
  };
}

/** Total notification text for the cancelled state: "10 completed · 5 cancelled". */
export function cancelledNotificationSummary(completed: number, cancelled: number, failed = 0): string {
  let text = `${completed} completed · ${cancelled} cancelled`;
  if (failed > 0) text += ` · ${failed} failed`;
  return text;
}

/** Total notification text for active/paused states. */
export function progressNotificationSummary(payload: DownloadNotificationPayload): string {
  return `${payload.progress}% · ${payload.completed}/${payload.total} complete · ${payload.remaining} remaining`;
}
