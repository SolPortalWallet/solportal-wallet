// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Audit M2 (swap cap trusts quote numbers) and M3 (stake 0.5 SOL cap was UI-only).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { swapCapCheck, USDC_MINT, WSOL_MINT, type SwapCapInput } from "./mainnet-swap.ts";
import { CAP_LAMPORTS } from "./mainnet-core.ts";
import { valueSwapInput } from "./mainnet-swap-client.ts";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const base = (o: Partial<SwapCapInput>): SwapCapInput => ({
  inputMint: BONK,
  outputMint: WSOL_MINT,
  inAmount: "1000000",
  outAmount: "100000000",
  feeRaw: 0n,
  feeSide: null,
  swapUsdValue: null,
  solPriceUsd: 200,
  simulatedOutflowLamports: 5_000,
  ...o,
});

describe("M2: the swap cap values the input independently of the quote", () => {
  it("attack: a quote that understates the value is caught by SolPortal's own price", () => {
    // Quote says 0.1 SOL out; the input is really 1,000 tokens (6 dp) x $1 = $1,000 = 5 SOL.
    const r = swapCapCheck(base({ inAmount: "1000000000", inputUsdPrice: 1, inputDecimals: 6 }));
    assert.equal(r.ok, false);
    assert.ok((r.spendLamports ?? 0) >= 5_000_000_000 - 1);
  });

  it("attack: a non-SOL input with no independent price is refused (fails closed)", () => {
    const r = swapCapCheck(base({ inputUsdPrice: null, inputDecimals: 6 }));
    assert.equal(r.ok, false);
    const r2 = swapCapCheck(base({ inputUsdPrice: 1, inputDecimals: null }));
    assert.equal(r2.ok, false);
  });

  it("normal: an honest small swap passes and keeps the larger value", () => {
    // 10 tokens x $1 = $10 = 0.05 SOL; quote says 0.1 SOL -> 0.1 SOL is used.
    const r = swapCapCheck(base({ inAmount: "10000000", inputUsdPrice: 1, inputDecimals: 6 }));
    assert.equal(r.ok, true);
    assert.equal(r.spendLamports, 100_000_000);
  });

  it("normal: SOL input needs no token price", () => {
    const r = swapCapCheck(base({ inputMint: WSOL_MINT, outputMint: USDC_MINT, inAmount: "500000000", inputUsdPrice: null, inputDecimals: null }));
    assert.equal(r.ok, true);
  });

  it("valueSwapInput reads the price feed and the mint's decimals; SOL input returns null", async () => {
    const mint = new Uint8Array(82);
    mint[44] = 5;
    const v = await valueSwapInput(BONK, { getPrices: async () => ({ [BONK]: 0.00002 }), getMint: async () => mint });
    assert.deepEqual(v, { inputUsdPrice: 0.00002, inputDecimals: 5 });
    const none = await valueSwapInput(BONK, { getPrices: async () => ({}), getMint: async () => null });
    assert.deepEqual(none, { inputUsdPrice: null, inputDecimals: null });
    assert.equal(await valueSwapInput(WSOL_MINT), null);
  });
});

describe("M3: stake is held to the 0.5 SOL cap on the signing path", () => {
  it("attack: a 1 SOL stake passes the 2 SOL swap cap but is refused at the 0.5 SOL stake cap", () => {
    const stake = { inputMint: WSOL_MINT, outputMint: USDC_MINT, inAmount: "1000000000" };
    assert.equal(swapCapCheck(base(stake)).ok, true);
    const r = swapCapCheck(base({ ...stake, capLamports: CAP_LAMPORTS }));
    assert.equal(r.ok, false);
    assert.match(r.ok ? "" : r.reason, /max 0\.5 SOL/);
  });

  it("normal: a 0.4 SOL stake passes the stake cap", () => {
    assert.equal(swapCapCheck(base({ inputMint: WSOL_MINT, outputMint: USDC_MINT, inAmount: "400000000", capLamports: CAP_LAMPORTS })).ok, true);
  });
});
