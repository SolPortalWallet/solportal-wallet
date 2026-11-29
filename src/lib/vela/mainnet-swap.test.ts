import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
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
