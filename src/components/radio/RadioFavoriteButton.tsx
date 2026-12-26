"use client";

import React, { useState } from "react";
import { Heart, Loader2 } from "lucide-react";
import { toggleRadioFavorite, useRadioStore } from "@/lib/radio/clientStore";
import { emitRadioToast } from "@/lib/radio/toast";
import type { RadioStation } from "@/lib/radio/types";

/**
 * Explicit Add/Remove Favorites control. Separate from "more/less" feedback:
 * rating a station "less" never removes it from Favorites.
 */
export function RadioFavoriteButton({
  station,
  size = "md",
  className = "",
}: {
  station: RadioStation;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const { state } = useRadioStore();
  const [busy, setBusy] = useState(false);
  const active = state.favorites.some((s) => s.id === station.id);
  const dims = size === "sm" ? "h-8 w-8" : size === "lg" ? "h-11 w-11" : "h-9 w-9";
  const icon = size === "sm" ? "h-4 w-4" : size === "lg" ? "h-5 w-5" : "h-[18px] w-[18px]";

  const handleClick = async (event: React.MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const res = await toggleRadioFavorite(station);
      if (!res.ok) {
        emitRadioToast(res.error || "Couldn't update Favorites.");
      } else {
        emitRadioToast(res.favorite ? "Added to Favorites" : "Removed from Favorites");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={busy}
      aria-pressed={active}
      aria-label={active ? `Remove ${station.name} from Favorites` : `Add ${station.name} to Favorites`}
      title={active ? "Remove from Favorites" : "Add to Favorites"}
      className={`flex ${dims} shrink-0 cursor-pointer items-center justify-center rounded-full border border-[rgba(255,255,255,0.14)] bg-black/45 backdrop-blur-sm transition-all hover:scale-105 hover:border-[rgba(255,255,255,0.3)] active:scale-95 disabled:opacity-70 ${active ? "text-rose-400" : "text-[rgba(255,255,255,0.78)] hover:text-[#ffffff]"} ${className}`}
    >
      {busy ? (
        <Loader2 className={`${icon} animate-spin`} />
      ) : (
        <Heart className={icon} fill={active ? "currentColor" : "none"} strokeWidth={2} />
      )}
    </button>
  );
}
