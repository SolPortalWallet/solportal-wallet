/**
 * Mainnet Swap (beta): pure rules shared by the /api/swap-build route, the Swap tab and tests.
 *
 * FEE ACCOUNT: Jupiter's Metis API takes the platform fee into any initialized token account
 * whose mint is the swap's input or output mint (ExactIn). SolPortal collects only in
 * "treasury" mints (wSOL, then USDC, then USDT), into the fee wallet's associated token account.
 * A pair with none of them pays no platform fee. If that ATA does not exist yet, the swap
 * transaction creates it idempotently first (the swapper pays its ~0.00204 SOL rent once per
 * mint, ever; the account belongs to the fee wallet). The confirm screen shows that line.
 *
 * BETA CAP (0.5 SOL of value per swap), documented choice: the SOL value spent is the LARGEST of
 *  - the simulated native-SOL outflow of the wallet, excluding the network fee (covers SOL
 *    inputs, wrapping, new token-account rent and the fee-account setup);
 *  - SOL input: the quoted input amount;
 *  - SOL output: the quoted output amount plus any platform fee taken in SOL (what the input is worth in SOL);
 *  - any other pair: Jupiter's swapUsdValue converted at the live SOL/USD price.
 * A non-SOL pair with no USD value or no SOL price is refused (we can't prove it's under the cap).
 */
import { CAP_LAMPORTS, LAMPORTS, MAINNET_BETA_CAP_SOL } from "@/lib/vela/mainnet-core";

export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/** Fee mints in order of preference. All three are classic SPL Token mints. */
export const TREASURY_MINTS = [WSOL_MINT, USDC_MINT, USDT_MINT] as const;
/** Rent for a 165-byte token account (the fee ATA, or a new output account). */
export const TOKEN_ACCOUNT_RENT = 2_039_280;
/** Highest slippage the mainnet beta accepts (10%). */
export const MAINNET_MAX_SLIPPAGE_BPS = 1_000;

export type FeeSide = { mint: string; side: "input" | "output" };

export function pickFeeMint(inputMint: string, outputMint: string): FeeSide | null {
  for (const mint of TREASURY_MINTS) {
    if (mint === inputMint) return { mint, side: "input" };
    if (mint === outputMint) return { mint, side: "output" };
  }
  return null;
}

/** Platform fee in raw units of the fee mint. Input side: bps of inAmount; output side: Jupiter's quoted amount. */
export function platformFeeRaw(fee: FeeSide | null, feeBps: number, inAmount: string, quotedFeeAmount: string | null): bigint {
  if (!fee || feeBps <= 0) return 0n;
  if (fee.side === "input") return (BigInt(inAmount) * BigInt(feeBps)) / 10_000n;
  return quotedFeeAmount && /^\d+$/.test(quotedFeeAmount) ? BigInt(quotedFeeAmount) : 0n;
}

export type SwapCapInput = {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  /** Platform fee raw amount and the side it is taken on. */
  feeRaw: bigint;
  feeSide: FeeSide["side"] | null;
  /** Jupiter's swapUsdValue, if it sent one. */
  swapUsdValue: number | null;
  solPriceUsd: number | null;
  /** -(simulated SOL change + network fee), in lamports; null when simulation failed. */
  simulatedOutflowLamports: number | null;
};

export type SwapCapResult =
  | { ok: true; spendLamports: number; basis: string }
  | { ok: false; spendLamports: number | null; reason: string };

export function swapCapCheck(s: SwapCapInput): SwapCapResult {
  const sim = s.simulatedOutflowLamports !== null && s.simulatedOutflowLamports > 0 ? s.simulatedOutflowLamports : 0;
  let value: number | null = null;
  let basis = "";
  if (s.inputMint === WSOL_MINT) {
    value = Number(BigInt(s.inAmount));
    basis = "SOL you pay";
  } else if (s.outputMint === WSOL_MINT) {
    value = Number(BigInt(s.outAmount) + (s.feeSide === "output" ? s.feeRaw : 0n));
    basis = "SOL value of what you pay (from the quote)";
  } else if (s.swapUsdValue !== null && s.swapUsdValue > 0 && s.solPriceUsd !== null && s.solPriceUsd > 0) {
    value = Math.round((s.swapUsdValue / s.solPriceUsd) * LAMPORTS);
    basis = "USD value converted at the live SOL price";
  }
  if (value === null) {
    return {
      ok: false,
      spendLamports: sim || null,
      reason: `Can't value this swap in SOL right now, so the ${MAINNET_BETA_CAP_SOL} SOL beta limit can't be checked. Try a pair with SOL or USDC.`,
    };
  }
  const spend = Math.max(value, sim);
  if (sim > value) basis = "simulated SOL leaving your wallet";
  if (spend > CAP_LAMPORTS) {
    return { ok: false, spendLamports: spend, reason: `Over the beta limit: this swap is worth about ${(spend / LAMPORTS).toFixed(4)} SOL (max ${MAINNET_BETA_CAP_SOL} SOL).` };
  }
  return { ok: true, spendLamports: spend, basis };
}

/** Quick pre-check on the form: SOL input above the cap never reaches a quote build. */
export function solInputOverCap(inputMint: string, rawAmount: string | null): boolean {
  if (inputMint !== WSOL_MINT || !rawAmount || !/^\d+$/.test(rawAmount)) return false;
  return BigInt(rawAmount) > BigInt(CAP_LAMPORTS);
}

/** What the confirm screen shows for the platform fee. */
export function feeLine(fee: FeeSide | null, feeBps: number): string {
  if (!fee || feeBps <= 0) return "None on this pair";
  return `${(feeBps / 100).toFixed(2)}%`;
}

export type SwapBuildRequestBody = {
  inputMint: string;
  outputMint: string;
  amount: string;
  slippageBps: number;
  userPublicKey: string;
};

/** What /api/swap-build returns: an unsigned v0 transaction plus everything the confirm screen shows. */
export type SwapBuildResponse = {
  /** base64 wire bytes, unsigned, fee payer = userPublicKey */
  transaction: string;
  lastValidBlockHeight: number;
  quote: {
    inputMint: string;
    outputMint: string;
    inAmount: string;
    outAmount: string;
    otherAmountThreshold: string;
    priceImpactPct: string;
    slippageBps: number;
    route: string;
    swapUsdValue: number | null;
    platformFeeAmount: string | null;
  };
  feeBps: number;
  fee: FeeSide | null;
  feeAccount: string | null;
  /** True when this transaction also creates the fee wallet's token account (one-time rent). */
  createsFeeAccount: boolean;
};

/** Checks the request body before anything goes to Jupiter. */
export function parseSwapBuildBody(body: unknown, isAddress: (v: string) => boolean): { ok: true; value: SwapBuildRequestBody } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "invalid body" };
  const b = body as Record<string, unknown>;
  const inputMint = typeof b.inputMint === "string" ? b.inputMint.trim() : "";
  const outputMint = typeof b.outputMint === "string" ? b.outputMint.trim() : "";
  const userPublicKey = typeof b.userPublicKey === "string" ? b.userPublicKey.trim() : "";
  const amount = typeof b.amount === "string" ? b.amount.trim() : "";
  const slippageBps = typeof b.slippageBps === "number" ? b.slippageBps : 50;
  if (!isAddress(inputMint)) return { ok: false, error: "invalid inputMint" };
  if (!isAddress(outputMint)) return { ok: false, error: "invalid outputMint" };
  if (inputMint === outputMint) return { ok: false, error: "inputMint and outputMint must differ" };
  if (!isAddress(userPublicKey)) return { ok: false, error: "invalid userPublicKey" };
  if (!/^[1-9]\d{0,19}$/.test(amount)) return { ok: false, error: "amount must be a positive integer in base units" };
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > MAINNET_MAX_SLIPPAGE_BPS) {
    return { ok: false, error: `slippageBps must be 1–${MAINNET_MAX_SLIPPAGE_BPS}` };
  }
  if (inputMint === WSOL_MINT && BigInt(amount) > BigInt(CAP_LAMPORTS)) return { ok: false, error: `Over the beta limit (${MAINNET_BETA_CAP_SOL} SOL)` };
  return { ok: true, value: { inputMint, outputMint, amount, slippageBps, userPublicKey } };
}
