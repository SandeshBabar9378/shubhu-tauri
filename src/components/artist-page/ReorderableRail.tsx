"use client";

/**
 * Horizontal drag-to-reorder rail used by the cards on a public artist page.
 *
 * The owner can start it from a card's context menu ("Reorder songs" etc.). A
 * press then lifts the card and the other cards slide sideways as it passes
 * their centres. The real order is read from the DOM once, on drop, so React
 * renders during the gesture can never fight the pointer. The parent persists
 * the new order and the rail can be exited with the Done button.
 */

import React, { useEffect, useRef } from "react";

interface ReorderableRailProps<T> {
  items: T[];
  itemKey: (item: T) => string;
  children: (item: T, index: number) => React.ReactNode;
  onReorder: (next: T[]) => void;
  enabled: boolean;
  className?: string;
}

const LIFT_MS = 160;

export function ReorderableRail<T>({
  items,
  itemKey,
  children,
  onReorder,
  enabled,
  className = "",
}: ReorderableRailProps<T>) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const itemsRef = useRef(items);
  const onReorderRef = useRef(onReorder);
  const suppressClickUntilRef = useRef(0);

  useEffect(() => {
    itemsRef.current = items;
    onReorderRef.current = onReorder;
  });

  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !enabled) return;

    let dragCard: HTMLElement | null = null;
    let placeholder: HTMLElement | null = null;
    let pointerId: number | null = null;
    let offsetX = 0;
    let offsetY = 0;
    let raf = 0;
    let lastPoint = { x: 0, y: 0 };

    const cardAt = (target: EventTarget | null): HTMLElement | null => {
      const el = target as HTMLElement | null;
      const card = el?.closest<HTMLElement>("[data-rail-card]") ?? null;
      if (!card || !rail.contains(card) || card === placeholder) return null;
      return card;
    };

    const resetCardStyles = (card: HTMLElement) => {
      card.classList.remove("rail-lifted");
      card.style.removeProperty("position");
      card.style.removeProperty("left");
      card.style.removeProperty("top");
      card.style.removeProperty("width");
      card.style.removeProperty("height");
      card.style.removeProperty("margin");
      card.style.removeProperty("z-index");
      card.style.removeProperty("pointer-events");
      card.style.removeProperty("transform");
      card.style.removeProperty("transition");
      card.style.removeProperty("box-shadow");
    };

    const beginDrag = (card: HTMLElement, event: PointerEvent) => {
      const rect = card.getBoundingClientRect();
      pointerId = event.pointerId;
      offsetX = event.clientX - rect.left;
      offsetY = event.clientY - rect.top;

      placeholder = document.createElement("div");
      placeholder.className = "shrink-0 snap-start";
      placeholder.style.width = `${rect.width}px`;
      placeholder.style.height = `${rect.height}px`;
      placeholder.style.flex = "0 0 auto";
      placeholder.style.borderRadius = "12px";
      placeholder.style.outline = "2px dashed rgba(93, 230, 199, 0.55)";
      placeholder.style.outlineOffset = "-2px";
      placeholder.style.opacity = "0.32";

      card.parentNode?.insertBefore(placeholder, card);
      card.classList.add("rail-lifted");
      card.style.position = "fixed";
      card.style.left = `${rect.left}px`;
      card.style.top = `${rect.top}px`;
      card.style.width = `${rect.width}px`;
      card.style.height = `${rect.height}px`;
      card.style.margin = "0";
      card.style.zIndex = "1000";
      card.style.pointerEvents = "none";
      card.style.transform = "none";
      card.style.transition = "none";
      card.style.boxShadow = "0 18px 40px rgba(0,0,0,0.55)";
      document.body.appendChild(card);

      rail.style.touchAction = "none";
      document.body.style.userSelect = "none";
      dragCard = card;
      lastPoint = { x: event.clientX, y: event.clientY };
    };

    const moveDrag = (x: number, y: number) => {
      if (!dragCard || !placeholder) return;
      dragCard.style.left = `${x - offsetX}px`;
      dragCard.style.top = `${y - offsetY}px`;

      const under = document.elementFromPoint(x, y);
      const target = cardAt(under);
      if (!target || !rail.contains(target)) return;

      const rect = target.getBoundingClientRect();
      const centre = rect.left + rect.width / 2;
      if (Math.abs(y - (rect.top + rect.height / 2)) > rect.height) return;

      const siblings = Array.from(rail.children).filter(
        (el): el is HTMLElement =>
          el instanceof HTMLElement &&
          (el.hasAttribute("data-rail-card") || el === placeholder),
      );
      const from = siblings.indexOf(placeholder);
      const to = siblings.indexOf(target);
      if (from === -1 || to === -1 || from === to) return;

      const before = new Map<HTMLElement, DOMRect>();
      siblings.forEach((el) => {
        if (el !== placeholder && el !== dragCard) before.set(el, el.getBoundingClientRect());
      });

      rail.insertBefore(placeholder, x < centre ? target : target.nextSibling);

      siblings.forEach((el) => {
        if (el === placeholder || el === dragCard) return;
        const original = before.get(el);
        if (!original) return;
        const now = el.getBoundingClientRect();
        const dx = original.left - now.left;
        if (!dx) return;
        el.style.transition = "none";
        el.style.transform = `translateX(${dx}px)`;
        void el.getBoundingClientRect();
        el.style.transition = `transform ${LIFT_MS}ms cubic-bezier(0.2,0.8,0.3,1)`;
        el.style.transform = "";
      });
    };

    const endDrag = () => {
      if (!dragCard) return;
      const card = dragCard;
      resetCardStyles(card);
      placeholder?.replaceWith(card);
      placeholder = null;
      dragCard = null;
      rail.style.removeProperty("touch-action");
      document.body.style.removeProperty("user-select");
      suppressClickUntilRef.current = performance.now() + 400;

      const keyed = Array.from(rail.querySelectorAll<HTMLElement>("[data-rail-card]"));
      const byKey = new Map(itemsRef.current.map((item) => [itemKey(item), item]));
      const next = keyed
        .map((el) => byKey.get(el.dataset.railKey ?? ""))
        .filter((item): item is T => Boolean(item));
      if (next.length === itemsRef.current.length) onReorderRef.current(next);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const card = cardAt(event.target);
      if (!card || dragCard) return;
      event.preventDefault();
      beginDrag(card, event);
      try {
        card.setPointerCapture(event.pointerId);
      } catch {
        /* pointer capture is best-effort */
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!dragCard || (pointerId !== null && event.pointerId !== pointerId)) return;
      if (event.cancelable) event.preventDefault();
      lastPoint = { x: event.clientX, y: event.clientY };
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        moveDrag(lastPoint.x, lastPoint.y);
      });
    };

    const onPointerUp = () => {
      if (!dragCard) return;
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
      endDrag();
    };

    const onClickCapture = (event: MouseEvent) => {
      if (performance.now() >= suppressClickUntilRef.current) return;
      const target = event.target as HTMLElement | null;
      if (!target?.closest("[data-rail-card]")) return;
      event.preventDefault();
      event.stopPropagation();
    };

    const onDragStart = (event: DragEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-rail-card], img")) event.preventDefault();
    };

    rail.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    document.addEventListener("click", onClickCapture, true);
    document.addEventListener("dragstart", onDragStart);

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      if (dragCard) {
        resetCardStyles(dragCard);
        placeholder?.replaceWith(dragCard);
        dragCard = null;
        placeholder = null;
      }
      rail.style.removeProperty("touch-action");
      document.body.style.removeProperty("user-select");
      rail.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      document.removeEventListener("click", onClickCapture, true);
      document.removeEventListener("dragstart", onDragStart);
    };
    // `itemKey` is an inline function at the call site; the refs above keep the
    // drop handler reading fresh items, so it is intentionally not a dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  return (
    <div
      ref={railRef}
      data-artist-rail={enabled ? "reorder" : undefined}
      className={`${className} ${enabled ? "select-none" : ""}`}
    >
      {items.map((item, index) => (
        <div
          key={itemKey(item)}
          data-rail-card=""
          data-rail-key={itemKey(item)}
          className="shrink-0 snap-start"
          style={enabled ? { cursor: "grab" } : undefined}
        >
          {children(item, index)}
        </div>
      ))}
    </div>
  );
}
