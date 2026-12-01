import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@/lib/vela/spl-lite";
import { CAP_LAMPORTS } from "@/lib/vela/mainnet-core";
import { feeAccountForToken, DEFAULT_FEE_WALLET } from "@/lib/vela/fee-wallet";
import { tokenBySymbol } from "@/lib/vela/tokens";
import { isSolanaAddress } from "@/lib/vela/address";
import {
  USDC_MINT,
  USDT_MINT,
  WSOL_MINT,
  feeLine,
  parseSwapBuildBody,
  pickFeeMint,
  platformFeeRaw,
  solInputOverCap,
  swapCapCheck,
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

test("platform fee raw: bps of input on the input side, Jupiter's amount on the output side", () => {
  assert.equal(platformFeeRaw({ mint: WSOL_MINT, side: "input" }, 85, "100000000", "999"), 850_000n);
  assert.equal(platformFeeRaw({ mint: WSOL_MINT, side: "output" }, 85, "100000000", "12345"), 12_345n);
  assert.equal(platformFeeRaw(null, 85, "100000000", "12345"), 0n);
  assert.equal(platformFeeRaw({ mint: WSOL_MINT, side: "input" }, 0, "100000000", null), 0n);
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
  assert.equal(swapCapCheck({ ...base, inAmount: String(CAP_LAMPORTS + 1), simulatedOutflowLamports: 0 }).ok, false);
  assert.equal(swapCapCheck({ ...base, inAmount: String(CAP_LAMPORTS), simulatedOutflowLamports: 0 }).ok, true);
  // Simulated outflow over the cap blocks even if the quoted input is small.
  assert.equal(swapCapCheck({ ...base, simulatedOutflowLamports: CAP_LAMPORTS + 10 }).ok, false);
});

test("cap: SOL output values the input by what it buys in SOL (plus an output-side fee)", () => {
  const r = swapCapCheck({ ...base, inputMint: BONK, outputMint: WSOL_MINT, inAmount: "5", outAmount: "490000000", feeRaw: 20_000_000n, feeSide: "output", simulatedOutflowLamports: 5000 });
  assert.equal(r.ok, false);
  assert.equal(r.spendLamports, 510_000_000);
});

test("cap: token-to-token uses USD value at the live SOL price, and refuses when it can't value it", () => {
  const ok = swapCapCheck({ ...base, inputMint: USDC_MINT, outputMint: BONK, swapUsdValue: 50, solPriceUsd: 200, simulatedOutflowLamports: 2_039_280 });
  assert.equal(ok.ok, true);
  assert.equal(ok.spendLamports, 250_000_000);
  const over = swapCapCheck({ ...base, inputMint: USDC_MINT, outputMint: BONK, swapUsdValue: 101, solPriceUsd: 200 });
  assert.equal(over.ok, false);
  const unknown = swapCapCheck({ ...base, inputMint: JUP, outputMint: BONK, swapUsdValue: null, solPriceUsd: 200 });
  assert.equal(unknown.ok, false);
  assert.match(unknown.ok ? "" : unknown.reason, /Can't value/);
  const noPrice = swapCapCheck({ ...base, inputMint: JUP, outputMint: BONK, swapUsdValue: 10, solPriceUsd: null });
  assert.equal(noPrice.ok, false);
});

test("form pre-check and request validation", () => {
  assert.equal(solInputOverCap(WSOL_MINT, String(CAP_LAMPORTS + 1)), true);
  assert.equal(solInputOverCap(WSOL_MINT, String(CAP_LAMPORTS)), false);
  assert.equal(solInputOverCap(USDC_MINT, "999999999999"), false);
  const user = "GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c";
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "1000", slippageBps: 50, userPublicKey: user }, isSolanaAddress).ok, true);
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: WSOL_MINT, amount: "1000", userPublicKey: user }, isSolanaAddress).ok, false);
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "1.5", userPublicKey: user }, isSolanaAddress).ok, false);
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "1000", slippageBps: 5000, userPublicKey: user }, isSolanaAddress).ok, false);
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: String(CAP_LAMPORTS + 1), userPublicKey: user }, isSolanaAddress).ok, false);
  assert.equal(parseSwapBuildBody({ inputMint: WSOL_MINT, outputMint: BONK, amount: "1000", userPublicKey: "nope" }, isSolanaAddress).ok, false);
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

const RENT_MIN = 890_880;
const FEE = 105_000;

test("affordability: Joe's real case (0.005739 SOL, 0.0051 SOL → USDC, nothing set up yet) is refused with no amount to try", () => {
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
  assert.equal(b.maxAmountLamports, 0);
  const msg = swapSolBudgetMessage(b, input, true)!;
  assert.match(
    msg,
    /^Not enough SOL: this swap needs about 0\.011323 SOL \(includes one-time account setup 0\.004079 SOL\)\./,
  );
  assert.match(msg, /add about 0\.005584 SOL/);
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
  assert.match(swapSolBudgetMessage(b, base, true)!, /Try up to 0\.013777 SOL\.$/);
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
    balanceLamports: 1_500_000,
    amountLamports: 0,
    feeAccountSetupLamports: 0,
    outputAtaRentLamports: TOKEN_ACCOUNT_RENT,
    wsolTempRentLamports: 0,
    networkFeeLamports: FEE,
    rentMinLamports: RENT_MIN,
  };
  const b = swapSolBudget(s);
  assert.equal(b.ok, false);
  assert.match(swapSolBudgetMessage(b, s, false)!, /includes one-time account setup 0\.00204 SOL/);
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
