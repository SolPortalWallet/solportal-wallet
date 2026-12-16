// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { marketBalanceStatus } from "./market-balance-status.ts";

const A = "11111111111111111111111111111111";
const base = { ready: true, walletNetwork: "mainnet", address: A, watching: false, unlocked: true, solanaInView: true,
  holdings: { address: A, solLamports: 1 as number | null, tokensComplete: true, loading: false, error: null as string | null } };
const withH = (h: Partial<typeof base.holdings>) => ({ ...base, holdings: { ...base.holdings, ...h } });

describe("Market balance status", () => {
  it("names locked, error (retry) and incomplete, never a zero", () => {
    assert.deepEqual(marketBalanceStatus({ ...base, unlocked: false })?.kind, "locked");
    const err = marketBalanceStatus(withH({ error: "rpc" })); assert.equal(err?.kind, "error"); assert.equal(err?.retry, true);
    const inc = marketBalanceStatus(withH({ tokensComplete: false })); assert.equal(inc?.kind, "incomplete"); assert.match(inc!.text, /unread, not 0/);
  });
  it("silent for loading, complete, sandbox, watch, not-ready, off-Solana, no address", () => {
    for (const w of [withH({ loading: true, error: "stale" }), base, { ...base, walletNetwork: "sandbox" },
      { ...base, watching: true }, { ...base, ready: false }, { ...base, solanaInView: false },
      { ...base, address: null }, { ...base, holdings: null }, withH({ solLamports: null, tokensComplete: false })])
      assert.equal(marketBalanceStatus(w), null);
  });
  it("another wallet's error or incomplete read never blames this one; error beats incomplete", () => {
    assert.equal(marketBalanceStatus(withH({ address: "other", error: "x", tokensComplete: false })), null);
    assert.equal(marketBalanceStatus(withH({ error: "x", tokensComplete: false }))?.kind, "error");
    // Locked wins even with a stale bound error: nothing was read this mount.
    assert.equal(marketBalanceStatus({ ...withH({ error: "x" }), unlocked: false })?.kind, "locked");
  });
});

describe("marketBalanceTone", () => {
  it("gold only on a held coin; true zero and unread stay muted", async () => {
    const { marketBalanceTone } = await import("./market-balance-status.ts");
    assert.match(marketBalanceTone({ amountText: "1.5", symbol: "SOL" }), /#e0b86a/);
    assert.equal(marketBalanceTone({ amountText: "0", symbol: "SOL" }), "text-muted");
    assert.equal(marketBalanceTone({ amountText: null, symbol: "SOL" }), "text-muted");
  });
});
