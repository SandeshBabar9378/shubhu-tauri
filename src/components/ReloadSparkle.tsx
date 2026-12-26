"use client";

import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { SPARKLE_EVENT } from "@/lib/sparkle";

/** How long the sparkle stays after a page reload. */
const RELOAD_SHOW_MS = 1500;
/** A pull-to-refresh burst is shorter: three quick pops, then it is gone. */
const PULL_SHOW_MS = 900;

const SPARKLE_CSS = `
.reload-sparkle__line {
  position: fixed;
  inset-inline: 0;
  top: 0;
  height: 2px;
  z-index: 3000;
  pointer-events: none;
  background: linear-gradient(
    90deg,
    transparent 0%,
    rgba(var(--theme-accent-rgb), 0) 30%,
    var(--theme-accent) 50%,
    rgba(var(--theme-accent-rgb), 0) 70%,
    transparent 100%
  );
  background-size: 220% 100%;
  animation: reload-sparkle-sweep 1.1s ease-in-out 1;
  opacity: 0.9;
}
.reload-sparkle__pill {
  position: fixed;
  top: calc(env(safe-area-inset-top) + 10px);
  left: 50%;
  z-index: 3000;
  pointer-events: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: 9999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(25, 25, 34, 0.92);
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.45);
  color: var(--theme-accent-strong);
  animation: reload-sparkle-pop 1.15s ease-in-out 1 both;
}
.reload-sparkle__icon {
  animation: reload-sparkle-twinkle 0.9s ease-in-out infinite;
}
.reload-sparkle__text {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #fff;
}
.reload-sparkle__burst {
  position: fixed;
  top: calc(env(safe-area-inset-top) + 12px);
  left: 50%;
  z-index: 3001;
  pointer-events: none;
  display: flex;
  gap: 54px;
  color: var(--theme-accent-strong);
  transform: translateX(-50%);
}
.reload-sparkle__burst svg {
  animation: reload-sparkle-ghost-pop 480ms ease-out both;
}
.reload-sparkle__burst svg:nth-child(2) {
  animation-delay: 90ms;
}
.reload-sparkle__burst svg:nth-child(3) {
  animation-delay: 180ms;
}
.reload-sparkle--fast .reload-sparkle__pill {
  animation-duration: 0.9s;
}
.reload-sparkle--fast .reload-sparkle__icon {
  animation-duration: 0.42s;
}
@keyframes reload-sparkle-sweep {
  0% { background-position: 130% 0; opacity: 0; }
  20% { opacity: 0.9; }
  100% { background-position: -30% 0; opacity: 0; }
}
@keyframes reload-sparkle-pop {
  0% { opacity: 0; transform: translateX(-50%) translateY(-10px) scale(0.9); }
  22% { opacity: 1; transform: translateX(-50%) translateY(0) scale(1); }
  80% { opacity: 1; transform: translateX(-50%) translateY(0) scale(1); }
  100% { opacity: 0; transform: translateX(-50%) translateY(-6px) scale(0.98); }
}
@keyframes reload-sparkle-twinkle {
  0%, 100% { transform: scale(1) rotate(0deg); opacity: 0.9; }
  50% { transform: scale(1.18) rotate(12deg); opacity: 1; }
}
@keyframes reload-sparkle-ghost-pop {
  0% { opacity: 0; transform: scale(0.35) rotate(-20deg); }
  45% { opacity: 1; transform: scale(1.35) rotate(10deg); }
  100% { opacity: 0; transform: scale(0.7) rotate(28deg); }
}
@media (prefers-reduced-motion: reduce) {
  .reload-sparkle__line,
  .reload-sparkle__pill,
  .reload-sparkle__icon,
  .reload-sparkle__burst svg { animation: none; }
}
`;

/**
 * Small sparkle at the top of the page. It shows when the page is reloaded
 * (not on the first visit and not on in-app navigation), and also when a
 * pull-to-refresh finishes and dispatches SPARKLE_EVENT. Then it fades away on
 * its own. Nothing covers the screen and nothing blocks input.
 */
export function ReloadSparkle() {
  const [visible, setVisible] = useState(false);
  const [fast, setFast] = useState(false);

  useEffect(() => {
    let timer: number | null = null;

    const show = (duration: number, isFast: boolean) => {
      if (timer !== null) window.clearTimeout(timer);
      setFast(isFast);
      setVisible(true);
      timer = window.setTimeout(() => setVisible(false), duration);
    };

    const nav = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    const legacy = (performance as Performance & { navigation?: { type?: number } }).navigation;
    const isReload = nav ? nav.type === "reload" : legacy?.type === 1;
    if (isReload) show(RELOAD_SHOW_MS, false);

    // A pull-to-refresh asks for the same sparkle, only shorter and quicker.
    const onSparkle = () => show(PULL_SHOW_MS, true);
    window.addEventListener(SPARKLE_EVENT, onSparkle);

    return () => {
      window.removeEventListener(SPARKLE_EVENT, onSparkle);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  if (!visible) return null;

  return (
    <>
      <style>{SPARKLE_CSS}</style>
      <div className="reload-sparkle__line" aria-hidden="true" />
      <div
        className={`reload-sparkle__pill${fast ? " reload-sparkle--fast" : ""}`}
        role="status"
        aria-live="polite"
      >
        <Sparkles className="reload-sparkle__icon h-3.5 w-3.5" />
        <span className="reload-sparkle__text">Refreshed</span>
      </div>
      {fast && (
        <div className="reload-sparkle__burst" aria-hidden="true">
          <Sparkles className="h-2.5 w-2.5" />
          <Sparkles className="h-2.5 w-2.5" />
          <Sparkles className="h-2.5 w-2.5" />
        </div>
      )}
    </>
  );
}
