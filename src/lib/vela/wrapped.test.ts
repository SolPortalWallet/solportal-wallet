// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeYearStats } from "@/lib/vela/xray";
import { monthName, wrappedHeadline, fmtDust } from "@/lib/vela/wrapped";

const t = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const NOW = Date.parse("2026-12-04T12:00:00Z");

test("year stats count only this calendar year (UTC)", () => {
  const sigs = [
    { signature: "a", blockTime: t("2026-11-02T10:00:00Z") },
    { signature: "b", blockTime: t("2026-11-02T11:00:00Z") },
    { signature: "c", blockTime: t("2026-03-15T09:00:00Z") },
    { signature: "d", blockTime: t("2025-12-31T23:59:00Z") },
    { signature: "e", blockTime: null },
  ];
  const y = computeYearStats(sigs, 1000, NOW);
  assert.equal(y.year, 2026);
  assert.equal(y.txs, 3);
  assert.equal(y.activeDays, 2);
  assert.deepEqual(y.busiestMonth, { month: "2026-11", count: 2 });
  assert.equal(y.capped, false);
});

test("year stats flag a capped scan that never left this year", () => {
  const sigs = Array.from({ length: 5 }, (_, i) => ({ signature: String(i), blockTime: t(`2026-06-0${i + 1}T00:00:00Z`) }));
  assert.equal(computeYearStats(sigs, 5, NOW).capped, true);
  const withOld = [...sigs.slice(0, 4), { signature: "x", blockTime: t("2025-06-01T00:00:00Z") }];
  assert.equal(computeYearStats(withOld, 5, NOW).capped, false);
});

test("wrapped helpers", () => {
  assert.equal(monthName("2026-11"), "November");
  assert.equal(wrappedHeadline(0, 0, false), "A quiet year on-chain.");
  assert.equal(wrappedHeadline(1200, 250, true), "On-chain 250+ days. A true degen.");
  assert.equal(fmtDust(0), "0 SOL");
  assert.equal(fmtDust(0.0203928), "0.020 SOL");
});
