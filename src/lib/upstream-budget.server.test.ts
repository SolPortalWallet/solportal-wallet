// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, setRateStore } from "./rate-store.ts";
import { spendUpstream, upstreamOf } from "./upstream-budget.server.ts";

describe("shared upstream budget", () => {
  afterEach(() => setRateStore(null));
  it("maps hosts to upstreams", () => {
    assert.equal(upstreamOf("https://mainnet.helius-rpc.com/?api-key=x"), "helius");
    assert.equal(upstreamOf("https://devnet.helius-rpc.com/"), "helius");
    assert.equal(upstreamOf("https://lite-api.jup.ag/swap/v1"), "jupiter");
    assert.equal(upstreamOf("https://api.jup.ag"), "jupiter");
    assert.equal(upstreamOf("https://api.devnet.solana.com"), null);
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
});
