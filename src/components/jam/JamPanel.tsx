"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "@/lib/appRouter";
import { Radio, GripVertical, Maximize2, Minimize2 } from "lucide-react";
import { useJam } from "@/context/JamContext";
import { JamConsole } from "@/components/jam/JamConsole";

/**
 * A floating dock that only exists while a party is running. Collapsed it is a
 * small pill; expanded it is the same console as /jam with less room.
 *
 * Hold the pill to drag it anywhere. The spot is remembered on this device.
 * The dock is a desktop-only affordance: on a phone the same console lives on
 * the /jam page, opened from the Jam button in the header.
 * Renders nothing at all when there is no party, so the shell is unchanged for
 * every listener who never starts one.
 */

const DOCK_POSITION_KEY = "shubhu_jam_dock";
const HOLD_MS = 180;
const EDGE = 8;

interface DockPosition {
  x: number;
  y: number;
}

function clampPosition(x: number, y: number): DockPosition {
  if (typeof window === "undefined") return { x, y };
  return {
    x: Math.min(Math.max(EDGE, x), Math.max(EDGE, window.innerWidth - 190)),
    y: Math.min(Math.max(EDGE, y), Math.max(EDGE, window.innerHeight - 56)),
  };
}

function readSavedPosition(): DockPosition | null {
  try {
    const raw = window.localStorage.getItem(DOCK_POSITION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DockPosition>;
    if (typeof parsed.x !== "number" || typeof parsed.y !== "number") return null;
    if (!Number.isFinite(parsed.x) || !Number.isFinite(parsed.y)) return null;
    return clampPosition(parsed.x, parsed.y);
  } catch {
    return null;
  }
}

export function JamPanel() {
  const { jam, role, onlineIds } = useJam();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<DockPosition | null>(null);
  const [dragging, setDragging] = useState(false);

  const dockRef = useRef<HTMLDivElement | null>(null);
  const holdTimer = useRef<number | null>(null);
  const dragOffset = useRef<{ dx: number; dy: number } | null>(null);
  const suppressClick = useRef(false);

  // Open the dock when the header Jam button is pressed.
  useEffect(() => {
    const openDock = () => setOpen(true);
    window.addEventListener("shubhu:jam-open", openDock);
    return () => window.removeEventListener("shubhu:jam-open", openDock);
  }, []);

  useEffect(() => {
    setPosition(readSavedPosition());
  }, []);

  useEffect(() => {
    const keepOnScreen = () => {
      setPosition((current) => (current ? clampPosition(current.x, current.y) : current));
    };
    window.addEventListener("resize", keepOnScreen);
    return () => window.removeEventListener("resize", keepOnScreen);
  }, []);

  useEffect(
    () => () => {
      if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    },
    [],
  );

  // A click anywhere outside the dock closes it. A click on the pill opens it.
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (dockRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [open]);

  if (!jam) return null;

  const listenerCount = jam.members.length;
  const liveCount = jam.members.filter(
    (member) => onlineIds.has(member.userId) || member.online === true,
  ).length;

  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture is best effort */
    }
    holdTimer.current = window.setTimeout(() => {
      dragOffset.current = {
        dx: event.clientX - rect.left,
        dy: event.clientY - rect.top,
      };
      setPosition(clampPosition(rect.left, rect.top));
      setDragging(true);
    }, HOLD_MS);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const offset = dragOffset.current;
    if (!offset) return;
    event.preventDefault();
    setPosition(clampPosition(event.clientX - offset.dx, event.clientY - offset.dy));
  };

  const endDrag = () => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
    dragOffset.current = null;
    if (dragging) {
      // The pointer release also produces a click on a short hold. Swallow it,
      // but do not let it swallow a later tap.
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 300);
      setPosition((current) => {
        if (current) {
          try {
            window.localStorage.setItem(DOCK_POSITION_KEY, JSON.stringify(current));
          } catch {
            /* storage blocked; the dock still moved for this session */
          }
        }
        return current;
      });
    }
    setDragging(false);
  };

  return (
    <div
      ref={dockRef}
      className={`fixed z-40 hidden sm:block ${position ? "" : "bottom-28 right-4"}`}
      style={
        position
          ? { left: position.x, top: position.y, right: "auto", bottom: "auto" }
          : undefined
      }
    >
      {open && (
        <div
          className={`absolute right-0 w-[min(92vw,26rem)] overflow-hidden rounded-2xl border border-white/10 bg-neutral-950/95 shadow-2xl shadow-black/60 backdrop-blur-xl ${
            position && position.y < 360 ? "top-12" : "bottom-12"
          }`}
        >
          <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.02] px-3.5 py-2.5">
            <span className="inline-flex min-w-0 items-center gap-2 text-xs font-semibold text-white">
              <Radio className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span className="truncate">{jam.name || "Shubhu Jam"}</span>
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <Link
                href="/jam"
                className="rounded-md p-1.5 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
                title="Open the full console"
                aria-label="Open the full console"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </Link>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md p-1.5 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
                aria-label="Minimise the party"
              >
                <Minimize2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div className="max-h-[70vh] overflow-y-auto p-3">
            <JamConsole compact />
          </div>
        </div>
      )}

      <button
        type="button"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={() => {
          if (suppressClick.current) return;
          setOpen(true);
        }}
        style={{ touchAction: "none" }}
        className={`group inline-flex select-none items-center gap-2 rounded-full border border-emerald-500/25 bg-neutral-950/95 py-2 pl-3 pr-2.5 text-xs font-semibold text-white shadow-lg shadow-black/50 backdrop-blur transition-colors hover:border-emerald-400/50 ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
        aria-label={open ? "Minimise the listening party" : "Open the listening party"}
        title="Tap to open. Hold and drag to move."
      >
        <span className="relative flex h-2 w-2" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-50" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
        </span>
        <span className="text-emerald-300">In a party</span>
        <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-neutral-200">
          {liveCount}/{listenerCount}
        </span>
        {role === "host" && (
          <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
            Host
          </span>
        )}
        <GripVertical
          className={`h-3.5 w-3.5 transition-colors ${
            dragging ? "text-emerald-300" : "text-neutral-500 group-hover:text-neutral-300"
          }`}
          aria-hidden="true"
        />
      </button>
    </div>
  );
}
