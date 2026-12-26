"use client";

import { useCallback, useRef } from "react";

const LONG_PRESS_MS = 480;
const MOVE_TOLERANCE = 10;

/** Screen rectangle of the card that was held, used to anchor its menu. */
export interface LongPressAnchor {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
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

/**
 * Tap-and-hold detector for phone cards. Returns a `bind(value)` helper that
 * spreads pointer handlers onto a button. A hold fires `onLongPress(value,
 * anchor)` after ~0.5s, a scroll cancels it, and the click that follows the
 * hold is swallowed so the card does not also open or start playback.
 */
export function useLongPress<T>(
  onLongPress: (value: T, anchor: LongPressAnchor) => void,
) {
  const callbackRef = useRef(onLongPress);
  callbackRef.current = onLongPress;
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const valueRef = useRef<T | null>(null);
  const elementRef = useRef<HTMLElement | null>(null);
  const firedRef = useRef(false);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
  }, []);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      firedRef.current = false;
      cancel();
      startRef.current = { x: event.clientX, y: event.clientY };
      elementRef.current = event.currentTarget;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const start = startRef.current ?? { x: 0, y: 0 };
        startRef.current = null;
        const element = elementRef.current;
        const anchor = element
          ? rectToAnchor(element.getBoundingClientRect(), start.x, start.y)
          : {
              top: start.y,
              bottom: start.y,
              left: start.x,
              right: start.x,
              width: 0,
              height: 0,
              centerX: start.x,
              centerY: start.y,
            };
        firedRef.current = true;
        callbackRef.current(valueRef.current as T, anchor);
      }, LONG_PRESS_MS);
    },
    [cancel],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!startRef.current) return;
      const dx = event.clientX - startRef.current.x;
      const dy = event.clientY - startRef.current.y;
      if (Math.hypot(dx, dy) > MOVE_TOLERANCE) cancel();
    },
    [cancel],
  );

  const handleClickCapture = useCallback((event: React.MouseEvent<HTMLElement>) => {
    if (!firedRef.current) return;
    firedRef.current = false;
    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation?.();
  }, []);

  const handleContextMenu = useCallback((event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
  }, []);

  return useCallback(
    (value: T) => ({
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
        valueRef.current = value;
        handlePointerDown(event);
      },
      onPointerMove: handlePointerMove,
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
      onClickCapture: handleClickCapture,
      onContextMenu: handleContextMenu,
    }),
    [cancel, handleClickCapture, handleContextMenu, handlePointerMove, handlePointerDown],
  );
}
