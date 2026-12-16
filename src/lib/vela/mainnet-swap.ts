// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet Swap (beta): pure rules shared by the /api/swap-build route, the Swap tab and tests.
 *
 * FEE ACCOUNT: Jupiter's Metis API takes the platform fee into any initialized token account
 * whose mint is the swap's input or output mint (ExactIn). SolPortal collects only in
 * "treasury" mints (wSOL, then USDC, then USDT), into the fee wallet's associated token account.
 * A pair with none of them pays no platform fee. If that ATA does not exist yet, the swap
 * transaction creates it idempotently first (the swapper pays its new-account rent once per
 * mint, ever; the account belongs to the fee wallet). The confirm screen shows that line.
 *
 * BETA SWAP CAP (MAINNET_SWAP_CAP_SOL = 2 SOL of value per swap; sends and dApp approvals stay at
 * MAINNET_BETA_CAP_SOL = 0.5), documented choice: the SOL value spent is the LARGEST of
 *  - the simulated native-SOL outflow of the wallet, excluding the network fee (covers SOL
 *    inputs, wrapping, new token-account rent and the fee-account setup);
 *  - SOL input: the quoted input amount;
 *  - SOL output: the quoted output amount plus any platform fee taken in SOL (what the input is worth in SOL);
 *  - any other pair: Jupiter's swapUsdValue converted at the live SOL/USD price.
 * A non-SOL pair with no USD value or no SOL price is refused (we can't prove it's under the cap).
 */
import { formatSol, LAMPORTS, MAINNET_SWAP_CAP_SOL, OVER_SWAP_CAP_MESSAGE, SWAP_CAP_LAMPORTS } from "@/lib/vela/mainnet-core";
import { SWAP_PRIORITY_MAX_LAMPORTS } from "@/lib/vela/priority-fee";
import { NEW_STANDARD_TOKEN_ACCOUNT_RENT_LAMPORTS } from "@/lib/vela/rent";

export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/** Fee mints in order of preference. All three are classic SPL Token mints. */
export const TREASURY_MINTS = [WSOL_MINT, USDC_MINT, USDT_MINT] as const;
/** Fallback rent for a new standard 165-byte token account; the client asks RPC first. */
export const TOKEN_ACCOUNT_RENT = NEW_STANDARD_TOKEN_ACCOUNT_RENT_LAMPORTS;
/** Highest slippage the mainnet beta accepts (10%). */
export const MAINNET_MAX_SLIPPAGE_BPS = 1_000;

export type FeeSide = { mint: string; side: "input" | "output" };

/**
 * Identity of one mainnet swap review (#326 review, 2026-12-16). Preparing
 * a review awaits imports, mint reads and a build; the pair, amount,
 * slippage or wallet on screen can all change meanwhile (coin-sheet Sell,
 * picker, flip, edits). A prepared transaction may therefore only ever be
 * shown while the screen still names exactly the review it was prepared
 * for. Decimals ride along because they are what rescale the confirm
 * sheet's amounts: same mints with wrong decimals would still mislabel.
 */
export type SwapReviewIdentity = {
  user: string;
  inputMint: string;
  inputDecimals: number;
  outputMint: string;
  outputDecimals: number;
  amountRaw: string;
  slippageBps: number;
};

/** Null when no review identity can be formed (no unlocked wallet, no readable amount). */
export function swapReviewIdentity(args: {
  user: string | null;
  inputMint: string;
  inputDecimals: number;
  outputMint: string;
  outputDecimals: number;
  amountRaw: string | null;
  slippageBps: number;
}): SwapReviewIdentity | null {
  if (!args.user || !args.amountRaw || !/^\d+$/.test(args.amountRaw)) return null;
  return { ...args, user: args.user, amountRaw: args.amountRaw };
}

/** Exact equality on every field; an unformable current identity never matches. */
export function preparedReviewMatches(captured: SwapReviewIdentity, current: SwapReviewIdentity | null): boolean {
  return (
    current !== null &&
    captured.user === current.user &&
    captured.inputMint === current.inputMint &&
    captured.inputDecimals === current.inputDecimals &&
    captured.outputMint === current.outputMint &&
    captured.outputDecimals === current.outputDecimals &&
    captured.amountRaw === current.amountRaw &&
    captured.slippageBps === current.slippageBps
  );
}

export function pickFeeMint(inputMint: string, outputMint: string): FeeSide | null {
  for (const mint of TREASURY_MINTS) {
    if (mint === inputMint) return { mint, side: "input" };
    if (mint === outputMint) return { mint, side: "output" };
  }
  return null;
}

/**
 * Platform fee in raw units of the fee mint, recomputed here from the quote's own amounts and the
 * pinned bps (audit M7: Jupiter's / the server's `platformFeeAmount` is never trusted).
 * Input side: bps of inAmount. Output side: outAmount is what's left AFTER the fee, so
 * fee = outAmount * bps / (10000 - bps) (rounded down; within 1 unit of Jupiter's own rounding).
 */
export function platformFeeRaw(fee: FeeSide | null, feeBps: number, inAmount: string, outAmount: string): bigint {
  if (!fee || feeBps <= 0 || feeBps >= 10_000) return 0n;
  if (fee.side === "input") return /^\d+$/.test(inAmount) ? (BigInt(inAmount) * BigInt(feeBps)) / 10_000n : 0n;
  return /^\d+$/.test(outAmount) ? (BigInt(outAmount) * BigInt(feeBps)) / BigInt(10_000 - feeBps) : 0n;
}

/**
 * Jupiter's ExactIn /quote platformFee.amount is always in OUTPUT-token raw units: the quote
 * request carries only platformFeeBps, not the fee account (that is sent later to
 * /swap-instructions, where its mint may be either side), and outAmount is documented as after
 * platform fees. A recorded live SOL->USDC quote proves the units: outAmount 70,725,541 and
 * platformFee.amount 606,320, exactly 85 bps of their gross. This is therefore NOT the amount
 * an input-side fee account receives; platformFeeRaw above remains the collected-fee check used
 * against the final simulation, and the route instruction independently pins the bps.
 */
export function quotedPlatformFeeRaw(feeBps: number, outAmount: string): bigint {
  if (!Number.isInteger(feeBps) || feeBps <= 0 || feeBps >= 10_000 || !/^\d+$/.test(outAmount)) return 0n;
  return (BigInt(outAmount) * BigInt(feeBps)) / BigInt(10_000 - feeBps);
}

/** Minimum received for a quoted output after one slippage haircut (rounded down, like Jupiter). */
export function minOutAfterSlippage(outAmount: bigint, slippageBps: number): bigint {
  const s = BigInt(Math.max(0, Math.min(10_000, Math.trunc(slippageBps))));
  return (outAmount * (10_000n - s)) / 10_000n;
}

/** Rounding slack (raw units) allowed between the server's numbers and the client's own math. */
export const QUOTE_ROUNDING_UNITS = 1n;

/**
 * Audit M7: recompute the minimum received (otherAmountThreshold) and the SolPortal fee from
 * outAmount / inAmount, slippageBps and fee bps, and refuse if the server's numbers differ by more
 * than rounding. Null when they add up.
 */
export function quoteMathError(b: Pick<SwapBuildResponse, "quote" | "fee" | "feeBps">): string | null {
  const q = b.quote;
  if (!/^\d+$/.test(q.inAmount) || !/^\d+$/.test(q.outAmount) || !/^\d+$/.test(q.otherAmountThreshold)) return "The quote's amounts aren't readable.";
  if (!Number.isInteger(q.slippageBps) || q.slippageBps < 0 || q.slippageBps > MAINNET_MAX_SLIPPAGE_BPS) return "The quote's slippage is outside what SolPortal allows.";
  const expectedMin = minOutAfterSlippage(BigInt(q.outAmount), q.slippageBps);
  const shownMin = BigInt(q.otherAmountThreshold);
  const off = shownMin > expectedMin ? shownMin - expectedMin : expectedMin - shownMin;
  if (off > QUOTE_ROUNDING_UNITS) return "The quote's minimum received doesn't match its price and slippage.";
  if (b.fee && b.feeBps > 0) {
    if (!Number.isInteger(b.feeBps) || b.feeBps >= 10_000) return "The quote's SolPortal fee doesn't match the fee rate.";
    if (q.platformFeeAmount === null || q.platformFeeAmount === undefined) return "The quote is missing its SolPortal fee.";
    if (!/^\d+$/.test(q.platformFeeAmount)) return "The quote's fee isn't readable.";
    // Output-token units even when the fee account collects the input treasury mint (see above).
    const expectedFee = quotedPlatformFeeRaw(b.feeBps, q.outAmount);
    const got = BigInt(q.platformFeeAmount);
    const diff = got > expectedFee ? got - expectedFee : expectedFee - got;
    if (diff > QUOTE_ROUNDING_UNITS) return "The quote's SolPortal fee doesn't match the fee rate.";
  }
  return null;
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
  /**
   * Audit M2: the input token's USD price from SolPortal's own price feed (not the quote), with its
   * decimals. `null` means the caller looked and found none: a non-SOL input is then refused.
   * Leave undefined only where no independent check applies (older callers, tests of the quote path).
   */
  inputUsdPrice?: number | null;
  inputDecimals?: number | null;
  /** Audit M3: the cap for this flow in lamports (stake 0.5 SOL); defaults to the 2 SOL swap cap. */
  capLamports?: number;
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
  // Audit M2: value the input independently of the quote and take the larger of the two.
  if (s.inputMint !== WSOL_MINT && s.inputUsdPrice !== undefined) {
    const dec = s.inputDecimals;
    if (s.inputUsdPrice === null || !(s.inputUsdPrice > 0) || dec === null || dec === undefined || s.solPriceUsd === null || !(s.solPriceUsd > 0)) {
      return {
        ok: false,
        spendLamports: sim || null,
        reason: `Can't check this token's price right now, so the beta limit can't be checked. Try again in a moment, or swap a token with a known price.`,
      };
    }
    const independent = Math.round(((Number(BigInt(s.inAmount)) / 10 ** dec) * s.inputUsdPrice / s.solPriceUsd) * LAMPORTS);
    if (value === null || independent > value) {
      value = independent;
      basis = "SOL value of what you pay (SolPortal price)";
    }
  }
  if (value === null) {
    return {
      ok: false,
      spendLamports: sim || null,
      reason: `Can't price this swap right now, so the ${MAINNET_SWAP_CAP_SOL} SOL beta swap limit can't be checked. Try again in a moment, or swap from SOL.`,
    };
  }
  const spend = Math.max(value, sim);
  if (sim > value) basis = "simulated SOL leaving your wallet, before the network fee";
  const cap = s.capLamports ?? SWAP_CAP_LAMPORTS;
  if (spend > cap) {
    const reason =
      s.capLamports === undefined
        ? `Over the beta swap limit: this swap is worth about ${(spend / LAMPORTS).toFixed(4)} SOL (max ${MAINNET_SWAP_CAP_SOL} SOL).`
        : `Over the beta limit: this is worth about ${(spend / LAMPORTS).toFixed(4)} SOL (max ${cap / LAMPORTS} SOL).`;
    return { ok: false, spendLamports: spend, reason };
  }
  return { ok: true, spendLamports: spend, basis };
}

/** Quick pre-check on the form: SOL input above the cap never reaches a quote build. */
export function solInputOverCap(inputMint: string, rawAmount: string | null): boolean {
  if (inputMint !== WSOL_MINT || !rawAmount || !/^\d+$/.test(rawAmount)) return false;
  return BigInt(rawAmount) > BigInt(SWAP_CAP_LAMPORTS);
}

/** What the confirm screen shows for the platform fee. */
export function feeLine(fee: FeeSide | null, feeBps: number): string {
  if (!fee || feeBps <= 0) return "None on this pair";
  return `${(feeBps / 100).toFixed(2)}%`;
}

/** Normal Swap keeps its fee. Stake is validated against pinned LST terms before any exemption. */
export type SwapFlow = "swap" | "stake";

/**
 * The confirm sheet's cap line, named for the flow that was actually checked and using the cap
 * that was actually enforced. Stake and unstake share the swap sheet but pass their own 0.5 SOL
 * capLamports, so they must never read as the 2 SOL swap limit. swapCapCheck compares the larger
 * of the SOL-side value and the simulated outflow (rent included, network fee excluded) with
 * that cap, which is exactly what spendLamports and basis describe here.
 */
export function betaCapLine(cap: Extract<SwapCapResult, { ok: true }>, flow: SwapFlow | undefined, capLamports?: number): string {
  const limit = (capLamports ?? SWAP_CAP_LAMPORTS) / LAMPORTS;
  return `Beta ${flow === "stake" ? "staking" : "swap"} limit: about ${formatSol(cap.spendLamports)} of ${limit} SOL (${cap.basis}).`;
}

export type SwapBuildRequestBody = {
  flow?: SwapFlow;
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
    /** Jupiter /quote platformFee.amount: OUTPUT-token raw units, whatever mint collects it. */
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
  if (b.flow !== undefined && b.flow !== "swap" && b.flow !== "stake") return { ok: false, error: "invalid flow" };
  if (!isAddress(inputMint)) return { ok: false, error: "invalid inputMint" };
  if (!isAddress(outputMint)) return { ok: false, error: "invalid outputMint" };
  if (inputMint === outputMint) return { ok: false, error: "inputMint and outputMint must differ" };
  if (!isAddress(userPublicKey)) return { ok: false, error: "invalid userPublicKey" };
  if (!/^[1-9]\d{0,19}$/.test(amount)) return { ok: false, error: "amount must be a positive integer in base units" };
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > MAINNET_MAX_SLIPPAGE_BPS) {
    return { ok: false, error: `slippageBps must be 1–${MAINNET_MAX_SLIPPAGE_BPS}` };
  }
  if (inputMint === WSOL_MINT && BigInt(amount) > BigInt(SWAP_CAP_LAMPORTS)) return { ok: false, error: OVER_SWAP_CAP_MESSAGE };
  return { ok: true, value: { flow: b.flow === "stake" ? "stake" : "swap", inputMint, outputMint, amount, slippageBps, userPublicKey } };
}

/* ---------------- rebuild at send time ---------------- */

/** What the user saw and swiped on (the review's build). */
export type ConfirmedSwapTerms = Pick<SwapBuildResponse, "quote" | "fee" | "feeBps" | "feeAccount" | "createsFeeAccount">;

export type RebuildCheck = { ok: true } | { ok: false; reason: string; review: boolean };

export const NEW_REVIEW_MESSAGE = "The price moved since your review. Nothing was sent; check the new quote and swipe again.";

/**
 * The swap is rebuilt (fresh quote + fresh blockhash) right when the user swipes. It is only sent
 * when it is the swap they confirmed: same pair and amount, same slippage, same fee terms and fee
 * account, no new one-time setup, and a minimum received no worse than the confirmed minimum.
 * The confirmed minimum already has the one slippage haircut in it; applying slippage again here
 * (as before) let a rebuild accept ~2x the slippage the user chose (about 19% at the 10% max).
 * `review: true` means: stop and show a new review.
 */
export function checkRebuiltSwap(confirmed: ConfirmedSwapTerms, rebuilt: SwapBuildResponse): RebuildCheck {
  const a = confirmed.quote;
  const b = rebuilt.quote;
  if (b.inputMint !== a.inputMint || b.outputMint !== a.outputMint || b.inAmount !== a.inAmount) {
    return { ok: false, review: true, reason: "The rebuilt swap is for a different pair or amount. Nothing was sent." };
  }
  if (rebuilt.feeBps !== confirmed.feeBps || (rebuilt.fee?.mint ?? null) !== (confirmed.fee?.mint ?? null) || (rebuilt.fee?.side ?? null) !== (confirmed.fee?.side ?? null)) {
    return { ok: false, review: true, reason: "The SolPortal fee changed since your review. Nothing was sent." };
  }
  if (rebuilt.feeAccount !== confirmed.feeAccount) {
    return { ok: false, review: true, reason: "The fee account changed since your review. Nothing was sent." };
  }
  if (rebuilt.createsFeeAccount && !confirmed.createsFeeAccount) {
    return { ok: false, review: true, reason: "This swap now needs a one-time account setup you haven't reviewed. Nothing was sent." };
  }
  if (!/^\d+$/.test(a.otherAmountThreshold) || !/^\d+$/.test(b.otherAmountThreshold)) {
    return { ok: false, review: true, reason: NEW_REVIEW_MESSAGE };
  }
  if (b.slippageBps !== a.slippageBps) return { ok: false, review: true, reason: NEW_REVIEW_MESSAGE };
  // One slippage haircut only: the rebuilt minimum must be at least the minimum the user approved.
  if (BigInt(b.otherAmountThreshold) < BigInt(a.otherAmountThreshold)) return { ok: false, review: true, reason: NEW_REVIEW_MESSAGE };
  return { ok: true };
}

/* ---------------- affordability (before quoting) ---------------- */

/**
 * Network fee budget for one swap: 5000 lamports base + Jupiter's priority fee, which swap-build
 * caps at SWAP_PRIORITY_MAX_LAMPORTS ("high", maxLamports). Deliberately the upper bound.
 */
export const SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS = 5_000 + SWAP_PRIORITY_MAX_LAMPORTS;

export type SwapSolBudgetInput = {
  balanceLamports: number;
  /** SOL being swapped, in lamports (0 when the input token isn't SOL). */
  amountLamports: number;
  /** Rent for SolPortal's fee token account, when this swap has to create it (paid once, ever). */
  feeAccountSetupLamports: number;
  /** Rent for the user's own output token account, when it doesn't exist yet (stays with the user). */
  outputAtaRentLamports: number;
  /** Rent for the temporary wSOL account Jupiter opens to wrap / unwrap SOL; refunded in the same tx. */
  wsolTempRentLamports: number;
  networkFeeLamports: number;
  /** Solana's rent minimum for a plain wallet. The wallet has to end at or above it. */
  rentMinLamports: number;
};

export type SwapSolBudget = {
  /** Peak SOL the transaction needs while it runs. */
  needLamports: number;
  /** Rent that leaves the wallet for good: the fee account and the user's new output account. */
  setupLamports: number;
  /** SOL left after the swap (temporary rent refunded). */
  afterLamports: number;
  ok: boolean;
  /** Largest SOL input that fits (0 when even the setup doesn't fit). Only meaningful for SOL input. */
  maxAmountLamports: number;
};

/**
 * Pure rule: amount + permanent setup + temporary wSOL rent + network fee must fit in the balance,
 * and the wallet must end at or above the rent minimum. "End at exactly 0" isn't offered because
 * the real fee is only known after simulation, so a 0 target would land a few lamports off and fail.
 */
export function swapSolBudget(s: SwapSolBudgetInput): SwapSolBudget {
  const setup = s.feeAccountSetupLamports + s.outputAtaRentLamports;
  const need = s.amountLamports + setup + s.wsolTempRentLamports + s.networkFeeLamports;
  const after = s.balanceLamports - s.amountLamports - setup - s.networkFeeLamports;
  const ok = need <= s.balanceLamports && after >= s.rentMinLamports;
  // The temp rent comes back, so the end balance is at least it; reserve whatever the rent minimum still needs on top.
  const reserve = Math.max(s.wsolTempRentLamports, s.rentMinLamports);
  const max = Math.max(0, s.balanceLamports - setup - s.networkFeeLamports - reserve);
  return {
    needLamports: need,
    setupLamports: setup,
    afterLamports: after,
    ok,
    maxAmountLamports: max,
  };
}

/** 6-decimal SOL, rounded the safe way: up for what's needed, down for what can be tried. */
function solText(lamports: number, mode: "up" | "down"): string {
  const micro = mode === "up" ? Math.ceil(lamports / 1_000) : Math.floor(lamports / 1_000);
  const v = (micro / 1_000_000).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return v === "" ? "0" : v;
}

/** SOL the wallet is short of for this exact swap (0 when it fits). */
export function swapSolShortfall(
  b: SwapSolBudget,
  s: Pick<SwapSolBudgetInput, "balanceLamports" | "rentMinLamports">,
): number {
  return Math.max(0, b.needLamports - s.balanceLamports, s.rentMinLamports - b.afterLamports);
}

/** The form's message when the budget doesn't fit; null when it does. */
export function swapSolBudgetMessage(
  b: SwapSolBudget,
  s: Pick<SwapSolBudgetInput, "balanceLamports" | "rentMinLamports">,
  inputIsSol: boolean,
): string | null {
  if (b.ok) return null;
  const setup =
    b.setupLamports > 0
      ? ` (includes one-time account setup ${solText(b.setupLamports, "up")} SOL)`
      : "";
  const head = `Not enough SOL: this swap needs about ${solText(b.needLamports, "up")} SOL${setup}.`;
  if (inputIsSol && b.maxAmountLamports > 0)
    return `${head} Try up to ${solText(b.maxAmountLamports, "down")} SOL.`;
  return `${head} Your wallet has ${solText(s.balanceLamports, "down")} SOL; add about ${solText(swapSolShortfall(b, s), "up")} SOL to make this swap.`;
}

/* ---------------- readable simulation errors ---------------- */

/**
 * Turns a simulation / send error ({"InstructionError":[4,{"Custom":1}]}, "InsufficientFundsForRent", …)
 * plus the program logs into one sentence. Unknown errors keep a short raw tail for support.
 */
export function readableSwapError(raw: string, logs: string[] = []): string {
  const text = `${raw}\n${logs.join("\n")}`;
  if (/0x1771|SlippageToleranceExceeded|"Custom":\s*6001\b/i.test(text))
    return "The price moved more than your slippage allows. Refresh the quote, or raise slippage a little.";
  if (/InsufficientFundsForRent/i.test(text))
    return "This would leave your wallet below Solana's rent minimum. Swap a little less.";
  if (/InsufficientFundsForFee/i.test(text)) return "Not enough SOL left for the network fee.";
  if (/AccountNotFound|Attempt to debit an account but found no record/i.test(text))
    return "This wallet has no SOL on mainnet yet. Send some SOL to it first.";
  if (
    /insufficient lamports|"Custom":\s*1\b|custom program error: 0x1\b|insufficient funds/i.test(
      text,
    )
  ) {
    return "Not enough SOL to cover the swap plus the one-time account setup and fees. Try a smaller amount.";
  }
  if (/BlockhashNotFound|blockhash not found|block height exceeded/i.test(text))
    return "The quote expired. Refresh and try again.";
  if (/"Custom":\s*6000\b|0x1770\b|EmptyRoute/i.test(text))
    return "Jupiter found no route for this pair right now. Try another amount or token.";
  if (/exceeded CUs|ComputationalBudgetExceeded|exceeded maximum compute/i.test(text))
    return "The route was too complex for one transaction. Refresh the quote to get a simpler route.";
  const tail = raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;
  return `The swap would fail (${tail}). Nothing was sent.`;
}

/* ---------------- amount input ---------------- */

/** Cleans what was typed: digits and one dot, no leading zeros ("00.0051" → "0.0051", ".5" → "0.5"). */
export function normalizeAmountInput(value: string): string {
  let v = value.replace(/,/g, ".").replace(/[^0-9.]/g, "");
  const dot = v.indexOf(".");
  if (dot !== -1) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, "");
  const [whole = "", ...rest] = v.split(".");
  let w = whole.replace(/^0+(?=\d)/, "");
  if (dot !== -1 && w === "") w = "0";
  return dot !== -1 ? `${w}.${rest.join("")}` : w;
}
