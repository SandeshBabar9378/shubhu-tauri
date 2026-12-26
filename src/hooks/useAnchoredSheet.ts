"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import type { LongPressAnchor } from "@/hooks/useLongPress";

export type AnchoredSheetPlacement = "up" | "down";

interface AnchoredLayout {
  placement: AnchoredSheetPlacement;
  style: React.CSSProperties;
}

const EDGE = 10;
const EDGE_X = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Places a long-press menu next to the card that was held. The cover stays at
 * the card's position: the option list opens below when there is room, else
 * above (cover at the bottom). If neither side fits, the list goes to the
 * larger side and scrolls. Returns the ref, inline style and direction.
 */
export function useAnchoredSheet(
  anchor: LongPressAnchor | null | undefined,
  depsKey: string,
) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [layout, setLayout] = useState<AnchoredLayout | null>(null);

  useLayoutEffect(() => {
    const compute = () => {
      const el = wrapRef.current;
      if (!el) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      // Measure the natural size without any height limit.
      const previousMaxHeight = el.style.maxHeight;
      el.style.maxHeight = "none";
      const width = el.offsetWidth;
      const naturalHeight = el.offsetHeight;
      el.style.maxHeight = previousMaxHeight;

      // Fallback when no card rectangle exists: open like a bottom sheet.
      const rect: LongPressAnchor = anchor ?? {
        top: vh - 70,
        bottom: vh - 12,
        left: vw / 2 - 1,
        right: vw / 2 + 1,
        width: 1,
        height: 1,
        centerX: vw / 2,
        centerY: vh - 40,
      };
      const cardTop = clamp(rect.top, EDGE, vh - EDGE);
      const cardBottom = clamp(rect.bottom, cardTop, vh - EDGE);
      const left = Math.round(clamp(rect.centerX - width / 2, EDGE_X, vw - width - EDGE_X));

      const maxAvailable = vh - EDGE * 2;
      const fitsDown = cardTop + naturalHeight <= vh - EDGE;
      const fitsUp = cardBottom - naturalHeight >= EDGE;
      const lowerHalf = (cardTop + cardBottom) / 2 >= vh / 2;

      let placement: AnchoredSheetPlacement;
      let style: React.CSSProperties;

      if (naturalHeight <= maxAvailable) {
        // The whole menu fits on screen: never clip or scroll rows. Keep the
        // card's side when it fits, else shift just enough into the viewport.
        if (fitsDown) {
          placement = "down";
          style = { left, top: Math.round(cardTop) };
        } else if (fitsUp) {
          placement = "up";
          style = { left, top: Math.round(cardBottom - naturalHeight) };
        } else if (lowerHalf) {
          placement = "up";
          style = {
            left,
            top: Math.round(clamp(cardBottom - naturalHeight, EDGE, vh - EDGE - naturalHeight)),
          };
        } else {
          placement = "down";
          style = {
            left,
            top: Math.round(clamp(cardTop, EDGE, vh - EDGE - naturalHeight)),
          };
        }
      } else {
        // Very short screen: use the full safe height and scroll the rows.
        placement = lowerHalf ? "up" : "down";
        style = {
          left,
          top: EDGE,
          maxHeight: Math.round(maxAvailable),
        };
      }

      setLayout({ placement, style });
    };

    compute();
    window.addEventListener("resize", compute);
    window.addEventListener("orientationchange", compute);
    return () => {
      window.removeEventListener("resize", compute);
      window.removeEventListener("orientationchange", compute);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    depsKey,
    anchor?.top,
    anchor?.bottom,
    anchor?.left,
    anchor?.right,
    anchor?.centerX,
  ]);

  const style: React.CSSProperties = layout
    ? { ...layout.style }
    : { position: "absolute", left: 0, top: 0, visibility: "hidden" };

  return {
    wrapRef,
    style,
    placement: layout?.placement ?? "down",
    ready: layout !== null,
  };
}
