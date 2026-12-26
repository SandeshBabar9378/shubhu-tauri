"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  DEFAULT_THEME,
  isDesktopViewport,
  OG_DESKTOP_MEDIA_QUERY,
  resolveStoredTheme,
  THEME_STORAGE_KEY,
  type ThemeId,
} from "@/lib/theme";

export type { ThemeId } from "@/lib/theme";

interface ThemeContextValue {
  theme: ThemeId;
  /** False until the saved theme is read on the client after hydration. */
  ready: boolean;
  setTheme: (theme: ThemeId) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

/**
 * The single source of truth for Shubhu's theme.
 *
 * The inline script in app/layout.tsx applies the stored value before first
 * paint and then removes the attribute so React hydrates the exact server
 * markup. After hydration this provider adopts the stored value from
 * localStorage, re-applies data-theme, and drops the temporary stylesheet.
 *
 * OG is phone-only: on laptop/desktop the stored "og" resolves to the last
 * non-OG theme, and crossing the laptop breakpoint re-resolves it.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeId>(DEFAULT_THEME);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const readStored = (): string | null => {
      try {
        return localStorage.getItem(THEME_STORAGE_KEY);
      } catch {
        // Storage can be unavailable in private browsing; use the viewport default.
        return null;
      }
    };

    const media = window.matchMedia(OG_DESKTOP_MEDIA_QUERY);

    const apply = (next: ThemeId) => {
      document.documentElement.setAttribute("data-theme", next);
      setThemeState(next);
    };

    const initial = resolveStoredTheme(readStored(), media.matches);

    queueMicrotask(() => {
      setThemeState(initial);
      // The phone Home waits for this before choosing its layout, so a fresh
      // load paints OG straight away instead of the "new" home for a frame.
      setReady(true);
    });
    document.documentElement.setAttribute("data-theme", initial);
    document.getElementById("shubhu-theme-prepaint")?.remove();

    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      apply(resolveStoredTheme(event.newValue, media.matches));
    };

    const onViewportChange = () => {
      apply(resolveStoredTheme(readStored(), media.matches));
    };

    window.addEventListener("storage", onStorage);
    media.addEventListener("change", onViewportChange);
    return () => {
      window.removeEventListener("storage", onStorage);
      media.removeEventListener("change", onViewportChange);
    };
  }, []);

  const setTheme = useCallback((next: ThemeId) => {
    // OG is phone-only; never switch a laptop/desktop to it.
    if (next === "og" && isDesktopViewport()) return;
    setThemeState(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Keep the in-memory/DOM theme even when storage is blocked.
    }
    document.documentElement.setAttribute("data-theme", next);
  }, []);

  const value = useMemo(() => ({ theme, ready, setTheme }), [theme, ready, setTheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("useTheme must be used inside ThemeProvider");
  return context;
}
