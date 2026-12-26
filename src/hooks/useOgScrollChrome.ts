"use client";

/**
 * OG phone scroll chrome.
 *
 * The classic phone UI shrinks its bottom chrome while the page scrolls down:
 * the wide tab dock folds into one round active-tab button, and the mini player
 * drops down into a single-line pill between that button and the Search circle.
 * Scrolling up (or reaching the top) restores the full layout.
 *
 * One tiny external store drives both OgDock and OgMiniBar, and the
 * `data-og-compact` attribute on <html> lets CSS move the fixed mini player in
 * step with the dock. Direction changes need a small amount of movement
 * (hysteresis) so touch jitter cannot flip the layout back and forth.
 */

import { useEffect, useSyncExternalStore } from "react";

const COMPACT_ATTR = "data-og-compact";
/** Movement in the opposite direction needed before the layout flips. */
const HYSTERESIS_PX = 10;

let compact = false;
const listeners = new Set<() => void>();

export function setOgChromeCompact(next: boolean) {
  const changed = compact !== next;
  compact = next;
  if (typeof document !== "undefined") {
    if (next) document.documentElement.setAttribute(COMPACT_ATTR, "true");
    else document.documentElement.removeAttribute(COMPACT_ATTR);
  }
  if (changed) {
    for (const listener of listeners) listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** True while the OG phone chrome is in its compact, single-line layout. */
export function useOgChromeCompact(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => compact,
    () => false,
  );
}

function getVerticalScroller(target: EventTarget | null): HTMLElement | null {
  if (typeof document === "undefined") return null;
  if (target === document || target === window) {
    const root = document.scrollingElement;
    return root instanceof HTMLElement ? root : null;
  }
  if (!(target instanceof HTMLElement)) return null;
  // Every shell view scrolls inside its own <main>. The expanded player has
  // its own scrolling body; scrolling there must not move the dock behind it.
  if (target.tagName !== "MAIN") return null;
  if (target.classList.contains("shubhu-mp-body")) return null;
  return target;
}

/**
 * Watch scrolling for every view while the OG theme is active on a phone.
 * Call once near the app shell.
 */
export function useOgScrollChrome(theme: string) {
  useEffect(() => {
    if (theme !== "og" || typeof window === "undefined") {
      setOgChromeCompact(false);
      return;
    }

    const media = window.matchMedia("(max-width: 639px)");
    let lastEventTarget: EventTarget | null = null;
    let activeScroller: HTMLElement | null = null;
    let lastTop = 0;
    let pendingDir = 0;
    let pendingDist = 0;

    const resetTracking = (scroller: HTMLElement | null) => {
      activeScroller = scroller;
      lastTop = scroller ? scroller.scrollTop : 0;
      pendingDir = 0;
      pendingDist = 0;
    };

    const process = () => {
      if (!media.matches) {
        setOgChromeCompact(false);
        resetTracking(null);
        return;
      }
      const scroller = getVerticalScroller(lastEventTarget);
      if (!scroller) return;
      const scrollable = scroller.scrollHeight - scroller.clientHeight;
      if (scrollable <= HYSTERESIS_PX) {
        if (activeScroller === scroller) resetTracking(scroller);
        return;
      }
      if (activeScroller !== scroller) resetTracking(scroller);

      const top = Math.max(0, Math.min(scroller.scrollTop, scrollable));
      const delta = top - lastTop;
      lastTop = top;
      if (Math.abs(delta) < 0.5) return;

      // At the very top the full layout is always the resting state.
      if (top <= 2) {
        pendingDir = 0;
        pendingDist = 0;
        setOgChromeCompact(false);
        return;
      }

      const dir = delta > 0 ? 1 : -1; // +1 = scrolling down, content moves up
      const wantCompact = dir > 0;
      if (wantCompact === compact) {
        // Still moving the way the current layout expects; drop any buildup.
        pendingDir = 0;
        pendingDist = 0;
        return;
      }
      if (pendingDir === dir) pendingDist += Math.abs(delta);
      else {
        pendingDir = dir;
        pendingDist = Math.abs(delta);
      }
      if (pendingDist >= HYSTERESIS_PX) {
        pendingDir = 0;
        pendingDist = 0;
        setOgChromeCompact(wantCompact);
      }
    };

    // Scroll events already arrive at most once per frame, and the work below
    // is a few arithmetic checks plus an occasional state flip, so run it
    // directly. This also keeps the chrome in sync when frames are throttled.
    const onScroll = (event: Event) => {
      lastEventTarget = event.target;
      process();
    };

    const onMediaChange = () => {
      if (!media.matches) {
        setOgChromeCompact(false);
        resetTracking(null);
      }
    };

    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    media.addEventListener("change", onMediaChange);
    resetTracking(null);
    if (!media.matches) setOgChromeCompact(false);

    return () => {
      document.removeEventListener("scroll", onScroll, true);
      media.removeEventListener("change", onMediaChange);
      setOgChromeCompact(false);
    };
  }, [theme]);
}
