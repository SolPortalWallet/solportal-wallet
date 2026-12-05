/**
 * Pure math for the Mainnet Home balance card: the wallet's real USD value, its asset rows and the
 * holdings the portfolio chart replays. Only real inputs: SOL from the chain, prices from the market
 * feed / Jupiter metadata. A token with no price counts as unpriced (no USD), never as a guess.
 */

export const SOL_MINT = "So11111111111111111111111111111111111111112";
const LAMPORTS_PER_SOL = 1_000_000_000;

/** Main coins always listed on mainnet Home (at 0 when not held), so nobody has to search for them. */
/** Bundled logo for a pinned coin whose upstream image host is unreliable (WIF's IPFS link is dead). */
export const MAINNET_PINNED: Array<{ mint: string; symbol: string; name: string; decimals: number; icon?: string }> = [
  { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", name: "USD Coin", decimals: 6 },
  { mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", symbol: "USDT", name: "Tether USD", decimals: 6, icon: "/tokens/usdt.webp" },
  { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6 },
  { mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", symbol: "JitoSOL", name: "Jito Staked SOL", decimals: 9 },
  { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", name: "Bonk", decimals: 5 },
  { mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", symbol: "WIF", name: "dogwifhat", decimals: 6, icon: "/tokens/wif.webp" },
];

export type MainnetPinnedQuote = { priceUsd: number | null; icon: string | null; change24hPct: number | null };

export type MainnetTokenInput = { account: string; mint: string; amountRaw: string; uiAmount: number; decimals: number };
export type MainnetMetaInput = { symbol: string; name: string; icon: string | null; priceUsd: number | null };

export type MainnetAssetRow = {
  /** A main coin shown at 0 because it isn't held. */
  pinned?: boolean;
  key: string;
  mint: string;
  symbol: string;
  name: string;
  icon: string | null;
  amount: number;
  decimals: number;
  priceUsd: number | null;
  usd: number | null;
  change24hPct: number | null;
};

export type MainnetPortfolio = {
  /** null until the SOL balance is read, or when SOL is held but its price is unknown. */
  totalUsd: number | null;
  rows: MainnetAssetRow[];
  /** Holdings for /api/portfolio-history (priced, non-zero only). */
  chartHoldings: Array<{ mint: string; amount: number; price: number }>;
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
      const price = priced(m?.priceUsd);
      return {
        key: t.account,
        mint: t.mint,
        symbol: m?.symbol ?? `${t.mint.slice(0, 4)}…`,
        name: m?.name ?? `${t.mint.slice(0, 4)}…${t.mint.slice(-4)}`,
        icon: m?.icon ?? null,
        amount: t.uiAmount,
        decimals: t.decimals,
        priceUsd: price,
        usd: price === null ? null : t.uiAmount * price,
        change24hPct: null,
      };
    })
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
  rows.push(...tokenRows);

  // Pinned main coins not held yet: listed at 0 after everything held. Never counted in the total.
  if (input.solLamports !== null && input.pinned) {
    const heldMints = new Set(rows.filter((r) => r.amount > 0).map((r) => r.mint));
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
  if (input.solLamports !== null && !(solRow && solRow.amount > 0 && solRow.usd === null)) {
    totalUsd = rows.reduce((sum, row) => sum + (row.usd ?? 0), 0);
  }
  const chartHoldings = rows
    .filter((row) => row.amount > 0 && row.priceUsd !== null)
    .map((row) => ({ mint: row.mint, amount: row.amount, price: row.priceUsd! }));
  return { totalUsd, rows, chartHoldings };
}
