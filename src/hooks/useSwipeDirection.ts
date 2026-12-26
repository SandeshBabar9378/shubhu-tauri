"use client";

import { useCallback, useEffect, useState } from "react";

export type SwipeAction = "next" | "playlist";
export type SwipeSideKey = "leftToRight" | "rightToLeft";

export interface SwipeActions {
  /** Swipe from left to right (finger moves right). */
  leftToRight: SwipeAction;
  /** Swipe from right to left (finger moves left). */
  rightToLeft: SwipeAction;
}

/** localStorage key shared by Settings and every swipeable song row. */
export const SWIPE_DIRECTION_KEY = "shubhu_swipe_direction";
const SWIPE_DIRECTION_EVENT = "shubhu:swipe-direction-change";

const DEFAULT_ACTIONS: SwipeActions = { leftToRight: "playlist", rightToLeft: "next" };
const SWAPPED_ACTIONS: SwipeActions = { leftToRight: "next", rightToLeft: "playlist" };

function normalizeActions(value: unknown): SwipeActions {
  if (value === "swapped") return SWAPPED_ACTIONS;
  if (value === "default") return DEFAULT_ACTIONS;
  if (value && typeof value === "object") {
    const raw = value as Partial<SwipeActions>;
    const leftToRight = raw.leftToRight === "next" || raw.leftToRight === "playlist" ? raw.leftToRight : null;
    const rightToLeft = raw.rightToLeft === "next" || raw.rightToLeft === "playlist" ? raw.rightToLeft : null;
    if (leftToRight && rightToLeft) return { leftToRight, rightToLeft };
  }
  return DEFAULT_ACTIONS;
}

export function getSwipeActions(): SwipeActions {
  if (typeof window === "undefined") return DEFAULT_ACTIONS;
  try {
    const raw = window.localStorage.getItem(SWIPE_DIRECTION_KEY);
    if (!raw) return DEFAULT_ACTIONS;
    try {
      return normalizeActions(JSON.parse(raw));
    } catch {
      return normalizeActions(raw);
    }
  } catch {
    return DEFAULT_ACTIONS;
  }
}

export function setSwipeActions(next: SwipeActions): void {
  if (typeof window === "undefined") return;
  const clean = normalizeActions(next);
  try {
    window.localStorage.setItem(SWIPE_DIRECTION_KEY, JSON.stringify(clean));
  } catch {
    // Storage can be blocked; in-page listeners still update.
  }
  window.dispatchEvent(new CustomEvent(SWIPE_DIRECTION_EVENT, { detail: clean }));
}

/**
 * Phone row-swipe actions. Each direction has its own action (Play next or
 * Add to playlist), chosen from Settings. Older "default"/"swapped" values are
 * still understood.
 */
export function useSwipeDirection(): {
  actions: SwipeActions;
  setAction: (side: SwipeSideKey, action: SwipeAction) => void;
} {
  const [actions, setActionsState] = useState<SwipeActions>(DEFAULT_ACTIONS);

  useEffect(() => {
    const sync = () => setActionsState(getSwipeActions());
    sync();
    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      setActionsState(normalizeActions(detail));
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === SWIPE_DIRECTION_KEY) sync();
    };
    window.addEventListener(SWIPE_DIRECTION_EVENT, onCustom);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SWIPE_DIRECTION_EVENT, onCustom);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setAction = useCallback((side: SwipeSideKey, action: SwipeAction) => {
    const next = { ...getSwipeActions(), [side]: action } as SwipeActions;
    setSwipeActions(next);
    setActionsState(next);
  }, []);

  return { actions, setAction };
}
