"use client";

import React, { useEffect, useRef, useState } from "react";
import { Mic, Radio, Search, Settings } from "lucide-react";
import { useRouter } from "@/lib/appRouter";
import { usePlayer } from "@/context/PlayerContext";
import { useJam } from "@/context/JamContext";
import { useAppShell } from "@/context/AppShellContext";
import { useSearchSuggestions } from "@/hooks/useSearchSuggestions";
import {
  SearchSuggestions,
  getSearchSuggestionsListboxId,
} from "./SearchSuggestions";
import { ShubhuBrand, ShubhuLogo } from "./ShubhuLogo";
import { UserAvatar } from "@/components/avatar/UserAvatar";
import { WhatsThisSong } from "@/components/search/WhatsThisSong";

interface NavbarProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSearchSubmit: (q?: string) => void;
  showSearch: boolean;
  onOpenProfile: () => void;
  onOpenSearch: () => void;
  /** Phone Home renders its own header over the night-sky backdrop. */
  hideMobile?: boolean;
  offline?: boolean;
}

export function Navbar({ searchQuery, onSearchChange, onSearchSubmit, showSearch, onOpenProfile, onOpenSearch, hideMobile = false, offline = false }: NavbarProps) {
  const { user } = usePlayer();
  const { jam } = useJam();
  const { sidebarCollapsed, currentView } = useAppShell();
  const router = useRouter();
  const mobileSearchRef = useRef<HTMLInputElement | null>(null);
  const desktopSearchRef = useRef<HTMLInputElement | null>(null);

  const { items: suggestions, loading: suggestionsLoading } = useSearchSuggestions(offline ? "" : searchQuery);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const [songFinderOpen, setSongFinderOpen] = useState(false);
  const [headerHidden, setHeaderHidden] = useState(false);
  const lastPhoneScrollRef = useRef(-1);

  // Phone search header: scroll down hides it smoothly, scroll up brings it
  // back. Other phone headers and the laptop layout are unchanged.
  useEffect(() => {
    setHeaderHidden(false);
    lastPhoneScrollRef.current = -1;
    if (!showSearch) return;
    if (typeof window === "undefined" || !window.matchMedia("(max-width: 639.98px)").matches) return;
    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest(".shubhu-mp-body")) return;
      // Scrolling the suggestions list or typing with the panel open must
      // never slide the search bar away.
      if (target.closest(`#${getSearchSuggestionsListboxId()}`)) return;
      if (document.getElementById(getSearchSuggestionsListboxId())) return;
      if (target.clientHeight < 120 || target.scrollHeight <= target.clientHeight + 4) return;
      const top = target.scrollTop;
      const last = lastPhoneScrollRef.current;
      if (last < 0) {
        lastPhoneScrollRef.current = top;
        return;
      }
      if (top <= 24) {
        lastPhoneScrollRef.current = top;
        setHeaderHidden(false);
        return;
      }
      const delta = top - last;
      if (Math.abs(delta) < 8) return;
      lastPhoneScrollRef.current = top;
      setHeaderHidden(delta > 0);
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, [showSearch]);

  // Pick the variant from the viewport rather than rendering two panels. This
  // only runs after mount, so the server markup stays deterministic.
  useEffect(() => {
    const media = window.matchMedia("(max-width: 639px)");
    const sync = () => setIsMobileViewport(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const closeSuggestions = () => {
    setSuggestionsOpen(false);
    setActiveIndex(-1);
  };

  const handleQueryChange = (value: string) => {
    onSearchChange(value);
    if (value.trim().length >= 2) {
      setSuggestionsOpen(true);
      setActiveIndex(-1);
    } else {
      closeSuggestions();
    }
  };

  const handleFocus = () => {
    if (searchQuery.trim().length >= 2) {
      setSuggestionsOpen(true);
      setActiveIndex(-1);
    }
  };

  const handleSuggestionSelect = (item: { title: string; type?: string; id?: string }) => {
    // Podcast rows open the show page and Podcaster rows open the person's
    // page directly (browseId / name) instead of dumping the user back into
    // generic results. Radio stays Google-style: fill the box and run the
    // search so the station section shows up.
    if ((item.type === "podcast" || item.type === "podcaster") && item.id) {
      closeSuggestions();
      if (item.type === "podcast") {
        router.push(`/podcast/${item.id}`);
      } else {
        router.push(`/podcast/podcaster/${encodeURIComponent(item.id)}`);
      }
      return;
    }
    closeSuggestions();
    onSearchSubmit(item.title);
  };

  const handleSubmitFromSuggestions = () => {
    closeSuggestions();
    if (searchQuery.trim()) onSearchSubmit(searchQuery);
  };

  const openSongFinder = () => {
    closeSuggestions();
    // Close the phone keyboard so the listening page has the full screen.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setSongFinderOpen(true);
  };

  const canSuggest = searchQuery.trim().length >= 2;
  const suggestionsVisible =
    canSuggest && suggestionsOpen && (suggestions.length > 0 || suggestionsLoading);
  const listboxId = getSearchSuggestionsListboxId();

  // Focus the phone field without letting the browser scroll the shell under
  // the sticky header, so opening the keyboard does not shift the layout.
  useEffect(() => {
    if (!showSearch || window.matchMedia("(min-width: 640px)").matches) return;
    const frame = requestAnimationFrame(() => {
      const input = mobileSearchRef.current;
      if (input && document.activeElement !== input) input.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [showSearch]);

  const handleSearchSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    // Submit always dismisses suggestions, whether it came from Enter, the
    // mobile submit button, or the form's implicit submission.
    closeSuggestions();
    onSearchSubmit(searchQuery);
  };

  return (
    <header className={`shubhu-app-header ${showSearch ? "shubhu-header-phone-scroll" : ""} ${headerHidden ? "is-phone-hidden" : ""} ${hideMobile ? "hidden sm:flex" : "flex"} h-14 px-4 sm:px-6 items-center justify-between sticky top-0 z-20 backdrop-blur-xl border-b`}>
      {/* Mobile: Top left Shubhu logo icon */}
      <div className={offline ? "hidden" : "sm:hidden flex items-center gap-2 shrink-0"}>
        <ShubhuLogo className="w-8 h-8" />
        {!showSearch && (
          <span className="font-display font-bold text-white text-lg tracking-tight">Shubhu</span>
        )}
      </div>

      {/* Desktop brand lives in the header only while the sidebar is collapsed.
          It leaves the flow entirely while expanded: no faded-out copy is left
          behind for the phone scanner to mistake for a blank image frame. */}
      {sidebarCollapsed && (
        <div aria-hidden="true" className="hidden sm:flex shrink-0 items-center">
          <ShubhuBrand />
        </div>
      )}

      {/* Desktop Search bar — width is capped in CSS so it can shrink before
          it ever reaches the profile controls on narrow laptops. */}
      <form onSubmit={handleSearchSubmit} className="hidden sm:flex flex-1 min-w-0 mx-3 lg:mx-6">
        <div className="shubhu-desktop-search relative min-w-0 flex-1">
          <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="global-search"
            ref={desktopSearchRef}
            type="search"
            value={searchQuery}
            onChange={(e) => handleQueryChange(e.target.value)}
            onFocus={handleFocus}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !suggestionsVisible) {
                e.preventDefault();
                closeSuggestions();
                onSearchSubmit(e.currentTarget.value);
              }
            }}
            placeholder="Search songs, artists, albums…"
            aria-label="Search songs, artists, albums"
            role="combobox"
            aria-expanded={suggestionsVisible}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined
            }
            className="shubhu-search-with-mic w-full rounded-full border border-white/[0.07] bg-white/[0.035] py-2.5 pl-10 pr-11 text-sm text-white placeholder-neutral-400 shadow-inner transition-all hover:border-white/[0.12] focus:border-emerald-500/50 focus:bg-white/[0.06]"
            autoComplete="off"
            enterKeyHint="search"
            name="global-search"
          />
          <button
            type="button"
            onClick={openSongFinder}
            aria-label="What's this song?"
            title="What's this song?"
            className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-neutral-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <Mic className="h-4 w-4" />
          </button>
        </div>
      </form>

      {/* Mobile search bar: takes full width between logo and search button */}
      {showSearch && (
        <form onSubmit={handleSearchSubmit} className="sm:hidden flex-1 mx-2">
          <div className="relative w-full">
            <input
              ref={mobileSearchRef}
              type="search"
              value={searchQuery}
              onChange={(e) => handleQueryChange(e.target.value)}
              onFocus={handleFocus}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !suggestionsVisible) {
                  e.preventDefault();
                  closeSuggestions();
                  onSearchSubmit(e.currentTarget.value);
                }
              }}
              placeholder="Search songs, artists, albums…"
              aria-label="Search songs, artists, albums"
              role="combobox"
              aria-expanded={suggestionsVisible}
              aria-controls={listboxId}
              aria-autocomplete="list"
              aria-activedescendant={
                activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined
              }
              className="shubhu-mobile-search-input w-full py-2 pl-3.5 pr-10 text-sm rounded-full"
              autoComplete="off"
              enterKeyHint="search"
              name="global-search-mobile"
            />
            <button
              type="button"
              onClick={openSongFinder}
              aria-label="What's this song?"
              title="What's this song?"
              className="absolute right-1 top-1/2 grid h-9 w-9 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-neutral-300 transition-colors hover:text-white"
            >
              <Mic className="h-4.5 w-4.5" />
            </button>
          </div>
        </form>
      )}

      {/* Shared suggestion panel. Rendered in a portal, only for the search
          input that is actually visible at this viewport. */}
      {(isMobileViewport ? showSearch : true) && (
        <SearchSuggestions
          items={suggestions}
          loading={suggestionsLoading}
          onSelect={handleSuggestionSelect}
          onSubmit={handleSubmitFromSuggestions}
          variant={isMobileViewport ? "mobile" : "desktop"}
          activeIndex={activeIndex}
          onActiveIndexChange={setActiveIndex}
          open={suggestionsOpen}
          onClose={closeSuggestions}
          anchorRef={isMobileViewport ? mobileSearchRef : desktopSearchRef}
        />
      )}

      <WhatsThisSong
        open={songFinderOpen}
        variant={isMobileViewport ? "mobile" : "desktop"}
        onClose={() => setSongFinderOpen(false)}
      />

      {/* Right controls */}
      <div className="flex items-center gap-2.5 ml-1 sm:ml-4 sm:mr-2 shrink-0">
        {/* Desktop: avatar + username button */}
        <button
          onClick={onOpenProfile}
          className="group hidden cursor-pointer items-center gap-2.5 rounded-full border border-white/[0.07] bg-white/[0.03] py-1 pl-1 pr-3 transition-colors hover:border-white/[0.14] hover:bg-white/[0.06] sm:flex"
        >
          <UserAvatar
            user={user}
            alt="Profile"
            fallbackSeed="user"
            className="w-6 h-6 rounded-full border border-neutral-700 bg-neutral-800 object-cover"
          />
          <span className="text-xs font-semibold text-white group-hover:text-emerald-400">
            {user?.username || "Guest"}
          </span>
        </button>

        {/* Jam: open the live party dock, or the party lobby when none is running.
            A phone has no dock, so the same button opens the /jam page. */}
        <button
          type="button"
          onClick={() => {
            const phone = window.matchMedia("(max-width: 639px)").matches;
            if (jam && !phone) window.dispatchEvent(new CustomEvent("shubhu:jam-open"));
            else router.push("/jam");
          }}
          className="hidden sm:inline-flex h-9 items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 text-xs font-semibold text-white transition-colors hover:border-emerald-500/40 hover:bg-emerald-500/10 sm:px-3"
          title={jam ? "Open your listening party" : "Start or join a Shubhu Jam"}
          aria-label={jam ? "Open your listening party" : "Open Shubhu Jam"}
        >
          <Radio className="h-4 w-4 text-emerald-400" />
          <span className="hidden sm:inline">Jam</span>
          {jam && (
            <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" />
            </span>
          )}
        </button>

        {/* Mobile: a small Search icon in the top-right header opens the same
            Search view as the bottom navigation item (via setCurrentView). */}
        {!showSearch && (
          <button
            type="button"
            onClick={onOpenSearch}
            className="sm:hidden w-9 h-9 rounded-full flex items-center justify-center text-white/90 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            title="Search"
            aria-label="Search"
          >
            <Search className="w-5 h-5" />
          </button>
        )}

        {/* Mobile Library: match the Home header's Settings gear in the same
            top-right slot. Home renders its own header, so this is library-only. */}
        {!showSearch && currentView === "library" && (
          <button
            type="button"
            onClick={() => router.push("/settings")}
            className="sm:hidden h-11 w-11 flex items-center justify-center text-white cursor-pointer shubhu-press"
            title="Settings"
            aria-label="Settings"
          >
            <Settings className="h-[22px] w-[22px]" strokeWidth={1.7} />
          </button>
        )}

        {/* Mobile: On search page -> show circular search button (submits search).
            The gear stays in the Home and Library headers, not here. */}
        {showSearch && (
          <button
            type="button"
            onClick={() => handleSearchSubmit()}
            className="shubhu-mobile-search-submit sm:hidden shrink-0 cursor-pointer"
            title="Search"
            aria-label="Search"
          >
            <Search className="w-[18px] h-[18px]" strokeWidth={2.2} />
          </button>
        )}
      </div>
    </header>
  );
}
