// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@/lib/vela/spl-lite";
import { CAP_LAMPORTS, MAINNET_BETA_CAP_SOL, MAINNET_SWAP_CAP_SOL, OVER_CAP_MESSAGE, OVER_SWAP_CAP_MESSAGE, overCap, SWAP_CAP_LAMPORTS } from "@/lib/vela/mainnet-core";
import { capStatus, sendOverCap } from "../../../extension/src/shared/networks.ts";
import { feeAccountForToken, DEFAULT_FEE_WALLET } from "@/lib/vela/fee-wallet";
import { tokenBySymbol } from "@/lib/vela/tokens";
import { isSolanaAddress } from "@/lib/vela/address";
import {
  USDC_MINT,
  USDT_MINT,
  WSOL_MINT,
  betaCapLine,
  feeLine,
  parseSwapBuildBody,
  preparedReviewMatches,
  pickFeeMint,
  platformFeeRaw,
  minOutAfterSlippage,
  quoteMathError,
  quotedPlatformFeeRaw,
  solInputOverCap,
  swapCapCheck,
  swapReviewIdentity,
  type SwapCapInput,
} from "@/lib/vela/mainnet-swap";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

test("fee mint: wSOL first, then USDC, then USDT, on whichever side it sits", () => {
  assert.deepEqual(pickFeeMint(WSOL_MINT, BONK), { mint: WSOL_MINT, side: "input" });
  assert.deepEqual(pickFeeMint(BONK, WSOL_MINT), { mint: WSOL_MINT, side: "output" });
  assert.deepEqual(pickFeeMint(USDC_MINT, WSOL_MINT), { mint: WSOL_MINT, side: "output" });
  assert.deepEqual(pickFeeMint(JUP, USDC_MINT), { mint: USDC_MINT, side: "output" });
  assert.deepEqual(pickFeeMint(USDT_MINT, BONK), { mint: USDT_MINT, side: "input" });
  assert.equal(pickFeeMint(JUP, BONK), null);
});

test("fee account is the fee wallet's classic-SPL ATA for the fee mint (matches spl-token and fee-wallet.ts)", () => {
  for (const symbol of ["SOL", "USDC"]) {
    const t = tokenBySymbol(symbol);
    const expected = getAssociatedTokenAddressSync(new PublicKey(t.mint), new PublicKey(DEFAULT_FEE_WALLET), true).toBase58();
    assert.equal(feeAccountForToken(t), expected);
  }
});

test("platform fee raw (audit M7): recomputed client-side, never Jupiter's amount", () => {
  assert.equal(platformFeeRaw({ mint: WSOL_MINT, side: "input" }, 85, "100000000", "999"), 850_000n);
  // Output side: outAmount is after the fee, so fee = out * 85 / 9915 (rounded down).
  assert.equal(platformFeeRaw({ mint: WSOL_MINT, side: "output" }, 85, "100000000", "1000000"), 8_572n);
  assert.equal(platformFeeRaw(null, 85, "100000000", "12345"), 0n);
  assert.equal(platformFeeRaw({ mint: WSOL_MINT, side: "input" }, 0, "100000000", "1"), 0n);
  assert.equal(feeLine(null, 0), "None on this pair");
  assert.equal(feeLine({ mint: WSOL_MINT, side: "input" }, 85), "0.85%");
});

const base: SwapCapInput = {
  inputMint: WSOL_MINT,
  outputMint: BONK,
  inAmount: "100000000",
  outAmount: "1",
  feeRaw: 0n,
  feeSide: "input",
  swapUsdValue: 20,
  solPriceUsd: 200,
  simulatedOutflowLamports: 102_000_000,
};

test("cap: SOL input uses the larger of the input amount and the simulated outflow", () => {
  const r = swapCapCheck(base);
  assert.equal(r.ok, true);
  assert.equal(r.spendLamports, 102_000_000);
  assert.equal(swapCapCheck({ ...base, inAmount: String(SWAP_CAP_LAMPORTS + 1), simulatedOutflowLamports: 0 }).ok, false);
  assert.equal(swapCapCheck({ ...base, inAmount: String(SWAP_CAP_LAMPORTS), simulatedOutflowLamports: 0 }).ok, true);
  // Simulated outflow over the cap blocks even if the quoted input is small.
  assert.equal(swapCapCheck({ ...base, simulatedOutflowLamports: SWAP_CAP_LAMPORTS + 10 }).ok, false);
});

test("cap: SOL output values the input by what it buys in SOL (plus an output-side fee)", () => {
  const r = swapCapCheck({ ...base, inputMint: BONK, outputMint: WSOL_MINT, inAmount: "5", outAmount: "1990000000", feeRaw: 20_000_000n, feeSide: "output", simulatedOutflowLamports: 5000 });
  assert.equal(r.ok, false);
  assert.equal(r.spendLamports, 2_010_000_000);
  // 0.51 SOL of value was over the old 0.5 cap; it is within the 2 SOL swap cap now.
  assert.equal(swapCapCheck({ ...base, inputMint: BONK, outputMint: WSOL_MINT, inAmount: "5", outAmount: "490000000", feeRaw: 20_000_000n, feeSide: "output", simulatedOutflowLamports: 5000 }).ok, true);
});

test("cap: token-to-token uses USD value at the live SOL price, and refuses when it can't value it", () => {
  const ok = swapCapCheck({ ...base, inputMint: USDC_MINT, outputMint: BONK, swapUsdValue: 50, solPriceUsd: 200, simulatedOutflowLamports: 2_039_280 });
  assert.equal(ok.ok, true);
  assert.equal(ok.spendLamports, 250_000_000);
  const over = swapCapCheck({ ...base, inputMint: USDC_MINT, outputMint: BONK, swapUsdValue: 401, solPriceUsd: 200 });
  assert.equal(over.ok, false);
  const unknown = swapCapCheck({ ...base, inputMint: JUP, outputMint: BONK, swapUsdValue: null, solPriceUsd: 200 });
  assert.equal(unknown.ok, false);
  assert.match(unknown.ok ? "" : unknown.reason, /Can't price/);
  const noPrice = swapCapCheck({ ...base, inputMint: JUP, outputMint: BONK, swapUsdValue: 10, solPriceUsd: null });
  assert.equal(noPrice.ok, false);
});

test("swap cap is 2 SOL: exactly 2 SOL allowed, just above refused (any valuation path)", () => {
  assert.equal(MAINNET_SWAP_CAP_SOL, 2);
  assert.equal(SWAP_CAP_LAMPORTS, 2_000_000_000);
  assert.equal(OVER_SWAP_CAP_MESSAGE, "Over the beta swap limit (2 SOL)");
  // SOL input
  assert.equal(swapCapCheck({ ...base, inAmount: "2000000000", simulatedOutflowLamports: 2_000_000_000 }).ok, true);
  const over = swapCapCheck({ ...base, inAmount: "2000000001", simulatedOutflowLamports: 0 });
  assert.equal(over.ok, false);
  assert.match(over.ok ? "" : over.reason, /beta swap limit.*max 2 SOL/);
  // Simulated outflow just above the cap (e.g. rent on top of a 2 SOL input)
  assert.equal(swapCapCheck({ ...base, inAmount: "2000000000", simulatedOutflowLamports: 2_000_000_001 }).ok, false);
  // SOL output
  assert.equal(swapCapCheck({ ...base, inputMint: BONK, outputMint: WSOL_MINT, inAmount: "5", outAmount: "2000000000", feeRaw: 0n, feeSide: null, simulatedOutflowLamports: 0 }).ok, true);
  assert.equal(swapCapCheck({ ...base, inputMint: BONK, outputMint: WSOL_MINT, inAmount: "5", outAmount: "2000000001", feeRaw: 0n, feeSide: null, simulatedOutflowLamports: 0 }).ok, false);
  // Token-to-token via USD: $400 at $200/SOL = 2 SOL ok, $400.01 refused
  assert.equal(swapCapCheck({ ...base, inputMint: USDC_MINT, outputMint: BONK, swapUsdValue: 400, solPriceUsd: 200, simulatedOutflowLamports: 0 }).ok, true);
  assert.equal(swapCapCheck({ ...base, inputMint: USDC_MINT, outputMint: BONK, swapUsdValue: 400.01, solPriceUsd: 200, simulatedOutflowLamports: 0 }).ok, false);
  // Form pre-check and /api/swap-build body check
  assert.equal(solInputOverCap(WSOL_MINT, "2000000000"), false);
  assert.equal(solInputOverCap(WSOL_MINT, "2000000001"), true);
  const user = "GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c";
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "2000000000", userPublicKey: user }, isSolanaAddress).ok, true);
  const refused = parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "2000000001", userPublicKey: user }, isSolanaAddress);
  assert.deepEqual(refused, { ok: false, error: "Over the beta swap limit (2 SOL)" });
});

test("the swap cap doesn't leak: sends stay at 1 SOL, staking and dApp approvals at 0.5 SOL", () => {
  assert.equal(MAINNET_BETA_CAP_SOL, 0.5);
  assert.equal(CAP_LAMPORTS, 500_000_000);
  assert.equal(OVER_CAP_MESSAGE, "Over the beta limit (0.5 SOL)");
  // Sends (web app + extension popup): 1 SOL
  assert.equal(overCap(1_000_000_000), false);
  assert.equal(overCap(1_000_000_001), true);
  assert.equal(overCap(2_000_000_000), true);
  assert.equal(sendOverCap(1, "mainnet"), false);
  assert.equal(sendOverCap(2, "mainnet"), true);
  // dApp signing: 0.5 SOL
  assert.equal(capStatus({ signerIsFeePayer: true, decodedOutSol: 0.6, simulation: { ok: false } }, "mainnet").overCap, true);
});

test("cap line names the flow and cap actually enforced (Joe's stake review read as the 2 SOL swap limit)", () => {
  // Joe's iPhone review: stake 0.0001 SOL, new LST account rent on top, simulation succeeded.
  const stake = swapCapCheck({ ...base, inAmount: "100000", simulatedOutflowLamports: 854_475, capLamports: CAP_LAMPORTS });
  assert.equal(stake.ok, true);
  assert.equal(
    stake.ok ? betaCapLine(stake, "stake", CAP_LAMPORTS) : "",
    "Beta staking limit: about 0.000854475 of 0.5 SOL (simulated SOL leaving your wallet, before the network fee).",
  );
  // Unstake: SOL comes back, so the SOL-side value is what the 0.5 cap is checked against.
  const unstake = swapCapCheck({
    ...base,
    inputMint: BONK,
    outputMint: WSOL_MINT,
    inAmount: "5",
    outAmount: "100000000",
    feeRaw: 0n,
    feeSide: null,
    simulatedOutflowLamports: 0,
    capLamports: CAP_LAMPORTS,
  });
  assert.equal(unstake.ok, true);
  assert.match(unstake.ok ? betaCapLine(unstake, "stake", CAP_LAMPORTS) : "", /^Beta staking limit: about 0\.1 of 0\.5 SOL /);
  // Rent counts: a full 0.5 SOL stake plus new-account rent is refused, not waved through.
  const rentOver = swapCapCheck({ ...base, inAmount: String(CAP_LAMPORTS), simulatedOutflowLamports: CAP_LAMPORTS + 754_475, capLamports: CAP_LAMPORTS });
  assert.equal(rentOver.ok, false);
  assert.match(rentOver.ok ? "" : rentOver.reason, /max 0\.5 SOL/);
  // Normal swap is untouched: still the 2 SOL swap limit, with or without an explicit flow.
  const swap = swapCapCheck(base);
  assert.equal(swap.ok, true);
  assert.match(swap.ok ? betaCapLine(swap, "swap") : "", /^Beta swap limit: about 0\.102 of 2 SOL /);
  assert.equal(swap.ok ? betaCapLine(swap, undefined) : "", swap.ok ? betaCapLine(swap, "swap") : "x");
});

test("form pre-check and request validation", () => {
  assert.equal(solInputOverCap(WSOL_MINT, String(SWAP_CAP_LAMPORTS + 1)), true);
  assert.equal(solInputOverCap(WSOL_MINT, String(SWAP_CAP_LAMPORTS)), false);
  assert.equal(solInputOverCap(USDC_MINT, "999999999999"), false);
  const user = "GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c";
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "1000", slippageBps: 50, userPublicKey: user }, isSolanaAddress).ok, true);
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: WSOL_MINT, amount: "1000", userPublicKey: user }, isSolanaAddress).ok, false);
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "1.5", userPublicKey: user }, isSolanaAddress).ok, false);
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "1000", slippageBps: 5000, userPublicKey: user }, isSolanaAddress).ok, false);
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: String(SWAP_CAP_LAMPORTS + 1), userPublicKey: user }, isSolanaAddress).ok, false);
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "1000", userPublicKey: "nope" }, isSolanaAddress).ok, false);
  assert.equal(parseSwapBuildBody({ flow: "free", inputMint: WSOL_MINT, outputMint: BONK, amount: "1000", userPublicKey: user }, isSolanaAddress).ok, false);
  const legacy = parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "1000", userPublicKey: user }, isSolanaAddress);
  assert.equal(legacy.ok && legacy.value.flow, "swap");
});

/* ---------------- affordability ---------------- */
import {
  normalizeAmountInput,
  readableSwapError,
  swapSolBudget,
  swapSolBudgetMessage,
  swapSolShortfall,
  TOKEN_ACCOUNT_RENT,
} from "@/lib/vela/mainnet-swap";

const RENT_MIN = 329_600; // SIMD-0437 step 3
const FEE = 105_000;

test("affordability: Joe's real case (0.005739 SOL, 0.0051 SOL → USDC, nothing set up yet) is refused at that amount after the rent cut", () => {
  const input = {
    balanceLamports: 5_739_000,
    amountLamports: 5_100_000,
    feeAccountSetupLamports: TOKEN_ACCOUNT_RENT,
    outputAtaRentLamports: TOKEN_ACCOUNT_RENT,
    wsolTempRentLamports: TOKEN_ACCOUNT_RENT,
    networkFeeLamports: FEE,
    rentMinLamports: RENT_MIN,
  };
  const b = swapSolBudget(input);
  assert.equal(b.ok, false);
  assert.equal(b.setupLamports, 2 * TOKEN_ACCOUNT_RENT);
  assert.equal(b.needLamports, 5_100_000 + 3 * TOKEN_ACCOUNT_RENT + FEE);
  assert.equal(b.maxAmountLamports, 3_370_575);
  const msg = swapSolBudgetMessage(b, input, true)!;
  assert.match(
    msg,
    /^Not enough SOL: this swap needs about 0\.007469 SOL \(includes one-time account setup 0\.001509 SOL\)\./,
  );
  assert.match(msg, /Try up to 0\.00337 SOL/);
  assert.equal(swapSolShortfall(b, input), b.needLamports - input.balanceLamports);
});

test("affordability: enough SOL with setup suggests the max amount, and the max itself fits", () => {
  const base = {
    balanceLamports: 20_000_000,
    amountLamports: 19_000_000,
    feeAccountSetupLamports: TOKEN_ACCOUNT_RENT,
    outputAtaRentLamports: TOKEN_ACCOUNT_RENT,
    wsolTempRentLamports: TOKEN_ACCOUNT_RENT,
    networkFeeLamports: FEE,
    rentMinLamports: RENT_MIN,
  };
  const b = swapSolBudget(base);
  assert.equal(b.ok, false);
  const expectedMax = 20_000_000 - 2 * TOKEN_ACCOUNT_RENT - FEE - TOKEN_ACCOUNT_RENT;
  assert.equal(b.maxAmountLamports, expectedMax);
  assert.match(swapSolBudgetMessage(b, base, true)!, /Try up to 0\.017631 SOL\.$/);
  const atMax = swapSolBudget({ ...base, amountLamports: b.maxAmountLamports });
  assert.equal(atMax.ok, true);
  assert.equal(swapSolBudgetMessage(atMax, base, true), null);
  assert.equal(swapSolBudget({ ...base, amountLamports: b.maxAmountLamports + 1 }).ok, false);
});

test("affordability: accounts already open only reserve the fee and the rent minimum", () => {
  const s = {
    balanceLamports: 10_000_000,
    amountLamports: 0,
    feeAccountSetupLamports: 0,
    outputAtaRentLamports: 0,
    wsolTempRentLamports: 0,
    networkFeeLamports: FEE,
    rentMinLamports: RENT_MIN,
  };
  const b = swapSolBudget(s);
  assert.equal(b.maxAmountLamports, 10_000_000 - FEE - RENT_MIN);
  assert.equal(swapSolBudget({ ...s, amountLamports: b.maxAmountLamports }).ok, true);
  // Leaving a few lamports (below the rent minimum) is refused.
  assert.equal(swapSolBudget({ ...s, amountLamports: 10_000_000 - FEE - 1_000 }).ok, false);
});

test("affordability: token input still needs SOL for the output account and fee", () => {
  const s = {
    balanceLamports: 700_000,
    amountLamports: 0,
    feeAccountSetupLamports: 0,
    outputAtaRentLamports: TOKEN_ACCOUNT_RENT,
    wsolTempRentLamports: 0,
    networkFeeLamports: FEE,
    rentMinLamports: RENT_MIN,
  };
  const b = swapSolBudget(s);
  assert.equal(b.ok, false);
  assert.match(swapSolBudgetMessage(b, s, false)!, /includes one-time account setup 0\.000755 SOL/);
  assert.equal(swapSolBudget({ ...s, balanceLamports: 5_000_000 }).ok, true);
});

test("simulation errors read as sentences", () => {
  assert.match(readableSwapError('{"InstructionError":[4,{"Custom":1}]}'), /^Not enough SOL/);
  assert.match(
    readableSwapError("x", ["Program log: Transfer: insufficient lamports 100, need 2039280"]),
    /^Not enough SOL/,
  );
  assert.match(readableSwapError('{"InstructionError":[5,{"Custom":6001}]}'), /slippage/);
  assert.match(readableSwapError("custom program error: 0x1771"), /slippage/);
  assert.match(
    readableSwapError('{"InsufficientFundsForRent":{"account_index":0}}'),
    /rent minimum/,
  );
  assert.match(readableSwapError('"BlockhashNotFound"'), /expired/);
  assert.match(readableSwapError('{"InstructionError":[2,{"Custom":42}]}'), /^The swap would fail/);
  assert.doesNotMatch(
    readableSwapError('{"InstructionError":[2,{"Custom":10}]}'),
    /Not enough SOL/,
  );
});

test("amount input: one leading zero, one dot", () => {
  assert.equal(normalizeAmountInput("00.0051"), "0.0051");
  assert.equal(normalizeAmountInput("0005"), "5");
  assert.equal(normalizeAmountInput(".5"), "0.5");
  assert.equal(normalizeAmountInput("1.2.3"), "1.23");
  assert.equal(normalizeAmountInput("0"), "0");
  assert.equal(normalizeAmountInput("0,25"), "0.25");
  assert.equal(normalizeAmountInput("abc"), "");
  assert.equal(normalizeAmountInput("10"), "10");
});

test("audit M7: minimum received is recomputed from outAmount and one slippage haircut", () => {
  assert.equal(minOutAfterSlippage(1_400_000n, 50), 1_393_000n);
  assert.equal(minOutAfterSlippage(999n, 1_000), 899n); // 899.1 rounded down
  assert.equal(minOutAfterSlippage(1_000n, 0), 1_000n);
});

test("audit M7: the quote's threshold and fee must match the client's own math (1 unit rounding)", () => {
  const q = { inputMint: WSOL_MINT, outputMint: USDC_MINT, inAmount: "10000000", outAmount: "1400000", otherAmountThreshold: "1393000", priceImpactPct: "0", slippageBps: 50, route: "x", swapUsdValue: null, platformFeeAmount: null };
  assert.equal(quoteMathError({ quote: q, fee: null, feeBps: 0 }), null);
  assert.equal(quoteMathError({ quote: { ...q, otherAmountThreshold: "1393001" }, fee: null, feeBps: 0 }), null);
  assert.equal(quoteMathError({ quote: { ...q, otherAmountThreshold: "1392999" }, fee: null, feeBps: 0 }), null);
  // A threshold lowered (or inflated) by the server beyond rounding is refused.
  assert.match(quoteMathError({ quote: { ...q, otherAmountThreshold: "1300000" }, fee: null, feeBps: 0 })!, /minimum received/);
  assert.match(quoteMathError({ quote: { ...q, otherAmountThreshold: "1399000" }, fee: null, feeBps: 0 })!, /minimum received/);
  // Slippage above the beta max or junk amounts are refused.
  assert.match(quoteMathError({ quote: { ...q, slippageBps: 1_001 }, fee: null, feeBps: 0 })!, /slippage/);
  assert.match(quoteMathError({ quote: { ...q, outAmount: "1e6" }, fee: null, feeBps: 0 })!, /amounts/);
  // Jupiter /quote reports platformFee.amount in OUTPUT units even when wSOL (input) collects
  // it: 1,400,000 * 85 / 9915 = 12,002, not 85,000 lamports. The old input-unit comparison was
  // the live "fee doesn't match" bug on every SOL-input swap.
  const inFee = { mint: WSOL_MINT, side: "input" as const };
  assert.equal(quoteMathError({ quote: { ...q, platformFeeAmount: "12002" }, fee: inFee, feeBps: 85 }), null);
  assert.match(quoteMathError({ quote: { ...q, platformFeeAmount: "85000" }, fee: inFee, feeBps: 85 })!, /fee/);
  assert.match(quoteMathError({ quote: q, fee: inFee, feeBps: 85 })!, /missing/);
  assert.match(quoteMathError({ quote: { ...q, platformFeeAmount: "12002" }, fee: inFee, feeBps: 86 })!, /fee/);
  // Output-side fee: 1,400,000 * 85 / 9915 = 12,002.
  const outFee = { mint: USDC_MINT, side: "output" as const };
  assert.equal(quoteMathError({ quote: { ...q, platformFeeAmount: "12002" }, fee: outFee, feeBps: 85 }), null);
  assert.equal(quoteMathError({ quote: { ...q, platformFeeAmount: "12003" }, fee: outFee, feeBps: 85 }), null);
  assert.match(quoteMathError({ quote: { ...q, platformFeeAmount: "12005" }, fee: outFee, feeBps: 85 })!, /fee/);
  assert.match(quoteMathError({ quote: { ...q, platformFeeAmount: "abc" }, fee: outFee, feeBps: 85 })!, /fee/);
});

test("swap fee regression: screenshot shapes, directions and LST normal swap use Jupiter output units", () => {
  const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
  const JITO = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
  // Raw shapes from Joe's 2026-12-13 phone quotes (displayed output, 0.5% slippage), plus
  // reverse/stable directions. Threshold and quoted fee are recomputed independently here.
  const cases = [
    [WSOL_MINT, BONK, "500000", "1522833000"],
    [WSOL_MINT, WIF, "500000", "254215"],
    [WSOL_MINT, JUP, "1482000", "420507"],
    [WSOL_MINT, JITO, "1482000", "1117000"], // normal Swap, not Stake: 85 bps stays
    [BONK, WSOL_MINT, "1522833000", "500000"],
    [USDC_MINT, BONK, "1000000", "20000000000"],
    [JUP, USDC_MINT, "1000000", "250000"],
    [USDT_MINT, WSOL_MINT, "1000000", "14000000"],
    [WSOL_MINT, USDC_MINT, "1000000000", "70725541"], // recorded live quote below
    [WSOL_MINT, USDC_MINT, "1000", "70"], // tiny: quoted fee rounds to 0 output units
  ] as const;
  for (const [inputMint, outputMint, inAmount, outAmount] of cases) {
    const fee = pickFeeMint(inputMint, outputMint)!;
    const expected = (BigInt(outAmount) * 85n) / 9915n;
    const quote = { inputMint, outputMint, inAmount, outAmount, otherAmountThreshold: String((BigInt(outAmount) * 9950n) / 10000n), priceImpactPct: "0", slippageBps: 50, route: "x", swapUsdValue: null, platformFeeAmount: String(expected) };
    assert.equal(quotedPlatformFeeRaw(85, outAmount), expected);
    assert.equal(quoteMathError({ quote, fee, feeBps: 85 }), null, `${inputMint}->${outputMint}`);
    assert.equal(quoteMathError({ quote: { ...quote, platformFeeAmount: String(expected + 1n) }, fee, feeBps: 85 }), null, "1 unit rounding");
    assert.match(quoteMathError({ quote: { ...quote, platformFeeAmount: String(expected + 2n) }, fee, feeBps: 85 })!, /fee/, "higher fee refused");
    assert.match(quoteMathError({ quote: { ...quote, platformFeeAmount: null }, fee, feeBps: 85 })!, /missing/);
  }
  // Exact recorded live Jupiter vector (swap-quote.test.ts): fee is USDC output units.
  assert.equal(quotedPlatformFeeRaw(85, "70725541"), 606320n);
  // Collected-fee math is unchanged: input wSOL account must still receive 85 bps of input.
  assert.equal(platformFeeRaw({ mint: WSOL_MINT, side: "input" }, 85, "500000", "1522833000"), 4250n);
});

test("prepared review identity: a late prepare never labels the pair now on screen (#326)", () => {
  const user = "11111111111111111111111111111111";
  const captured = swapReviewIdentity({
    user, inputMint: WSOL_MINT, inputDecimals: 9, outputMint: BONK, outputDecimals: 5, amountRaw: "500000000", slippageBps: 50,
  })!;
  assert.equal(preparedReviewMatches(captured, { ...captured }), true, "the legitimate review still shows");
  // The reviewed bug by name: Review SOL->coin, Chart while preparing, Sell
  // flips to coin->SOL with the amount cleared, then the prepare resolves.
  const afterSell = swapReviewIdentity({
    user, inputMint: BONK, inputDecimals: 5, outputMint: WSOL_MINT, outputDecimals: 9, amountRaw: null, slippageBps: 50,
  });
  assert.equal(preparedReviewMatches(captured, afterSell), false, "prepare resolves after Sell pair change");
  // Flip with a coincidentally equal raw amount still mismatches on mints.
  assert.equal(preparedReviewMatches(captured, { ...captured, inputMint: BONK, inputDecimals: 5, outputMint: WSOL_MINT, outputDecimals: 9 }), false);
  assert.equal(preparedReviewMatches(captured, { ...captured, amountRaw: "500000001" }), false, "amount edited during prepare");
  assert.equal(preparedReviewMatches(captured, { ...captured, slippageBps: 100 }), false, "slippage changed");
  assert.equal(preparedReviewMatches(captured, { ...captured, user: BONK }), false, "wallet changed");
  assert.equal(preparedReviewMatches(captured, { ...captured, inputDecimals: 6 }), false, "same mint, wrong input decimals");
  assert.equal(preparedReviewMatches(captured, { ...captured, outputDecimals: 9 }), false, "same mint, wrong output decimals");
  assert.equal(swapReviewIdentity({ ...captured, amountRaw: null }), null, "no readable amount, no identity");
  assert.equal(swapReviewIdentity({ ...captured, amountRaw: "" }), null);
  assert.equal(swapReviewIdentity({ ...captured, user: null }), null, "no unlocked wallet, no identity");
  assert.equal(preparedReviewMatches(captured, null), false, "an unformable current identity never matches");
});
