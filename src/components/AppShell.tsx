"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "@/lib/appRouter";
import { usePathname as useNextPathname } from "next/navigation";
import { isBundledShell } from "@/lib/offlineRuntime";
import { BundledDetail } from "@/components/BundledDetail";
import { Sidebar } from "@/components/Sidebar";
import { Navbar } from "@/components/Navbar";
import { Player } from "@/components/Player";
import { RightPanel } from "@/components/RightPanel";
import { UserProfileModal } from "@/components/UserProfileModal";
import { CreatePlaylistModal } from "@/components/CreatePlaylistModal";
import { ImportPlaylistModal } from "@/components/ImportPlaylistModal";
import { ArtistPageQuickAdd } from "@/components/artist-page/ArtistPageQuickAdd";
import { JamPanel } from "@/components/jam/JamPanel";
import { JamReactionLayer } from "@/components/jam/JamReactionLayer";
import { SharedSongPlayer } from "@/components/SharedSongPlayer";
import { AppShellContext, type AppShellContextValue } from "@/context/AppShellContext";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import { markImageQualityHydrated } from "@/lib/imageQuality";
import { markDataModeHydrated } from "@/lib/dataMode";
import { markAudioQualityHydrated } from "@/lib/audioQuality";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { setOgChromeCompact, useOgScrollChrome } from "@/hooks/useOgScrollChrome";
import type { Track } from "@/lib/types";
import {
  DEFAULT_SHELL_VIEW,
  DETAIL_FROM_SHELL_KEY,
  SHELL_NAV_STORAGE_KEY,
  getBackLabel,
  parseShellNav,
  pushView,
  popView,
  viewLabel,
  type ShellNavState,
} from "@/lib/shellNavigation";

export function AppShell({
  children,
  phoneChromeOnly = false,
}: {
  children: React.ReactNode;
  /** Keep only the phone nav + mini-player (used by the standalone /settings route). */
  phoneChromeOnly?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const documentPath = useNextPathname();
  const bundledDetail = isBundledShell() && pathname !== "/" &&
    (documentPath === "/" || documentPath === "/index.html");
  const { addToPlaylist } = usePlayer();
  const { theme } = useTheme();

  // OG phone chrome shrinks on scroll down and expands on scroll up.
  useOgScrollChrome(theme);

  // Laptop keyboard control: Space (play/pause), ArrowRight (next), ArrowLeft (previous).
  useKeyboardShortcuts(!phoneChromeOnly);

  // Every shell view keeps its opener on a stack. Back always restores that
  // opener (Home / Search / Library / Liked / Recent / Downloads / playlist),
  // never a hard-coded Library. The ref mirrors state so event handlers can
  // update the stack synchronously without stale closures.
  const initialNav: ShellNavState = { currentView: DEFAULT_SHELL_VIEW, stack: [] };
  const navRef = useRef<ShellNavState>(initialNav);
  const [currentView, setCurrentViewState] = useState<string>(initialNav.currentView);
  const [viewStack, setViewStack] = useState<string[]>(initialNav.stack);
  const [navReady, setNavReady] = useState(false);

  // A fresh view always starts with the full dock and stacked mini player.
  useEffect(() => {
    setOgChromeCompact(false);
  }, [currentView, pathname]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchSubmitNonce, setSearchSubmitNonce] = useState(0);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isCreatePlaylistOpen, setIsCreatePlaylistOpen] = useState(false);
  const [isImportPlaylistOpen, setIsImportPlaylistOpen] = useState(false);
  const [pendingPlaylistTrack, setPendingPlaylistTrack] = useState<Track | null>(null);
  const [showRightPanel, setShowRightPanel] = useState(true);
  // Desktop opens with the full library visible; narrow windows collapse it
  // after mount so the content column never gets squeezed.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // The artwork size is baked into every <img src> during the server render,
  // where no saved quality exists yet. Remounting the page tree once after the
  // saved value is known is what turns those server URLs into the chosen size
  // (data saver → 120px thumbnails) instead of only fixing them on navigation.
  const [artworkReady, setArtworkReady] = useState(false);
  useEffect(() => {
    markImageQualityHydrated();
    markDataModeHydrated();
    markAudioQualityHydrated();
    setArtworkReady(true);
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 1180px)").matches) {
      queueMicrotask(() => setSidebarCollapsed(true));
    }
  }, []);

  // Restore the navigation memory after hydration (reading it during render
  // would disagree with the server's "home" markup).
  useEffect(() => {
    let restored: ShellNavState = { currentView: DEFAULT_SHELL_VIEW, stack: [] };
    try {
      restored = parseShellNav(window.sessionStorage.getItem(SHELL_NAV_STORAGE_KEY));
    } catch {
      // Private browsing can block storage; defaults are safe.
    }
    // Defer the state update so the effect only synchronises with an external
    // store (sessionStorage) instead of rendering synchronously inside itself.
    queueMicrotask(() => {
      navRef.current = restored;
      setCurrentViewState(restored.currentView);
      setViewStack(restored.stack);
      setNavReady(true);
    });
  }, []);

  useEffect(() => {
    if (!navReady) return;
    try {
      window.sessionStorage.setItem(
        SHELL_NAV_STORAGE_KEY,
        JSON.stringify({ currentView: navRef.current.currentView, stack: navRef.current.stack }),
      );
    } catch {
      // Storage is an enhancement, not a requirement for navigation.
    }
  }, [navReady, currentView, viewStack]);

  // Phone keyboards resize the visual viewport. When they do, the fixed bottom
  // chrome would otherwise slide up over the search field; mark the document so
  // CSS can park it at the real bottom until the keyboard goes away. The
  // baseline is captured while no text field owns focus, so it also works when
  // the browser resizes the layout viewport instead of just the visual one.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    let baselineHeight = viewport.height;
    let frame = 0;
    const clear = () => {
      document.documentElement.removeAttribute("data-shubhu-keyboard");
    };
    const sync = () => {
      const active = document.activeElement;
      const isTextInput = active instanceof HTMLElement &&
        (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable);

      if (!isTextInput) {
        baselineHeight = Math.max(baselineHeight, viewport.height);
        clear();
        return;
      }

      const hiddenPixels = Math.max(0, baselineHeight - viewport.height - viewport.offsetTop);
      if (hiddenPixels > 120) document.documentElement.dataset.shubhuKeyboard = "open";
      else clear();
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    };

    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    window.addEventListener("orientationchange", schedule);
    sync();

    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      window.removeEventListener("orientationchange", schedule);
      clear();
    };
  }, []);

  const applyNav = useCallback((next: ShellNavState) => {
    navRef.current = next;
    setCurrentViewState(next.currentView);
    setViewStack(next.stack);
    setOgChromeCompact(false);
  }, []);

  // Shell views all live on Home. Entering one remembers the view we left, even
  // when the user jumped here from a routed detail page.
  const setCurrentView = useCallback((view: string) => {
    const next = pushView(navRef.current, view);
    if (next !== navRef.current) applyNav(next);
    if (pathname !== "/") router.push("/");
  }, [applyNav, pathname, router]);

  // Back for shell views: pop the stack instead of assuming Library.
  const goBack = useCallback(() => {
    applyNav(popView(navRef.current));
    if (pathname !== "/") router.push("/");
  }, [applyNav, pathname, router]);

  // A detail route opened from this shell gets a marker. Its Back button then
  // uses browser history, which returns to the exact shell view (or the detail
  // page) the user came from. Fresh deep links fall back to Home.
  const previousPathRef = useRef(pathname);
  useEffect(() => {
    try {
      if (pathname === "/") {
        window.sessionStorage.removeItem(DETAIL_FROM_SHELL_KEY);
      } else if (previousPathRef.current !== pathname) {
        // Any client-side detail navigation (including detail → detail) is
        // in-app history, so Back can safely follow the browser stack.
        window.sessionStorage.setItem(DETAIL_FROM_SHELL_KEY, "1");
      }
    } catch {
      // Storage is optional; the fallback still lands on Home.
    }
    previousPathRef.current = pathname;
  }, [pathname]);

  const detailBack = useCallback(() => {
    let fromShell = false;
    try {
      fromShell = window.sessionStorage.getItem(DETAIL_FROM_SHELL_KEY) === "1";
    } catch {
      // Fall through to the safe Home landing.
    }
    if (fromShell) {
      router.back();
      return;
    }
    applyNav({ currentView: DEFAULT_SHELL_VIEW, stack: [] });
    router.push("/");
  }, [applyNav, router]);

  const openProfile = useCallback(() => setIsProfileOpen(true), []);
  const openImportPlaylist = useCallback(() => setIsImportPlaylistOpen(true), []);

  const openCreatePlaylist = useCallback((track?: Track | null) => {
    setPendingPlaylistTrack(track ?? null);
    setIsCreatePlaylistOpen(true);
  }, []);

  const handleSearchChange = useCallback((query: string) => {
    setSearchQuery(query);
    if (query.trim() && currentView !== "search") setCurrentView("search");
  }, [currentView, setCurrentView]);

  const submitSearch = useCallback((query?: string) => {
    const nextQuery = (query ?? searchQuery).trim();
    if (!nextQuery) return;
    setSearchQuery(nextQuery);
    setSearchSubmitNonce((nonce) => nonce + 1);
    setCurrentView("search");
  }, [searchQuery, setCurrentView]);

  // Bridge events from TrackRow so create-playlist works on every routed page.
  useEffect(() => {
    const handleSearch = (event: Event) => {
      const detail = (event as CustomEvent<{ query?: string }>).detail;
      if (!detail?.query?.trim()) return;
      submitSearch(detail.query);
    };

    const handleCreatePlaylist = (event: Event) => {
      const detail = (event as CustomEvent<{ track?: Track }>).detail;
      openCreatePlaylist(detail?.track ?? null);
    };

    window.addEventListener("shubhu:search", handleSearch);
    window.addEventListener("shubhu:create-playlist", handleCreatePlaylist);
    return () => {
      window.removeEventListener("shubhu:search", handleSearch);
      window.removeEventListener("shubhu:create-playlist", handleCreatePlaylist);
    };
  }, [openCreatePlaylist, submitSearch]);

  const contextValue = useMemo<AppShellContextValue>(() => ({
    currentView,
    setCurrentView,
    goBack,
    backLabel: getBackLabel({ currentView, stack: viewStack }),
    detailBack,
    detailBackLabel: `Back to ${viewLabel(currentView)}`,
    searchQuery,
    setSearchQuery,
    searchSubmitNonce,
    submitSearch,
    openProfile,
    openCreatePlaylist,
    openImportPlaylist,
    showRightPanel,
    setShowRightPanel,
    sidebarCollapsed,
    setSidebarCollapsed,
  }), [
    currentView,
    setCurrentView,
    goBack,
    viewStack,
    detailBack,
    searchQuery,
    searchSubmitNonce,
    submitSearch,
    openProfile,
    openCreatePlaylist,
    openImportPlaylist,
    showRightPanel,
    sidebarCollapsed,
  ]);

  return (
    <AppShellContext.Provider value={contextValue}>
      <div data-theme-region="app" className="shubhu-app-shell flex h-[100dvh] w-full overflow-hidden bg-[var(--background)] text-white shubhu-radial-bg">
        <Sidebar
          currentView={currentView}
          onSelectView={setCurrentView}
          onOpenProfile={openProfile}
          onOpenCreatePlaylist={() => openCreatePlaylist(null)}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={() => setSidebarCollapsed((collapsed) => !collapsed)}
          hideDesktop={phoneChromeOnly}
          hideMobile={phoneChromeOnly}
        />

        <div className="relative flex-1 flex flex-col h-full overflow-hidden bg-transparent">
          {/* Phone Home sits on the themed background; the night-sky scene lives inside MobileHome. */}
          {currentView === "home" && !phoneChromeOnly && (
            <div className="sm:hidden absolute inset-0 z-0 bg-[var(--background)] pointer-events-none" aria-hidden="true" />
          )}
          {!phoneChromeOnly && (
            <Navbar
              searchQuery={searchQuery}
              onSearchChange={handleSearchChange}
              onSearchSubmit={submitSearch}
              showSearch={currentView === "search"}
              onOpenProfile={openProfile}
              onOpenSearch={() => setCurrentView("search")}
              hideMobile={
                currentView === "home" ||
                (theme === "og" && currentView === "radio") ||
                Boolean(
                  pathname &&
                    (/^\/artist\//.test(pathname) ||
                      /^\/(?:playlist|album|podcast|mix|replay)\//.test(pathname)),
                )
              }
            />
          )}

          <div className="relative z-10 flex-1 min-h-0 flex flex-col overflow-hidden">
            <React.Fragment key={artworkReady ? "artwork-ready" : "artwork-initial"}>
              <div className={bundledDetail ? "hidden" : "contents"}>{children}</div>
              {bundledDetail && <BundledDetail key={pathname} pathname={pathname} />}
            </React.Fragment>
          </div>

          <Player embedded hideDesktop={phoneChromeOnly} hideMobile={phoneChromeOnly} />
        </div>

        {!phoneChromeOnly && (
          <RightPanel
            isOpen={showRightPanel}
            onClose={() => setShowRightPanel(false)}
          />
        )}

        {!phoneChromeOnly && <JamPanel />}
        <JamReactionLayer />

        <SharedSongPlayer />

        <UserProfileModal
          isOpen={isProfileOpen}
          onClose={() => setIsProfileOpen(false)}
        />

        <ArtistPageQuickAdd />

        <ImportPlaylistModal
          key={`import-${isImportPlaylistOpen}`}
          isOpen={isImportPlaylistOpen}
          onClose={() => setIsImportPlaylistOpen(false)}
        />

        <CreatePlaylistModal
          key={`create-${isCreatePlaylistOpen}`}
          isOpen={isCreatePlaylistOpen}
          onClose={() => {
            setIsCreatePlaylistOpen(false);
            setPendingPlaylistTrack(null);
          }}
          onCreated={(id) => {
            if (pendingPlaylistTrack) {
              addToPlaylist(id, pendingPlaylistTrack);
              setPendingPlaylistTrack(null);
            }
            setCurrentView(`playlist:${id}`);
          }}
        />
      </div>
    </AppShellContext.Provider>
  );
}
