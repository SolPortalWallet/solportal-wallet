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
 *   GRAM envelope opens the existing Telegram Claim GRAM flow;
 *   BTC/ETH/BNB/GRAM have no native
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

export const isGramCoin = (coin: CoinDetailCoin): boolean =>
  coin.kind === "other" && (coin.targetId === "ton.gram" || coin.targetId === "ton.ton");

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
      envelope: gram ? on() : off(`Claim links send SOL or USDC by DM — not ${coin.symbol}.`),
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
    const envelope = isGramCoin(coin)
      ? "Envelope: opens Telegram Claim GRAM — seal GRAM in a link, DM it private, take it back until claimed. "
      : "";
    return `${envelope}Swap: SOL → ${coin.symbol} cross-chain beta via Instaswap, live quote, start small, ${input.xchainCapSol} SOL cap — delivery not proven or guaranteed. No fake native Buy/Sell.`;
  }
  if (isSolCoin(coin)) {
    return `Envelope: send SOL by DM claim link, ${input.claimCapSol} SOL beta cap, 0.5% fee on top, private DM only. Swap beta cap ${input.swapCapSol} SOL of value; regular SOL/USDC/USDT swaps typically 0.85% fee. Buy opens Coinbase checkout.`;
  }
  return `Swap in-wallet on Solana, beta cap ${input.swapCapSol} SOL of value; regular SOL/USDC/USDT swaps typically 0.85% fee. Envelope claim links send SOL or USDC only.`;
}

export type CoinDetailStatId = "market-cap" | "pool-liquidity" | "volume-24h" | "holders" | "transactions-24h";
export type CoinDetailStat = { id: CoinDetailStatId; label: string; value: number | null; kind: "usd" | "count" };

/**
 * Stats grid from real fields only. Market cap / volume prefer the
 * exact-mint feed or Token Check value the caller proved; liquidity is
 * the one credited/proven pool's, never a summed guess. Solana keeps
 * Holders (Token Check only, value logic unchanged); other-ecosystem
 * coins have no holders feed, so their fourth box is Transactions 24h
 * from the exact target-id feed row. Missing/zero = null = dash.
 */
export function coinDetailStats(input: {
  kind: "solana" | "other";
  marketCapUsd: number | null | undefined;
  poolLiquidityUsd: number | null | undefined;
  volume24hUsd: number | null | undefined;
  holderCount: number | null | undefined;
  txns24h?: number | null | undefined;
}): CoinDetailStat[] {
  const clean = (v: number | null | undefined): number | null =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
  return [
    { id: "market-cap", label: "Market cap", value: clean(input.marketCapUsd), kind: "usd" },
    { id: "pool-liquidity", label: "Pool liquidity", value: clean(input.poolLiquidityUsd), kind: "usd" },
    { id: "volume-24h", label: "Volume 24h", value: clean(input.volume24hUsd), kind: "usd" },
    input.kind === "other"
      ? { id: "transactions-24h", label: "Transactions 24h", value: clean(input.txns24h), kind: "count" }
      : { id: "holders", label: "Holders", value: clean(input.holderCount), kind: "count" },
  ];
}

export type CoinDetailStatExplain = { title: string; meaning: string; source: string; dash: string };

const isGramCoinTarget = (targetId: string | null): boolean => targetId === "ton.gram" || targetId === "ton.ton";
const BIG_NATIVE_TARGETS = new Set(["btc.btc", "eth.eth", "bsc.bnb", "ton.gram", "ton.ton"]);
const WRAPPED_NAME: Record<string, string> = {
  "btc.btc": "WBTC on Ethereum (custodied BTC wrapper)",
  "eth.eth": "WETH on Ethereum (wrapped ETH)",
  "bsc.bnb": "WBNB on BNB Chain (wrapped BNB)",
  "ton.gram": "GRAM on TON",
  "ton.ton": "GRAM on TON",
};

/**
 * Plain-words explain sheet for a tapped stat box: what it means,
 * where the number came from, and what a dash means. Sources are
 * named exactly as the feed proves them — big natives' market cap is
 * CoinGecko's true global cap (never the wrapped token's), volume /
 * liquidity / transactions are GeckoTerminal's for the pinned
 * identity's one proven pool; Solana liquidity/volume ride the one
 * credited chart pool and holders come from Token Check.
 */
export function coinDetailStatExplain(
  id: CoinDetailStatId,
  coin: {
    kind: "solana" | "other";
    symbol: string;
    networkName: string;
    targetId: string | null;
    poolName: string | null;
    poolAddress: string | null;
  },
): CoinDetailStatExplain {
  const pool = coin.poolName ? `the ${coin.poolName} pool` : "one proven pool";
  const poolAddr = coin.poolAddress ? ` Pool address: ${coin.poolAddress}.` : "";
  const bigNative = coin.kind === "other" && coin.targetId !== null && BIG_NATIVE_TARGETS.has(coin.targetId);
  const wrapped = coin.targetId ? WRAPPED_NAME[coin.targetId] : undefined;
  switch (id) {
    case "market-cap":
      return {
        title: "Market cap",
        meaning: `Roughly what all ${coin.symbol} in circulation is worth at the current price. Bigger usually means a more established coin — it is not money you can take out.`,
        source: bigNative
          ? isGramCoinTarget(coin.targetId)
            ? `Source: CoinGecko's global market cap for ${coin.symbol}.`
            : `Source: CoinGecko's global market cap for ${coin.symbol}. The wrapped token used for the chart has its own much smaller cap — that number is never shown here.`
          : coin.kind === "solana"
            ? "Source: the Market feed / Token Check for this exact mint, never a same-symbol coin."
            : `Source: the Market feed row for the exact pinned ${coin.symbol} contract on ${coin.networkName}, never a same-symbol coin.`,
        dash: "A dash means we could not read a trustworthy market cap right now. It never means zero.",
      };
    case "pool-liquidity":
      return {
        title: "Pool liquidity",
        meaning: `How much money sits in ${pool} for trading. It is one pool only, not every pool added together, and it is not a promise you can sell at the shown price.`,
        source:
          coin.kind === "solana"
            ? `Source: reported for the one credited GeckoTerminal chart pool for this exact mint.${poolAddr}`
            : isGramCoinTarget(coin.targetId)
              ? `Source: GeckoTerminal reserve for ${pool}, SolPortal's pinned DeDust GRAM/USDT pool.${poolAddr}`
              : `Source: GeckoTerminal reserve for ${pool}${wrapped ? `, the top pool for ${wrapped}` : ` for the exact pinned ${coin.symbol} contract`}.${poolAddr}`,
        dash: "A dash means that pool's liquidity could not be read or did not pass our spoof check. It never means zero.",
      };
    case "volume-24h":
      return {
        title: "Volume 24h",
        meaning: `How much ${coin.symbol} changed hands on decentralized exchanges in the past 24 hours. More volume usually means easier trading.`,
        source: bigNative
          ? isGramCoinTarget(coin.targetId)
            ? `Source: GeckoTerminal trading volume in ${pool}, SolPortal's pinned DeDust GRAM/USDT pool. That is one pool's DEX volume, not every exchange in the world.${poolAddr}`
            : `Source: GeckoTerminal trading volume for ${wrapped ?? coin.symbol}. That is DEX volume, not every exchange in the world.`
          : coin.kind === "solana"
            ? "Source: reported for the one credited chart pool for this exact mint."
            : `Source: the Market feed row for the exact pinned ${coin.symbol} contract on ${coin.networkName}.`,
        dash: "A dash means volume could not be read right now. It never means zero trades.",
      };
    case "transactions-24h":
      return {
        title: "Transactions 24h",
        meaning: `How many buys plus sells happened in ${pool} in the past 24 hours. It counts trades in that one pool, not every transfer on ${coin.networkName}.`,
        source: isGramCoinTarget(coin.targetId)
          ? `Source: GeckoTerminal buy and sell counts for ${pool}, SolPortal's pinned DeDust GRAM/USDT pool.${poolAddr}`
          : `Source: GeckoTerminal buy and sell counts for ${pool}${wrapped ? `, the top pool for ${wrapped}` : ""}.${poolAddr}`,
        dash: "A dash means the count could not be read right now. It is never zero — we do not guess a number.",
      };
    case "holders":
      return {
        title: "Holders",
        meaning: `How many wallets hold ${coin.symbol}. More holders can mean wider spread, but one person can own many wallets.`,
        source: "Source: Token Check for this exact mint.",
        dash: "A dash means the holder count could not be read right now. It never means zero holders.",
      };
  }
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
