// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  BNB_SWAP_FEE_WALLET, BNB_SWAP_POOLS, PANCAKE_QUOTER_V2, PANCAKE_SMART_ROUTER,
  PANCAKE_V3_FACTORY, WBNB_CONTRACT, bnbSwapAllowanceCalldata, bnbSwapApproveCalldata,
  bnbSwapCalldata, bnbSwapFeeResumeDecision, bnbSwapFeeUnits, bnbSwapGetPoolCalldata,
  bnbSwapMinOut, bnbSwapPool, bnbSwapQuoteCalldata, checkBnbSwap, parseBnbSwapApproveCalldata,
  parseBnbSwapApproveRawTx, parseBnbSwapCalldata, parseBnbSwapLockRecord, parseBnbSwapQuote,
  parseBnbSwapRawTx, bnbSwapEthCallOk, practiceBnbSwapQuote,
  type BnbSwapIntent, type BnbSwapLockRecord,
} from "@/lib/vela/bnb-swap";
import { bep20SendAsset, bytesHex, hexBytes } from "@/lib/vela/eth-send";
import { signBnbSwapFromPhrase } from "@/lib/vela/mainnet-multichain";
import { coinDetailDoors, bnbMarketGatedTradeLabels, type CoinDetailCoin } from "@/lib/vela/coin-detail";
import { isXchainBuyableRegistryCoinId } from "@/lib/vela/other-ecosystem-registry";

const NOW = 1_800_000_000_000;
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FROM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const FEE = 50_000_000n;
const E18 = 10n ** 18n;
// BNB ~3.53 SOL, USDT ~0.0077 SOL (tight two-source spreads).
const BNB_PRICES = [{ solPerUnit: 3.53, atMs: NOW }, { solPerUnit: 3.535, atMs: NOW }] as const;
const USDT_PRICES = [{ solPerUnit: 0.0077, atMs: NOW }, { solPerUnit: 0.00771, atMs: NOW }] as const;

const buyIntent = (over: Partial<BnbSwapIntent> = {}): BnbSwapIntent => {
  const quotedOutUnits = 4_640_000_000_000_000_000n; // 4.64 USDT for 0.01 BNB
  return {
    assetId: "bsc.usdt", direction: "bnb-to-coin",
    amountInUnits: 10_000_000_000_000_000n, // 0.01 BNB
    quotedOutUnits, minOutUnits: bnbSwapMinOut(quotedOutUnits),
    slippageBps: 100, deadlineSec: Math.floor((NOW + 300_000) / 1000),
    expiresAtMs: NOW + 300_000, ...over,
  };
};
const sellIntent = (over: Partial<BnbSwapIntent> = {}): BnbSwapIntent => {
  const quotedOutUnits = 21_730_000_000_000_000n; // 0.02173 BNB for 10 USDT
  return {
    assetId: "bsc.usdt", direction: "coin-to-bnb",
    amountInUnits: 10n * E18, quotedOutUnits, minOutUnits: bnbSwapMinOut(quotedOutUnits),
    slippageBps: 100, deadlineSec: Math.floor((NOW + 300_000) / 1000),
    expiresAtMs: NOW + 300_000, ...over,
  };
};
const check = (intent: BnbSwapIntent, over: Record<string, unknown> = {}) => checkBnbSwap({
  intent, from: FROM, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
  tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW, ...over,
} as Parameters<typeof checkBnbSwap>[0]);

describe("BNB PancakeSwap pins (verified 2027-01-01)", () => {
  it("router/factory/quoter/WBNB/fee wallet and one pool per coin are exact", () => {
    assert.equal(PANCAKE_SMART_ROUTER, "0x13f4EA83D0bd40E75C8222255bc855a974568Dd4");
    assert.equal(PANCAKE_V3_FACTORY, "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865");
    assert.equal(PANCAKE_QUOTER_V2, "0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997");
    assert.equal(WBNB_CONTRACT, "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c");
    assert.equal(BNB_SWAP_FEE_WALLET, "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995");
    assert.deepEqual(BNB_SWAP_POOLS.map((p) => [p.assetId, p.feeTier]), [
      ["bsc.usdt", 100], ["bsc.usdc", 100], ["bsc.aster", 500], ["bsc.cake", 500], ["bsc.twt", 2500],
    ]);
    for (const pool of BNB_SWAP_POOLS) assert.match(pool.pool, /^0x[0-9a-f]{40}$/);
    assert.equal(bnbSwapPool("bsc.dai"), null);
    assert.equal(bnbSwapPool("eth.usdt"), null);
  });
  it("fee is exactly 0.85% rounded up; min-out is exactly 99% of quote", () => {
    assert.equal(bnbSwapFeeUnits(10_000_000_000_000_000n), 85_000_000_000_000n);
    assert.equal(bnbSwapFeeUnits(1n), 1n);
    assert.equal(bnbSwapFeeUnits(0n), 0n);
    assert.equal(bnbSwapMinOut(4_640_000_000_000_000_000n), 4_593_600_000_000_000_000n);
  });
});

describe("checkBnbSwap signer caps and guards", () => {
  it("happy buy and sell produce exact plans", () => {
    const buy = check(buyIntent());
    assert.equal(buy.ok, true);
    if (buy.ok) {
      assert.equal(buy.value.feeUnits, 85_000_000_000_000n);
      assert.equal(buy.value.approveUnits, 0n);
      assert.equal(buy.value.feeDestination, BNB_SWAP_FEE_WALLET);
      assert.ok(buy.value.marketRatio >= 0.97);
      assert.ok(buy.value.valueSol < 1);
    }
    const sell = check(sellIntent());
    assert.equal(sell.ok, true);
    if (sell.ok) {
      assert.equal(sell.value.approveUnits, 10n * E18);
      assert.equal(sell.value.feeUnits, 85_000_000_000_000_000n); // 0.085 USDT
    }
  });
  it("unit caps bind both legs, lower wins", () => {
    // 0.21 BNB in refuses even though value is small at these prices.
    assert.equal(check(buyIntent({ amountInUnits: 210_000_000_000_000_000n })).ok, false);
    // Quote above the 50 USDT coin cap refuses.
    const bigQuote = 51n * E18;
    assert.equal(check(buyIntent({ quotedOutUnits: bigQuote, minOutUnits: bnbSwapMinOut(bigQuote) })).ok, false);
    // Sell above 50 USDT refuses; sell quote above 0.2 BNB refuses.
    assert.equal(check(sellIntent({ amountInUnits: 51n * E18 })).ok, false);
    const bigBnb = 210_000_000_000_000_000n;
    assert.equal(check(sellIntent({ quotedOutUnits: bigBnb, minOutUnits: bnbSwapMinOut(bigBnb) })).ok, false);
  });
  it("value cap includes fee leg and every gas maximum", () => {
    // 0.2 BNB at 3.535 SOL = 0.707 SOL in; raise BNB price so in+fee+gas crosses 1.
    const dear = [{ solPerUnit: 4.95, atMs: NOW }, { solPerUnit: 4.96, atMs: NOW }] as const;
    const dearToken = [{ solPerUnit: 0.0108, atMs: NOW }, { solPerUnit: 0.01081, atMs: NOW }] as const;
    const quoted = 92n * E18 / 2n; // 46 USDT, under unit cap
    const r = check(buyIntent({
      amountInUnits: 200_000_000_000_000_000n, quotedOutUnits: quoted, minOutUnits: bnbSwapMinOut(quoted),
    }), { bnbPrices: dear, tokenPrices: dearToken });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.reason, /1 SOL of value/);
  });
  it("unpriced, stale and divergent prices refuse", () => {
    assert.equal(check(buyIntent(), { tokenPrices: [null, USDT_PRICES[1]] }).ok, false);
    assert.equal(check(buyIntent(), { bnbPrices: [BNB_PRICES[0], null] }).ok, false);
    const stale = [{ solPerUnit: 3.53, atMs: NOW - 121_000 }, BNB_PRICES[1]] as const;
    assert.equal(check(buyIntent(), { bnbPrices: stale }).ok, false);
    const divergent = [{ solPerUnit: 0.0077, atMs: NOW }, { solPerUnit: 0.0085, atMs: NOW }] as const;
    assert.equal(check(buyIntent(), { tokenPrices: divergent }).ok, false);
  });
  it("worst-case off-market guard: min-out at lo vs in at hi (M2)", () => {
    // Quote 8% under market: hi/hi math would still look near 92% x
    // spread, worst-case ratio refuses.
    const lowQuote = 4_270_000_000_000_000_000n;
    const r = check(buyIntent({ quotedOutUnits: lowQuote, minOutUnits: bnbSwapMinOut(lowQuote) }));
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.reason, /too far from market/);
  });
  it("slippage, min-out, deadline and expiry are exact", () => {
    assert.equal(check(buyIntent({ slippageBps: 50 })).ok, false);
    assert.equal(check(buyIntent({ minOutUnits: 1n })).ok, false);
    assert.equal(check(buyIntent({ deadlineSec: Math.floor((NOW + 10_000) / 1000) })).ok, false);
    assert.equal(check(buyIntent({ deadlineSec: Math.floor((NOW + 900_000) / 1000) })).ok, false);
    assert.equal(check(buyIntent({ expiresAtMs: NOW - 1 })).ok, false);
    assert.equal(check(buyIntent({ amountInUnits: 0n })).ok, false);
  });
  it("BSC gas model: priority must equal maxFee, floor and ceiling bind", () => {
    assert.equal(check(buyIntent(), { maxPriorityFeePerGas: FEE / 2n }).ok, false);
    assert.equal(check(buyIntent(), { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n }).ok, false);
    const over = 11_000_000_000n;
    assert.equal(check(buyIntent(), { maxFeePerGas: over, maxPriorityFeePerGas: over }).ok, false);
  });
  it("copycat asset id refuses", () => {
    const bad = { ...buyIntent(), assetId: "bsc.dai" } as unknown as BnbSwapIntent;
    assert.equal(check(bad).ok, false);
  });
});

describe("swap calldata strict shape", () => {
  const buyPlan = () => { const r = check(buyIntent()); assert.equal(r.ok, true); return r.ok ? r.value : never(); };
  const sellPlan = () => { const r = check(sellIntent()); assert.equal(r.ok, true); return r.ok ? r.value : never(); };
  const never = (): never => { throw new Error("unreachable"); };

  it("buy and sell calldata round-trip through the strict parser", () => {
    const buy = parseBnbSwapCalldata(bnbSwapCalldata(buyPlan(), FROM, buyIntent().deadlineSec), NOW);
    assert.deepEqual(buy, {
      assetId: "bsc.usdt", direction: "bnb-to-coin",
      amountInUnits: 10_000_000_000_000_000n,
      minOutUnits: bnbSwapMinOut(4_640_000_000_000_000_000n),
      deadlineSec: buyIntent().deadlineSec, recipient: FROM.toLowerCase(),
    });
    const sell = parseBnbSwapCalldata(bnbSwapCalldata(sellPlan(), FROM, sellIntent().deadlineSec), NOW);
    assert.equal(sell?.direction, "coin-to-bnb");
    assert.equal(sell?.recipient, FROM.toLowerCase());
  });
  it("tampered calldata refuses: recipient, fee tier, sqrt limit, deadline, extra bytes", () => {
    const data = bnbSwapCalldata(buyPlan(), FROM, buyIntent().deadlineSec);
    const flip = (at: number) => { const c = Uint8Array.from(data); c[at] = c[at]! ^ 0xff; return c; };
    // Recipient word lives inside call 0; flipping any byte breaks a pin or padding.
    assert.equal(parseBnbSwapCalldata(flip(data.length - 10), NOW), null); // refund selector area
    assert.equal(parseBnbSwapCalldata(Uint8Array.from([...data, 0]), NOW), null); // trailing byte = third leg room
    assert.equal(parseBnbSwapCalldata(data.subarray(0, data.length - 32), NOW), null); // truncated
    // Deadline far in the future refuses at parse time.
    const far = bnbSwapCalldata(buyPlan(), FROM, Math.floor((NOW + 3_600_000) / 1000));
    assert.equal(parseBnbSwapCalldata(far, NOW), null);
    // Sell unwrap minimum tamper refuses.
    const sellData = bnbSwapCalldata(sellPlan(), FROM, sellIntent().deadlineSec);
    const tampered = Uint8Array.from(sellData);
    tampered[tampered.length - 70] = tampered[tampered.length - 70]! ^ 1;
    assert.equal(parseBnbSwapCalldata(tampered, NOW), null);
  });
  it("approve calldata is exact-amount to the router only; unlimited refuses", () => {
    const usdt = bep20SendAsset("bsc.usdt")!;
    assert.deepEqual(parseBnbSwapApproveCalldata(usdt.contract, bnbSwapApproveCalldata(10n * E18)),
      { assetId: "bsc.usdt", amountUnits: 10n * E18 });
    const unlimited = hexBytes(`0x095ea7b3${PANCAKE_SMART_ROUTER.slice(2).toLowerCase().padStart(64, "0")}${"f".repeat(64)}`);
    assert.equal(parseBnbSwapApproveCalldata(usdt.contract, unlimited), null);
    const wrongSpender = hexBytes(`0x095ea7b3${"11".repeat(20).padStart(64, "0")}${(10n * E18).toString(16).padStart(64, "0")}`);
    assert.equal(parseBnbSwapApproveCalldata(usdt.contract, wrongSpender), null);
    assert.equal(parseBnbSwapApproveCalldata("0x1111111111111111111111111111111111111111", bnbSwapApproveCalldata(1n)), null);
  });
  it("quote calldata/parse and pool identity calldata are pinned", () => {
    const q = bnbSwapQuoteCalldata(buyIntent());
    assert.ok(q.startsWith("0xc6a5026a"));
    assert.equal(parseBnbSwapQuote(`0x${(123n).toString(16).padStart(64, "0")}${"0".repeat(192)}`), 123n);
    assert.equal(parseBnbSwapQuote("0x"), null);
    assert.equal(parseBnbSwapQuote(`0x${"0".repeat(64)}`), null);
    assert.ok(bnbSwapGetPoolCalldata("bsc.twt").startsWith("0x1698ee82"));
    assert.ok(bnbSwapAllowanceCalldata(FROM).startsWith("0xdd62ed3e"));
  });
});

describe("signer legs and relay guards", () => {
  const signBuy = () => signBnbSwapFromPhrase(PHRASE, {
    intent: buyIntent(), nonce: 7n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
    expectedFrom: FROM, allowanceUnits: 0n, tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
  });
  const signSell = () => signBnbSwapFromPhrase(PHRASE, {
    intent: sellIntent(), nonce: 7n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
    expectedFrom: FROM, allowanceUnits: 0n, tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
  });

  it("buy: no approve, swap then fee nonces, relay guards accept exact shapes", () => {
    const signed = signBuy();
    assert.equal(signed.approve, null);
    assert.equal(signed.swap.nonce, 7n);
    assert.equal(signed.fee.nonce, 8n);
    assert.equal(signed.from, FROM);
    const parsed = parseBnbSwapRawTx(signed.swap.rawTx, NOW);
    assert.equal(parsed?.direction, "bnb-to-coin");
    assert.equal(parsed?.recipient, FROM.toLowerCase());
    // Fee leg is plain BNB to the pinned fee wallet (relay shape already exists).
    assert.ok(signed.fee.rawTx.startsWith("0x02"));
  });
  it("sell: exact approve, swap, coin fee leg in nonce order", () => {
    const signed = signSell();
    assert.equal(signed.approve?.nonce, 7n);
    assert.equal(signed.swap.nonce, 8n);
    assert.equal(signed.fee.nonce, 9n);
    assert.deepEqual(parseBnbSwapApproveRawTx(signed.approve!.rawTx),
      { assetId: "bsc.usdt", amountUnits: 10n * E18 });
    assert.equal(parseBnbSwapRawTx(signed.swap.rawTx, NOW)?.direction, "coin-to-bnb");
  });
  it("sell with allowance already covering skips the approve leg (M3)", () => {
    const covered = signBnbSwapFromPhrase(PHRASE, {
      intent: sellIntent(), nonce: 7n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
      expectedFrom: FROM, allowanceUnits: 10n * E18,
      tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
    });
    assert.equal(covered.approve, null);
    assert.equal(covered.swap.nonce, 7n);
    assert.equal(covered.fee.nonce, 8n);
    // One unit short still signs the exact-amount approval first.
    const short = signBnbSwapFromPhrase(PHRASE, {
      intent: sellIntent(), nonce: 7n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
      expectedFrom: FROM, allowanceUnits: 10n * E18 - 1n,
      tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
    });
    assert.equal(short.approve?.nonce, 7n);
    assert.equal(short.swap.nonce, 8n);
    assert.equal(short.fee.nonce, 9n);
  });
  it("tampered signed bytes refuse at the relay guard", () => {
    const signed = signBuy();
    const bytes = hexBytes(signed.swap.rawTx);
    // Flip a byte inside the multicall calldata (recipient area):
    // shape guard must refuse. Signature bytes are the chain's job.
    const at = bytesHex(bytes).indexOf("5ae401dc") / 2;
    assert.ok(at > 0);
    bytes[at + 200] = bytes[at + 200]! ^ 1;
    assert.equal(parseBnbSwapRawTx(bytesHex(bytes), NOW), null);
    assert.equal(parseBnbSwapRawTx("0x02ff", NOW), null);
    assert.equal(parseBnbSwapApproveRawTx(signed.swap.rawTx), null);
  });
  it("wrong sender and over-cap intents sign nothing", () => {
    assert.throws(() => signBnbSwapFromPhrase(PHRASE, {
      intent: buyIntent(), nonce: 0n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
      expectedFrom: "0x3535353535353535353535353535353535353535", allowanceUnits: 0n,
      tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
    }), /isn't the BNB Chain sender/);
    assert.throws(() => signBnbSwapFromPhrase(PHRASE, {
      intent: buyIntent({ amountInUnits: 210_000_000_000_000_000n }), nonce: 0n,
      maxFeePerGas: FEE, maxPriorityFeePerGas: FEE, expectedFrom: FROM, allowanceUnits: 0n,
      tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
    }), /Beta cap/);
  });
});

describe("eth_call guard", () => {
  it("allows pinned quote/pool/allowance/sim only", () => {
    assert.equal(bnbSwapEthCallOk({ to: PANCAKE_QUOTER_V2, data: bnbSwapQuoteCalldata(buyIntent()) }, NOW), true);
    assert.equal(bnbSwapEthCallOk({ to: PANCAKE_V3_FACTORY, data: bnbSwapGetPoolCalldata("bsc.cake") }, NOW), true);
    const pool = bnbSwapPool("bsc.cake")!;
    assert.equal(bnbSwapEthCallOk({ to: pool.pool, data: "0x0dfe1681" }, NOW), true);
    assert.equal(bnbSwapEthCallOk({ to: pool.pool, data: "0x70a08231" }, NOW), false);
    const usdt = bep20SendAsset("bsc.usdt")!;
    assert.equal(bnbSwapEthCallOk({ to: usdt.contract, data: bnbSwapAllowanceCalldata(FROM) }, NOW), true);
    const r = check(buyIntent());
    assert.equal(r.ok, true);
    if (r.ok) {
      const data = bytesHex(bnbSwapCalldata(r.value, FROM, buyIntent().deadlineSec));
      assert.equal(bnbSwapEthCallOk(
        { from: FROM, to: PANCAKE_SMART_ROUTER, data, value: "0x2386f26fc10000" }, NOW), true);
      // Wrong value or wrong sender refuses the simulation shape.
      assert.equal(bnbSwapEthCallOk(
        { from: FROM, to: PANCAKE_SMART_ROUTER, data, value: "0x0" }, NOW), false);
      assert.equal(bnbSwapEthCallOk(
        { from: "0x3535353535353535353535353535353535353535", to: PANCAKE_SMART_ROUTER, data, value: "0x2386f26fc10000" }, NOW), false);
    }
    assert.equal(bnbSwapEthCallOk({ to: "0x1111111111111111111111111111111111111111", data: "0x70a08231" }, NOW), false);
    assert.equal(bnbSwapEthCallOk({ to: PANCAKE_QUOTER_V2, data: "0xc6a5026a" }, NOW), false);
  });
});

describe("persisted fee-leg record and resume decision (M1)", () => {
  const record = (): BnbSwapLockRecord => {
    const signed = signBnbSwapFromPhrase(PHRASE, {
      intent: buyIntent(), nonce: 7n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
      expectedFrom: FROM, allowanceUnits: 0n, tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
    });
    return {
      v: 1, intentId: "bnb-swap:test", from: FROM, assetId: "bsc.usdt", direction: "bnb-to-coin",
      approveRawTx: null, approveHash: null,
      swapRawTx: signed.swap.rawTx, swapHash: signed.swap.hash, swapNonce: "7",
      deadlineSec: buyIntent().deadlineSec,
      feeRawTx: signed.fee.rawTx, feeHash: signed.fee.hash, feeNonce: "8",
      createdAtMs: NOW,
    };
  };
  it("round-trips; tampered fee/swap bytes read corrupt", () => {
    const rec = record();
    assert.deepEqual(parseBnbSwapLockRecord(JSON.stringify(rec)), rec);
    assert.equal(parseBnbSwapLockRecord(null), null);
    assert.equal(parseBnbSwapLockRecord("{junk"), "corrupt");
    const badFee = { ...rec, feeRawTx: rec.swapRawTx };
    assert.equal(parseBnbSwapLockRecord(JSON.stringify(badFee)), "corrupt");
    const badFrom = { ...rec, from: "0x3535353535353535353535353535353535353535" };
    assert.equal(parseBnbSwapLockRecord(JSON.stringify(badFrom)), "corrupt");
    const badNonce = { ...rec, feeNonce: "9" };
    assert.equal(parseBnbSwapLockRecord(JSON.stringify(badNonce)), "corrupt");
  });
  it("hash, nonce and fee-amount fields are bound to the signed bytes", () => {
    const rec = record();
    // Tampered hash fields (reviewer probe: accepted before) corrupt.
    assert.equal(parseBnbSwapLockRecord(JSON.stringify(
      { ...rec, swapHash: `0x${"11".repeat(32)}` })), "corrupt");
    assert.equal(parseBnbSwapLockRecord(JSON.stringify(
      { ...rec, feeHash: `0x${"22".repeat(32)}` })), "corrupt");
    // Tampered nonce fields corrupt (resume nonce proofs trust them).
    assert.equal(parseBnbSwapLockRecord(JSON.stringify(
      { ...rec, swapNonce: "6", feeNonce: "7" })), "corrupt");
    assert.equal(parseBnbSwapLockRecord(JSON.stringify(
      { ...rec, feeNonce: "10" })), "corrupt");
    // A buy record carrying an approve leg is not a signer shape.
    const sell = signBnbSwapFromPhrase(PHRASE, {
      intent: sellIntent(), nonce: 7n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
      expectedFrom: FROM, allowanceUnits: 0n,
      tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
    });
    assert.equal(parseBnbSwapLockRecord(JSON.stringify(
      { ...rec, approveRawTx: sell.approve!.rawTx, approveHash: sell.approve!.hash })), "corrupt");
    // Allowance-covered sell: no approve leg, record round-trips.
    const covered = signBnbSwapFromPhrase(PHRASE, {
      intent: sellIntent(), nonce: 7n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
      expectedFrom: FROM, allowanceUnits: 10n * E18,
      tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
    });
    const coveredRec: BnbSwapLockRecord = {
      v: 1, intentId: "bnb-swap:test-covered", from: FROM, assetId: "bsc.usdt",
      direction: "coin-to-bnb", approveRawTx: null, approveHash: null,
      swapRawTx: covered.swap.rawTx, swapHash: covered.swap.hash, swapNonce: "7",
      deadlineSec: sellIntent().deadlineSec,
      feeRawTx: covered.fee.rawTx, feeHash: covered.fee.hash, feeNonce: "8",
      createdAtMs: NOW,
    };
    assert.deepEqual(parseBnbSwapLockRecord(JSON.stringify(coveredRec)), coveredRec);
    // Approve amount not equal to the swap input corrupts.
    const sellRec: BnbSwapLockRecord = {
      ...coveredRec, intentId: "bnb-swap:test-sell",
      approveRawTx: sell.approve!.rawTx, approveHash: sell.approve!.hash,
      swapRawTx: sell.swap.rawTx, swapHash: sell.swap.hash, swapNonce: "8",
      feeRawTx: sell.fee.rawTx, feeHash: sell.fee.hash, feeNonce: "9",
    };
    assert.deepEqual(parseBnbSwapLockRecord(JSON.stringify(sellRec)), sellRec);
    assert.equal(parseBnbSwapLockRecord(JSON.stringify(
      { ...sellRec, approveRawTx: coveredRec.swapRawTx })), "corrupt");
  });
  it("resume decision table never broadcasts or releases on unknown", () => {
    const d = bnbSwapFeeResumeDecision;
    assert.equal(d({ swapStatus: "success", feeStatus: "absent", feeNonceConsumed: false }), "broadcast-fee");
    assert.equal(d({ swapStatus: "success", feeStatus: "success", feeNonceConsumed: false }), "done");
    assert.equal(d({ swapStatus: "failed", feeStatus: "absent", feeNonceConsumed: false }), "release-swap-failed");
    assert.equal(d({ swapStatus: "pending", feeStatus: "absent", feeNonceConsumed: false }), "wait");
    assert.equal(d({ swapStatus: "unknown", feeStatus: "absent", feeNonceConsumed: false }), "wait");
    assert.equal(d({ swapStatus: "success", feeStatus: "unknown", feeNonceConsumed: false }), "wait");
    assert.equal(d({ swapStatus: "success", feeStatus: "absent", feeNonceConsumed: true }), "manual");
    assert.equal(d({ swapStatus: "success", feeStatus: "failed", feeNonceConsumed: false }), "manual");
  });
});

describe("doors, Practice and source guards", () => {
  const coin = (targetId: string): CoinDetailCoin => ({
    kind: "other", targetId, symbol: "ASTER", name: "Aster", networkName: "BNB Chain",
    icon: null, priceUsd: 0.39, change24hPct: null,
  });
  it("BNB five TRADE doors open with BNB words; SOL-in stays closed", () => {
    for (const id of ["bsc.usdt", "bsc.usdc", "bsc.aster", "bsc.cake", "bsc.twt"]) {
      const doors = coinDetailDoors(coin(id), false);
      assert.equal(doors.sell.enabled, true, id);
      assert.equal(doors.swap.enabled, true, id);
      assert.equal(doors.buy.enabled, true, id);
      assert.equal(isXchainBuyableRegistryCoinId(id), false, id);
      const labels = bnbMarketGatedTradeLabels(coin(id))!;
      assert.equal(labels.sell.sublabel, "for BNB");
      assert.equal(labels.buy.sublabel, "with BNB");
      assert.equal(labels.buy.gold, true);
    }
    // Copycat target gets no BNB swap labels.
    assert.equal(bnbMarketGatedTradeLabels(coin("bsc.dai")), null);
  });
  it("Practice quote removes caps and refuses unpriced", () => {
    const huge = practiceBnbSwapQuote({
      direction: "bnb-to-coin", amountInUnits: 500n * E18, bnbUsd: 460, coinUsd: 1,
    });
    assert.ok(huge && huge.quotedOutUnits > 0n);
    assert.equal(practiceBnbSwapQuote({
      direction: "bnb-to-coin", amountInUnits: E18, bnbUsd: null, coinUsd: 1,
    }), null);
  });
  it("panel and flow copy stay honest (fee, simulation, resume)", () => {
    const panel = readFileSync(new URL("../../components/vela/bnb-swap-panel.tsx", import.meta.url), "utf8");
    assert.match(panel, /0\.85% SolPortal fee/);
    assert.match(panel, /Practice caps removed/);
    assert.match(panel, /Resume previous swap/);
    assert.match(panel, /Unlock BNB swapping/);
    assert.match(panel, /recoverBnbSwapLock/);
    const mainnet = readFileSync(new URL("./mainnet.ts", import.meta.url), "utf8");
    assert.match(mainnet, /simulation runs after the exact-amount approval lands/);
    assert.match(mainnet, /writeBnbSwapRecord\(record\)/);
    // M1/M2/M3 wiring order in signAndSendBnbSwap: sign-time sim,
    // then arm, then sign, then compare-and-set persist, then drive.
    const send = mainnet.slice(mainnet.indexOf("export async function signAndSendBnbSwap"),
      mainnet.indexOf("export async function resumeBnbSwap"));
    const order = [
      "BNB_SWAP_APPROVE_DEADLINE_BUFFER_MS",
      "simulateBnbSwap(p.from, p.plan",
      'sendLockReduce(readBnbLock(), { type: "arm"',
      "signBnbSwap({",
      "writeBnbSwapRecord(record)",
      "driveBnbSwapRecord(record, onHash)",
    ].map((needle) => send.indexOf(needle));
    assert.ok(order.every((at) => at >= 0), `missing wiring: ${order}`);
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.match(mainnet, /export async function recoverBnbSwapLock/);
    assert.match(mainnet, /existing\.intentId !== record\.intentId/);
    const rpc = readFileSync(new URL("./eth-rpc.server.ts", import.meta.url), "utf8");
    assert.match(rpc, /bnbSwapEthCallOk/);
    assert.match(rpc, /parseBnbSwapRawTx/);
  });
});
