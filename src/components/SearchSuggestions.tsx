"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import type { SearchSuggestion } from "@/hooks/useSearchSuggestions";

const LISTBOX_ID = "search-suggestions";

const THUMB_FALLBACK_GRADIENTS = [
  "shubhu-placeholder-gradient-1",
  "shubhu-placeholder-gradient-2",
  "shubhu-placeholder-gradient-3",
  "shubhu-placeholder-gradient-4",
];

/**
 * 40px suggestion cover.
 *
 * Entity covers (artists/playlists) live on yt3.googleusercontent.com, which
 * answers 429 when the browser fires a burst of requests — the row then keeps
 * a broken-image icon forever. `next/image` proxies the download through the
 * server's optimizer, so the browser only ever requests same-origin URLs and
 * the thumbnail survives a rate-limited origin. If the image still fails, the
 * row falls back to a themed initial instead of a broken icon.
 */
function SuggestionThumb({ item, index }: { item: SearchSuggestion; index: number }) {
  // Remember which URL failed, not just that one did: a row that comes back
  // with a fresh cover URL can try again instead of staying on the initial.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === item.cover;
  const gradient = THUMB_FALLBACK_GRADIENTS[index % THUMB_FALLBACK_GRADIENTS.length];
  const shell =
    "h-10 w-10 shrink-0 overflow-hidden rounded-md border border-white/10 bg-neutral-800";

  if (!item.cover || failed) {
    return (
      <span
        aria-hidden
        className={`${shell} ${gradient} flex items-center justify-center text-sm font-bold text-white/80`}
      >
        {(item.title.trim()[0] || "?").toUpperCase()}
      </span>
    );
  }

  return (
    <Image
      src={item.cover}
      alt=""
      width={40}
      height={40}
      loading="eager"
      decoding="async"
      onError={() => setFailedSrc(item.cover)}
      className={`${shell} object-cover`}
    />
  );
}

const TYPE_LABEL: Record<SearchSuggestion["type"], string> = {
  song: "Song",
  artist: "Artist",
  playlist: "Playlist",
  podcast: "Podcast",
  podcaster: "Podcaster",
  radio: "Radio",
};

interface SearchSuggestionsProps {
  items: SearchSuggestion[];
  loading: boolean;
  /**
   * A row was picked. Google-style: the row is only a query, never a direct
   * action — the caller fills the search box with the row's text and runs the
   * search, so the user lands on results and chooses what to play from there.
   */
  onSelect: (item: SearchSuggestion) => void;
  /** Called on Enter when no suggestion is highlighted. */
  onSubmit: () => void;
  variant: "desktop" | "mobile";
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  /** Whether the dropdown is allowed to be visible. Defaults to true. */
  open?: boolean;
  /** Escape / outside click. */
  onClose?: () => void;
  /** The input the panel is anchored to. */
  anchorRef?: React.RefObject<HTMLElement | null>;
}

export function getSearchSuggestionsListboxId(): string {
  return LISTBOX_ID;
}

/**
 * Shared suggestion panel for desktop and mobile search.
 *
 * It is rendered in a portal so it can sit above the sticky navbar (z-20) and
 * the player dock (z-40) while staying below the fullscreen player (z-[70]).
 * Positioning is `fixed` and recomputed from the input's viewport rect so the
 * panel always matches the search box on laptops and spans the screen on
 * phones.
 */
export function SearchSuggestions({
  items,
  loading,
  onSelect,
  onSubmit,
  variant,
  activeIndex,
  onActiveIndexChange,
  open = true,
  onClose,
  anchorRef,
}: SearchSuggestionsProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [rect, setRect] = useState<{ top: number; left: number; width: number } | null>(null);

  const visible = open && (items.length > 0 || loading);
  const showLoading = loading && items.length === 0;

  // Track the anchor input's viewport rect while the panel is open.
  useEffect(() => {
    if (!visible || !anchorRef?.current) {
      setRect(null);
      return;
    }

    const update = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const bounds = anchor.getBoundingClientRect();
      setRect({ top: bounds.bottom, left: bounds.left, width: bounds.width });
    };

    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [visible, anchorRef]);

  const selectItem = useCallback(
    (item: SearchSuggestion) => {
      // Close first so the panel never lingers over the results page.
      onClose?.();
      onSelect(item);
    },
    [onClose, onSelect],
  );

  // Keyboard: arrows move, Enter picks the active row or submits, Escape closes.
  useEffect(() => {
    if (!visible) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowDown") {
        if (items.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        onActiveIndexChange((activeIndex + 1 + items.length) % items.length);
      } else if (event.key === "ArrowUp") {
        if (items.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        onActiveIndexChange((activeIndex - 1 + items.length) % items.length);
      } else if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        const item = activeIndex >= 0 ? items[activeIndex] : undefined;
        if (item) selectItem(item);
        else onSubmit();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose?.();
      } else if (event.key === "Tab") {
        onClose?.();
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [visible, items, activeIndex, onActiveIndexChange, onClose, onSubmit, selectItem]);

  // Outside click (or a tap elsewhere) closes the panel.
  useEffect(() => {
    if (!visible) return;

    const handleOutside = (event: Event) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      if (anchorRef?.current?.contains(target)) return;
      onClose?.();
    };

    // Pointer, mouse and touch are all listened for: some mobile browsers send
    // a tap as touchstart/mousedown before (or instead of) pointerdown, and a
    // missed event left the panel open.
    document.addEventListener("pointerdown", handleOutside, true);
    document.addEventListener("mousedown", handleOutside, true);
    document.addEventListener("touchstart", handleOutside, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutside, true);
      document.removeEventListener("mousedown", handleOutside, true);
      document.removeEventListener("touchstart", handleOutside, true);
    };
  }, [visible, anchorRef, onClose]);

  if (!visible || typeof document === "undefined") return null;

  const position = variant === "mobile"
    ? { top: rect?.top ?? 64, left: 8, width: window.innerWidth - 16 }
    : {
        top: rect?.top ?? 64,
        left: rect?.left ?? 0,
        width: rect?.width ?? 320,
      };

  const maxHeight = Math.max(180, window.innerHeight - position.top - 16);

  return createPortal(
    <div
      ref={rootRef}
      id={LISTBOX_ID}
      role="listbox"
      aria-label="Search suggestions"
      className="fixed z-[45] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-neutral-950/95 py-1.5 shadow-2xl shadow-black/60 backdrop-blur-xl"
      style={{
        top: position.top + 6,
        left: position.left,
        width: position.width,
        maxHeight: Math.min(maxHeight, variant === "mobile" ? 420 : 360),
      }}
    >
      {showLoading ? (
        <div className="px-4 py-3 text-xs text-neutral-400">Searching…</div>
      ) : (
        items.map((item, index) => {
          const isActive = index === activeIndex;
          return (
            <button
              key={`${item.type}:${item.id}`}
              id={`${LISTBOX_ID}-option-${index}`}
              type="button"
              role="option"
              aria-selected={isActive}
              onMouseEnter={() => onActiveIndexChange(index)}
              onClick={() => selectItem(item)}
              className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors ${
                isActive ? "bg-white/10" : "hover:bg-white/[0.06]"
              }`}
            >
              <SuggestionThumb item={item} index={index} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-white">
                  {item.title}
                </span>
                <span className="block truncate text-xs text-neutral-400">
                  {item.subtitle}
                </span>
              </span>
              <span className="shrink-0 rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-300">
                {TYPE_LABEL[item.type]}
              </span>
            </button>
          );
        })
      )}
    </div>,
    document.body,
  );
}
