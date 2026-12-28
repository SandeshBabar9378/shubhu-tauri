export type SwipeAxis = "pending" | "horizontal" | "vertical";

const SLOP = 8;
const AXIS_RATIO = 1.25;
const SWIPE_DISTANCE = 55;
const FLICK_DISTANCE = 24;
const FLICK_SPEED = 0.55;

/** Once scrolling wins the gesture, a later horizontal movement cannot claim it. */
export function lockSwipeAxis(axis: SwipeAxis, dx: number, dy: number): SwipeAxis {
  if (axis !== "pending") return axis;
  const x = Math.abs(dx);
  const y = Math.abs(dy);
  if (x < SLOP && y < SLOP) return "pending";
  if (y >= x) return "vertical";
  return x >= y * AXIS_RATIO ? "horizontal" : "pending";
}

export function movedBeyondTap(dx: number, dy: number): boolean {
  return Math.max(Math.abs(dx), Math.abs(dy)) >= SLOP;
}

/** Distance handles a deliberate drag. A shorter flick must still be moving
 * in the direction of travel at release. */
export function swipeDirection(axis: SwipeAxis, dx: number, dy: number, velocity: number): "next" | "previous" | null {
  const distance = Math.abs(dx);
  if (axis !== "horizontal" || distance < Math.abs(dy) * AXIS_RATIO) return null;
  if (distance >= SWIPE_DISTANCE || (distance >= FLICK_DISTANCE && Math.sign(dx) * velocity >= FLICK_SPEED)) {
    return dx < 0 ? "next" : "previous";
  }
  return null;
}
