"use client";

import { createContext, useContext } from "react";
import type { Track } from "@/lib/types";

export interface AppShellContextValue {
  currentView: string;
  setCurrentView: (view: string) => void;
  /** Return from a shell view (Liked / Recent / Downloads / local playlist) to its opener. */
  goBack: () => void;
  /** Label for that back control, e.g. "Back to Home". */
  backLabel: string;
  /** Back control for routed detail pages (playlist / album / artist). */
  detailBack: () => void;
  /** Origin-aware label for the routed detail back control. */
  detailBackLabel: string;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  searchSubmitNonce: number;
  submitSearch: (query?: string) => void;
  openProfile: () => void;
  openCreatePlaylist: (track?: Track | null) => void;
  /** Opens the "Import playlist" flow (Spotify / Apple Music / JioSaavn link). */
  openImportPlaylist: () => void;
  showRightPanel: boolean;
  setShowRightPanel: (open: boolean) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
}

export const AppShellContext = createContext<AppShellContextValue | null>(null);

export function useAppShell(): AppShellContextValue {
  const context = useContext(AppShellContext);
  if (!context) {
    throw new Error("useAppShell must be used inside AppShell");
  }
  return context;
}
