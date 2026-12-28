"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, resetRouteContext, routeFrames, ensureBundledBackAnchor, restoreBundledRoute } from "@/lib/appRouter";
import { usePathname as useNextPathname, useSearchParams } from "next/navigation";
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
  DOWNLOADS_DEEP_LINK,
  OPEN_DOWNLOADS_EVENT,
  consumeDownloadsHref,
  SHELL_NAV_STORAGE_KEY,
  ROUTE_NAV_KEY,
  getBackLabel,
  isMainShellView,
  parseShellNav,
  pushView,
  popView,
  viewLabel,
  type ShellNavState,
} from "@/lib/shellNavigation";

import { useConnectivity } from "@/lib/connectivity";

/** Observe both initial URLs and same-path client navigation. Keeping the
 * search-param reader behind Suspense preserves static export/SSR. */
function DownloadsDeepLink({ onOpen }: { onOpen: () => void }) {
  const searchParams = useSearchParams();
  useEffect(() => {
    const { pathname, search, hash } = window.location;
    const cleanHref = consumeDownloadsHref(pathname, search, hash);
    if (cleanHref === null) return;
    // Consume before opening; Back/other tabs must not reopen Downloads.
    window.history.replaceState(window.history.state, "", cleanHref);
    onOpen();
  }, [searchParams, onOpen]);
  return null;
}

export function AppShell({
  children,
  phoneChromeOnly = false,
}: {
  children: React.ReactNode;
  /** Keep only the phone nav + mini-player (used by the standalone /settings route). */
  phoneChromeOnly?: boolean;
}) {
  const { isOffline } = useConnectivity();
  const router = useRouter();
  const pathname = usePathname();
  const documentPath = useNextPathname();
  const bundledDetail = isBundledShell() && pathname !== "/" &&
    (documentPath === "/" || documentPath === "/index.html");
  const settingsChromeOnly = phoneChromeOnly || pathname === "/settings";
  const { addToPlaylist, mobileExpanded, setMobileExpanded } = usePlayer();
  const { theme } = useTheme();

  // OG phone chrome shrinks on scroll down and expands on scroll up.
  useOgScrollChrome(theme);

  // Laptop keyboard control: Space (play/pause), ArrowRight (next), ArrowLeft (previous).
  useKeyboardShortcuts(!settingsChromeOnly);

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
      // A newly opened standalone detail has no valid in-app parent context.
      if (pathname !== "/") {
        const prior = JSON.parse(window.sessionStorage.getItem(ROUTE_NAV_KEY) || "null")?.paths;
        const last = Array.isArray(prior) ? prior[prior.length - 1] : undefined;
        if (typeof last !== "string" || last.split(/[?#]/)[0] !== pathname) restored = initialNav;
      }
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
    try { window.sessionStorage.setItem(SHELL_NAV_STORAGE_KEY, JSON.stringify(next)); } catch {}
    setCurrentViewState(next.currentView);
    setViewStack(next.stack);
    setOgChromeCompact(false);
  }, []);

  const setCurrentView = useCallback((view: string) => {
    const next = pushView(navRef.current, view);
    if (next !== navRef.current) applyNav(next);
    if (pathname !== "/" || isMainShellView(view)) resetRouteContext();
    if (pathname !== "/") router.replace("/");
  }, [applyNav, pathname, router]);

  const openDownloads = useCallback(() => {
    setMobileExpanded(false);
    resetRouteContext();
    // A real document route (for example standalone Settings) will remount
    // its shell. Carry the request in the URL, even if sessionStorage is off.
    if (documentPath !== "/" && documentPath !== "/index.html") {
      router.replace(DOWNLOADS_DEEP_LINK);
      return;
    }
    setCurrentView("downloads");
  }, [documentPath, router, setCurrentView, setMobileExpanded]);

  useEffect(() => {
    if (!navReady) return;
    const open = (event: Event) => {
      event.preventDefault();
      openDownloads();
    };
    window.addEventListener(OPEN_DOWNLOADS_EVENT, open);
    return () => window.removeEventListener(OPEN_DOWNLOADS_EVENT, open);
  }, [navReady, openDownloads]);

  useEffect(() => { if (pathname === "/settings") applyNav({ currentView: "home", stack: [] }); }, [pathname, applyNav]);
  // All Back entry points use the same layer > expanded player > route > shell priority.
  const handleBack = useCallback((): boolean => {
      if (isProfileOpen) { setIsProfileOpen(false); return true; }
      if (isCreatePlaylistOpen) { setIsCreatePlaylistOpen(false); setPendingPlaylistTrack(null); return true; }
      if (isImportPlaylistOpen) { setIsImportPlaylistOpen(false); return true; }
      const layer = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"], dialog[open], .shubhu-track-sheet-backdrop'))
        .filter(el => !el.matches(".shubhu-mp-root") && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden").pop();
      const playerOverlay = document.querySelector<HTMLElement>(".shubhu-mp-overlay");
      if (playerOverlay?.getClientRects().length) { playerOverlay.click(); return true; }
      if (layer || document.documentElement.dataset.shubhuSheet === "open") {
        const close = layer?.querySelector<HTMLElement>('button[aria-label^="Close"],button[aria-label="Dismiss"]');
        if (close) close.click();
        else {
          const escape = () => new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
          (layer || document.body).dispatchEvent(escape());
        }
        return true;
      }
      if (mobileExpanded) { setMobileExpanded(false); return true; }
      if (pathname !== "/") { router.back(); return true; }
      if (navRef.current.currentView !== "home") { applyNav(popView(navRef.current)); return true; }
      return false;
  }, [pathname, router, applyNav, mobileExpanded, setMobileExpanded, isProfileOpen, isCreatePlaylistOpen, isImportPlaylistOpen]);
  const goBack = useCallback(() => { handleBack(); }, [handleBack]);
  const detailBack = goBack;

  useEffect(() => {
    const w = window as Window & { __shubhuBack?: () => boolean };
    w.__shubhuBack = handleBack;
    const key = (e: KeyboardEvent) => {
      if (e.key === "BrowserBack" || (e.altKey && e.key === "ArrowLeft")) {
        if (handleBack() || isBundledShell()) { e.preventDefault(); e.stopPropagation(); }
      }
    };
    const mouse = (e: MouseEvent) => { if (e.button === 3 && handleBack()) e.preventDefault(); };
    window.addEventListener("keydown", key, true);
    window.addEventListener("mouseup", mouse);
    ensureBundledBackAnchor();
    const pop = (e: PopStateEvent) => {
      if (isBundledShell() && ["/", "/index.html"].includes(window.location.pathname)) {
        handleBack();
        restoreBundledRoute();
        ensureBundledBackAnchor();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("popstate", pop, true);
    return () => { if (w.__shubhuBack === handleBack) delete w.__shubhuBack; window.removeEventListener("keydown", key, true); window.removeEventListener("mouseup", mouse); window.removeEventListener("popstate", pop, true); };
  }, [handleBack]);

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
      {navReady && <Suspense fallback={null}><DownloadsDeepLink onOpen={openDownloads} /></Suspense>}
      <div data-theme-region="app" className="shubhu-app-shell flex h-[100dvh] w-full overflow-hidden bg-[var(--background)] text-white shubhu-radial-bg">
        <Sidebar
          currentView={currentView}
          onSelectView={setCurrentView}
          onOpenProfile={openProfile}
          onOpenCreatePlaylist={() => openCreatePlaylist(null)}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={() => setSidebarCollapsed((collapsed) => !collapsed)}
          hideDesktop={settingsChromeOnly}
          hideMobile={settingsChromeOnly}
        />

        <div className="relative flex-1 flex flex-col h-full overflow-hidden bg-transparent">
          {/* Phone Home sits on the themed background; the night-sky scene lives inside MobileHome. */}
          {currentView === "home" && !settingsChromeOnly && (
            <div className="sm:hidden absolute inset-0 z-0 bg-[var(--background)] pointer-events-none" aria-hidden="true" />
          )}
          {!settingsChromeOnly && currentView !== "downloads" && (
            <Navbar
              searchQuery={searchQuery}
              onSearchChange={handleSearchChange}
              onSearchSubmit={submitSearch}
              showSearch={currentView === "search"}
              onOpenProfile={openProfile}
              onOpenSearch={() => setCurrentView("search")}
              offline={isOffline}
              hideMobile={
                (isOffline && currentView !== "search") ||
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
              {bundledDetail && routeFrames().map((frame, index, frames) => (
                <div key={`${index}:${frame}`} className={index === frames.length - 1 ? "contents" : "hidden"}>
                  <BundledDetail pathname={frame.split(/[?#]/, 1)[0]} />
                </div>
              ))}
            </React.Fragment>
          </div>

          <Player embedded hideDesktop={settingsChromeOnly} hideMobile={settingsChromeOnly} />
        </div>

        {!settingsChromeOnly && (
          <RightPanel
            isOpen={showRightPanel}
            onClose={() => setShowRightPanel(false)}
          />
        )}

        {!settingsChromeOnly && <JamPanel />}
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
