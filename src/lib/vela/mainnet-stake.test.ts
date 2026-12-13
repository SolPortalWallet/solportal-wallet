// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  estimateStakeOut,
  lstBalanceRaw,
  lstByMint,
  lstBySymbol,
  mainnetLstRows,
  MAINNET_STAKE_LSTS,
  maxUnstakeRaw,
  stakeBuildMatches,
  stakeCapPrecheck,
  stakeFeeRefusal,
  stakeSwapMints,
  mainnetStakePair,
  stakeQuoteError,
  stakeRequestError,
} from "@/lib/vela/mainnet-stake";
import { USDC_MINT, WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { CAP_LAMPORTS } from "@/lib/vela/mainnet-core";
import { fallbackStakeMarket } from "@/lib/vela/stake";
import { TOKEN_MAP } from "@/lib/vela/tokens";

const jito = lstBySymbol("JitoSOL")!;
const msol = lstBySymbol("mSOL")!;

test("pinned LSTs with the known mints", () => {
  assert.deepEqual(
    MAINNET_STAKE_LSTS.map((l) => l.symbol),
    ["JitoSOL", "mSOL", "bSOL", "INF", "JupSOL"],
  );
  assert.equal(lstBySymbol("JupSOL")!.mint, "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v");
  assert.equal(lstBySymbol("bSOL")!.mint, "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1");
  assert.equal(lstBySymbol("INF")!.mint, "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm");
  for (const l of MAINNET_STAKE_LSTS) {
    assert.equal(l.mint, TOKEN_MAP[l.symbol]!.mint, l.symbol);
    assert.equal(l.decimals, 9);
    assert.equal(lstByMint(l.mint), l);
  }
  assert.equal(lstBySymbol("DEAD"), null);
});

test("stake swaps SOL -> LST, unstake swaps LST -> SOL", () => {
  assert.deepEqual(stakeSwapMints("stake", jito), { inputMint: WSOL_MINT, outputMint: jito.mint, inputDecimals: 9, outputDecimals: 9 });
  assert.deepEqual(stakeSwapMints("unstake", msol), { inputMint: msol.mint, outputMint: WSOL_MINT, inputDecimals: 9, outputDecimals: 9 });
});

test("APY rows: live snapshot rows only count for the pinned mint", () => {
  const snap = fallbackStakeMarket(0);
  const live = { lsts: snap.lsts.map((r) => ({ ...r, source: "live" as const, apyPct: r.symbol === "JitoSOL" ? 7.1 : r.apyPct })) };
  const rows = mainnetLstRows(live);
  assert.equal(rows[0]!.apyPct, 7.1);
  assert.equal(rows[0]!.live, true);
  // A row whose mint doesn't match the pinned one is ignored.
  const spoofed = { lsts: live.lsts.map((r) => (r.symbol === "mSOL" ? { ...r, mint: "So11111111111111111111111111111111111111112" } : r)) };
  const msolRow = mainnetLstRows(spoofed).find((r) => r.symbol === "mSOL")!;
  assert.equal(msolRow.apyPct, null);
  assert.equal(msolRow.solPerToken, null);
  assert.equal(msolRow.live, false);
});

test("LST balance sums every account of the mint", () => {
  const tokens = [
    { mint: jito.mint, amountRaw: "1000" },
    { mint: jito.mint, amountRaw: "234" },
    { mint: msol.mint, amountRaw: "5" },
    { mint: jito.mint, amountRaw: "junk" },
  ];
  assert.equal(lstBalanceRaw(tokens, jito.mint), 1234n);
  assert.equal(lstBalanceRaw(tokens, msol.mint), 5n);
  assert.equal(lstBalanceRaw([], jito.mint), 0n);
});

test("beta cap pre-check: SOL amount for stake, SOL value for unstake", () => {
  assert.equal(stakeCapPrecheck({ direction: "stake", amountRaw: String(CAP_LAMPORTS), solPerToken: 1.2, decimals: 9 }), null);
  assert.match(stakeCapPrecheck({ direction: "stake", amountRaw: String(CAP_LAMPORTS + 1), solPerToken: 1.2, decimals: 9 })!, /beta limit/);
  // 0.4 JitoSOL at 1.2 SOL each = 0.48 SOL: fine. 0.42 = 0.504 SOL: over.
  assert.equal(stakeCapPrecheck({ direction: "unstake", amountRaw: "400000000", solPerToken: 1.2, decimals: 9 }), null);
  assert.match(stakeCapPrecheck({ direction: "unstake", amountRaw: "420000000", solPerToken: 1.2, decimals: 9 })!, /beta limit/);
  // No rate: refused, the cap can't be proven.
  assert.match(stakeCapPrecheck({ direction: "unstake", amountRaw: "1", solPerToken: null, decimals: 9 })!, /can't be checked/);
  assert.equal(stakeCapPrecheck({ direction: "stake", amountRaw: null, solPerToken: null, decimals: 9 }), null);
});

test("max unstake stays under the cap", () => {
  const max = maxUnstakeRaw(10n ** 12n, 1.25, 9);
  assert.ok(max > 0n);
  assert.equal(stakeCapPrecheck({ direction: "unstake", amountRaw: max.toString(), solPerToken: 1.25, decimals: 9 }), null);
  assert.equal(maxUnstakeRaw(5n, 1.25, 9), 5n);
  assert.equal(maxUnstakeRaw(10n ** 12n, null, 9), 0n);
});

test("estimate before the quote", () => {
  assert.equal(estimateStakeOut("stake", 1.2, 1.2), 1);
  assert.equal(estimateStakeOut("unstake", 2, 1.25), 2.5);
  assert.equal(estimateStakeOut("stake", 0, 1.2), null);
  assert.equal(estimateStakeOut("stake", 1, null), null);
});

const quote = { inputMint: WSOL_MINT, outputMint: jito.mint, inAmount: "1", outAmount: "1", otherAmountThreshold: "1", priceImpactPct: "0", slippageBps: 50, route: "Jito", swapUsdValue: null, platformFeeAmount: null };

test("staking never carries a SolPortal fee", () => {
  assert.equal(stakeFeeRefusal({ feeBps: 0, fee: null, feeAccount: null, createsFeeAccount: false, quote }), null);
  assert.equal(stakeFeeRefusal({ feeBps: 0, fee: null, feeAccount: null, createsFeeAccount: false, quote: { ...quote, platformFeeAmount: "0" } }), null);
  assert.match(stakeFeeRefusal({ feeBps: 85, fee: { mint: WSOL_MINT, side: "input" }, feeAccount: "x", createsFeeAccount: false, quote })!, /no SolPortal fee/);
  assert.ok(stakeFeeRefusal({ feeBps: 0, fee: null, feeAccount: null, createsFeeAccount: false, quote: { ...quote, platformFeeAmount: "12" } }));
  assert.ok(stakeFeeRefusal({ feeBps: 0, fee: null, feeAccount: null, createsFeeAccount: true, quote }));
});

test("the build must be the exact stake pair", () => {
  assert.equal(stakeBuildMatches({ quote }, "stake", jito), true);
  assert.equal(stakeBuildMatches({ quote }, "stake", msol), false);
  assert.equal(stakeBuildMatches({ quote }, "unstake", jito), false);
  assert.equal(stakeBuildMatches({ quote: { ...quote, inputMint: jito.mint, outputMint: WSOL_MINT } }, "unstake", jito), true);
});

test("audit M5: the unstake cap only uses a live SOL-per-token rate", () => {
  const snap = fallbackStakeMarket(0);
  // Fallback rows (static table rates) keep their display rate but give no cap rate.
  const fb = mainnetLstRows(snap);
  assert.ok(fb.every((r) => r.capSolPerToken === null));
  const jitoFb = fb.find((r) => r.symbol === "JitoSOL")!;
  assert.ok(jitoFb.solPerToken !== null);
  assert.match(stakeCapPrecheck({ direction: "unstake", amountRaw: "1000000", solPerToken: jitoFb.capSolPerToken, decimals: 9 })!, /Can't value this unstake/);
  assert.equal(maxUnstakeRaw(10n ** 9n, jitoFb.capSolPerToken, 9), 0n);
  // A row marked "live" for its APY but whose rate is not live still gives no cap rate.
  const apyOnly = mainnetLstRows({ lsts: snap.lsts.map((r) => ({ ...r, source: "live" as const })) });
  assert.ok(apyOnly.every((r) => r.capSolPerToken === null));
  // A live rate is used for the cap.
  const live = mainnetLstRows({ lsts: snap.lsts.map((r) => ({ ...r, source: "live" as const, solPerToken: 1.2, solPerTokenLive: true })) });
  assert.equal(live.find((r) => r.symbol === "JitoSOL")!.capSolPerToken, 1.2);
  assert.equal(stakeCapPrecheck({ direction: "unstake", amountRaw: "100000000", solPerToken: 1.2, decimals: 9 }), null);
});

test("no-fee Stake exemption cannot dress a normal swap up as staking", () => {
  assert.equal(mainnetStakePair(WSOL_MINT, jito.mint)?.direction, "stake");
  assert.equal(mainnetStakePair(jito.mint, WSOL_MINT)?.direction, "unstake");
  assert.equal(mainnetStakePair(WSOL_MINT, USDC_MINT), null);
  assert.equal(mainnetStakePair(jito.mint, msol.mint), null);
  assert.match(stakeRequestError({ inputMint: WSOL_MINT, outputMint: USDC_MINT, amount: "1000", slippageBps: 50 })!, /pinned/);
  assert.match(stakeRequestError({ inputMint: WSOL_MINT, outputMint: jito.mint, amount: "1000", slippageBps: 51 })!, /0.5%/);
  assert.match(stakeRequestError({ inputMint: WSOL_MINT, outputMint: jito.mint, amount: String(CAP_LAMPORTS + 1), slippageBps: 50 })!, /beta staking/);
  assert.equal(stakeRequestError({ inputMint: WSOL_MINT, outputMint: jito.mint, amount: String(CAP_LAMPORTS), slippageBps: 50 }), null);
  // Unstake is capped on the SOL the quote would return, not a caller-supplied valuation.
  assert.match(stakeQuoteError({ inputMint: jito.mint, outputMint: WSOL_MINT, inAmount: "1", outAmount: String(CAP_LAMPORTS + 1), slippageBps: 50 })!, /beta staking/);
  assert.equal(stakeQuoteError({ inputMint: jito.mint, outputMint: WSOL_MINT, inAmount: "1", outAmount: String(CAP_LAMPORTS), slippageBps: 50 }), null);
});
