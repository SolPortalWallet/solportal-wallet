// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet Stake (beta): liquid staking only. Staking is a Jupiter swap SOL -> LST and unstaking is
 * LST -> SOL, through the exact same build / verify / simulate / rebuild-at-swipe path as Mainnet
 * Swap (mainnet-swap-client.ts). No native stake accounts on mainnet yet.
 *
 * NO FEE: staking never carries a SolPortal fee, even when normal mainnet swap fees are on. The
 * exemption is not a caller-controlled discount flag: server and signer both require the exact
 * pinned SOL <-> LST pair, the Stake page's 0.5% slippage and the 0.5 SOL beta cap. A normal Swap
 * request keeps the normal fee. The swipe-time rebuild also refuses any fee change after review.
 */
import { CAP_LAMPORTS, LAMPORTS, MAINNET_BETA_CAP_SOL } from "@/lib/vela/mainnet-core";
import { WSOL_MINT, type SwapBuildResponse } from "@/lib/vela/mainnet-swap";
import type { LstStakeOption, StakeMarketSnapshot } from "@/lib/vela/stake";

export type MainnetLst = {
  symbol: "JitoSOL" | "mSOL" | "bSOL" | "INF" | "JupSOL";
  name: string;
  protocol: string;
  mint: string;
  decimals: number;
};

/** The LSTs Mainnet Stake offers. Mints pinned here, never read from a server. */
export const MAINNET_STAKE_LSTS: readonly MainnetLst[] = [
  { symbol: "JitoSOL", name: "Jito Staked SOL", protocol: "Jito", mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", decimals: 9 },
  { symbol: "mSOL", name: "Marinade Staked SOL", protocol: "Marinade", mint: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", decimals: 9 },
  { symbol: "bSOL", name: "BlazeStake Staked SOL", protocol: "BlazeStake", mint: "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", decimals: 9 },
  { symbol: "INF", name: "Sanctum Infinity", protocol: "Sanctum", mint: "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", decimals: 9 },
  { symbol: "JupSOL", name: "Jupiter Staked SOL", protocol: "Jupiter", mint: "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", decimals: 9 },
] as const;

export const SOL_DECIMALS = 9;
/** Slippage for SOL <-> LST: deep, stable pairs, so a tight 0.5% is plenty. */
export const STAKE_SLIPPAGE_BPS = 50;

export type StakeDirection = "stake" | "unstake";

export function lstBySymbol(symbol: string): MainnetLst | null {
  return MAINNET_STAKE_LSTS.find((l) => l.symbol === symbol) ?? null;
}

export function lstByMint(mint: string): MainnetLst | null {
  return MAINNET_STAKE_LSTS.find((l) => l.mint === mint) ?? null;
}

/** Which way the Jupiter swap goes. */
export function stakeSwapMints(direction: StakeDirection, lst: MainnetLst): { inputMint: string; outputMint: string; inputDecimals: number; outputDecimals: number } {
  return direction === "stake"
    ? { inputMint: WSOL_MINT, outputMint: lst.mint, inputDecimals: SOL_DECIMALS, outputDecimals: lst.decimals }
    : { inputMint: lst.mint, outputMint: WSOL_MINT, inputDecimals: lst.decimals, outputDecimals: SOL_DECIMALS };
}

export type MainnetLstRow = MainnetLst & {
  apyPct: number | null;
  solPerToken: number | null;
  /** Audit M5: the rate a beta-limit check may use (live only; null when the rate is a fallback). */
  capSolPerToken: number | null;
  /** True when APY / rate came from the live stake data sources. */
  live: boolean;
};

/**
 * Live APY and SOL-per-token for the pinned LSTs from the stake market snapshot (/api/stake).
 * A snapshot row only counts when its mint matches the pinned mint.
 */
export function mainnetLstRows(snapshot: Pick<StakeMarketSnapshot, "lsts">): MainnetLstRow[] {
  return MAINNET_STAKE_LSTS.map((lst) => {
    const row: LstStakeOption | undefined = snapshot.lsts.find((r) => r.symbol === lst.symbol && r.mint === lst.mint);
    const ok = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null);
    return {
      ...lst,
      apyPct: ok(row?.apyPct),
      solPerToken: ok(row?.solPerToken),
      capSolPerToken: row?.solPerTokenLive === true ? ok(row.solPerToken) : null,
      live: row?.source === "live",
    };
  });
}

/** Sum of the wallet's token accounts of one mint (raw units, as a bigint). */
export function lstBalanceRaw(tokens: ReadonlyArray<{ mint: string; amountRaw: string }>, mint: string): bigint {
  let sum = 0n;
  for (const t of tokens) if (t.mint === mint && /^\d+$/.test(t.amountRaw)) sum += BigInt(t.amountRaw);
  return sum;
}

/**
 * Pre-check before asking for a quote, so an over-limit stake / unstake never reaches the builder.
 * Stake: the SOL amount. Unstake: LST amount x SOL-per-token (no rate = can't prove it's under the
 * cap, so refused). The confirm screen re-checks with the real quote and simulation (swapCapCheck).
 */
export function stakeCapPrecheck(input: { direction: StakeDirection; amountRaw: string | null; solPerToken: number | null; decimals: number }): string | null {
  if (!input.amountRaw || !/^\d+$/.test(input.amountRaw)) return null;
  const raw = BigInt(input.amountRaw);
  if (input.direction === "stake") {
    return raw > BigInt(CAP_LAMPORTS) ? `Over the ${MAINNET_BETA_CAP_SOL} SOL beta limit.` : null;
  }
  if (input.solPerToken === null || !(input.solPerToken > 0)) {
    return "Can't value this unstake in SOL right now, so the beta limit can't be checked. Try again in a moment.";
  }
  const ui = Number(raw) / 10 ** input.decimals;
  const lamports = Math.round(ui * input.solPerToken * LAMPORTS);
  return lamports > CAP_LAMPORTS ? `Over the ${MAINNET_BETA_CAP_SOL} SOL beta limit: this is worth about ${(lamports / LAMPORTS).toFixed(4)} SOL.` : null;
}

/** Largest LST amount (raw) whose SOL value fits under the beta cap, given the rate. */
export function maxUnstakeRaw(balanceRaw: bigint, solPerToken: number | null, decimals: number): bigint {
  if (solPerToken === null || !(solPerToken > 0)) return 0n;
  // Floor, minus 1 unit of slack for float rounding.
  const capUi = MAINNET_BETA_CAP_SOL / solPerToken;
  const capRaw = BigInt(Math.max(0, Math.floor(capUi * 10 ** decimals) - 1));
  return balanceRaw < capRaw ? balanceRaw : capRaw;
}

/** Estimated output before a quote (display only). */
export function estimateStakeOut(direction: StakeDirection, amountUi: number, solPerToken: number | null): number | null {
  if (!(amountUi > 0) || solPerToken === null || !(solPerToken > 0)) return null;
  return direction === "stake" ? amountUi / solPerToken : amountUi * solPerToken;
}

/**
 * The stake path never pays SolPortal anything. Null when the build has no fee terms; otherwise
 * the reason the Stake page refuses it (nothing is signed).
 */
export function stakeFeeRefusal(build: Pick<SwapBuildResponse, "feeBps" | "fee" | "feeAccount" | "createsFeeAccount" | "quote">): string | null {
  const feeAmount = build.quote.platformFeeAmount;
  if (build.feeBps === 0 && !build.fee && !build.feeAccount && !build.createsFeeAccount && (!feeAmount || feeAmount === "0")) return null;
  return "Staking on Mainnet charges no SolPortal fee, but this quote came back with one. Nothing was signed.";
}

/** The quote's pair must be exactly the stake / unstake pair asked for. */
export function stakeBuildMatches(build: Pick<SwapBuildResponse, "quote">, direction: StakeDirection, lst: MainnetLst): boolean {
  const { inputMint, outputMint } = stakeSwapMints(direction, lst);
  return build.quote.inputMint === inputMint && build.quote.outputMint === outputMint;
}

export type MainnetStakePair = { direction: StakeDirection; lst: MainnetLst };

/** Exact pinned SOL <-> LST pair, or null. Symbols and server-supplied lists never qualify a mint. */
export function mainnetStakePair(inputMint: string, outputMint: string): MainnetStakePair | null {
  if (inputMint === WSOL_MINT) {
    const lst = lstByMint(outputMint);
    return lst ? { direction: "stake", lst } : null;
  }
  if (outputMint === WSOL_MINT) {
    const lst = lstByMint(inputMint);
    return lst ? { direction: "unstake", lst } : null;
  }
  return null;
}

/** Terms the no-fee Stake flow may request. Unstake value is checked again from the quote. */
export function stakeRequestError(req: { inputMint: string; outputMint: string; amount: string; slippageBps: number }): string | null {
  const pair = mainnetStakePair(req.inputMint, req.outputMint);
  if (!pair) return "The no-fee Stake flow only covers SolPortal's pinned liquid staking tokens.";
  if (req.slippageBps !== STAKE_SLIPPAGE_BPS) return "The no-fee Stake flow uses 0.5% max slippage.";
  if (!/^\d+$/.test(req.amount) || BigInt(req.amount) <= 0n) return "The stake amount isn't readable.";
  if (pair.direction === "stake" && BigInt(req.amount) > BigInt(CAP_LAMPORTS)) return `Over the ${MAINNET_BETA_CAP_SOL} SOL beta staking limit.`;
  return null;
}

/** Quote terms the signer accepts for Stake: exact pair/slippage and 0.5 SOL on the SOL side. */
export function stakeQuoteError(quote: Pick<SwapBuildResponse["quote"], "inputMint" | "outputMint" | "inAmount" | "outAmount" | "slippageBps">): string | null {
  const requestError = stakeRequestError({ inputMint: quote.inputMint, outputMint: quote.outputMint, amount: quote.inAmount, slippageBps: quote.slippageBps });
  if (requestError) return requestError;
  const pair = mainnetStakePair(quote.inputMint, quote.outputMint)!;
  if (!/^\d+$/.test(quote.outAmount) || BigInt(quote.outAmount) <= 0n) return "The stake quote isn't readable.";
  if (pair.direction === "unstake" && BigInt(quote.outAmount) > BigInt(CAP_LAMPORTS)) return `Over the ${MAINNET_BETA_CAP_SOL} SOL beta staking limit.`;
  return null;
}
