// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHECK_RING_BOTTOM_GAP,
  CHECK_RING_R,
  MEDAL_CX,
  MEDAL_CY,
  arcPath,
  checkSegments,
  medalGradeColor,
  medalTarget,
  ringPoint,
} from "@/components/vela/xray-medal";

test("one segment per check, in order, never crossing the bottom gap", () => {
  for (const n of [1, 2, 3, 4, 5]) {
    const segs = checkSegments(n);
    assert.equal(segs.length, n);
    const lo = 180 + CHECK_RING_BOTTOM_GAP / 2;
    const hi = 180 - CHECK_RING_BOTTOM_GAP / 2 + 360;
    for (let i = 0; i < n; i++) {
      const s = segs[i];
      assert.ok(s.start >= lo - 1e-9 && s.end <= hi + 1e-9, `n=${n} seg ${i} inside the sweep`);
      assert.ok(s.end > s.start);
      if (i > 0) assert.ok(s.start > segs[i - 1].end, "segments do not overlap");
    }
  }
  assert.deepEqual(checkSegments(0), []);
});

test("three checks: the middle segment is centred at 12 o'clock", () => {
  const [, mid] = checkSegments(3);
  assert.ok(Math.abs((mid.mid % 360) - 0) < 1e-6 || Math.abs((mid.mid % 360) - 360) < 1e-6);
});

test("ring geometry sits on the medal centre", () => {
  const top = ringPoint(0);
  assert.ok(
    Math.abs(top.x - MEDAL_CX) < 1e-6 && Math.abs(top.y - (MEDAL_CY - CHECK_RING_R)) < 1e-6,
  );
  assert.match(arcPath(200, 300), /^M [\d.]+ [\d.]+ A /);
});

test("coin tone: gold for A/B, low grades never softened, unknown stays brand gold", () => {
  assert.equal(medalGradeColor("A+"), "#f6dea2");
  assert.equal(medalGradeColor("A"), "#e8c37c");
  assert.equal(medalGradeColor("B"), "#e0b86a");
  assert.equal(medalGradeColor("C"), "#f0a34e");
  assert.equal(medalGradeColor("D"), "#ff8a4a");
  assert.equal(medalGradeColor("F"), "#ff6b4a");
  assert.equal(medalGradeColor("?"), "#e0b86a");
  for (const g of ["A+", "A", "B", "C", "D", "F"]) assert.notEqual(medalGradeColor(g), "#14f195", g);
});

test("medal target is the exact real score inside the printed 0-100", () => {
  assert.equal(medalTarget(100), 100);
  assert.equal(medalTarget(95), 95);
  assert.equal(medalTarget(25), 25);
  assert.equal(medalTarget(0), 0);
  assert.equal(medalTarget(87.6), 88);
  assert.equal(medalTarget(140), 100);
  assert.equal(medalTarget(-5), 0);
  assert.equal(medalTarget(Number.NaN), 0);
});
