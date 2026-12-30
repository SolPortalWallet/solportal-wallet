// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  claimEnvelopeAllowed,
  coinDetailAbout,
  coinDetailDoors,
  coinDetailKey,
  coinDetailSmallPrint,
  coinDetailStats,
  coinDetailTxns,
  isSolCoin,
  txnBarSplit,
  type CoinDetailCoin,
} from "@/lib/vela/coin-detail";
import { USDC_MINT, WSOL_MINT } from "@/lib/vela/mainnet-swap";

const sol: CoinDetailCoin = { kind: "solana", mint: WSOL_MINT, symbol: "SOL", name: "Solana", decimals: 9, icon: null, priceUsd: 60, change24hPct: 1 };
const usdc: CoinDetailCoin = { kind: "solana", mint: USDC_MINT, symbol: "USDC", name: "USD Coin", decimals: 6, icon: null, priceUsd: 1, change24hPct: 0 };
// A copycat wearing SOL's symbol at another mint: identity is the mint.
const fakeSol: CoinDetailCoin = { kind: "solana", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v".replace("E", "F"), symbol: "SOL", name: "Solana", decimals: 9, icon: null, priceUsd: 60, change24hPct: 1 };
const meme: CoinDetailCoin = { kind: "solana", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", name: "Bonk", decimals: null, icon: null, priceUsd: null, change24hPct: null };
const btc: CoinDetailCoin = { kind: "other", targetId: "btc.btc", symbol: "BTC", name: "Bitcoin", networkName: "Bitcoin", icon: null, priceUsd: 90000, change24hPct: -1 };
const gram: CoinDetailCoin = { kind: "other", targetId: "ton.gram", symbol: "GRAM", name: "Gram", networkName: "TON", icon: null, priceUsd: 2, change24hPct: null };
const unlisted: CoinDetailCoin = { kind: "other", targetId: null, symbol: "XYZ", name: "Xyz", networkName: "Ethereum", icon: null, priceUsd: null, change24hPct: null };

describe("coin detail identity", () => {
  it("SOL is the exact wSOL mint, never the symbol", () => {
    assert.equal(isSolCoin(sol), true);
    assert.equal(isSolCoin(fakeSol), false);
    assert.equal(claimEnvelopeAllowed(fakeSol), false);
  });
  it("envelope only for exact SOL/USDC mints", () => {
    assert.equal(claimEnvelopeAllowed(sol), true);
    assert.equal(claimEnvelopeAllowed(usdc), true);
    assert.equal(claimEnvelopeAllowed(meme), false);
    assert.equal(claimEnvelopeAllowed(btc), false);
    assert.equal(claimEnvelopeAllowed(gram), false);
  });
  it("keys separate coins and networks (race identity)", () => {
    assert.notEqual(coinDetailKey(sol), coinDetailKey(fakeSol));
    assert.notEqual(coinDetailKey(btc), coinDetailKey(gram));
  });
});

describe("coin detail doors", () => {
  it("SOL mainnet: every door open, Jito stake row present", () => {
    const d = coinDetailDoors(sol, false);
    assert.deepEqual([d.envelope.enabled, d.sell.enabled, d.swap.enabled, d.buy.enabled, d.stake?.enabled], [true, true, true, true, true]);
  });
  it("ecosystem coin with unproven decimals views only", () => {
    const d = coinDetailDoors(meme, false);
    assert.equal(d.sell.enabled, false);
    assert.equal(d.swap.enabled, false);
    assert.equal(d.buy.enabled, false);
    assert.equal(d.envelope.enabled, false);
    assert.equal(d.stake, null);
    assert.match(d.swap.reason!, /Decimals/);
  });
  it("BTC: Swap is the only door, no fake native Buy/Sell/envelope", () => {
    const d = coinDetailDoors(btc, false);
    assert.deepEqual([d.envelope.enabled, d.sell.enabled, d.swap.enabled, d.buy.enabled], [false, false, true, false]);
    assert.equal(d.stake, null);
  });
  it("GRAM envelope opens Telegram Claim GRAM door", () => {
    assert.equal(coinDetailDoors(gram, false).envelope.enabled, true);
    assert.equal(coinDetailDoors(gram, true).envelope.enabled, true);
    assert.match(coinDetailSmallPrint({ coin: gram, practice: false, swapCapSol: 2, xchainCapSol: 1, claimCapSol: 0.5 }), /Envelope:.*Telegram.*Claim GRAM/);
  });
  it("unlisted other-chain coin: Swap gated too", () => {
    assert.equal(coinDetailDoors(unlisted, false).swap.enabled, false);
  });
  it("Practice keeps the same gating shape (doors stay in Practice)", () => {
    const d = coinDetailDoors(btc, true);
    assert.deepEqual([d.envelope.enabled, d.sell.enabled, d.swap.enabled, d.buy.enabled], [false, false, true, false]);
    assert.equal(coinDetailDoors(sol, true).stake?.enabled, true);
  });
});

describe("coin detail small print", () => {
  const caps = { swapCapSol: 2, xchainCapSol: 1, claimCapSol: 0.5 };
  it("cross-chain names beta, live quote, cap, delivery unproven", () => {
    const text = coinDetailSmallPrint({ coin: btc, practice: false, ...caps });
    assert.match(text, /cross-chain beta via Instaswap/);
    assert.match(text, /1 SOL cap/);
    assert.match(text, /delivery not proven/);
  });
  it("SOL names claim cap/fee, swap cap/fee, Coinbase", () => {
    const text = coinDetailSmallPrint({ coin: sol, practice: false, ...caps });
    assert.match(text, /0\.5 SOL beta cap, 0\.5% fee on top, private DM only/);
    assert.match(text, /beta cap 2 SOL/);
    assert.match(text, /0\.85% fee/);
    assert.match(text, /Coinbase/);
  });
  it("Practice names no mainnet doors", () => {
    const text = coinDetailSmallPrint({ coin: sol, practice: true, ...caps });
    assert.match(text, /PRACTICE/);
    assert.match(text, /No Coinbase, no mainnet claim link/);
  });
});

describe("coin detail stats and transactions (real fields only)", () => {
  it("missing, zero, negative and NaN stats dash, never sample numbers", () => {
    const stats = coinDetailStats({ kind: "solana", marketCapUsd: null, poolLiquidityUsd: 0, volume24hUsd: -5, holderCount: Number.NaN });
    assert.deepEqual(stats.map((s) => s.value), [null, null, null, null]);
    assert.deepEqual(stats.map((s) => s.label), ["Market cap", "Pool liquidity", "Volume 24h", "Holders"]);
  });
  it("real stats pass through", () => {
    const stats = coinDetailStats({ kind: "solana", marketCapUsd: 10, poolLiquidityUsd: 20, volume24hUsd: 30, holderCount: 40 });
    assert.deepEqual(stats.map((s) => s.value), [10, 20, 30, 40]);
  });
  it("sample trades win and stay labelled sample", () => {
    const t = coinDetailTxns({ sample: { buys: 3, sells: 1, buyUsd: 30, sellUsd: 10 }, poolBuys24h: 99, poolSells24h: 99, feedTxns24h: 99 });
    assert.deepEqual([t.buys, t.sells, t.sample], [3, 1, true]);
  });
  it("feed total never invents a buy/sell split", () => {
    const t = coinDetailTxns({ sample: null, poolBuys24h: null, poolSells24h: null, feedTxns24h: 1234 });
    assert.deepEqual([t.buys, t.sells, t.total24h], [null, null, 1234]);
    assert.equal(txnBarSplit(t.buys, t.sells), null);
  });
  it("bar split needs both sides and a nonzero total", () => {
    assert.equal(txnBarSplit(3, 1), 0.75);
    assert.equal(txnBarSplit(0, 0), null);
    assert.equal(txnBarSplit(null, 1), null);
  });
  it("about text only for known coins", () => {
    assert.match(coinDetailAbout(sol)!, /Solana/);
    assert.equal(coinDetailAbout(meme), null);
    assert.equal(coinDetailAbout(fakeSol), null);
  });
});
