// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure math for the Mainnet Home balance card: the wallet's real USD value, its asset rows and the
 * holdings the portfolio chart replays. Only real inputs: SOL from the chain, prices from the market
 * feed / Jupiter metadata. A token with no price counts as unpriced (no USD), never as a guess.
 */
import type { NativePriceId } from "@/lib/vela/native-prices";
import { OTHER_ECOSYSTEM_COINS, otherEcosystemCoin, otherEcosystemDisplayName, type OtherEcosystemCoinId } from "@/lib/vela/other-ecosystem-registry";
import { pinnedSolanaMarketCoin } from "@/lib/vela/pinned-solana-market";
import { otherChainRowVisible } from "./other-chain-visibility.ts";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
const LAMPORTS_PER_SOL = 1_000_000_000;

/**
 * Main coins always listed on mainnet Home (at 0 when not held), so nobody has to search for them.
 * JUP/JitoSOL/USDT are not pinned defaults (Joe, 2026-12-22): a held balance still lists as a token row.
 * `icon` is a bundled logo for a coin whose upstream image host is unreliable.
 */
export const MAINNET_PINNED: Array<{ mint: string; symbol: string; name: string; decimals: number; icon?: string }> = [
  { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", name: "USD Coin", decimals: 6 },
  { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", name: "Bonk", decimals: 5 },
];

/** Wrapped (Portal / Wormhole) mints on Solana: the price feed and chart history for native ETH and BTC. */
export const PORTAL_ETH_MINT = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
export const PORTAL_BTC_MINT = "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh";

export type OtherChainId = "eth" | "bsc" | "btc" | "ton";

/** Chart holding ids for natively-priced coins (no mint history to replay; flat at today's price). */
export const NATIVE_CHART_IDS: Partial<Record<OtherChainId, string>> = { bsc: "native-bnb", ton: "native-gram" };

/**
 * Flat chart ids for registry tokens with no Solana price mint
 * (ASTER/CAKE/TWT): each rides flat at today's exact-contract price
 * under its OWN id — never merged into the BNB native row, which
 * would replay ASTER value at BNB's amount/price.
 */
export const OTHER_TOKEN_CHART_IDS: Partial<Record<OtherEcosystemCoinId, string>> = {
  "bsc.aster": "flat-bsc-aster",
  "bsc.cake": "flat-bsc-cake",
  "bsc.twt": "flat-bsc-twt",
};
/** Every flat (no-history) chart id the history route may accept. */
export const FLAT_CHART_IDS: ReadonlySet<string> = new Set([
  ...Object.values(NATIVE_CHART_IDS),
  ...Object.values(OTHER_TOKEN_CHART_IDS),
]);

/**
 * Native coins on other chains, always listed on mainnet Home (Joe, 2026-12-22: the big
 * four are permanent fixtures, priced and graphed even at zero). The balance is read from
 * this wallet's own address on that chain (recovery-phrase wallets only); an unknown
 * balance (locked, no phrase, loading, failed read) stays null in state and out of the
 * total; mainnet Home names why via mainnetHomeBalanceDisplay (Locked / — /
 * Couldn't read, Joe 2026-12-31 superseding the 2026-12-23 locked-zero display) —
 * never a fake known zero.
 * Price and 24h change come from the Solana wrapped mint (ETH/BTC) or the native
 * price source (BNB/GRAM, native-prices.ts). Tapping one opens "Swap to other
 * chains" with its Instaswap target.
 */
export const MAINNET_OTHER_CHAINS: Array<{
  chain: OtherChainId;
  symbol: string;
  name: string;
  /** Solana wrapped mint whose live price values this coin, or null when priced natively (BNB/GRAM). */
  priceMint: string | null;
  /** Native price source (native-prices.ts) for coins with no pinned wrapped mint. */
  nativePrice?: NativePriceId;
  icon: string;
  xchain: "eth.eth" | "bsc.bnb" | "btc.btc" | "ton.gram";
  decimals: number;
}> = [
  { chain: "eth", symbol: "ETH", name: "Ethereum", priceMint: PORTAL_ETH_MINT, icon: "/tokens/eth.webp", xchain: "eth.eth", decimals: 18 },
  { chain: "bsc", symbol: "BNB", name: "BNB Chain", priceMint: null, nativePrice: "bnb", icon: "/tokens/bnb-v2.svg", xchain: "bsc.bnb", decimals: 18 },
  { chain: "btc", symbol: "BTC", name: "Bitcoin", priceMint: PORTAL_BTC_MINT, icon: "/tokens/btc.webp", xchain: "btc.btc", decimals: 8 },
  { chain: "ton", symbol: "GRAM", name: "TON", priceMint: null, nativePrice: "gram", icon: "/tokens/gram-v2.svg", xchain: "ton.gram", decimals: 9 },
];

/** Balance on another chain: a number once read, null when unknown (no phrase, locked, loading, failed). */
/** Shown for other-chain coins when the wallet was imported from a private key (Receive screen and Home). */
export const NO_PHRASE_NOTE =
  "This wallet was imported from a private key, so there's no recovery phrase to make other-chain addresses from. Add companion addresses in Security to get them.";

/** Parse /api/chain-balance's decimal string ("0.0123") into a coin amount; anything else is unknown. */
export function parseChainAmount(value: string | null): number | null {
  if (value === null || !/^\d+(\.\d+)?$/.test(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export type OtherChainInput = {
  chain: OtherChainId;
  amount: number | null;
  quote: MainnetPinnedQuote | null | undefined;
  /** This session already saw a >0 balance for this exact wallet+chain (or a buy/credit evidences one). */
  evidencedHold?: boolean;
};

export { otherChainRowVisible };

export type MainnetPinnedQuote = {
  priceUsd: number | null;
  icon: string | null;
  change24hPct: number | null;
  /** Bounded-delayed last-good price: displays labelled, never totals as live. */
  delayed?: boolean;
};

export type MainnetTokenInput = { account: string; mint: string; amountRaw: string; uiAmount: number; decimals: number };
export type MainnetMetaInput = { symbol: string; name: string; icon: string | null; priceUsd: number | null };

export type MainnetAssetRow = {
  /** A main coin shown at 0 because it isn't held. */
  pinned?: boolean;
  /** Native coin on another chain; `mint` is then its Solana wrapped price mint, or "" when priced natively. */
  chain?: OtherChainId;
  /** Instaswap target opened when an other-chain row is tapped. */
  xchain?: (typeof MAINNET_OTHER_CHAINS)[number]["xchain"] | OtherEcosystemCoinId;
  key: string;
  mint: string;
  symbol: string;
  name: string;
  icon: string | null;
  /** null when the balance is unknown (locked, no phrase, loading or failed read). State stays unknown; Home names the reason, never a fake 0. */
  amount: number | null;
  decimals: number;
  priceUsd: number | null;
  /** The shown price is a bounded-delayed last-good quote, labelled on the row. */
  priceDelayed?: boolean;
  usd: number | null;
  change24hPct: number | null;
};

export type MainnetPortfolio = {
  /** null until the SOL balance is read, or when SOL is held but its price is unknown. */
  totalUsd: number | null;
  /** Held Solana tokens with no usable price: excluded from total, named for honest partial copy. */
  unpricedHeld: string[];
  rows: MainnetAssetRow[];
  /** Holdings for /api/portfolio-history (priced, non-zero only). */
  chartHoldings: Array<{ mint: string; amount: number; price: number }>;
};

/**
 * Honest display for an unknown big-four balance on mainnet Home (Joe, 2026-12-31,
 * superseding the 2026-12-23 locked-zero display that read as missing money): locked
 * rows say Locked, deriving/loading and private-key (no-phrase) rows dash, and a
 * settled failed read says Couldn't read — the USD side always dashes, never $0.00.
 * Display only: the row's amount/usd stay null, so totals, chart and spendable logic
 * never treat a locked or unread balance as a known zero. Known zero/nonzero rows
 * and non-chain rows get no override and render their real values; a held amount
 * with no price keeps its dashed value.
 */
export function mainnetHomeBalanceDisplay(
  row: Pick<MainnetAssetRow, "chain" | "amount" | "usd">,
  state: { status: "ok" | "no-phrase" | "locked" | null; loading: boolean },
): {
  amountText?: string;
  usdText?: string;
} {
  if (!row.chain || row.amount !== null) return {};
  if (state.status === "locked") return { amountText: "Locked", usdText: "—" };
  if (state.status === "ok" && !state.loading) return { amountText: "Couldn't read", usdText: "—" };
  return { amountText: "—", usdText: "—" };
}

/** Exact liquid-staking mints: identity for rate valuation and naming, never symbol. */
export const LST_BY_MINT: Record<string, { symbol: string; name: string }> = {
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { symbol: "JitoSOL", name: "Jito Staked SOL" },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: { symbol: "mSOL", name: "Marinade Staked SOL" },
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: { symbol: "bSOL", name: "BlazeStake Staked SOL" },
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": { symbol: "INF", name: "Sanctum Infinity" },
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: { symbol: "JupSOL", name: "Jupiter Staked SOL" },
};

function priced(price: number | null | undefined): number | null {
  return typeof price === "number" && Number.isFinite(price) && price > 0 ? price : null;
}

export function mainnetPortfolio(input: {
  solLamports: number | null;
  sol: { priceUsd: number | null; icon: string | null; change24hPct: number | null } | null;
  tokens: MainnetTokenInput[];
  meta: Record<string, MainnetMetaInput | undefined>;
  pinned?: Array<{ mint: string; symbol: string; name: string; decimals: number; icon?: string }>;
  pinnedQuotes?: Record<string, MainnetPinnedQuote | undefined>;
  /** Native coins on other chains, always listed. Priced held amounts count in the total and chart; zero/unknown never do. */
  otherChains?: OtherChainInput[];
  /**
   * Pinned registry token balances, read-only. Held (>0) lists and totals when priced;
   * known 0 lists nothing; unknown lists ONLY with an evidenced hold (locked/loading/
   * failed must not turn the registry into Home fixtures, incl. Market-only BSC
   * USDT/USDC — PR #586 Medium). Unknown stays null/out of total either way.
   */
  otherTokens?: Array<{ id: OtherEcosystemCoinId; amount: number | null; quote: MainnetPinnedQuote | null | undefined; evidencedHold?: boolean }>;
  /** Live SOL-per-LST by EXACT mint only; a copycat symbol never inherits a rate. */
  lstSolPerTokenByMint?: Record<string, number | null | undefined>;
}): MainnetPortfolio {
  const rows: MainnetAssetRow[] = [];
  if (input.solLamports !== null) {
    const amount = input.solLamports / LAMPORTS_PER_SOL;
    const price = priced(input.sol?.priceUsd);
    rows.push({
      key: "SOL",
      mint: SOL_MINT,
      symbol: "SOL",
      name: "Solana",
      icon: input.sol?.icon ?? null,
      amount,
      decimals: 9,
      priceUsd: price,
      usd: price === null ? null : amount * price,
      change24hPct: input.sol?.change24hPct ?? null,
    });
  }
  const tokenRows: MainnetAssetRow[] = input.tokens
    .filter((t) => t.amountRaw !== "0" && t.uiAmount > 0)
    .map((t) => {
      const m = input.meta[t.mint];
      const lst = LST_BY_MINT[t.mint];
      // Joe-pinned Market coins wear pinned identity on Home by exact
      // mint, so a bought coin is named/logoed even when meta misses;
      // a same-symbol copycat mint keeps its own meta identity.
      const pinned = pinnedSolanaMarketCoin(t.mint);
      const rate = lst ? input.lstSolPerTokenByMint?.[t.mint] : null;
      const solPrice = priced(input.sol?.priceUsd);
      // Staking swapped available SOL for this receipt: count the receipt once.
      // Meta price first; exact-mint live rate x live SOL price when meta misses.
      const price =
        priced(m?.priceUsd) ??
        (typeof rate === "number" && Number.isFinite(rate) && rate >= 0.5 && rate <= 3 && solPrice !== null ? rate * solPrice : null);
      return {
        key: t.account,
        mint: t.mint,
        symbol: lst?.symbol ?? pinned?.symbol ?? m?.symbol ?? `${t.mint.slice(0, 4)}…`,
        name: lst?.name ?? pinned?.name ?? m?.name ?? `${t.mint.slice(0, 4)}…${t.mint.slice(-4)}`,
        icon: pinned?.icon ?? m?.icon ?? null,
        amount: t.uiAmount,
        decimals: t.decimals,
        priceUsd: price,
        usd: price === null ? null : t.uiAmount * price,
        change24hPct: null,
      };
    })
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
  rows.push(...tokenRows);

  if (input.solLamports !== null && input.otherChains) {
    for (const coin of MAINNET_OTHER_CHAINS) {
      const got = input.otherChains.find((c) => c.chain === coin.chain);
      const amount =
        got && typeof got.amount === "number" && Number.isFinite(got.amount) && got.amount >= 0 ? got.amount : null;
      const price = priced(got?.quote?.priceUsd);
      rows.push({
        key: `chain:${coin.chain}`,
        chain: coin.chain,
        xchain: coin.xchain,
        mint: coin.priceMint ?? "",
        symbol: coin.symbol,
        name: coin.name,
        icon: coin.icon,
        amount,
        decimals: coin.decimals,
        priceUsd: price,
        priceDelayed: price !== null && got?.quote?.delayed === true,
        // Unknown balance stays null and out of the total (Home names Locked / — /
        // Couldn't read, never a fake 0). A known 0 is $0
        // even while its price leg is down; a held amount with no price — or only a
        // bounded-delayed price — stays amount-only, never totalled as live.
        usd: amount === null ? null : amount === 0 ? 0 : price === null || got?.quote?.delayed ? null : amount * price,
        change24hPct: price === null ? null : (got?.quote?.change24hPct ?? null),
      });
    }
  }

  if (input.solLamports !== null && input.otherTokens) {
    for (const coin of OTHER_ECOSYSTEM_COINS) { // Registry coins held only, labeled network; no zero/unknown fixtures (Joe 2027-01-01)
      const got = input.otherTokens.find((c) => c.id === coin.id);
      const amount = got && typeof got.amount === "number" && Number.isFinite(got.amount) && got.amount >= 0 ? got.amount : null;
      if (!otherChainRowVisible(amount, got?.evidencedHold === true)) continue; // 0 hides; unknown hides without evidenced hold
      const price = priced(got?.quote?.priceUsd);
      rows.push({
        key: `token:${coin.id}`,
        chain: coin.chain,
        xchain: coin.id,
        mint: coin.priceMint ?? "",
        symbol: coin.symbol,
        name: otherEcosystemDisplayName(coin),
        icon: coin.icon,
        amount,
        decimals: coin.decimals,
        priceUsd: price,
        priceDelayed: price !== null && got?.quote?.delayed === true,
        usd: amount === null ? null : amount === 0 ? 0 : price === null || got?.quote?.delayed ? null : amount * price,
        change24hPct: price === null ? null : (got?.quote?.change24hPct ?? null),
      });
    }
  }

  // Pinned main coins not held yet: listed at 0 after everything held. Never counted in the total.
  if (input.solLamports !== null && input.pinned) {
    const heldMints = new Set(rows.filter((r) => (r.amount ?? 0) > 0 && !r.chain).map((r) => r.mint));
    for (const pin of input.pinned) {
      if (heldMints.has(pin.mint)) continue;
      const q = input.pinnedQuotes?.[pin.mint];
      const m = input.meta[pin.mint];
      rows.push({
        key: `pin:${pin.mint}`,
        mint: pin.mint,
        symbol: pin.symbol,
        name: pin.name,
        icon: pin.icon ?? q?.icon ?? m?.icon ?? null,
        amount: 0,
        decimals: pin.decimals,
        priceUsd: priced(q?.priceUsd ?? m?.priceUsd),
        usd: 0,
        change24hPct: q?.change24hPct ?? null,
        pinned: true,
      });
    }
  }

  const solRow = rows[0]?.key === "SOL" ? rows[0] : null;
  let totalUsd: number | null = null;
  if (input.solLamports !== null && !(solRow && (solRow.amount ?? 0) > 0 && solRow.usd === null)) {
    totalUsd = rows.reduce((sum, row) => sum + (row.usd ?? 0), 0);
  }
  // One row per price mint: merge so the chart replays a coin once, never twice.
  // BNB/GRAM have no mint to replay history from: they ride flat at today's price under a
  // native id (the no-history pattern), so the line sums to the total with no faked gain.
  const chartByMint = new Map<string, { mint: string; amount: number; price: number }>();
  for (const row of rows) {
    if ((row.amount ?? 0) <= 0 || row.priceUsd === null || row.priceDelayed) continue;
    const chartId =
      row.mint ||
      (row.xchain && row.key.startsWith("token:")
        ? (OTHER_TOKEN_CHART_IDS[row.xchain as OtherEcosystemCoinId] ?? "")
        : row.chain
          ? (NATIVE_CHART_IDS[row.chain] ?? "")
          : "");
    if (!chartId) continue;
    const got = chartByMint.get(chartId);
    if (got) got.amount += row.amount!;
    else chartByMint.set(chartId, { mint: chartId, amount: row.amount!, price: row.priceUsd });
  }
  const chartHoldings = [...chartByMint.values()];
  const unpricedHeld = [
    ...new Set([
      ...tokenRows.filter((row) => (row.amount ?? 0) > 0 && row.usd === null).map((row) => row.symbol),
      // Held registry coin with no live price (unpriced or delayed-only) is out of the
      // total, so the total must say Partial and name it by network (PR #586 Low2).
      ...rows.filter((row) => row.key.startsWith("token:") && (row.amount ?? 0) > 0 && row.usd === null).map((row) => otherEcosystemCoin(row.xchain)?.name ?? row.name),
    ]),
  ];
  return { totalUsd, rows, chartHoldings, unpricedHeld };
}

export type OtherChainAmounts = Record<OtherChainId, number | null>;

export const NO_OTHER_CHAIN_AMOUNTS: OtherChainAmounts = { eth: null, bsc: null, btc: null, ton: null };

export type EvidencedHolds = Record<OtherChainId, boolean>;

export const NO_EVIDENCED_HOLDS: EvidencedHolds = { eth: false, bsc: false, btc: false, ton: false };

/**
 * Session memory of evidenced holds, keyed by the caller to one exact derived-address set.
 * A fresh known >0 evidences a hold; a fresh known 0 clears it (spent/sold — the row hides and
 * a later failed read must not resurrect it); a fresh unknown keeps the prior evidence ONLY for
 * the same addresses. A wallet switch or lock drops all evidence, so no row is ever invented
 * for a wallet that has not been seen holding the coin.
 */
export function mergeEvidencedHolds(prev: EvidencedHolds | null, sameAddresses: boolean, fresh: OtherChainAmounts): EvidencedHolds {
  const out = { ...NO_EVIDENCED_HOLDS };
  for (const coin of MAINNET_OTHER_CHAINS) {
    const amount = fresh[coin.chain];
    if (typeof amount === "number" && Number.isFinite(amount) && amount >= 0) out[coin.chain] = amount > 0;
    else out[coin.chain] = Boolean(sameAddresses && prev?.[coin.chain]);
  }
  return out;
}

export type EvidencedTokenHolds = Record<OtherEcosystemCoinId, boolean>;

export const NO_EVIDENCED_TOKEN_HOLDS: EvidencedTokenHolds = Object.fromEntries(
  OTHER_ECOSYSTEM_COINS.map((coin) => [coin.id, false]),
) as EvidencedTokenHolds;

/** Same session-evidence rule as mergeEvidencedHolds, per exact registry coin id. */
export function mergeEvidencedTokenHolds(
  prev: EvidencedTokenHolds | null,
  sameAddresses: boolean,
  fresh: Record<OtherEcosystemCoinId, number | null>,
): EvidencedTokenHolds {
  const out = { ...NO_EVIDENCED_TOKEN_HOLDS };
  for (const coin of OTHER_ECOSYSTEM_COINS) {
    const amount = fresh[coin.id];
    if (typeof amount === "number" && Number.isFinite(amount) && amount >= 0) out[coin.id] = amount > 0;
    else out[coin.id] = Boolean(sameAddresses && prev?.[coin.id]);
  }
  return out;
}

/**
 * The one honest line Home shows under Assets about other-chain balances, or null when there is
 * nothing to explain. The big four always list: locked and private-key wallets keep their
 * explanation for why amounts can't be read yet, loading shows no wall of text, any
 * settled failed read is named (Joe 2026-12-31: no evidenced-hold gate — a fresh
 * session's first failed read must not stay silent), and held BNB/GRAM whose fresh
 * price couldn't load are named as amount-only, outside the total.
 */
export function otherChainHomeNote(input: {
  status: "ok" | "no-phrase" | "locked" | null;
  loading: boolean;
  amounts: OtherChainAmounts;
  /** Other chains with a fresh price right now; held BNB/GRAM missing here are amount-only. */
  quotedChains?: OtherChainId[];
  evidenced?: EvidencedHolds;
  /** Registry token amounts; a settled failed read is named even though its row hides without evidence. */
  tokenAmounts?: Partial<Record<OtherEcosystemCoinId, number | null>>;
}): string | null {
  if (input.status === "no-phrase") return NO_PHRASE_NOTE;
  if (input.status === "locked") return "Unlock with your SolPortal password to see your ETH, BNB, BTC and GRAM balances here.";
  if (input.status === null || input.loading) return null;
  const unknown = [
    ...MAINNET_OTHER_CHAINS.filter((c) => input.amounts[c.chain] === null).map((c) => c.symbol),
    ...OTHER_ECOSYSTEM_COINS.filter((c) => input.tokenAmounts && c.id in input.tokenAmounts && input.tokenAmounts[c.id] === null)
      .map((c) => `${c.symbol} on ${c.chain === "bsc" ? "BNB Chain" : "Ethereum"}`),
  ];
  if (unknown.length > 0) return `Couldn't read your ${unknown.join(", ")} balance${unknown.length > 1 ? "s" : ""} just now. Tap refresh to try again.`;
  const amountOnly = MAINNET_OTHER_CHAINS.filter(
    (c) => c.nativePrice && (input.amounts[c.chain] ?? 0) > 0 && !(input.quotedChains ?? []).includes(c.chain),
  ).map((c) => c.symbol);
  if (amountOnly.length > 0)
    return `${amountOnly.join(" and ")} price${amountOnly.length > 1 ? "s" : ""} couldn't load just now — shown by amount only and not counted in the USD total above.`;
  return null;
}
