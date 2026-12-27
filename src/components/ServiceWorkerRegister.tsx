"use client";

import { useEffect } from "react";
import { isBundledShell } from "@/lib/offlineRuntime";

/** Registers /sw.js (production only, so dev never serves anything stale). */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || isBundledShell() || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  }, []);
  return null;
}
