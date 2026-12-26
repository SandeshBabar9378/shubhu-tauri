import type { ShareMode } from "@/lib/types";

export const SHARE_MODES: ShareMode[] = ["one_way", "two_way"];

export const SHARE_MODE_LABELS: Record<ShareMode, string> = {
  one_way: "Shared",
  two_way: "Everyone edit",
};

export const SHARE_MODE_BADGES: Record<ShareMode, string> = {
  one_way: "Shared",
  two_way: "2-way",
};

export function isShareMode(value: unknown): value is ShareMode {
  return value === "one_way" || value === "two_way";
}

/** Legacy "simple" links now behave like the default owner-edit share. */
export function normalizeShareMode(value: unknown): ShareMode {
  return value === "two_way" ? "two_way" : "one_way";
}

/** Public link path for a token. The origin is added in the browser. */
export function sharePath(token: string): string {
  return `/p/${encodeURIComponent(token)}`;
}

export function shareUrl(token: string): string {
  if (typeof window === "undefined") return sharePath(token);
  return `${window.location.origin}${sharePath(token)}`;
}
