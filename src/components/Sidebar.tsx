"use client";

import React, { useState } from "react";
import { usePathname, useRouter } from "@/lib/appRouter";
import { Home, Search, Library, Plus, Heart, ChevronLeft, ChevronRight, Settings, Download, Podcast, Radio } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { useConnectivity } from "@/lib/connectivity";
import { PlaylistCollage } from "./PlaylistCollage";
import { ShubhuBrand } from "./ShubhuLogo";
import { MobileNavbar } from "./MobileNavbar";
import { OgDock } from "@/components/mobile/OgDock";
import { useTheme } from "@/context/ThemeContext";
import { useHomeMode } from "@/hooks/useHomeMode";
import { usePodcastsEnabled } from "@/hooks/usePodcastsEnabled";
import { useRadioEnabled } from "@/hooks/useRadioEnabled";
import { DOWNLOADS_ENABLED } from "@/lib/features";
import { normalizeArtworkUrl } from "@/lib/artwork";
import { UserAvatar } from "@/components/avatar/UserAvatar";

interface SidebarProps {
  currentView: string;
  onSelectView: (view: string) => void;
  onOpenProfile: () => void;
  onOpenCreatePlaylist: () => void;
  onOpenSettings?: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** /settings only needs the phone bar; the desktop rail is supplied by the page. */
  hideDesktop?: boolean;
  /** /settings renders its own chrome, so neither desktop nor phone nav belongs there. */
  hideMobile?: boolean;
}

export function Sidebar({ currentView, onSelectView, onOpenProfile, onOpenCreatePlaylist, onOpenSettings, collapsed, onToggleCollapsed, hideDesktop = false, hideMobile = false }: SidebarProps) {
  const { user, playlists, savedPlaylists, setMobileExpanded } = usePlayer();
  const { isOffline } = useConnectivity();
  const { theme } = useTheme();
  const { mode: homeMode } = useHomeMode();
  // Podcasts are opt-in (Settings → Podcasts). Off hides only this entry;
  // Library keeps its Podcasts filter and saved shows untouched.
  const { enabled: podcastsEnabled } = usePodcastsEnabled();
  // Radio is opt-in on desktop (Settings → Radio). The phone dock keeps its own Radio tab.
  const { enabled: radioEnabled } = useRadioEnabled();
  const router = useRouter();
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);

  React.useEffect(() => {
    queueMicrotask(() => setMounted(true));
  }, []);

  const navItems = [
    { id: "home", label: "Home", icon: Home },
    { id: "search", label: "Search", icon: Search },
    { id: "liked", label: "Liked songs", icon: Heart },
    { id: "podcasts", label: "Podcasts", icon: Podcast },
    { id: "radio", label: "Radio", icon: Radio },
    { id: "downloads", label: "Downloads", icon: Download },
    { id: "library", label: "Your library", icon: Library },
  ].filter((item) => item.id !== "downloads" || DOWNLOADS_ENABLED)
   .filter((item) => item.id !== "podcasts" || podcastsEnabled)
   .filter((item) => item.id !== "radio" || radioEnabled);

  const renderNavItem = ({ id, label, icon: Icon }: (typeof navItems)[number]) => {
    const active = currentView === id;
    return (
      <button
        key={id}
        onClick={() => onSelectView(id)}
        aria-current={active ? "page" : undefined}
        className={`group relative w-full flex items-center gap-3 px-3 py-2.5 rounded-xl font-medium text-sm transition-all cursor-pointer ${
          active
            ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/20 shadow-sm"
            : "text-neutral-400 hover:text-white hover:bg-white/5 border border-transparent"
        } ${collapsed ? "justify-center px-0" : ""}`}
        title={label}
      >
        {active && (
          <span className={`absolute top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-emerald-400 ${collapsed ? "-left-1" : "left-1"}`} />
        )}
        <Icon className={`w-5 h-5 shrink-0 ${active ? "text-emerald-400" : ""}`} />
        {!collapsed && <span>{label}</span>}
        {collapsed && (
          <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-3 -translate-y-1/2 whitespace-nowrap rounded-lg border border-white/10 bg-neutral-900 px-2.5 py-1.5 text-xs font-medium text-white opacity-0 shadow-xl transition-opacity duration-150 group-hover:opacity-100">
            {label}
          </span>
        )}
      </button>
    );
  };

  const selectMobileTab = (view: string) => {
    setMobileExpanded(false);
    onSelectView(view);
  };

  const mobileTabs = [
    {
      id: "home",
      label: "Home",
      Icon: Home,
      active: pathname === "/" && currentView === "home",
      select: () => selectMobileTab("home"),
    },
    {
      id: "search",
      label: "Search",
      Icon: Search,
      active: pathname === "/" && currentView === "search",
      select: () => selectMobileTab("search"),
    },
    {
      id: "library",
      label: "Library",
      Icon: Library,
      active: pathname === "/" && currentView === "library",
      select: () => selectMobileTab("library"),
    },
  ];

  // Phone chrome follows the saved Home layout: "Old" gets the flat four-tab
  // bar (with Settings) that shipped alongside the legacy Home, "New" keeps
  // the floating glow dock. Desktop never reads either.
  const settingsActive = pathname === "/settings";

  const openSettings = () => {
    setMobileExpanded(false);
    if (onOpenSettings) onOpenSettings();
    else router.push("/settings");
  };

  return (
    <>
      {/* ── Desktop sidebar ──────────────────────────────────────────────── */}
      {!hideDesktop && <aside
        data-theme-region="sidebar"
        className={`hidden sm:flex flex-col h-[calc(100vh-1.5rem)] my-3 ml-3 shrink-0 rounded-2xl bg-neutral-950/80 backdrop-blur-xl border border-white/5 shadow-2xl transition-all duration-300 select-none z-20 ${
          collapsed ? "w-16" : "w-64"
        }`}
      >
        {/* Brand when expanded; centered expand control when collapsed */}
        <div
          className={`h-16 shrink-0 border-b border-white/5 ${
            collapsed
              ? "px-2 flex items-center justify-center"
              : "px-4 flex items-center justify-between"
          }`}
        >
          {collapsed ? (
            <button
              onClick={onToggleCollapsed}
              className="w-10 h-10 flex items-center justify-center rounded-full text-neutral-400 hover:text-white hover:bg-white/5 transition-colors motion-reduce:transition-none cursor-pointer"
              title="Expand sidebar"
              aria-label="Expand sidebar"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          ) : (
            <>
              <ShubhuBrand />
              <button
                onClick={onToggleCollapsed}
                className="p-1.5 text-neutral-400 hover:text-white rounded-lg hover:bg-white/5 transition-colors cursor-pointer"
                title="Collapse sidebar"
                aria-label="Collapse sidebar"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            </>
          )}
        </div>

        {/* Navigation items */}
        <div className="p-2 space-y-1">
          {navItems.slice(0, 2).map(renderNavItem)}
          <div className="my-2 border-t border-white/5" role="separator" />
          {navItems.slice(2).map(renderNavItem)}
        </div>

        {/* Separator & Playlists Header */}
        {!collapsed && !isOffline && (
          <div className="px-4 pt-4 pb-2 flex items-center justify-between border-t border-white/5 mt-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400 font-mono">
              Your Playlists
            </span>
            <button
              onClick={onOpenCreatePlaylist}
              className="p-1 rounded-lg text-neutral-400 hover:text-emerald-400 hover:bg-white/5 transition-colors cursor-pointer"
              title="Create playlist"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Playlists List */}
        <div className="flex-1 overflow-y-auto px-2 pt-1 pb-3 space-y-1 scrollbar-hide">
          {/* User playlists */}
          {mounted && !isOffline &&
            playlists.map((pl) => {
              const active = currentView === `playlist:${pl.id}`;
              const count = pl.tracks ? pl.tracks.length : (pl.trackCount || 0);
              return (
                <button
                  key={pl.id}
                  onClick={() => onSelectView(`playlist:${pl.id}`)}
                  className={`relative w-full flex items-center gap-3 p-2 rounded-xl text-left transition-all cursor-pointer group ${
                    active
                      ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/20"
                      : "text-neutral-400 hover:text-white hover:bg-white/5 border border-transparent"
                  } ${collapsed ? "justify-center px-0" : ""}`}
                  title={pl.name}
                >
                  {active && (
                    <span className={`absolute top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-emerald-400 ${collapsed ? "-left-1" : "left-0.5"}`} />
                  )}
                  <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0 bg-neutral-800 shadow-md">
                    <PlaylistCollage
                      tracks={pl.tracks}
                      fallbackCoverUrl={pl.coverUrl}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  {!collapsed && (
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium truncate group-hover:text-emerald-400 transition-colors">
                        {pl.name}
                      </p>
                      <p className="text-[11px] text-neutral-400 truncate">
                        {count} {count === 1 ? "song" : "songs"}
                      </p>
                    </div>
                  )}
                </button>
              );
            })}

          {/* Saved YouTube playlists */}
          {mounted && !isOffline &&
            savedPlaylists.map((sp) => {
              const active = currentView === `saved-playlist:${sp.id}`;
              return (
                <button
                  key={sp.id}
                  onClick={() => router.push(`/playlist/${sp.id}`)}
                  className={`relative w-full flex items-center gap-3 p-2 rounded-xl text-left transition-all cursor-pointer group ${
                    active
                      ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/20"
                      : "text-neutral-400 hover:text-white hover:bg-white/5 border border-transparent"
                  } ${collapsed ? "justify-center px-0" : ""}`}
                  title={sp.title}
                >
                  {active && (
                    <span className={`absolute top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-emerald-400 ${collapsed ? "-left-1" : "left-0.5"}`} />
                  )}
                  <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0 bg-neutral-800 shadow-md">
                    {sp.thumbnail ? (
                      <img
                        src={normalizeArtworkUrl(sp.thumbnail)}
                        alt={sp.title}
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          e.currentTarget.src = "/placeholder.svg";
                        }}
                      />
                    ) : (
                      <span className="w-full h-full flex items-center justify-center text-xs font-bold text-neutral-300">
                        {sp.title.trim().charAt(0).toUpperCase() || "P"}
                      </span>
                    )}
                  </div>
                  {!collapsed && (
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium truncate group-hover:text-emerald-400 transition-colors">
                        {sp.title}
                      </p>
                      <p className="text-[11px] text-neutral-400 truncate">
                        {sp.trackCount || 0} songs
                      </p>
                    </div>
                  )}
                </button>
              );
            })}
        </div>

        {/* User profile row at bottom — pinned below the player's horizontal range */}
        <div className="p-2 mt-auto border-t border-white/5 shrink-0 bg-neutral-950/40">
          <div className="flex items-center gap-2 p-1.5 rounded-xl hover:bg-white/5 transition-colors">
            <button
              onClick={onOpenProfile}
              className={`flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer ${
                collapsed ? "justify-center" : ""
              }`}
              title="Profile"
            >
              <UserAvatar
                user={user}
                alt="Avatar"
                fallbackSeed="music"
                className="w-8 h-8 rounded-full bg-neutral-800 border border-white/10 object-cover shrink-0"
              />
              {!collapsed && (
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-white truncate hover:text-emerald-400 transition-colors">
                    {user?.username || "Guest User"}
                  </p>
                  <p className="text-[10px] text-neutral-400 font-mono truncate">
                    {user?.id ? `${user.id.slice(0, 8)}…` : "Free Plan"}
                  </p>
                </div>
              )}
            </button>

            {!collapsed && (
              <button
                onClick={() => {
                  if (onOpenSettings) onOpenSettings();
                  else router.push("/settings");
                }}
                className="flex h-11 w-11 items-center justify-center text-neutral-400 hover:text-white rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
                title="Settings"
              >
                <Settings className="w-4 h-4" />
              </button>
            )}
          </div>
          {collapsed && (
            <button
              onClick={() => {
                if (onOpenSettings) onOpenSettings();
                else router.push("/settings");
              }}
              className="mt-1 w-full flex justify-center p-1.5 text-neutral-400 hover:text-white rounded-lg hover:bg-white/5 transition-colors cursor-pointer"
              title="Settings"
            >
              <Settings className="w-4 h-4" />
            </button>
          )}
        </div>
      </aside>}

      {/* ── Phone navigation: legacy bar for Old, sliding glow pill for New ── */}
      {!hideMobile && (theme === "og" ? (
        <OgDock
          currentView={currentView}
          pathname={pathname}
          podcastsEnabled={podcastsEnabled}
          onSelect={selectMobileTab}
        />
      ) : homeMode === "old" ? (
        <nav
          aria-label="Mobile navigation"
          className="shubhu-bottom-nav sm:hidden fixed bottom-0 left-0 right-0 z-50 backdrop-blur-xl border-t flex justify-around py-2 pb-safe shadow-2xl"
        >
          {mobileTabs.map(({ id, label, Icon, active, select }) => (
            <button
              key={id}
              type="button"
              onClick={select}
              aria-current={active ? "page" : undefined}
              className={`flex flex-col items-center gap-1 px-4 py-1 rounded-xl cursor-pointer ${
                active ? "font-semibold text-[var(--theme-accent)]" : "text-[var(--color-white)]"
              }`}
            >
              <Icon className="h-5 w-5" stroke="currentColor" fill="none" strokeWidth={2} />
              <span className={`text-[10px] tracking-tight ${active ? "text-[var(--theme-accent)]" : "text-[var(--color-white)]"}`}>
                {label}
              </span>
              {active && <span className="h-0.5 w-6 rounded-full bg-[var(--theme-accent)]" />}
            </button>
          ))}
          <button
            type="button"
            onClick={openSettings}
            aria-current={settingsActive ? "page" : undefined}
            className={`flex flex-col items-center gap-1 px-4 py-1 rounded-xl cursor-pointer ${
              settingsActive ? "font-semibold text-[var(--theme-accent)]" : "text-[var(--color-white)]"
            }`}
            title="Settings"
          >
            <Settings className="h-5 w-5" stroke="currentColor" fill="none" strokeWidth={2} />
            <span className={`text-[10px] tracking-tight ${settingsActive ? "text-[var(--theme-accent)]" : "text-[var(--color-white)]"}`}>
              Settings
            </span>
            {settingsActive && <span className="h-0.5 w-6 rounded-full bg-[var(--theme-accent)]" />}
          </button>
        </nav>
      ) : (
        <MobileNavbar tabs={mobileTabs} />
      ))}
    </>
  );
}
