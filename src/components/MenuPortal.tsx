"use client";

import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Renders a fixed-position layer directly on <body>.
 *
 * The app shell wraps every page in a `relative z-10 overflow-hidden` box, so a
 * menu left inside it gets clipped by the box edge and painted under the
 * sidebar and the player. A portal keeps the menu on top and inside the screen.
 */
export function MenuPortal({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}
