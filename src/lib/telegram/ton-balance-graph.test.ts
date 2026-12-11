// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { balanceChange, describeBalanceChange, formatUsd, graphCoords, parseBalanceHistory } from "./ton-balance-graph.ts";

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
    // Solana card digits: cents, except sub-cent values.
    assert.equal(formatUsd(0.3456), "$0.35");
    assert.equal(formatUsd(0.0034), "$0.0034");
  });
  it("change line mirrors the Solana card, YTD included", () => {
    const pts = (a: number, b: number) => [{ t: 1, v: a }, { t: 2, v: b }];
    assert.deepEqual(describeBalanceChange(pts(0.4, 0.37), "1d"), { text: "−$0.03 (−7.50%) today", up: false });
    assert.deepEqual(describeBalanceChange(pts(10, 15), "1w"), { text: "+$5.00 (+50.00%) past week", up: true });
    assert.deepEqual(describeBalanceChange(pts(10, 5), "1m"), { text: "−$5.00 (−50.00%) past month", up: false });
    assert.deepEqual(describeBalanceChange(pts(10, 15), "ytd"), { text: "+$5.00 (+50.00%) year to date", up: true });
    // From zero there is a dollar change but never a percent.
    assert.deepEqual(describeBalanceChange(pts(0, 5), "1m"), { text: "+$5.00 past month", up: true });
    // Flat, empty and sub-cent moves are a plain neutral $0.00, no fake percent.
    assert.deepEqual(describeBalanceChange(pts(0, 0), "ytd"), { text: "$0.00 year to date", up: null });
    assert.deepEqual(describeBalanceChange(pts(5, 5), "1d"), { text: "$0.00 today", up: null });
    assert.deepEqual(describeBalanceChange(pts(1, 1.00001), "1d"), { text: "$0.00 today", up: null });
    assert.equal(describeBalanceChange([{ t: 1, v: 5 }], "1d"), null);
  });
  it("graph is drawn inside the balance card, and refresh always retries", () => {
    const home = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    const graph = readFileSync(new URL("../../components/vela/ton-balance-graph.tsx", import.meta.url), "utf8");
    // The card's own chart slot (skin theme and all), not a separate box below it.
    assert.match(home, /chart=\{\(theme\) => <TonBalanceChart graph=\{graph\} theme=\{theme\} \/>\}/);
    assert.doesNotMatch(home, /<TonBalanceGraph/);
    assert.match(home, /label="TON · real TON · sends are final"/);
    // Refresh is part of the fetch key: a failure or too_many answer is recorded
    // under its own refresh only, so tapping refresh fetches again.
    assert.match(graph, /const key = `\$\{address\}\|\$\{refreshKey\}\|\$\{range\}`/);
    assert.match(home, /useTonBalanceGraph\(ton, String\(refresh\)\)/);
    // Ranges stay 1D/1W/1M/YTD; nothing is stored.
    assert.match(graph, /ytd: "YTD"/);
    assert.doesNotMatch(graph, /localStorage|sessionStorage/);
  });
});
