// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { getRateStore, MemoryRateStore, setRateStore } from "./rate-store.ts";
import { coingeckoBudgetOps, spendUpstream, toncenterBudgetOps, upstreamBudgetOps, upstreamOf } from "./upstream-budget.server.ts";

describe("shared upstream budget", () => {
  afterEach(() => setRateStore(null));
  it("maps hosts to upstreams", () => {
    assert.equal(upstreamOf("https://mainnet.helius-rpc.com/?api-key=x"), "helius");
    assert.equal(upstreamOf("https://devnet.helius-rpc.com/"), "helius");
    assert.equal(upstreamOf("https://lite-api.jup.ag/swap/v1"), "jupiter");
    assert.equal(upstreamOf("https://api.jup.ag"), "jupiter");
    assert.equal(upstreamOf("https://api.devnet.solana.com"), null);
    assert.equal(upstreamOf("https://api.geckoterminal.com/api/v2/x"), "geckoterminal");
  });
  it("one ceiling across all callers of an upstream", async () => {
    setRateStore(new MemoryRateStore());
    process.env.UPSTREAM_JUPITER_PER_MIN = "3";
    assert.equal(await spendUpstream("https://api.jup.ag/a", 2, 1), true);
    assert.equal(await spendUpstream("https://lite-api.jup.ag/b", 1, 2), true);
    assert.equal(await spendUpstream("https://api.jup.ag/c", 1, 3), false);
    assert.equal(await spendUpstream("https://mainnet.helius-rpc.com/", 1, 3), true);
    delete process.env.UPSTREAM_JUPITER_PER_MIN;
  });
  it("hour and day ceilings bound sustained burn (audit C-M4)", async () => {
    const ops = upstreamBudgetOps("helius", 2, {});
    assert.deepEqual(ops.map((o) => o.windowMs), [60_000, 3_600_000, 86_400_000]);
    assert.ok(ops[1]!.limit < ops[0]!.limit * 60); // an hour at the minute ceiling is not allowed
    assert.ok(ops[2]!.limit < ops[0]!.limit * 1440);
    setRateStore(new MemoryRateStore());
    process.env.UPSTREAM_JUPITER_PER_DAY = "3";
    assert.equal(await spendUpstream("https://api.jup.ag/a", 3, 1), true);
    assert.equal(await spendUpstream("https://api.jup.ag/b", 1, 61_000), false); // new minute, day still spent
    delete process.env.UPSTREAM_JUPITER_PER_DAY;
  });
  it("Toncenter is one counter and quotes/reads cannot take send headroom (audit C-M1)", async () => {
    setRateStore(new MemoryRateStore());
    const store = getRateStore();
    const env = { UPSTREAM_TONCENTER_PER_MIN: "90", UPSTREAM_TONCENTER_PER_DAY: "9000" };
    // Optional tier: first third only (30), charged at worst-case quote cost.
    assert.equal((await store.consume(1, toncenterBudgetOps("optional", 27, env))).ok, true);
    assert.equal((await store.consume(2, toncenterBudgetOps("optional", 9, env))).ok, false);
    // Reads may still use up to two thirds (60), then stop.
    assert.equal((await store.consume(3, toncenterBudgetOps("read", 33, env))).ok, true);
    assert.equal((await store.consume(4, toncenterBudgetOps("read", 1, env))).ok, false);
    // Send still has its reserved third.
    assert.equal((await store.consume(5, toncenterBudgetOps("send", 30, env))).ok, true);
    assert.equal((await store.consume(6, toncenterBudgetOps("send", 1, env))).ok, false);
    // A new minute does not reset the day counter.
    assert.equal((await store.consume(61_000, toncenterBudgetOps("send", 90, env))).ok, true);
    assert.ok(toncenterBudgetOps("send", 1, env)[1]!.limit < 90 * 1440);
  });
  it("CoinGecko routes share one hour/day counter at real call cost (audit M3)", async () => {
    const store = new MemoryRateStore();
    const env = { UPSTREAM_COINGECKO_PER_HOUR: "1000", UPSTREAM_COINGECKO_PER_DAY: "40" };
    assert.equal((await store.consume(1, coingeckoBudgetOps(36, "pro", env))).ok, true); // Radar
    assert.equal((await store.consume(2, coingeckoBudgetOps(4, "pro", env))).ok, true); // Token Check
    assert.equal((await store.consume(3, coingeckoBudgetOps(1, "pro", env))).ok, false); // graph cannot switch routes around it
    assert.deepEqual(coingeckoBudgetOps(1, "demo", {}).map((o) => o.limit), [300, 600]);
    assert.deepEqual(upstreamBudgetOps("geckoterminal", 1, {}).map((o) => o.limit), [180, 3_000, 30_000]);
  });
});
