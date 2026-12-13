// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { BALANCE_RANGES, balanceChange, balanceGraphPlan, describeBalanceChange, fetchBalanceHistory, formatUsd, graphCoords, parseBalanceHistory, type BalanceHistoryReply, type BalanceRange } from "./ton-balance-graph.ts";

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

  it("new wallet: every pill reuses the day, no fetch, change still says today", () => {
    const reply = (range: BalanceRange, extra: Partial<BalanceHistoryReply> = {}): BalanceHistoryReply => ({
      range, status: "ok", points: [{ t: 1, v: 10 }, { t: 2, v: 15 }], at: 3, priceAt: 2, ...extra,
    });
    const day = reply("1d", { newWallet: true });
    const cache = { "A|1|1d": day };
    for (const range of BALANCE_RANGES) {
      const plan = balanceGraphPlan(cache, {}, "A", "1", range);
      assert.equal(plan.reply, day, range);
      assert.equal(plan.fetchRange, null, range); // no extra upstream call per tap
      assert.equal(plan.shownRange, "1d", range);
      // Never a day change dressed as past week/month or year to date.
      assert.equal(describeBalanceChange(plan.reply!.points, plan.shownRange)!.text, "+$5.00 (+50.00%) today");
    }
    // Empty new wallet the same: real flat $0 everywhere, plainly today.
    const empty = reply("1d", { status: "empty", points: [{ t: 1, v: 0 }, { t: 2, v: 0 }], priceAt: null, newWallet: true });
    const plan = balanceGraphPlan({ "A|1|1d": empty }, {}, "A", "1", "ytd");
    assert.equal(plan.fetchRange, null);
    assert.equal(describeBalanceChange(plan.reply!.points, plan.shownRange)!.text, "$0.00 today");
    // The flag only ever parses on a successful day answer.
    assert.deepEqual(parseBalanceHistory(day, "1d"), day);
    assert.equal(parseBalanceHistory({ ...reply("1m"), newWallet: true }, "1m"), null);
    assert.equal(parseBalanceHistory({ ...reply("1d", { status: "unavailable", points: [] }), newWallet: true }, "1d"), null);
    assert.equal(parseBalanceHistory({ ...reply("1d"), newWallet: "yes" }, "1d"), null);
  });

  it("older wallet: day first, real ranges, loaded ranges never refetched, refresh retries", () => {
    const reply = (range: BalanceRange, extra: Partial<BalanceHistoryReply> = {}): BalanceHistoryReply => ({
      range, status: "ok", points: [{ t: 1, v: 10 }, { t: 2, v: 15 }], at: 3, priceAt: 2, ...extra,
    });
    // Tapping 1M before anything loads fetches the day, not the month: the
    // day answer is what decides whether the month needs a fetch at all.
    assert.equal(balanceGraphPlan({}, {}, "A", "1", "1m").fetchRange, "1d");
    // Older day in: the month is its own real fetch, shown as the month.
    const cache: Record<string, BalanceHistoryReply | undefined> = { "A|1|1d": reply("1d") };
    const month = balanceGraphPlan(cache, {}, "A", "1", "1m");
    assert.equal(month.fetchRange, "1m");
    assert.equal(month.shownRange, "1m");
    // Loaded, it is kept in component state: tapping away and back refetches nothing.
    cache["A|1|1m"] = reply("1m");
    assert.equal(balanceGraphPlan(cache, {}, "A", "1", "1d").fetchRange, null);
    assert.equal(balanceGraphPlan(cache, {}, "A", "1", "1m").fetchRange, null);
    assert.equal(balanceGraphPlan(cache, {}, "A", "1", "1m").reply!.range, "1m");
    // A failed range stays failed under this refresh; refresh starts over.
    const failed = { "A|1|1w": true };
    assert.deepEqual(
      (({ fetchRange, failed: f }) => ({ fetchRange, f }))(balanceGraphPlan(cache, failed, "A", "1", "1w")),
      { fetchRange: null, f: true },
    );
    assert.equal(balanceGraphPlan(cache, failed, "A", "2", "1w").fetchRange, "1d"); // refresh: day first again
    assert.equal(balanceGraphPlan({ ...cache, "A|2|1d": reply("1d") }, failed, "A", "2", "1w").fetchRange, "1w");
    // Another wallet never borrows this one's answers or new-wallet proof.
    const young = { "A|1|1d": reply("1d", { newWallet: true }) };
    assert.equal(balanceGraphPlan(young, {}, "B", "1", "1m").fetchRange, "1d");
    // A day that failed or answered unavailable proves nothing: other pills
    // may still try their own real fetch.
    assert.equal(balanceGraphPlan({}, { "A|1|1d": true }, "A", "1", "1w").fetchRange, "1w");
    const down = { "A|1|1d": reply("1d", { status: "unavailable", points: [], priceAt: null }) };
    assert.equal(balanceGraphPlan(down, {}, "A", "1", "1w").fetchRange, "1w");
    assert.equal(balanceGraphPlan(down, {}, "A", "1", "1d").reply!.status, "unavailable");
  });

  it("graph is drawn inside the balance card, and refresh always retries", () => {
    const home = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    const graph = readFileSync(new URL("../../components/vela/ton-balance-graph.tsx", import.meta.url), "utf8");
    // The card's own chart slot (skin theme and all), not a separate box below it.
    assert.match(home, /chart=\{\(theme\) => <TonBalanceChart graph=\{graph\} theme=\{theme\} \/>\}/);
    assert.doesNotMatch(home, /<TonBalanceGraph/);
    assert.match(home, /label="TON · real GRAM · sends are final"/);
    // Refresh is part of the fetch key: a failure or too_many answer is recorded
    // under its own refresh only, so tapping refresh fetches again.
    assert.match(graph, /balanceGraphPlan\(cache, failed, address, key, range\)/);
    assert.match(graph, /const fetchKey = address && fetchRange \? `\$\{address\}\|\$\{key\}\|\$\{fetchRange\}` : null/);
    // Wording, aria and scrub labels read the shown series, not the pill tapped.
    assert.match(graph, /describeBalanceChange\(points, shownRange\)/);
    assert.match(graph, /label\(shown\.t, shownRange\)/);
    assert.match(home, /useTonBalanceGraph\(ton, String\(refresh\), firstReadsSettled \|\| graphGateTimedOut === key\)/);
    // Sequenced, not fixed delays (phone, 2026-12-13: 0 GRAM loaded, graph
    // unavailable): pacing is per server request, so the graph waits for
    // balance/history/USDT to settle (bounded), and jettons wait for the
    // graph, latched per refresh so a pill fetch never aborts them.
    assert.match(home, /const firstReadsSettled = bal !== undefined && txs !== undefined && usdtWallet !== undefined/);
    assert.match(home, /setTimeout\(\(\) => setGraphGateTimedOut\(k\), 8_000\)/);
    assert.match(home, /if \(ton && graph\.status !== "loading"\) setGraphSettledKey\(key\)/);
    assert.match(home, /useTonJettons\(ton, String\(refresh\), graphSettledKey === key\)/);
    assert.match(graph, /if \(!address \|\| !fetchRange \|\| !fetchKey \|\| !ready\) return/);
    assert.match(graph, /\}, \[fetchKey, ready\]\)/);
    assert.doesNotMatch(graph, /1_200/);
    const jettons = readFileSync(new URL("../../components/vela/ton-jettons-section.tsx", import.meta.url), "utf8");
    assert.match(jettons, /if \(!address \|\| !ready\) return/);
    assert.doesNotMatch(jettons, /3_500/);
    // A retry is a new attempt key, and the unavailable card offers it.
    assert.match(graph, /const key = `\$\{refreshKey\}#\$\{attempt\}`/);
    assert.match(graph, /onClick=\{retry\}/);
    assert.match(graph, /fetchBalanceHistory\(address, fetchRange/);
    // Ranges stay 1D/1W/1M/YTD; nothing is stored.
    assert.match(graph, /ytd: "YTD"/);
    assert.doesNotMatch(graph, /localStorage|sessionStorage/);
  });

  it("history fetch times out to null, never endless loading", async () => {
    // A connection that never answers (the phone sat over a minute): the
    // hard timeout aborts it and the card can say unavailable + retry.
    const hang = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch;
    const began = Date.now();
    assert.equal(await fetchBalanceHistory("A", "1d", { fetch: hang, timeoutMs: 30 }), null);
    assert.ok(Date.now() - began < 1_000);
    // Non-OK, bad body and a good answer.
    const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
    assert.equal(await fetchBalanceHistory("A", "1d", { fetch: reply({}, 504) }), null);
    assert.equal(await fetchBalanceHistory("A", "1d", { fetch: reply({ nope: true }) }), null);
    const empty = { range: "1d", status: "empty", points: [{ t: 1, v: 0 }, { t: 2, v: 0 }], at: 3, priceAt: null, newWallet: true };
    assert.deepEqual(await fetchBalanceHistory("A", "1d", { fetch: reply(empty) }), empty);
  });
});
