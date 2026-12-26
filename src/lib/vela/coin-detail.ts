// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure rules for the Option 2 coin detail page (Joe-approved no-chips
 * still, 2026-12-26): every coin gets its own separate page from Home
 * and ECOSYSTEM, live and Practice — no top selector chips, the middle
 * Swap button is the door between coins.
 *
 * Honesty rules live here so they are unit-tested without a DOM:
 * - Doors are gated by exact identity, never by symbol. Claim-link
 *   envelope only for the exact SOL/USDC mints claim links support;
 *   GRAM claim is Telegram-only; BTC/ETH/BNB/GRAM have no native
 *   Buy/Sell on web — Swap (SOL -> coin, Instaswap beta) is the door.
 * - Stake row is SOL-only and Jito-labelled because current staking
 *   code defaults to JitoSOL (protocol "Jito", mainnet-stake.ts) with
 *   other liquid-staking options inside. No APY is ever invented here.
 * - Stats/Transactions/PnL show only real fields the caller proved;
 *   anything missing is a dash / unavailable, never a sample number.
 *   There is no cost-basis tracking, so PnL is always unavailable.
 * - Practice never opens a mainnet door: every door is practice-only
 *   or gated, and the page is PRACTICE-labelled.
 */
import { USDC_MINT, WSOL_MINT } from "@/lib/vela/mainnet-swap";

export type CoinDetailCoin =
  | {
      kind: "solana";
      mint: string;
      symbol: string;
      name: string;
      /** Proven decimals, or null = viewing only, Swap doors blocked. */
      decimals: number | null;
      icon: string | null;
      priceUsd: number | null;
      change24hPct: number | null;
      /** Feed-reported, exact mint only; null = dash. */
      marketCapUsd?: number | null;
      volume24hUsd?: number | null;
      txns24h?: number | null;
    }
  | {
      kind: "other";
      /** Instaswap target id ("btc.btc") or null when Swap doesn't offer it. */
      targetId: string | null;
      symbol: string;
      name: string;
      networkName: string;
      icon: string | null;
      priceUsd: number | null;
      change24hPct: number | null;
      priceDelayed?: boolean;
      marketCapUsd?: number | null;
      volume24hUsd?: number | null;
      txns24h?: number | null;
    };

export function coinDetailKey(coin: CoinDetailCoin): string {
  return coin.kind === "solana" ? `sol:${coin.mint}` : `other:${coin.targetId ?? `${coin.networkName}:${coin.symbol}`}`;
}

export const isSolCoin = (coin: CoinDetailCoin): boolean => coin.kind === "solana" && coin.mint === WSOL_MINT;

/** Claim links place SOL or USDC only (claim-link.ts ClaimToken). Exact mint, never symbol. */
export function claimEnvelopeAllowed(coin: CoinDetailCoin): boolean {
  return coin.kind === "solana" && (coin.mint === WSOL_MINT || coin.mint === USDC_MINT);
}

export type CoinDetailDoor = { enabled: boolean; /** Why gated, shown in small print; null when enabled. */ reason: string | null };
export type CoinDetailDoors = {
  envelope: CoinDetailDoor;
  sell: CoinDetailDoor;
  swap: CoinDetailDoor;
  buy: CoinDetailDoor;
  /** SOL-only Jito stake row; null = row absent entirely. */
  stake: CoinDetailDoor | null;
};

const on = (): CoinDetailDoor => ({ enabled: true, reason: null });
const off = (reason: string): CoinDetailDoor => ({ enabled: false, reason });

/**
 * Which sticky doors open for this exact coin. Practice doors stay
 * inside Practice (practice swap / practice claim / practice stake /
 * practice buy screen — never Coinbase, never a mainnet quote).
 */
export function coinDetailDoors(coin: CoinDetailCoin, _practice: boolean): CoinDetailDoors {
  // Practice gating shape is identical; the caller's callbacks keep
  // every door inside Practice (see coinDetailSmallPrint).
  const sol = isSolCoin(coin);
  const stake = sol ? on() : null;
  if (coin.kind === "other") {
    const gram = coin.targetId === "ton.gram" || coin.targetId === "ton.ton";
    return {
      envelope: off(gram ? "GRAM claim links live in Telegram only." : `Claim links send SOL or USDC by DM — not ${coin.symbol}.`),
      sell: off(`No native ${coin.symbol} sell on web yet. Swap buys ${coin.symbol} with SOL.`),
      swap: coin.targetId ? on() : off(`Swap to other chains doesn't offer ${coin.symbol} yet.`),
      buy: off(`No card buy for ${coin.symbol} — use Swap (SOL → ${coin.symbol}).`),
      stake,
    };
  }
  const tradeBlocked = coin.decimals === null;
  const blocked = off("Decimals couldn't be proven yet, so Swap is blocked. Viewing only.");
  return {
    envelope: claimEnvelopeAllowed(coin)
      ? on()
      : off(`Claim links send SOL or USDC by DM — not ${coin.symbol}.`),
    sell: tradeBlocked ? blocked : on(),
    swap: tradeBlocked ? blocked : on(),
    // SOL Buy is the Coinbase door on mainnet (practice buy screen in
    // Practice); any other Solana coin buys through Swap, like Market.
    buy: sol ? on() : tradeBlocked ? blocked : on(),
    stake,
  };
}

/** Small print under the sticky bar. Caps/fees are the live constants' values, passed in. */
export function coinDetailSmallPrint(input: {
  coin: CoinDetailCoin;
  practice: boolean;
  swapCapSol: number;
  xchainCapSol: number;
  claimCapSol: number;
}): string {
  const { coin, practice } = input;
  if (practice) {
    return "PRACTICE — practice funds only, nothing broadcasts. No Coinbase, no mainnet claim link, no real cross-chain swap from here.";
  }
  if (coin.kind === "other") {
    return `Swap: SOL → ${coin.symbol} cross-chain beta via Instaswap, live quote, start small, ${input.xchainCapSol} SOL cap — delivery not proven or guaranteed. No fake native Buy/Sell.`;
  }
  if (isSolCoin(coin)) {
    return `Envelope: send SOL by DM claim link, ${input.claimCapSol} SOL beta cap, 0.5% fee on top, private DM only. Swap beta cap ${input.swapCapSol} SOL of value; regular SOL/USDC/USDT swaps typically 0.85% fee. Buy opens Coinbase checkout.`;
  }
  return `Swap in-wallet on Solana, beta cap ${input.swapCapSol} SOL of value; regular SOL/USDC/USDT swaps typically 0.85% fee. Envelope claim links send SOL or USDC only.`;
}

export type CoinDetailStat = { label: string; value: number | null; kind: "usd" | "count" };

/**
 * Stats grid from real fields only. Market cap / volume prefer the
 * exact-mint feed or Token Check value the caller proved; liquidity is
 * the one credited pool's, never a summed guess; holders only from
 * Token Check. Missing = null = dash in the UI.
 */
export function coinDetailStats(input: {
  marketCapUsd: number | null | undefined;
  poolLiquidityUsd: number | null | undefined;
  volume24hUsd: number | null | undefined;
  holderCount: number | null | undefined;
}): CoinDetailStat[] {
  const clean = (v: number | null | undefined): number | null =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
  return [
    { label: "Market cap", value: clean(input.marketCapUsd), kind: "usd" },
    { label: "Pool liquidity", value: clean(input.poolLiquidityUsd), kind: "usd" },
    { label: "Volume 24h", value: clean(input.volume24hUsd), kind: "usd" },
    { label: "Holders", value: clean(input.holderCount), kind: "count" },
  ];
}

export type CoinDetailTxns = {
  buys: number | null;
  sells: number | null;
  buyUsd: number | null;
  sellUsd: number | null;
  /** Total only (feed txns24h) when no buy/sell split was proved. */
  total24h: number | null;
  /** True when buys/sells are a fetched sample, not a census. */
  sample: boolean;
};

const cleanCount = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/**
 * Transactions pressure from real fields only: a Token Check pool
 * trade sample (labelled sample), else one pool's reported 24h
 * buys/sells, else the feed's total count with no invented split.
 */
export function coinDetailTxns(input: {
  sample: { buys: number; sells: number; buyUsd: number; sellUsd: number } | null | undefined;
  poolBuys24h: number | null | undefined;
  poolSells24h: number | null | undefined;
  feedTxns24h: number | null | undefined;
}): CoinDetailTxns {
  const s = input.sample;
  if (s && cleanCount(s.buys) !== null && cleanCount(s.sells) !== null) {
    return {
      buys: s.buys,
      sells: s.sells,
      buyUsd: cleanCount(s.buyUsd),
      sellUsd: cleanCount(s.sellUsd),
      total24h: null,
      sample: true,
    };
  }
  const buys = cleanCount(input.poolBuys24h);
  const sells = cleanCount(input.poolSells24h);
  if (buys !== null || sells !== null) {
    return { buys, sells, buyUsd: null, sellUsd: null, total24h: null, sample: false };
  }
  return { buys: null, sells: null, buyUsd: null, sellUsd: null, total24h: cleanCount(input.feedTxns24h), sample: false };
}

/** Bar split 0..1 for buys vs sells; null when either side is unproved (no bar drawn). */
export function txnBarSplit(buys: number | null, sells: number | null): number | null {
  if (buys === null || sells === null) return null;
  const total = buys + sells;
  if (!Number.isFinite(total) || total <= 0) return null;
  return buys / total;
}

/** About line: only facts this app already states elsewhere; ecosystem coins get none. */
export function coinDetailAbout(coin: CoinDetailCoin): string | null {
  if (isSolCoin(coin)) return "Solana is a high-performance Layer 1 blockchain built for fast, low-cost apps.";
  if (coin.kind === "other") {
    if (coin.symbol === "BTC") return "Bitcoin is the first cryptocurrency, secured by proof of work.";
    if (coin.symbol === "ETH") return "Ether is the native coin of Ethereum, a smart-contract blockchain.";
    if (coin.symbol === "BNB") return "BNB is the native coin of BNB Chain.";
    if (coin.symbol === "GRAM") return "GRAM is the native coin of the TON blockchain. In SolPortal, GRAM lives in Telegram.";
  }
  return null;
}
