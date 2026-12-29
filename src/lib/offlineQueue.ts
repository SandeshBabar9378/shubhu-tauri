export type OfflineRepeatMode = "off" | "one" | "all";

/**
 * Returns a bounded list of candidates in traversal order. A caller can skip
 * missing files without wrapping around and retrying the same broken item.
 */
export function offlineQueueCandidates<T extends { id: string }>(
  queue: readonly T[],
  currentId: string | undefined,
  direction: 1 | -1,
  repeat: OfflineRepeatMode,
  automatic: boolean,
): T[] {
  const index = queue.findIndex(track => track.id === currentId);
  if (automatic && repeat === "one" && index >= 0) return [queue[index], ...queue.slice(index + 1)];
  if (direction === -1) {
    const previous = queue.slice(0, Math.max(0, index)).reverse();
    if (repeat === "all") return [...previous, ...queue.slice(index + 1).reverse()];
    return previous.length ? previous : queue.slice(0, 1);
  }
  const next = queue.slice(index + 1);
  return repeat === "all" && index >= 0 ? [...next, ...queue.slice(0, index + 1)] : next;
}
