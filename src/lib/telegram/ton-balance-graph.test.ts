// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { balanceChange, formatUsd, graphCoords, parseBalanceHistory } from "./ton-balance-graph.ts";

describe("ton balance graph helpers", () => {
  it("strictly parses our API", () => {
    const ok = { range: "1w", status: "ok", points: [{ t: 1, v: 0 }, { t: 2, v: 5 }], at: 3, priceAt: 2 };
    assert.deepEqual(parseBalanceHistory(ok, "1w"), ok);
    assert.equal(parseBalanceHistory({ ...ok, points: [{ t: 2, v: 1 }, { t: 1, v: 1 }] }, "1w"), null);
    assert.equal(parseBalanceHistory({ ...ok, points: [{ t: 1, v: -1 }, { t: 2, v: 1 }] }, "1w"), null);
    assert.equal(parseBalanceHistory(ok, "1d"), null);
  });
  it("never makes a percent from zero", () => {
    assert.deepEqual(balanceChange([{ t: 1, v: 0 }, { t: 2, v: 5 }]), { dollars: 5, pct: null });
    assert.deepEqual(balanceChange([{ t: 1, v: 10 }, { t: 2, v: 15 }]), { dollars: 5, pct: 50 });
  });
  it("flat and USD", () => {
    assert.deepEqual(graphCoords([{ t: 1, v: 0 }, { t: 3, v: 0 }]), [[0, 48], [320, 48]]);
    assert.equal(formatUsd(0), "$0.00");
  });
});
