// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ComputeBudgetProgram } from "@solana/web3.js";
import {
  assertPriorityWithinCap,
  maxPriorityLamports,
  MAX_COMPUTE_UNITS,
  percentile,
  pickPriorityMicroLamports,
  priorityLamports,
  readComputeBudget,
  SEND_PRIORITY_FLOOR_MICRO_LAMPORTS,
  SEND_PRIORITY_MAX_LAMPORTS,
  SEND_PRIORITY_MAX_MICRO_LAMPORTS,
  sizeComputeUnits,
  SWAP_PRIORITY_GUARD_LAMPORTS,
  SWAP_PRIORITY_MAX_LAMPORTS,
} from "@/lib/vela/priority-fee";

const cb = (...ixs: ReturnType<typeof ComputeBudgetProgram.setComputeUnitLimit>[]) =>
  readComputeBudget(ixs.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data })));

test("priority: percentile pick with floor, per-unit cap and total cap", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 0.75), 4);
  assert.equal(percentile([], 0.75), 0);
  // quiet network → floor
  assert.equal(pickPriorityMicroLamports([0, 0, 0], 500), SEND_PRIORITY_FLOOR_MICRO_LAMPORTS);
  // normal → the 75th percentile
  assert.equal(pickPriorityMicroLamports([10_000, 50_000, 80_000, 120_000], 500), 80_000);
  // spike → per-unit cap
  assert.equal(pickPriorityMicroLamports([90_000_000], 500), SEND_PRIORITY_MAX_MICRO_LAMPORTS);
  // big limit → total cap wins: never more than SEND_PRIORITY_MAX_LAMPORTS in total
  const units = 155_000;
  const price = pickPriorityMicroLamports([90_000_000], units);
  assert.ok(priorityLamports(units, price) <= SEND_PRIORITY_MAX_LAMPORTS);
  assert.ok(SEND_PRIORITY_MAX_LAMPORTS <= 50_000);
});

test("priority: compute limit sized from simulation", () => {
  assert.equal(sizeComputeUnits(450, 3_000), 1_540);
  assert.equal(sizeComputeUnits(null, 3_000), 3_000);
  assert.equal(sizeComputeUnits(0, 3_000), 3_000);
  assert.equal(sizeComputeUnits(1_390_000, 3_000), MAX_COMPUTE_UNITS);
});

test("priority cap: reads the compute budget in the bytes and refuses anything over the cap", () => {
  const ok = cb(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 500_000 }));
  assert.deepEqual(ok, { unitLimit: 400_000, microLamports: 500_000, unknown: false });
  assert.equal(maxPriorityLamports(ok), 200_000);
  assert.doesNotThrow(() => assertPriorityWithinCap(ok, SWAP_PRIORITY_GUARD_LAMPORTS));

  const over = cb(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 600_000 }));
  assert.throws(() => assertPriorityWithinCap(over, SWAP_PRIORITY_GUARD_LAMPORTS), /Priority fee too high/);

  // no limit set → worst case 1.4M units
  const noLimit = cb(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 200_000 }));
  assert.equal(maxPriorityLamports(noLimit), 280_000);
  assert.throws(() => assertPriorityWithinCap(noLimit, SWAP_PRIORITY_GUARD_LAMPORTS));

  // swap cap is ~0.0002 SOL, guard only adds rounding slack
  assert.equal(SWAP_PRIORITY_MAX_LAMPORTS, 200_000);
  assert.ok(SWAP_PRIORITY_GUARD_LAMPORTS - SWAP_PRIORITY_MAX_LAMPORTS <= 1_000);
  assert.equal(maxPriorityLamports(cb()), 0);
});
