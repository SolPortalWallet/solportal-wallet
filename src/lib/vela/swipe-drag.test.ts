// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSwipeDrag, type SwipeDragOptions } from "@/lib/vela/swipe-drag";

/** A slider harness: manual animation frames, recorded paints, and a "parent" that re-renders with new props. */
function harness(travel = 200) {
  const frames: (() => void)[] = [];
  const paints: { p: number; animate: boolean }[] = [];
  const drags: boolean[] = [];
  let confirms = 0;
  let renders = 0;
  const props = (disabled = false): SwipeDragOptions => {
    renders += 1;
    const tag = renders;
    return {
      disabled,
      measureTravel: () => travel,
      paint: (p, animate) => paints.push({ p, animate }),
      // A fresh closure on every render, like the inline onConfirm the sheets pass.
      onConfirm: () => {
        confirms += 1;
        void tag;
      },
      onDragChange: (d) => drags.push(d),
      schedule: (cb) => frames.push(cb),
      unschedule: () => {},
    };
  };
  const drag = createSwipeDrag(props());
  const flush = () => frames.splice(0).forEach((f) => f());
  return { drag, props, paints, drags, flush, confirms: () => confirms };
}

test("swipe: parent re-renders with new props mid-drag keep the position and don't fire", () => {
  const h = harness(200);
  assert.equal(h.drag.down(1, 100), true);
  h.drag.move(1, 200); // 50%
  h.flush();
  assert.equal(h.drag.progress, 0.5);
  // The quote countdown / balance polling re-render the sheet ten times while the finger is down.
  for (let i = 0; i < 10; i++) h.drag.update(h.props(false));
  assert.equal(h.drag.dragging, true);
  assert.equal(h.drag.progress, 0.5);
  assert.equal(h.confirms(), 0);
  assert.ok(!h.paints.some((x) => x.p === 0 && x.animate), "no snap-back while the finger is down");
  h.drag.move(1, 260); // 80%
  h.flush();
  assert.equal(h.drag.progress, 0.8);
  h.drag.up(1, 260);
  assert.equal(h.confirms(), 0, "80% snaps back");
  assert.deepEqual(h.paints.at(-1), { p: 0, animate: true });
  assert.deepEqual(h.drags, [true, false]);
});

test("swipe: fires exactly once at >= 90%", () => {
  const h = harness(200);
  h.drag.down(7, 10);
  h.drag.move(7, 100);
  h.drag.move(7, 189); // 89.5%
  h.flush();
  h.drag.up(7, 189);
  assert.equal(h.confirms(), 0);
  h.drag.down(7, 10);
  h.drag.update(h.props(false));
  h.drag.move(7, 190); // 90%
  h.flush();
  h.drag.up(7, 190);
  assert.equal(h.confirms(), 1);
  assert.equal(h.drag.fired, true);
  // Further swipes, keyboard confirms and re-renders never fire again.
  assert.equal(h.drag.down(7, 10), false);
  h.drag.up(7, 400);
  assert.equal(h.drag.confirm(), false);
  h.drag.update(h.props(false));
  assert.equal(h.confirms(), 1);
});

test("swipe: only one animation frame per burst of moves; other pointers are ignored", () => {
  const h = harness(100);
  h.drag.down(1, 0);
  for (let x = 1; x <= 50; x++) h.drag.move(1, x);
  h.drag.move(2, 99); // a second finger
  const before = h.paints.length;
  h.flush();
  assert.equal(h.paints.length, before + 1);
  assert.equal(h.drag.progress, 0.5);
  h.drag.up(2, 100);
  assert.equal(h.drag.dragging, true);
});

test("swipe: pointercancel and disabled states never fire", () => {
  const h = harness(100);
  h.drag.down(1, 0);
  h.drag.move(1, 100);
  h.flush();
  h.drag.cancel(1);
  assert.equal(h.confirms(), 0);
  assert.deepEqual(h.paints.at(-1), { p: 0, animate: true });
  // Simulation now fails mid-drag: the drag is dropped and the release does nothing.
  h.drag.down(1, 0);
  h.drag.update(h.props(true));
  assert.equal(h.drag.dragging, false);
  h.drag.up(1, 100);
  assert.equal(h.confirms(), 0);
  // Disabled from the start (over the cap): no drag, no keyboard confirm.
  assert.equal(h.drag.down(1, 0), false);
  assert.equal(h.drag.confirm(), false);
  // Enabled again: Enter / Space confirms once.
  h.drag.update(h.props(false));
  assert.equal(h.drag.confirm(), true);
  assert.equal(h.drag.confirm(), false);
  assert.equal(h.confirms(), 1);
});

test("swipe: release reads the final position even before its frame painted", () => {
  const h = harness(100);
  h.drag.down(1, 0);
  h.drag.move(1, 95);
  h.drag.up(1, 95); // no flush: the frame never ran
  assert.equal(h.confirms(), 1);
});
