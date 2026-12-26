"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ListPlus, ListStart, Trash2 } from "lucide-react";
import type { Track } from "@/lib/types";
import { usePlayer } from "@/context/PlayerContext";
import { useSwipeDirection } from "@/hooks/useSwipeDirection";
import type { LongPressAnchor } from "@/hooks/useLongPress";
import { showSettingSaved } from "@/lib/settingsFeedback";
import "./SwipeableRow.css";

const REMEMBER_REMOVE_KEY = "shubhu_swipe_remove_remember";
const LONG_PRESS_MS = 420;
const MOVE_CANCEL_PX = 10;
const SWIPE_START_PX = 8;

type SwipeSide = "left" | "right";
type SwipeActionKind = "next" | "playlist" | "remove";

function isPhoneViewport(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 639.98px)").matches;
}

function rememberRemoveEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(REMEMBER_REMOVE_KEY) === "1";
  } catch {
    return false;
  }
}

function rectToAnchor(rect: DOMRect, fallbackX: number, fallbackY: number): LongPressAnchor {
  const width = rect.width || 1;
  const height = rect.height || 1;
  const left = rect.width ? rect.left : fallbackX;
  const top = rect.height ? rect.top : fallbackY;
  return {
    top,
    bottom: top + height,
    left,
    right: left + width,
    width,
    height,
    centerX: left + width / 2,
    centerY: top + height / 2,
  };
}

export interface SwipeableRowProps {
  track: Track;
  /** When set, the playlist swipe gesture removes the song instead of adding. */
  playlistId?: string;
  /** Called when the row is held without swiping (opens the options sheet). */
  onHold?: (anchor: LongPressAnchor) => void;
  /** Called for the add-to-playlist gesture when this is not a playlist page. */
  onAddToPlaylist?: (track: Track) => void;
  /** Called after a playlist removal finishes collapsing the row. */
  onRemoved?: (trackId: string) => void;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}

/**
 * Phone-only horizontal swipe wrapper for vertical song rows.
 *
 * A normal horizontal swipe works immediately; no press-and-hold is needed:
 *   - each direction runs its own action from Settings (Play next or Add to playlist)
 *   - on your own playlist, Add to playlist removes the song
 * A plain tap still reaches the row's normal click handler, vertical movement
 * scrolls the page, and holding without moving still opens the options sheet.
 */
export function SwipeableRow({
  track,
  playlistId,
  onHold,
  onAddToPlaylist,
  onRemoved,
  className = "",
  style,
  children,
}: SwipeableRowProps) {
  const { playNext, removeFromPlaylist } = usePlayer();
  const { actions } = useSwipeDirection();

  const [phase, setPhase] = useState<"idle" | "armed" | "dragging">("idle");
  const [dragX, setDragX] = useState(0);
  const [dragSide, setDragSide] = useState<SwipeSide | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [remember, setRemember] = useState(false);
  const [collapseStyle, setCollapseStyle] = useState<React.CSSProperties | null>(null);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const pressRef = useRef<{
    id: number;
    startX: number;
    startY: number;
    element: HTMLElement | null;
  } | null>(null);
  const armedRef = useRef(false);
  const draggingRef = useRef(false);
  const dragSideRef = useRef<SwipeSide | null>(null);
  const dragXRef = useRef(0);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const removeTimerRef = useRef<number | null>(null);

  const clearPressTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearPressTimer();
      if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current);
      if (removeTimerRef.current !== null) window.clearTimeout(removeTimerRef.current);
    };
  }, [clearPressTimer]);

  const suppressNextClick = useCallback(() => {
    suppressClickRef.current = true;
    if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = window.setTimeout(() => {
      suppressTimerRef.current = null;
      suppressClickRef.current = false;
    }, 600);
  }, []);

  const resetGesture = useCallback(() => {
    clearPressTimer();
    pressRef.current = null;
    armedRef.current = false;
    draggingRef.current = false;
    dragSideRef.current = null;
    dragXRef.current = 0;
    setDragX(0);
    setDragSide(null);
    setPhase("idle");
  }, [clearPressTimer]);

  const collapseAndRemove = useCallback(() => {
    if (!playlistId) return;
    setConfirmOpen(false);
    setRemember(false);
    const element = wrapRef.current;
    const height = element ? element.getBoundingClientRect().height : 0;
    setCollapseStyle({ maxHeight: height, overflow: "hidden", pointerEvents: "none" });
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        setCollapseStyle({
          maxHeight: 0,
          opacity: 0,
          transform: "translateX(-16%)",
          overflow: "hidden",
          pointerEvents: "none",
          transition:
            "max-height 280ms ease, opacity 240ms ease, transform 280ms ease, padding 280ms ease, margin 280ms ease",
        });
      });
    });
    if (removeTimerRef.current !== null) window.clearTimeout(removeTimerRef.current);
    removeTimerRef.current = window.setTimeout(async () => {
      removeTimerRef.current = null;
      try {
        await removeFromPlaylist(playlistId, track.id);
        onRemoved?.(track.id);
        showSettingSaved("Removed from playlist", 2000);
      } catch {
        setCollapseStyle(null);
      }
    }, 300);
  }, [onRemoved, playlistId, removeFromPlaylist, track.id]);

  const cancelConfirm = useCallback(() => {
    setConfirmOpen(false);
    setRemember(false);
  }, []);

  useEffect(() => {
    if (!confirmOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancelConfirm();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmOpen, cancelConfirm]);

  const actionForSide = useCallback(
    (side: SwipeSide) => (side === "left" ? actions.rightToLeft : actions.leftToRight),
    [actions.leftToRight, actions.rightToLeft],
  );

  const performAction = useCallback(
    (side: SwipeSide) => {
      if (actionForSide(side) === "next") {
        playNext(track);
        showSettingSaved("Added to play next", 2000);
        return;
      }
      if (playlistId) {
        if (rememberRemoveEnabled()) {
          collapseAndRemove();
          return;
        }
        setRemember(false);
        setConfirmOpen(true);
        return;
      }
      onAddToPlaylist?.(track);
    },
    [actionForSide, collapseAndRemove, onAddToPlaylist, playlistId, playNext, track],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isPhoneViewport()) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("[data-swipe-ignore='true']")) return;

    clearPressTimer();
    resetGesture();
    const element = event.currentTarget;
    const pointerId = event.pointerId;
    pressRef.current = {
      id: pointerId,
      startX: event.clientX,
      startY: event.clientY,
      element,
    };
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (!pressRef.current || pressRef.current.id !== pointerId) return;
      armedRef.current = true;
      setPhase("armed");
      try {
        element.setPointerCapture(pointerId);
      } catch {
        // Pointer capture is best-effort.
      }
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const press = pressRef.current;
    if (!press || press.id !== event.pointerId) return;
    const dx = event.clientX - press.startX;
    const dy = event.clientY - press.startY;

    if (!draggingRef.current) {
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      // Vertical movement belongs to page scrolling, not the row swipe.
      if (absY > absX && absY > MOVE_CANCEL_PX) {
        clearPressTimer();
        return;
      }
      // Normal horizontal swipe: start dragging right away, no hold needed.
      if (!armedRef.current) {
        if (absX < SWIPE_START_PX || absX < absY) return;
        clearPressTimer();
        armedRef.current = true;
        try {
          press.element?.setPointerCapture(press.id);
        } catch {
          // Pointer capture is best-effort.
        }
      }
      if (absX < 8) return;
      draggingRef.current = true;
      dragSideRef.current = dx < 0 ? "left" : "right";
      setDragSide(dragSideRef.current);
      setPhase("dragging");
    }

    const side = dragSideRef.current;
    if (!side) return;
    const width = wrapRef.current?.clientWidth || 320;
    const limit = Math.min(170, width * 0.46);
    const along = side === "left" ? -dx : dx;
    const clamped = Math.max(0, Math.min(limit, along));
    const signed = side === "left" ? -clamped : clamped;
    dragXRef.current = signed;
    setDragX(signed);
    if (event.cancelable) event.preventDefault();
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const press = pressRef.current;
    if (!press || press.id !== event.pointerId) return;
    const wasArmed = armedRef.current;
    const wasDragging = draggingRef.current;
    const dx = dragXRef.current;
    const side = dragSideRef.current;
    const width = wrapRef.current?.clientWidth || 320;
    const threshold = Math.min(110, Math.max(64, width * 0.28));
    const anchorElement = press.element;
    const startX = press.startX;
    const startY = press.startY;
    resetGesture();

    if (wasDragging && side) {
      suppressNextClick();
      if (Math.abs(dx) >= threshold) performAction(side);
      return;
    }
    if (!wasArmed) return;
    suppressNextClick();
    const rect = anchorElement?.getBoundingClientRect();
    const anchor = rect
      ? rectToAnchor(rect, startX, startY)
      : rectToAnchor(new DOMRect(0, 0, 1, 1), startX, startY);
    onHold?.(anchor);
  };

  const handlePointerCancel = () => {
    if (!pressRef.current) return;
    resetGesture();
  };

  const handleClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation?.();
  };

  const handleContextMenuCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!isPhoneViewport()) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const actionKind: SwipeActionKind = !dragSide
    ? "next"
    : actionForSide(dragSide) === "next"
      ? "next"
      : playlistId
        ? "remove"
        : "playlist";
  const exposed = Math.min(Math.abs(dragX), 9999);
  const showLabel = exposed > 108;
  const ActionIcon = actionKind === "next" ? ListStart : actionKind === "remove" ? Trash2 : ListPlus;
  const actionLabel =
    actionKind === "next" ? "Play next" : actionKind === "remove" ? "Remove" : "Add to playlist";

  return (
    <>
      <div
        ref={wrapRef}
        className={`shubhu-swipe-row ${className}`}
        style={{ ...style, ...(collapseStyle ?? {}) }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onClickCapture={handleClickCapture}
        onContextMenuCapture={handleContextMenuCapture}
      >
        {dragSide && exposed > 0 ? (
          <div
            className={`shubhu-swipe-underlay ${dragSide === "left" ? "side-right" : "side-left"}`}
            data-action={actionKind}
            aria-hidden="true"
            style={{ width: exposed }}
          >
            <ActionIcon aria-hidden="true" />
            {showLabel ? <span className="shubhu-swipe-label">{actionLabel}</span> : null}
          </div>
        ) : null}
        <div
          className={`shubhu-swipe-content ${phase === "dragging" ? "is-dragging" : ""} ${
            phase === "armed" ? "is-armed" : ""
          }`}
          style={{ transform: dragX !== 0 ? `translateX(${dragX}px)` : undefined }}
        >
          {children}
        </div>
      </div>

      {confirmOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              className="fixed inset-0 z-[300] flex items-center justify-center bg-black/70 p-5 backdrop-blur-sm"
              role="presentation"
              onClick={(event) => {
                if (event.target === event.currentTarget) cancelConfirm();
              }}
            >
              <div
                role="alertdialog"
                aria-modal="true"
                aria-label="Remove from playlist"
                className="w-full max-w-[340px] rounded-2xl border border-white/10 bg-[#111015] p-5 text-white shadow-[0_24px_70px_rgba(0,0,0,0.65)]"
                onClick={(event) => event.stopPropagation()}
              >
                <span className="mb-3 grid h-11 w-11 place-items-center rounded-full bg-rose-500/15 text-rose-400">
                  <Trash2 className="h-5 w-5" aria-hidden="true" />
                </span>
                <h3 className="text-base font-bold text-white">Remove from playlist?</h3>
                <p className="mt-1.5 text-[13px] leading-relaxed text-neutral-400">
                  “{track.title}” will be removed from this playlist.
                </p>
                <label className="mt-4 flex cursor-pointer items-center gap-2.5 text-[13px] font-medium text-neutral-200">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(event) => setRemember(event.target.checked)}
                    className="h-4 w-4 rounded border-white/25 bg-white/5 accent-rose-500"
                  />
                  Remember me
                </label>
                <div className="mt-5 flex gap-2.5">
                  <button
                    type="button"
                    onClick={cancelConfirm}
                    className="flex-1 cursor-pointer rounded-full border border-white/15 bg-white/[0.03] py-2.5 text-sm font-semibold text-neutral-200 transition-colors hover:bg-white/10"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (remember) {
                        try {
                          window.localStorage.setItem(REMEMBER_REMOVE_KEY, "1");
                        } catch {
                          // Storage blocked: removal still proceeds.
                        }
                      }
                      collapseAndRemove();
                    }}
                    className="flex-1 cursor-pointer rounded-full bg-rose-500 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-rose-400"
                  >
                    Confirm
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export default SwipeableRow;
