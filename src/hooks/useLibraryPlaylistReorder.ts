"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";

const ORDER_KEY = "shubhu_library_playlist_order_v1";
const PINS_KEY = "shubhu_library_playlist_pins_v1";
const MOBILE_QUERY = "(max-width: 599.98px)";
const MENU_WIDTH = 216;
const MENU_HEIGHT = 400;
/** Long-press menu on phones only offers Pin + Reorder. */
const COMPACT_MENU_HEIGHT = 108;

export type LibraryPlaylistMenu = {
  x: number;
  y: number;
  playlistId: string;
  /** Phone long-press menu: Pin/Unpin + Reorder only. */
  compact?: boolean;
} | null;

/**
 * Library-only ordering + context-menu state for user-created playlist cards.
 *
 * Order and pins live in localStorage so a reload keeps the arrangement.
 * Drag reordering mutates the DOM while the gesture runs (like the reference
 * implementation) and only commits the new order once the card is dropped, so
 * React re-renders cannot fight the pointer.
 *
 * `fixedIds` are cards that never move (Liked Songs / Recently Played /
 * Downloads). Pinned cards also stay put until they are unpinned, so a pin is
 * never lost by reordering.
 */
export function useLibraryPlaylistReorder<T extends { id: string }>(
  items: T[],
  gridRef: RefObject<HTMLDivElement | null>,
  fixedIds: readonly string[] = [],
  options: { onCardLongPress?: (id: string) => void; scope?: string } = {},
) {
  // A scope gives a folder its own order and pins, so a pin inside one folder
  // (or in the Library) never leaks into another list.
  const orderKey = options.scope ? `${ORDER_KEY}:${options.scope}` : ORDER_KEY;
  const pinsKey = options.scope ? `${PINS_KEY}:${options.scope}` : PINS_KEY;
  const [order, setOrder] = useState<string[]>([]);
  const [pins, setPins] = useState<string[]>([]);
  const [reorderMode, setReorderMode] = useState(false);
  const [menu, setMenu] = useState<LibraryPlaylistMenu>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const reorderModeRef = useRef(false);
  const draggingRef = useRef(false);
  // Long-press routing is kept in a ref so the document listeners below never
  // have to be re-bound when the caller's callback identity changes.
  const onCardLongPressRef = useRef(options.onCardLongPress);

  useEffect(() => {
    onCardLongPressRef.current = options.onCardLongPress;
  }, [options.onCardLongPress]);

  useEffect(() => {
    reorderModeRef.current = reorderMode;
  }, [reorderMode]);

  // Hydrate the saved arrangement after mount (SSR-safe).
  useEffect(() => {
    queueMicrotask(() => {
      try {
        const rawOrder = localStorage.getItem(orderKey);
        if (rawOrder) {
          const parsed = JSON.parse(rawOrder);
          if (Array.isArray(parsed)) {
            setOrder(parsed.filter((id): id is string => typeof id === "string"));
          }
        }
        const rawPins = localStorage.getItem(pinsKey);
        if (rawPins) {
          const parsed = JSON.parse(rawPins);
          if (Array.isArray(parsed)) {
            setPins(parsed.filter((id): id is string => typeof id === "string"));
          }
        }
      } catch {
        /* corrupted storage: keep the default order */
      }
    });
  }, [orderKey, pinsKey]);

  const persistOrder = useCallback((ids: string[]) => {
    setOrder(ids);
    try {
      localStorage.setItem(orderKey, JSON.stringify(ids));
    } catch {}
  }, [orderKey]);

  const persistPins = useCallback((ids: string[]) => {
    setPins(ids);
    try {
      localStorage.setItem(pinsKey, JSON.stringify(ids));
    } catch {}
  }, [pinsKey]);

  const openMenuAt = useCallback(
    (x: number, y: number, playlistId: string, compact = false) => {
      const maxX = typeof window === "undefined" ? x : window.innerWidth - MENU_WIDTH - 8;
      const menuHeight = compact ? COMPACT_MENU_HEIGHT : MENU_HEIGHT;
      const maxY = typeof window === "undefined" ? y : window.innerHeight - menuHeight - 8;
      setMenu({
        x: Math.max(8, Math.min(x, maxX)),
        y: Math.max(8, Math.min(y, maxY)),
        playlistId,
        compact,
      });
    },
    [],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

  /** Reads the live DOM order of playlist cards and saves it. */
  const commitOrder = useCallback(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const ids = Array.from(
      grid.querySelectorAll<HTMLElement>("[data-library-playlist-id]"),
    )
      .map((el) => el.dataset.libraryPlaylistId)
      .filter((id): id is string => Boolean(id));
    if (ids.length > 0) persistOrder(ids);
  }, [gridRef, persistOrder]);

  const commitOrderRef = useRef(commitOrder);

  useEffect(() => {
    commitOrderRef.current = commitOrder;
  }, [commitOrder]);

  const beginReorder = useCallback(() => {
    setMenu(null);
    setReorderMode(true);
  }, []);

  const finishReorder = useCallback((notice?: string) => {
    commitOrder();
    setReorderMode(false);
    if (notice) setMenu(null); // ensure menu closes
    // Notice is set by the caller via a ref
  }, [commitOrder]);

  const togglePin = useCallback(
    (playlistId: string) => {
      const next = pins.includes(playlistId)
        ? pins.filter((id) => id !== playlistId)
        : [playlistId, ...pins];
      persistPins(next);
      // The list re-sorts pinned cards first; keep the rest in saved order.
      commitOrderRef.current();
      setMenu(null);
    },
    [pins, persistPins],
  );

  const isPinned = useCallback((playlistId: string) => pins.includes(playlistId), [pins]);

  /**
   * A card is locked when it must keep its place: the fixed trio at the top of
   * the Library, or any card the person pinned. Locked cards keep their pin and
   * cannot be dragged or used as a drop target.
   */
  const isLocked = useCallback(
    (playlistId: string) => fixedIds.includes(playlistId) || pins.includes(playlistId),
    [fixedIds, pins],
  );

  const orderedItems = useMemo(() => {
    const fixedSet = new Set(fixedIds);
    const fixed = items.filter((item) => fixedSet.has(item.id));
    const rest = items.filter((item) => !fixedSet.has(item.id));
    const orderIndex = new Map(order.map((id, i) => [id, i]));
    const pinIndex = new Map(pins.map((id, i) => [id, i]));
    rest.sort((a, b) => {
      const aPinned = pinIndex.has(a.id);
      const bPinned = pinIndex.has(b.id);
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      if (aPinned && bPinned) return (pinIndex.get(a.id) ?? 0) - (pinIndex.get(b.id) ?? 0);
      const aOrder = orderIndex.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const bOrder = orderIndex.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return aOrder - bOrder;
    });
    return [...fixed, ...rest];
  }, [items, order, pins, fixedIds]);

  // --- Pointer drag (HTML5 drag is never used; no ghost image) --------------
  useEffect(() => {
    const grid = gridRef;
    const mobile = () => window.matchMedia(MOBILE_QUERY).matches;

    let dragCard: HTMLElement | null = null;
    let placeholder: HTMLElement | null = null;
    let offX = 0;
    let offY = 0;
    let holdTimer: number | null = null;
    let startX = 0;
    let startY = 0;
    let lastSwapAt = 0;
    let suppressClickUntil = 0;
    let lastPointerWasTouch = false;
    let previousTouchAction = "";

    const isLockedId = (id: string | undefined | null) =>
      Boolean(id) && (fixedIds.includes(id as string) || pins.includes(id as string));

    const anyCardAt = (target: EventTarget | null): HTMLElement | null => {
      // A pointer event can target the document (keyboard or synthetic
      // events), so only real elements are searched for a card.
      const el = target instanceof Element ? target : null;
      const root = grid.current;
      if (!el || !root) return null;
      const card = el.closest<HTMLElement>("[data-library-playlist-id]");
      if (!card || !root.contains(card)) return null;
      if (card.classList.contains("library-drag-placeholder")) return null;
      return card;
    };

    /** Only unlocked cards can be picked up. Fixed + pinned cards stay put. */

    const playlistCards = (root: HTMLDivElement): HTMLElement[] =>
      Array.from(root.children).filter(
        (el): el is HTMLElement =>
          el instanceof HTMLElement &&
          (el.hasAttribute("data-library-playlist-id") || el === placeholder),
      );

    const clearHold = () => {
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
    };

    const startDrag = (card: HTMLElement, x: number, y: number) => {
      if (dragCard) return;
      const rect = card.getBoundingClientRect();
      offX = x - rect.left;
      offY = y - rect.top;

      placeholder = document.createElement("div");
      placeholder.className = `${card.className} library-drag-placeholder`;
      placeholder.style.width = `${rect.width}px`;
      placeholder.style.height = `${rect.height}px`;
      // Empty dashed slot: copying the card's content made it look like the
      // card existed twice while it was being dragged.
      placeholder.style.background = "rgba(167,139,250,0.08)";
      placeholder.style.outline = "2px dashed rgba(167,139,250,0.55)";
      placeholder.style.outlineOffset = "-2px";
      placeholder.style.opacity = "0.35";
      placeholder.style.pointerEvents = "none";

      card.parentNode?.insertBefore(placeholder, card);
      document.body.appendChild(card);

      card.classList.add("library-lifted");
      card.style.position = "fixed";
      card.style.left = `${rect.left}px`;
      card.style.top = `${rect.top}px`;
      card.style.width = `${rect.width}px`;
      card.style.margin = "0";
      card.style.zIndex = "1000";
      card.style.pointerEvents = "none";
      card.style.transform = "none";
      card.style.transition = "none";
      card.style.boxShadow = "0 18px 40px rgba(0,0,0,0.55)";

      previousTouchAction = document.body.style.touchAction;
      document.body.style.touchAction = "none";
      draggingRef.current = true;
      dragCard = card;
      lastSwapAt = 0;
    };

    const moveDrag = (x: number, y: number) => {
      if (!dragCard) return;
      dragCard.style.left = `${x - offX}px`;
      dragCard.style.top = `${y - offY}px`;

      if (performance.now() - lastSwapAt < 150) return;

      const under = document.elementFromPoint(x, y);
      const target = under?.closest<HTMLElement>("[data-library-playlist-id]");
      const root = grid.current;
      if (!target || !root || !placeholder || !root.contains(target)) return;
      // Never swap with a locked card (fixed trio or a pinned card).
      if (isLockedId(target.dataset.libraryPlaylistId)) return;

      const tr = target.getBoundingClientRect();
      const cx = tr.left + tr.width / 2;
      const cy = tr.top + tr.height / 2;
      // Only swap inside the middle ~60% box (30% each way from the centre).
      if (Math.abs(x - cx) > tr.width * 0.3 || Math.abs(y - cy) > tr.height * 0.3) return;

      const kids = playlistCards(root);
      const from = kids.indexOf(placeholder);
      const to = kids.indexOf(target);
      if (from === -1 || to === -1 || from === to) return;

      const before = new Map<HTMLElement, DOMRect>();
      kids.forEach((el) => {
        if (el !== placeholder) before.set(el, el.getBoundingClientRect());
      });

      if (from < to) root.insertBefore(placeholder, target.nextSibling);
      else root.insertBefore(placeholder, target);
      lastSwapAt = performance.now();

      // FLIP: neighbours slide from their old spot to the new one.
      kids.forEach((el) => {
        if (el === placeholder) return;
        const a = before.get(el);
        if (!a) return;
        const b = el.getBoundingClientRect();
        const dx = a.left - b.left;
        const dy = a.top - b.top;
        if (!dx && !dy) return;
        el.style.transition = "none";
        el.style.transform = `translate(${dx}px, ${dy}px)`;
        // Force layout so the transform is applied before we remove it.
        void el.getBoundingClientRect();
        el.style.transition = "transform 0.25s ease";
        el.style.transform = "";
      });
    };

    const endDrag = () => {
      if (!dragCard) return;
      const card = dragCard;
      card.classList.remove("library-lifted");
      card.style.removeProperty("position");
      card.style.removeProperty("left");
      card.style.removeProperty("top");
      card.style.removeProperty("width");
      card.style.removeProperty("margin");
      card.style.removeProperty("z-index");
      card.style.removeProperty("pointer-events");
      card.style.removeProperty("transform");
      card.style.removeProperty("transition");
      card.style.removeProperty("box-shadow");
      placeholder?.replaceWith(card);

      const root = grid.current;
      root?.querySelectorAll<HTMLElement>("[data-library-playlist-id]").forEach((el) => {
        el.style.transform = "";
      });

      if (previousTouchAction) document.body.style.touchAction = previousTouchAction;
      else document.body.style.removeProperty("touch-action");
      previousTouchAction = "";

      dragCard = null;
      placeholder = null;
      draggingRef.current = false;
      suppressClickUntil = performance.now() + 350;
      // Save the dropped order immediately (mobile has no Done button).
      commitOrderRef.current();
    };

    const onPointerDown = (e: PointerEvent) => {
      lastPointerWasTouch = e.pointerType === "touch";
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const card = anyCardAt(e.target);
      if (!card) return;
      const locked = isLockedId(card.dataset.libraryPlaylistId);

      startX = e.clientX;
      startY = e.clientY;
      clearHold();

      if (reorderModeRef.current) {
        // Inside reorder mode a press starts the drag right away on every device.
        if (!locked) startDrag(card, e.clientX, e.clientY);
        return;
      }

      if (mobile()) {
        // Phone: tap and hold opens the two actions (Pin to top / Reorder)
        // instead of immediately lifting the card.
        holdTimer = window.setTimeout(() => {
          holdTimer = null;
          if (!card.isConnected) return;
          const cardId = card.dataset.libraryPlaylistId ?? "";
          const folderable = Boolean(cardId) && !fixedIds.includes(cardId) && !cardId.startsWith("test:");
          navigator.vibrate?.(20);
          suppressClickUntil = performance.now() + 500;
          lastPointerWasTouch = false;
          if (folderable && onCardLongPressRef.current) {
            // Playlists and albums open the Move-to-folder sheet; fixed cards
            // (Liked / Recent / Downloads) keep the compact Pin + Reorder menu.
            onCardLongPressRef.current(cardId);
            return;
          }
          openMenuAt(startX, startY, cardId, true);
        }, 500);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (dragCard) {
        if (e.cancelable) e.preventDefault();
        moveDrag(e.clientX, e.clientY);
        return;
      }
      if (holdTimer !== null) {
        if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) clearHold();
      }
    };

    const onPointerUp = () => {
      clearHold();
      endDrag();
    };

    const onContextMenu = (e: MouseEvent) => {
      const root = grid.current;
      const targetEl = e.target as HTMLElement | null;
      const insideGrid = Boolean(root && targetEl && root.contains(targetEl));
      const card = anyCardAt(e.target);
      // Never let the browser's own menu appear inside the Library grid. This
      // covers right-click on desktop, pen long-press and touch long-press.
      if (insideGrid || card) e.preventDefault();
      if (mobile() || !card) return;
      openMenuAt(e.clientX, e.clientY, card.dataset.libraryPlaylistId ?? "");
    };

    const onClickCapture = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      // Swallow only the synthetic click that follows a drag on a card — never
      // an unrelated button such as the Library "Done" control.
      if (
        performance.now() < suppressClickUntil &&
        target?.closest?.("[data-library-playlist-id]")
      ) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (mobile() || !lastPointerWasTouch) return;
      const card = anyCardAt(e.target);
      if (!card) return;
      if ((e.target as HTMLElement | null)?.closest("button")) return;
      e.preventDefault();
      e.stopPropagation();
      lastPointerWasTouch = false;
      openMenuAt(e.clientX, e.clientY, card.dataset.libraryPlaylistId ?? "");
    };

    const onDragStart = (e: DragEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("img, [data-library-playlist-id]")) e.preventDefault();
    };

    // Listen on document: the Library grid mounts and unmounts with the view,
    // so binding to the node once would miss the first Library visit.
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("pointermove", onPointerMove, { passive: false });
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointercancel", onPointerUp);
    document.addEventListener("click", onClickCapture, true);
    document.addEventListener("dragstart", onDragStart);
    // Capture phase: nothing inside the page can stop this from running first,
    // so the native context menu can never win over our own card menu.
    document.addEventListener("contextmenu", onContextMenu, true);

    return () => {
      clearHold();
      if (dragCard) {
        dragCard.classList.remove("library-lifted");
        placeholder?.replaceWith(dragCard);
        dragCard = null;
        placeholder = null;
      }
      if (previousTouchAction) document.body.style.touchAction = previousTouchAction;
      else document.body.style.removeProperty("touch-action");
      draggingRef.current = false;
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointercancel", onPointerUp);
      document.removeEventListener("click", onClickCapture, true);
      document.removeEventListener("dragstart", onDragStart);
      document.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, [gridRef, openMenuAt, fixedIds, pins]);

  // Registered for the lifetime of the Library so every browser (including
  // Safari, which decides passive behaviour at touchstart) sees this listener
  // before the gesture begins. It only blocks scrolling while a card is lifted.
  useEffect(() => {
    const onTouchMove = (e: TouchEvent) => {
      if (draggingRef.current && e.cancelable) e.preventDefault();
    };
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => document.removeEventListener("touchmove", onTouchMove);
  }, []);

  // Fit the menu inside the viewport: measure it after it opens and move it up
  // or left when the whole list would be cut off at the screen edge.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    const rect = el.getBoundingClientRect();
    const y = Math.max(8, Math.min(menu.y, window.innerHeight - rect.height - 8));
    const x = Math.max(8, Math.min(menu.x, window.innerWidth - rect.width - 8));
    if (x !== menu.x || y !== menu.y) setMenu({ ...menu, x, y });
  }, [menu]);

  // Close the menu on outside press / Escape / scroll.
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    const onScroll = () => setMenu(null);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu]);

  return {
    orderedItems,
    reorderMode,
    beginReorder,
    finishReorder,
    menu,
    menuRef,
    openMenuAt,
    closeMenu,
    togglePin,
    isPinned,
    isLocked,
    commitOrder,
  };
}
