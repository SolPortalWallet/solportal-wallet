// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Networks the Market tab can show. Icons are local files only (no hotlinked logos).
 * GeckoTerminal and DexScreener slugs are a fixed map so a request never builds
 * an upstream URL from raw user input.
 */

export type MarketNetworkInfo = {
  id: string;
  name: string;
  icon: string;
  /** GeckoTerminal network slug, or null when that source has no pools (Bitcoin). */
  gecko: string | null;
  /** DexScreener chain id, or null. */
  dex: string | null;
};

export const ALL_NETWORK = "all";

/**
 * Web Market opens on Solana every mount (Joe, 2026-12-15): Solana is the
 * main ecosystem, All networks and the rest stay one tap away in the picker.
 * Switching is session-only — no stored choice is read or written, so an old
 * saved All/other value can never win the next open. Telegram has its own
 * GRAM/TON-first Market and does not use this default.
 */
export const DEFAULT_MARKET_NETWORK = "sol";

/**
 * A feed may only render under the exact network and tab it was fetched for.
 * Previous-network rows staying visible during a switch would label one
 * chain's coins as another's, so identity mismatch means no rows.
 */
export function marketFeedMatches(feed: { network: string; tab: string } | null, network: string, tab: string): boolean {
  return feed !== null && feed.network === network && feed.tab === tab;
}

/** Pinned order: All, then the chains the wallet already speaks, then anything Instaswap adds. */
export const PINNED_NETWORKS: MarketNetworkInfo[] = [
  { id: ALL_NETWORK, name: "All networks", icon: "/networks/all.svg", gecko: null, dex: null },
  { id: "sol", name: "Solana", icon: "/networks/sol.svg", gecko: "solana", dex: "solana" },
  { id: "eth", name: "Ethereum", icon: "/tokens/eth.webp", gecko: "eth", dex: "ethereum" },
  { id: "bsc", name: "BNB Chain", icon: "/tokens/bnb-v2.svg", gecko: "bsc", dex: "bsc" },
  { id: "btc", name: "Bitcoin", icon: "/tokens/btc.webp", gecko: null, dex: null },
  { id: "ton", name: "TON", icon: "/tokens/gram-v2.svg", gecko: "ton", dex: "ton" },
];

/** Other Instaswap networks we know how to ask GeckoTerminal / DexScreener about. */
const EXTRA_SOURCES: Record<string, { gecko: string; dex: string | null }> = {
  arb: { gecko: "arbitrum", dex: "arbitrum" },
  op: { gecko: "optimism", dex: "optimism" },
  matic: { gecko: "polygon_pos", dex: "polygon" },
  avax: { gecko: "avax", dex: "avalanche" },
  trx: { gecko: "tron", dex: "tron" },
  scroll: { gecko: "scroll", dex: "scroll" },
  linea: { gecko: "linea", dex: "linea" },
  mantle: { gecko: "mantle", dex: "mantle" },
  celo: { gecko: "celo", dex: "celo" },
  bera: { gecko: "berachain", dex: "berachain" },
  zora: { gecko: "zora", dex: null },
  sei: { gecko: "sei", dex: "sei" },
  cro: { gecko: "cro", dex: "cronos" },
  gnos: { gecko: "gnosis", dex: "gnosis" },
  sonic: { gecko: "sonic", dex: null },
  worldchain: { gecko: "world-chain", dex: "worldchain" },
  unichain: { gecko: "unichain", dex: "unichain" },
  soneium: { gecko: "soneium", dex: null },
  ink: { gecko: "ink", dex: null },
  hyperevm: { gecko: "hyperevm", dex: null },
  abstract: { gecko: "abstract", dex: null },
};

const PINNED_IDS = new Set(PINNED_NETWORKS.map((network) => network.id));

export function isNetworkId(value: string): boolean {
  return value === ALL_NETWORK || /^[a-z0-9]{2,20}$/.test(value);
}

export function networkIcon(id: string): string {
  return PINNED_NETWORKS.find((network) => network.id === id)?.icon ?? `/networks/${id}.svg`;
}

export function geckoSlug(id: string): string | null {
  return PINNED_NETWORKS.find((network) => network.id === id)?.gecko ?? EXTRA_SOURCES[id]?.gecko ?? null;
}

export function dexChain(id: string): string | null {
  return PINNED_NETWORKS.find((network) => network.id === id)?.dex ?? EXTRA_SOURCES[id]?.dex ?? null;
}

/** Pinned networks first, then any other Instaswap network by name. */
/** Removed networks (Joe, 2026-12-22): the Instaswap catalog must never re-add the Base tab. */
const REMOVED_NETWORK_IDS = new Set(["base"]);

export function mergeNetworks(extra: Array<{ id: string; name: string }>): MarketNetworkInfo[] {
  const seen = new Set(PINNED_IDS);
  const rest: MarketNetworkInfo[] = [];
  for (const network of extra) {
    if (!isNetworkId(network.id) || seen.has(network.id) || REMOVED_NETWORK_IDS.has(network.id)) continue;
    seen.add(network.id);
    rest.push({
      id: network.id,
      name: network.name,
      icon: networkIcon(network.id),
      gecko: geckoSlug(network.id),
      dex: dexChain(network.id),
    });
  }
  rest.sort((a, b) => a.name.localeCompare(b.name));
  return [...PINNED_NETWORKS, ...rest];
}

/** Chains fetched together for "All networks" (Solana unfiltered, the rest filtered). */
export const ALL_NETWORK_PARTS = ["sol", "eth", "bsc", "ton", "btc"] as const;
