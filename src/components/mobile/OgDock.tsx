"use client";

/**
 * OG phone bottom bar.
 *
 * Same order and behaviour as the classic phone bar: Home, Radio, Podcasts
 * (only while Podcasts is ON in Settings), Library, plus a separate round
 * Search button on the right. The bar floats above the page like the mini
 * player, so scrolling never moves it. Shown only below 640px, like the other
 * phone navigation.
 *
 * The active-tab highlight is one pill that glides between tabs. While the
 * page scrolls down, the tab dock folds into a round Home button on the left
 * (always Home, whatever view is open). The mini player then drops into the
 * gap between that circle and Search as a single-line pill. Scrolling up
 * restores the full bar.
 */

import React from "react";
import { Home, Library, Podcast, Radio, Search, type LucideIcon } from "lucide-react";
import { setOgChromeCompact, useOgChromeCompact } from "@/hooks/useOgScrollChrome";

interface OgDockProps {
  currentView: string;
  pathname: string;
  podcastsEnabled: boolean;
  onSelect: (view: string) => void;
}

export function OgDock({ currentView, pathname, podcastsEnabled, onSelect }: OgDockProps) {
  const compact = useOgChromeCompact();
  const onHomeShell = pathname === "/";
  const tabs: { id: string; label: string; Icon: LucideIcon }[] = [
    { id: "home", label: "Home", Icon: Home },
    { id: "radio", label: "Radio", Icon: Radio },
    ...(podcastsEnabled
      ? [{ id: "podcasts", label: "Podcasts", Icon: Podcast }]
      : []),
    { id: "library", label: "Library", Icon: Library },
  ];
  const activeIndex = onHomeShell ? tabs.findIndex((tab) => tab.id === currentView) : -1;
  const homeActive = onHomeShell && currentView === "home";
  const searchActive = onHomeShell && currentView === "search";

  return (
    <nav aria-label="Mobile navigation" className={`shubhu-og-dock ${compact ? "is-compact" : ""}`}>
      <button
        type="button"
        onClick={() => {
          setOgChromeCompact(false);
          onSelect("home");
        }}
        aria-label="Home"
        aria-current={homeActive ? "page" : undefined}
        className={`shubhu-og-dock-fab ${homeActive ? "active" : ""}`}
        tabIndex={compact ? undefined : -1}
      >
        <Home aria-hidden="true" strokeWidth={1.9} />
      </button>

      <div
        className="shubhu-og-navbar"
        aria-hidden={compact || undefined}
        style={
          {
            "--og-tab-count": tabs.length,
            "--og-active-index": Math.max(0, activeIndex),
          } as React.CSSProperties
        }
      >
        <span
          aria-hidden="true"
          className={`shubhu-og-tab-pill ${activeIndex < 0 ? "is-hidden" : ""}`}
        />
        {tabs.map(({ id, label, Icon }) => {
          const active = onHomeShell && currentView === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-current={active ? "page" : undefined}
              tabIndex={compact ? -1 : undefined}
              className={`shubhu-og-tab ${active ? "active" : ""}`}
            >
              <Icon aria-hidden="true" strokeWidth={1.9} />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() => onSelect("search")}
        aria-label="Search"
        aria-current={searchActive ? "page" : undefined}
        className={`shubhu-og-search-btn ${searchActive ? "active" : ""}`}
      >
        <Search aria-hidden="true" strokeWidth={2} />
      </button>
    </nav>
  );
}
