"use client";

import { useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { SETTINGS_TOAST_EVENT } from "@/lib/settingsFeedback";

type ToastTone = "success" | "error";

interface ToastState {
  id: number;
  message: string;
  tone: ToastTone;
}

const VISIBLE_MS = 1800;
const EXIT_MS = 200;

/**
 * Single-slot global toast. Mounted once in the root layout, so every surface
 * (settings, artist page, "add to artist page") shows the same confirmation.
 * A new message replaces the current one instead of stacking.
 */
export function SettingsToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  const [leaving, setLeaving] = useState(false);
  const hideTimer = useRef<number | null>(null);
  const removeTimer = useRef<number | null>(null);

  useEffect(() => {
    const clearTimers = () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      if (removeTimer.current !== null) window.clearTimeout(removeTimer.current);
    };

    const onShow = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      let message = "";
      let tone: ToastTone = "success";
      let visibleMs = VISIBLE_MS;
      if (typeof detail === "string") {
        message = detail;
      } else if (detail && typeof detail === "object") {
        const value = detail as { message?: unknown; tone?: unknown; durationMs?: unknown };
        message = typeof value.message === "string" ? value.message : "";
        if (value.tone === "error") tone = "error";
        if (typeof value.durationMs === "number" && value.durationMs > 0) {
          visibleMs = Math.min(8000, Math.max(1000, value.durationMs));
        }
      }
      if (!message) return;
      clearTimers();
      setLeaving(false);
      setToast({ id: Date.now(), message, tone });
      hideTimer.current = window.setTimeout(() => setLeaving(true), visibleMs);
      removeTimer.current = window.setTimeout(() => {
        setToast(null);
        setLeaving(false);
      }, visibleMs + EXIT_MS);
    };

    window.addEventListener(SETTINGS_TOAST_EVENT, onShow);
    return () => {
      window.removeEventListener(SETTINGS_TOAST_EVENT, onShow);
      clearTimers();
    };
  }, []);

  if (!toast) return null;
  const error = toast.tone === "error";

  return (
    <div
      aria-live={error ? "assertive" : "polite"}
      aria-atomic="true"
      className="pointer-events-none fixed inset-x-0 z-[210] flex justify-center px-4 top-[calc(env(safe-area-inset-top)_+_4.5rem)] sm:top-6"
    >
      <div
        key={toast.id}
        role={error ? "alert" : "status"}
        className={`shubhu-settings-toast flex max-w-[calc(100vw-2rem)] items-center gap-2.5 rounded-full border px-4 py-2.5 text-[13px] font-medium text-white shadow-[0_18px_45px_-18px_rgba(0,0,0,0.9)] backdrop-blur-xl ${error ? "border-rose-400/40 bg-[rgba(28,12,18,0.96)]" : "border-emerald-400/30 bg-[rgba(20,16,30,0.96)]"} ${leaving ? "shubhu-settings-toast-out" : "shubhu-settings-toast-in"}`}
      >
        <span
          className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[var(--theme-accent-contrast)] ${error ? "bg-rose-500" : "bg-emerald-500"}`}
        >
          {error ? (
            <X className="shubhu-settings-toast-check h-3.5 w-3.5" strokeWidth={3} />
          ) : (
            <Check className="shubhu-settings-toast-check h-3.5 w-3.5" strokeWidth={3} />
          )}
        </span>
        <span className="truncate">{toast.message}</span>
      </div>
    </div>
  );
}
