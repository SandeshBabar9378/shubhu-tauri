"use client";

import React, { useState } from "react";
import type { LucideIcon } from "lucide-react";

export interface MobileNavTab {
  id: string;
  label: string;
  Icon: LucideIcon;
  active: boolean;
  select: () => void;
}

/**
 * Phone-only bottom navigation. The glow is a single pill that slides by one
 * tab width; React owns the active index so it stays in sync with routing.
 */
export function MobileNavbar({ tabs }: { tabs: MobileNavTab[] }) {
  const activeIndex = tabs.findIndex((tab) => tab.active);
  // Detail routes leave every tab inactive. Keep the glow under the last
  // selected tab instead of jumping back to Home. Adjusting during render is
  // React's supported way to derive state from changed props.
  const [sliderIndex, setSliderIndex] = useState(() => Math.max(activeIndex, 0));
  if (activeIndex >= 0 && activeIndex !== sliderIndex) setSliderIndex(activeIndex);

  return (
    <nav aria-label="Mobile navigation" className="shubhu-glow-dock">
      <div className="shubhu-glow-navbar">
        <div
          aria-hidden="true"
          className="shubhu-glow-slider"
          style={{ transform: `translateX(${sliderIndex * 100}%)` }}
        />

        <div className="shubhu-glow-items">
          {tabs.map(({ id, label, Icon, active, select }, index) => (
            <button
              key={id}
              type="button"
              onClick={select}
              data-index={index}
              aria-current={active ? "page" : undefined}
              className={`shubhu-glow-item ${active ? "active" : ""}`}
            >
              {/* Icons stay outline-only on every tab. A filled Home glyph
                  reads as a heavy coloured blob inside the dock. */}
              <Icon aria-hidden="true" fill="none" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>
    </nav>
  );
}
