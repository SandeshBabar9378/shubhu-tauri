"use client";

import { useAppShell } from "@/context/AppShellContext";

/**
 * Back control for routed detail pages (playlist / album / artist).
 *
 * AppShell records when a detail route was opened from inside the app. Going
 * back then follows real browser history, so the user lands on the exact shell
 * view they came from (Home, Search, Library, Liked, Recent, Downloads...) or
 * on the previous detail page. A fresh deep link has no such history marker and
 * falls back to Home instead of leaving the app.
 */
export function useDetailBack(): { goBack: () => void; label: string } {
  const { detailBack, detailBackLabel } = useAppShell();
  return { goBack: detailBack, label: detailBackLabel };
}
