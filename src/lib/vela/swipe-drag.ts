// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { swipeConfirms, swipeProgress } from "@/lib/vela/mainnet-core";

/**
 * Framework-free drag state for SwipeToConfirm. It lives in a ref for the life of the slider, so
 * parent re-renders (the 1 s quote countdown, balance polling, new callback props) can't reset the
 * thumb mid-drag. Positions are painted through `paint` on the next animation frame; nothing here
 * reads layout during a move (the travel is measured once, at pointer-down).
 */
export type SwipeDragOptions = {
  /** Pixels the thumb can travel, measured at pointer-down only. */
  measureTravel: () => number;
  /** Writes the position (0..1). `animate` = snap with a transition, otherwise follow the finger. */
  paint: (progress: number, animate: boolean) => void;
  /** Called once, on release at or past the threshold (or keyboard confirm). */
  onConfirm: () => void;
  disabled: boolean;
  /** Dragging started or ended (lets a parent hold a quote steady while the finger is down). */
  onDragChange?: (dragging: boolean) => void;
  /** Crossed the threshold during the drag (haptic tick where supported). */
  onArmed?: () => void;
  schedule?: (cb: () => void) => number;
  unschedule?: (handle: number) => void;
};

export type SwipeDrag = ReturnType<typeof createSwipeDrag>;

export function createSwipeDrag(initial: SwipeDragOptions) {
  let opts = initial;
  let active: { id: number; startX: number; travel: number } | null = null;
  let latestX = 0;
  let progress = 0;
  let frame: number | null = null;
  let fired = false;
  let armed = false;

  const schedule = (cb: () => void) =>
    (opts.schedule ?? ((f: () => void) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(f) : (f(), 0))))(cb);
  const unschedule = (h: number) =>
    (opts.unschedule ?? ((x: number) => (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame(x) : undefined)))(h);

  function compute(x: number): number {
    if (!active) return progress;
    return swipeProgress(x - active.startX, active.travel, 0);
  }

  function flush() {
    frame = null;
    if (!active) return;
    progress = compute(latestX);
    opts.paint(progress, false);
    const nowArmed = swipeConfirms(progress);
    if (nowArmed && !armed) opts.onArmed?.();
    armed = nowArmed;
  }

  function endDrag() {
    if (frame !== null) {
      unschedule(frame);
      frame = null;
    }
    active = null;
    armed = false;
    opts.onDragChange?.(false);
  }

  function fire(): boolean {
    if (fired || opts.disabled) return false;
    fired = true;
    progress = 1;
    opts.paint(1, true);
    opts.onConfirm();
    return true;
  }

  return {
    /** New props from a re-render: keeps the drag and position as they are. */
    update(next: SwipeDragOptions) {
      const wasDisabled = opts.disabled;
      opts = next;
      // Became unusable mid-drag (e.g. simulation now fails): drop the drag, never fire.
      if (next.disabled && !wasDisabled && active && !fired) {
        endDrag();
        progress = 0;
        opts.paint(0, true);
      }
    },
    down(id: number, x: number): boolean {
      if (fired || opts.disabled || active) return false;
      active = { id, startX: x, travel: opts.measureTravel() };
      latestX = x;
      armed = false;
      opts.onDragChange?.(true);
      return true;
    },
    move(id: number, x: number) {
      if (!active || active.id !== id) return;
      latestX = x;
      if (frame === null) frame = schedule(flush);
    },
    up(id: number, x: number) {
      if (!active || active.id !== id) return;
      latestX = x;
      const p = compute(x);
      endDrag();
      if (swipeConfirms(p) && fire()) return;
      progress = 0;
      opts.paint(0, true);
    },
    cancel(id: number) {
      if (!active || active.id !== id) return;
      endDrag();
      if (fired) return;
      progress = 0;
      opts.paint(0, true);
    },
    /** Keyboard / screen-reader confirm. */
    confirm: () => fire(),
    get dragging() {
      return active !== null;
    },
    get fired() {
      return fired;
    },
    get progress() {
      return progress;
    },
    dispose() {
      if (frame !== null) unschedule(frame);
      frame = null;
      active = null;
    },
  };
}
