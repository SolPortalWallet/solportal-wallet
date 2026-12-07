/**
 * Coins on other chains SolPortal can deliver through the Instaswap SOL -> X route ("Swap to other chains").
 *
 * A static whitelist (no extra API): the server only ever quotes or creates swaps to these Instaswap
 * token ids, and the Swap token picker uses the same list for its "TON network" and "Other networks"
 * sections. Ids are Instaswap's lowercase network.token form, checked against GET /tokens-lite.
 */

export const XCHAIN_TARGET_IDS = [
  "ton.gram",
  "ton.ton",
  "ton.usdt",
  "eth.eth",
  "eth.usdc",
  "eth.usdt",
  "bsc.bnb",
  "bsc.usdt",
  "bsc.usdc",
  "btc.btc",
  "base.eth",
] as const;
export type XchainTargetId = (typeof XCHAIN_TARGET_IDS)[number];

/** The original (and default) target. Requests without a `to` keep going to GRAM. */
export const DEFAULT_XCHAIN_TARGET: XchainTargetId = "ton.gram";

/** Destination networks, in the order the screens group them. */
export const XCHAIN_CHAIN_IDS = ["ton", "eth", "bsc", "btc", "base"] as const;
export type XchainChainId = (typeof XCHAIN_CHAIN_IDS)[number];

/** Which address format a network takes: EVM (0x…), Bitcoin or TON. */
export type AddressKind = "evm" | "btc" | "ton";

export type XchainChain = {
  id: XchainChainId;
  /** Network name shown in the UI. */
  name: string;
  /** Short tag for badges. */
  tag: string;
  addressKind: AddressKind;
  /** Placeholder for the recipient field. */
  placeholder: string;
};

export const XCHAIN_CHAINS: Record<XchainChainId, XchainChain> = {
  ton: { id: "ton", name: "TON", tag: "TON", addressKind: "ton", placeholder: "UQ… or EQ…" },
  eth: { id: "eth", name: "Ethereum", tag: "ETH", addressKind: "evm", placeholder: "0x…" },
  bsc: { id: "bsc", name: "BNB Chain", tag: "BNB", addressKind: "evm", placeholder: "0x…" },
  btc: { id: "btc", name: "Bitcoin", tag: "BTC", addressKind: "btc", placeholder: "bc1…" },
  base: { id: "base", name: "Base", tag: "BASE", addressKind: "evm", placeholder: "0x…" },
};

export type XchainTarget = {
  id: XchainTargetId;
  chain: XchainChainId;
  symbol: string;
  name: string;
  /** Local icon under /public, or null for the letter mark. */
  icon: string | null;
  /** Extra words a search should treat as this coin (lowercase). */
  aliases: readonly string[];
  /** Native coin of its network (vs a token on it). */
  native: boolean;
};

const USDT_ICON = "/tokens/usdt.webp";

export const XCHAIN_TARGETS: Record<XchainTargetId, XchainTarget> = {
  "ton.gram": { id: "ton.gram", chain: "ton", symbol: "GRAM", name: "Gram", icon: null, aliases: ["gram"], native: true },
  "ton.ton": { id: "ton.ton", chain: "ton", symbol: "TON", name: "Toncoin", icon: null, aliases: ["ton", "toncoin"], native: true },
  "ton.usdt": { id: "ton.usdt", chain: "ton", symbol: "USDT", name: "Tether USD on TON", icon: USDT_ICON, aliases: ["usdt", "tether", "usdt on ton", "usdt ton"], native: false },
  "eth.eth": { id: "eth.eth", chain: "eth", symbol: "ETH", name: "Ether", icon: null, aliases: ["eth", "ether", "ethereum"], native: true },
  "eth.usdc": { id: "eth.usdc", chain: "eth", symbol: "USDC", name: "USD Coin on Ethereum", icon: null, aliases: ["usdc", "usd coin", "ethereum", "usdc on ethereum", "usdc eth"], native: false },
  "eth.usdt": { id: "eth.usdt", chain: "eth", symbol: "USDT", name: "Tether USD on Ethereum", icon: USDT_ICON, aliases: ["usdt", "tether", "ethereum", "usdt on ethereum", "usdt eth"], native: false },
  "bsc.bnb": { id: "bsc.bnb", chain: "bsc", symbol: "BNB", name: "BNB", icon: null, aliases: ["bnb", "binance", "bsc", "bnb chain"], native: true },
  "bsc.usdt": { id: "bsc.usdt", chain: "bsc", symbol: "USDT", name: "Tether USD on BNB Chain", icon: USDT_ICON, aliases: ["usdt", "tether", "bsc", "bnb chain", "usdt on bnb", "usdt bsc"], native: false },
  "bsc.usdc": { id: "bsc.usdc", chain: "bsc", symbol: "USDC", name: "USD Coin on BNB Chain", icon: null, aliases: ["usdc", "usd coin", "bsc", "bnb chain", "usdc on bnb", "usdc bsc"], native: false },
  "btc.btc": { id: "btc.btc", chain: "btc", symbol: "BTC", name: "Bitcoin", icon: null, aliases: ["btc", "bitcoin"], native: true },
  "base.eth": { id: "base.eth", chain: "base", symbol: "ETH", name: "Ether on Base", icon: null, aliases: ["eth", "ether", "base", "eth on base", "base eth"], native: true },
};

export function isXchainTarget(v: unknown): v is XchainTargetId {
  return typeof v === "string" && (XCHAIN_TARGET_IDS as readonly string[]).includes(v);
}

/**
 * Request field -> target id. Missing (undefined / null / "") means the default (GRAM) so older
 * clients keep working; anything else must be on the whitelist, else null (the caller answers 400).
 */
export function parseXchainTarget(v: unknown): XchainTargetId | null {
  if (v === undefined || v === null || v === "") return DEFAULT_XCHAIN_TARGET;
  if (typeof v !== "string") return null;
  const id = v.trim().toLowerCase();
  return isXchainTarget(id) ? id : null;
}

/** Symbol for a stored target (old local swaps carry none: GRAM). */
export function targetSymbol(id: unknown): string {
  return XCHAIN_TARGETS[isXchainTarget(id) ? id : DEFAULT_XCHAIN_TARGET].symbol;
}

/** Network of a stored target (old local swaps carry none: TON). */
export function targetChain(id: unknown): XchainChain {
  return XCHAIN_CHAINS[XCHAIN_TARGETS[isXchainTarget(id) ? id : DEFAULT_XCHAIN_TARGET].chain];
}

/** "USDT on Ethereum", "ETH on Base", "GRAM on TON". */
export function targetLabel(id: unknown): string {
  return `${targetSymbol(id)} on ${targetChain(id).name}`;
}

/** Targets of one network, in whitelist order. */
export function targetsOnChain(chain: XchainChainId): XchainTarget[] {
  return XCHAIN_TARGET_IDS.filter((id) => XCHAIN_TARGETS[id].chain === chain).map((id) => XCHAIN_TARGETS[id]);
}

function matchCoins(query: string, pick: (t: XchainTarget) => boolean): XchainTarget[] {
  const q = query.trim().toLowerCase().replace(/^\$/, "").replace(/\s+/g, " ");
  if (q.length < 2) return [];
  const scored: Array<{ t: XchainTarget; score: number }> = [];
  for (const id of XCHAIN_TARGET_IDS) {
    const t = XCHAIN_TARGETS[id];
    if (!pick(t)) continue;
    const words = [t.symbol.toLowerCase(), t.name.toLowerCase(), ...t.aliases];
    let score = -1;
    if (words.some((w) => w === q)) score = 0;
    else if (words.some((w) => w.startsWith(q))) score = 1;
    if (score >= 0) scored.push({ t, score });
  }
  return scored.sort((a, b) => a.score - b.score || XCHAIN_TARGET_IDS.indexOf(a.t.id) - XCHAIN_TARGET_IDS.indexOf(b.t.id)).map((s) => s.t);
}

/**
 * TON coins whose symbol, name or alias starts with the query (case-insensitive, 2+ characters),
 * best match first. "ton" / "toncoin" -> TON, "gram" -> GRAM, "usdt" / "tether" -> USDT on TON.
 * Longer words don't match a shorter coin ("grams", "tony" match nothing).
 */
export function matchTonCoins(query: string): XchainTarget[] {
  return matchCoins(query, (t) => t.chain === "ton");
}

/**
 * Coins on the other (non-TON) networks, same matching rules: "eth" / "ethereum" -> ETH (and Ethereum
 * stablecoins for "ethereum"), "bnb" -> BNB, "btc" / "bitcoin" -> BTC, "usdt" / "usdc" -> each network's.
 */
export function matchOtherChainCoins(query: string): XchainTarget[] {
  return matchCoins(query, (t) => t.chain !== "ton");
}
