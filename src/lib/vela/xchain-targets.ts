// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Coins on other chains SolPortal can deliver through the Instaswap SOL -> X route ("Swap to other chains").
 *
 * Big coins only (Joe, 2026-12-22; Batch 1 2026-12-30 adds pinned USDC/USDT on Ethereum;
 * BNB Market 5 2027-01-01 adds pinned USDT/USDC/ASTER/CAKE/TWT on BNB Chain):
 * web/Practice lists and buy paths carry the big natives below (BIG_XCHAIN_IDS) — ETH, BNB, BTC, GRAM — plus registry coins. Base was removed the same day
 * ("Just get rid of base"): its native coin is ETH, so it only duplicated the ETH row.
 * A held Base balance is hidden, not moved — EVM derivation/keys are untouched and the
 * same address still holds it for recovery-phrase import in another wallet. A random other-chain token (CAP on BNB Chain) bought in
 * Practice never showed in balances, and transferred random coins are invisible until token
 * detection exists — so they are not offered at all, mainnet or Practice. Solana coins are
 * unchanged. The one exception is Telegram's SOL -> USDT on TON route (ton.usdt), a
 * Telegram-native feature the server gate and Telegram chips keep. Ids are unique per
 * network + symbol in Instaswap's list, so "eth.pepe" names exactly one token — and is refused.
 */

import { isXchainBuyableRegistryCoinId } from "@/lib/vela/other-ecosystem-registry";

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
  "bsc.aster",
  "bsc.cake",
  "bsc.twt",
  "btc.btc",
] as const;
export type XchainTargetId = (typeof XCHAIN_TARGET_IDS)[number];

/** The original (and default) target. Requests without a `to` keep going to GRAM. */
export const DEFAULT_XCHAIN_TARGET: XchainTargetId = "ton.gram";

/** The big natives, the only other-ecosystem coins web/Practice lists or buys (GRAM under both ids). */
export const BIG_XCHAIN_IDS = ["ton.gram", "ton.ton", "eth.eth", "bsc.bnb", "btc.btc"] as const;
export type BigXchainId = (typeof BIG_XCHAIN_IDS)[number];

export function isBigXchainId(v: unknown): v is BigXchainId {
  return typeof v === "string" && (BIG_XCHAIN_IDS as readonly string[]).includes(v);
}

/** Each chain's big native, display id (GRAM, never the duplicate ton.ton row). */
export const BIG_NATIVE_BY_CHAIN: Record<XchainChainId, XchainTargetId> = {
  ton: "ton.gram",
  eth: "eth.eth",
  bsc: "bsc.bnb",
  btc: "btc.btc",
};

/** Destination networks, in the order the screens group them. */
export const XCHAIN_CHAIN_IDS = ["ton", "eth", "bsc", "btc"] as const;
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

/** Small network badge shown on a coin's logo. */
export const XCHAIN_CHAIN_ICONS: Record<XchainChainId, string> = {
  ton: "/tokens/gram-v2.svg",
  eth: "/tokens/eth.webp",
  bsc: "/tokens/bnb-v2.svg",
  btc: "/tokens/btc.webp",
};

export const XCHAIN_CHAINS: Record<XchainChainId, XchainChain> = {
  ton: { id: "ton", name: "TON", tag: "TON", addressKind: "ton", placeholder: "UQ… or EQ…" },
  eth: { id: "eth", name: "Ethereum", tag: "ETH", addressKind: "evm", placeholder: "0x…" },
  bsc: { id: "bsc", name: "BNB Chain", tag: "BNB", addressKind: "evm", placeholder: "0x…" },
  btc: { id: "btc", name: "Bitcoin", tag: "BTC", addressKind: "btc", placeholder: "bc1…" },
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
  "ton.gram": { id: "ton.gram", chain: "ton", symbol: "GRAM", name: "Gram", icon: "/tokens/gram-v2.svg", aliases: ["gram", "ton", "toncoin"], native: true },
  // Same native coin as ton.gram (Toncoin renamed Gram/GRAM 2026-06-15; blockchain stays TON). Internal Instaswap id unchanged, display GRAM, and display lists below hide this duplicate.
  "ton.ton": { id: "ton.ton", chain: "ton", symbol: "GRAM", name: "Gram", icon: "/tokens/gram-v2.svg", aliases: ["gram", "ton", "toncoin"], native: true },
  "ton.usdt": { id: "ton.usdt", chain: "ton", symbol: "USDT", name: "Tether USD on TON", icon: USDT_ICON, aliases: ["usdt", "tether", "usdt on ton", "usdt ton"], native: false },
  "eth.eth": { id: "eth.eth", chain: "eth", symbol: "ETH", name: "Ether", icon: "/tokens/eth.webp", aliases: ["eth", "ether", "ethereum"], native: true },
  "eth.usdc": { id: "eth.usdc", chain: "eth", symbol: "USDC", name: "USD Coin on Ethereum", icon: null, aliases: ["usdc", "usd coin", "ethereum", "usdc on ethereum", "usdc eth"], native: false },
  "eth.usdt": { id: "eth.usdt", chain: "eth", symbol: "USDT", name: "Tether USD on Ethereum", icon: USDT_ICON, aliases: ["usdt", "tether", "ethereum", "usdt on ethereum", "usdt eth"], native: false },
  "bsc.bnb": { id: "bsc.bnb", chain: "bsc", symbol: "BNB", name: "BNB", icon: "/tokens/bnb-v2.svg", aliases: ["bnb", "binance", "bsc", "bnb chain"], native: true },
  "bsc.usdt": { id: "bsc.usdt", chain: "bsc", symbol: "USDT", name: "Tether USD on BNB Chain", icon: USDT_ICON, aliases: ["usdt", "tether", "bsc", "bnb chain", "usdt on bnb", "usdt bsc"], native: false },
  "bsc.usdc": { id: "bsc.usdc", chain: "bsc", symbol: "USDC", name: "USD Coin on BNB Chain", icon: "/tokens/usdc-bsc-v1.svg", aliases: ["usdc", "usd coin", "bsc", "bnb chain", "usdc on bnb", "usdc bsc"], native: false },
  "bsc.aster": { id: "bsc.aster", chain: "bsc", symbol: "ASTER", name: "Aster on BNB Chain", icon: "/tokens/aster-bsc-v1.svg", aliases: ["aster", "bsc", "bnb chain", "aster on bnb", "aster bsc"], native: false },
  "bsc.cake": { id: "bsc.cake", chain: "bsc", symbol: "CAKE", name: "PancakeSwap on BNB Chain", icon: "/tokens/cake-bsc-v1.svg", aliases: ["cake", "pancakeswap", "pancake", "bsc", "bnb chain", "cake on bnb", "cake bsc"], native: false },
  "bsc.twt": { id: "bsc.twt", chain: "bsc", symbol: "TWT", name: "Trust Wallet Token on BNB Chain", icon: "/tokens/twt-bsc-v1.svg", aliases: ["twt", "trust wallet", "trust", "bsc", "bnb chain", "twt on bnb", "twt bsc"], native: false },
  "btc.btc": { id: "btc.btc", chain: "btc", symbol: "BTC", name: "Bitcoin", icon: "/tokens/btc.webp", aliases: ["btc", "bitcoin"], native: true },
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

/** A swap destination: one of the curated targets, or any Instaswap token the Market passes through. */
export type XchainDestination = {
  /** Instaswap token id, lowercase network.symbol — e.g. "eth.pepe". */
  id: string;
  chain: XchainChainId;
  symbol: string;
  name: string;
  /** Native coin of its network (vs a token on it). */
  native: boolean;
};

/** Destination for one of the curated targets. */
export function destinationForTarget(id: XchainTargetId): XchainDestination {
  const t = XCHAIN_TARGETS[id];
  return { id: t.id, chain: t.chain, symbol: t.symbol, name: t.name, native: t.native };
}

/** The only cross-chain destination a TON-only panel (Telegram) may quote, create or show. */
export const TON_ONLY_XCHAIN_ID = "ton.ton";

const TON_ONLY_DESTINATION: XchainDestination = destinationForTarget(TON_ONLY_XCHAIN_ID);

/**
 * Destination a cross-chain panel actually works on. TON-only always returns the same TON
 * destination, whatever was picked or handed over; otherwise the picked destination, untouched.
 */
export function xchainPanelDestination(picked: XchainDestination, tonOnly = false): XchainDestination {
  return tonOnly ? TON_ONLY_DESTINATION : picked;
}

/** May a panel show or act on this stored destination id? TON-only accepts exactly "ton.ton". */
export function xchainPanelIdAllowed(id: unknown, tonOnly = false): boolean {
  return !tonOnly || id === TON_ONLY_XCHAIN_ID;
}

/* ---------------- directions and the Telegram allowed set ---------------- */

/**
 * Which way a cross-chain swap runs. "sol_to_other" is the legacy route (sol.sol -> a validated
 * destination) and is what a request with no `direction` field means. "ton_to_sol" is the one
 * reverse route: native ton.ton -> sol.sol, fixed on both sides. There is no general reverse:
 * a jetton source (ton.usdt included) has no deposit contract in Instaswap's reply, so the
 * server refuses it rather than guessing one.
 */
export const XCHAIN_DIRECTIONS = ["sol_to_other", "ton_to_sol", "other_to_sol"] as const;
export type XchainDirection = (typeof XCHAIN_DIRECTIONS)[number];

/** Request field -> direction. Missing (undefined / null / "") is the legacy forward route; anything unknown is null. */
export function parseXchainDirection(v: unknown): XchainDirection | null {
  if (v === undefined || v === null || v === "") return "sol_to_other";
  return typeof v === "string" && (XCHAIN_DIRECTIONS as readonly string[]).includes(v) ? (v as XchainDirection) : null;
}

/** The reverse route's fixed sides. GRAM is TON renamed, so the native coin is ton.ton here — never a second ton.gram entry. */
export const TON_TO_SOL_FROM_ID = "ton.ton";
export const TON_TO_SOL_TO_ID = "sol.sol";

/** Phase 1 external-deposit reverse sources: big natives only, never tokens/stablecoins. */
export const OTHER_TO_SOL_FROM_IDS = ["eth.eth", "bsc.bnb", "btc.btc"] as const;
export type OtherToSolFromId = (typeof OTHER_TO_SOL_FROM_IDS)[number];
export function isOtherToSolFromId(v: unknown): v is OtherToSolFromId {
  return typeof v === "string" && (OTHER_TO_SOL_FROM_IDS as readonly string[]).includes(v);
}

/**
 * What Telegram may offer, per direction. Forward (SOL -> TON network): the native coin and
 * USDT on TON. Reverse: the native coin only. The web set is unchanged — these helpers only
 * narrow a Telegram panel, and the older xchainPanelDestination / xchainPanelIdAllowed above
 * keep their exact TON-only meaning for the panels still using them.
 */
export const TELEGRAM_XCHAIN_FORWARD_IDS = ["ton.ton", "ton.usdt"] as const;
export type TelegramXchainForwardId = (typeof TELEGRAM_XCHAIN_FORWARD_IDS)[number];
export const TELEGRAM_XCHAIN_REVERSE_FROM_IDS = [TON_TO_SOL_FROM_ID] as const;

export function isTelegramXchainForwardId(id: unknown): id is TelegramXchainForwardId {
  return typeof id === "string" && (TELEGRAM_XCHAIN_FORWARD_IDS as readonly string[]).includes(id);
}

export function isTelegramXchainReverseFromId(id: unknown): id is typeof TON_TO_SOL_FROM_ID {
  return id === TON_TO_SOL_FROM_ID;
}

/**
 * May a Telegram panel show or act on this variable-side coin id? Forward reads `id` as the
 * destination (ton.ton | ton.usdt), reverse as the source (ton.ton only). Stored records:
 * check the record's direction first, then this with its `to` (forward) or `from` (reverse).
 */
export function telegramXchainIdAllowed(id: unknown, direction: XchainDirection): boolean {
  return direction === "ton_to_sol" ? isTelegramXchainReverseFromId(id) : direction === "sol_to_other" ? isTelegramXchainForwardId(id) : false;
}

/**
 * Forward destination a Telegram panel actually works on: an allowed pick, canonicalised to
 * the curated target (so a handed-over name or symbol can't relabel the coin), and the native
 * coin for anything else. Reverse has no XchainDestination — its destination is sol.sol.
 */
export function telegramXchainForwardDestination(picked: XchainDestination): XchainDestination {
  return isTelegramXchainForwardId(picked.id) ? destinationForTarget(picked.id) : TON_ONLY_DESTINATION;
}

/**
 * The direction a cross-chain panel may OPEN in. Every existing entry
 * passes nothing and opens forward, exactly as before. Reverse is honoured
 * only for the Telegram native coin itself (ton.ton): a stale or hostile
 * intent naming USDT, another chain or the web panel still opens forward,
 * so no entry can land on a reverse route that does not exist.
 */
export function xchainInitialDirection(args: {
  tonOnly: boolean;
  targetId: unknown;
  requested?: XchainDirection | null;
}): XchainDirection {
  return args.tonOnly && args.targetId === TON_TO_SOL_FROM_ID && args.requested === "ton_to_sol"
    ? "ton_to_sol"
    : "sol_to_other";
}

/** True when the string names one of the destination networks. */
export function isXchainChainId(v: string): v is XchainChainId {
  return (XCHAIN_CHAIN_IDS as readonly string[]).includes(v);
}

/** Network of an Instaswap token id ("eth.pepe" -> "eth"), or null when the network is not one the sheet supports. */
export function chainForXchainId(id: string): XchainChainId | null {
  const net = id.split(".")[0] ?? "";
  return isXchainChainId(net) ? net : null;
}

/** The SOL side of the route: never a valid destination. */
export const XCHAIN_FROM_ID = "sol.sol";

/**
 * Request field -> destination id, format gate only (no list needed). Missing (undefined / null / "")
 * means the default (GRAM) so older clients keep working. Otherwise the id must be well-formed
 * (lowercase network.symbol), on a network the sheet supports, and not the SOL side.
 */
export function parseXchainToId(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return DEFAULT_XCHAIN_TARGET;
  if (typeof v !== "string") return null;
  const id = v.trim().toLowerCase();
  if (!/^[a-z0-9-]+\.[a-z0-9][a-z0-9_-]*$/.test(id)) return null;
  if (id === XCHAIN_FROM_ID) return null;
  if (!chainForXchainId(id)) return null;
  return id;
}

/**
 * Second gate: big coins only. A non-big id is refused even when Instaswap lists it, and a
 * curated stablecoin (eth.usdt) no longer passes on web. The single exception is ton.usdt,
 * Telegram's SOL -> USDT on TON route. When the token list could not be loaded (null) the
 * big natives and ton.usdt still pass, so the sheet keeps working during an Instaswap outage;
 * with the list, membership is still required (a delisted native refuses rather than guessing).
 */
export function resolveXchainTo(raw: string, allowedIds: Set<string> | null): string | null {
  // Big natives + Telegram ton.usdt + pinned registry coins (eth.usdc/eth.usdt, Batch 1:
  // Home reads their exact contracts, so a bought coin is never invisible).
  if (!isBigXchainId(raw) && raw !== "ton.usdt" && !isXchainBuyableRegistryCoinId(raw)) return null;
  if (allowedIds !== null) return allowedIds.has(raw) ? raw : null;
  return raw;
}

/** Symbol for a stored target id ("eth.pepe" -> "PEPE"; old local swaps carry none: GRAM). */
export function targetSymbol(id: unknown): string {
  if (typeof id !== "string") return "GRAM";
  if (id === "ton.ton") return "GRAM"; // internal id, renamed coin
  const sym = id.split(".")[1];
  return sym ? sym.toUpperCase() : "GRAM";
}

/**
 * History-only label for swaps made before Base was removed: an old record
 * must still read "ETH on Base", never be relabelled onto a live chain.
 * Not in XCHAIN_CHAIN_IDS, so no list, quote or order can reach it.
 */
const LEGACY_BASE_CHAIN: XchainChain = { id: "base" as XchainChainId, name: "Base", tag: "BASE", addressKind: "evm", placeholder: "0x…" };

/** Network of a stored target id (old local swaps carry none: TON). */
export function targetChain(id: unknown): XchainChain {
  if (typeof id !== "string") return XCHAIN_CHAINS.ton;
  if (id.trim().toLowerCase().startsWith("base.")) return LEGACY_BASE_CHAIN;
  return XCHAIN_CHAINS[chainForXchainId(id) ?? "ton"];
}

/** "USDT on Ethereum", "ETH on Base", "GRAM on TON". */
export function targetLabel(id: unknown): string {
  return `${targetSymbol(id)} on ${targetChain(id).name}`;
}

/**
 * Destination chips for one network. Web/Practice: the big native only. Telegram
 * (`telegram: true`, TON only in practice) keeps its curated GRAM + USDT chips.
 */
export function targetsOnChain(chain: XchainChainId, telegram = false): XchainTarget[] {
  return XCHAIN_TARGET_IDS.filter(
    (id) => id !== "ton.ton" && XCHAIN_TARGETS[id].chain === chain && (telegram || isBigXchainId(id) || isXchainBuyableRegistryCoinId(id)),
  ).map((id) => XCHAIN_TARGETS[id]); // one native GRAM row, never GRAM+TON
}

/**
 * Destination a web/Practice panel actually works on: a big pick untouched, anything else
 * (a stale Market/watchlist hand-over naming CAP or a stablecoin) canonicalised to that
 * chain's big native, so it can never reach a quote, order or practice credit.
 */
export function bigXchainDestination(picked: XchainDestination): XchainDestination {
  // A stale hand-over from a removed chain (Base) has no native here: land on
  // Ethereum ETH, the same coin, never a quote for the removed chain.
  return destinationForTarget(isBigXchainId(picked.id) || isXchainBuyableRegistryCoinId(picked.id) ? picked.id : (BIG_NATIVE_BY_CHAIN[picked.chain] ?? "eth.eth"));
}

function matchCoins(query: string, pick: (t: XchainTarget) => boolean): XchainTarget[] {
  const q = query.trim().toLowerCase().replace(/^\$/, "").replace(/\s+/g, " ");
  if (q.length < 2) return [];
  const scored: Array<{ t: XchainTarget; score: number }> = [];
  for (const id of XCHAIN_TARGET_IDS) {
    if (id === "ton.ton") continue; // duplicate native id; ton.gram is the displayed GRAM row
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
 * Big TON coin whose symbol, name or alias starts with the query (case-insensitive, 2+
 * characters): "ton" / "toncoin" / "gram" -> GRAM. USDT on TON is Telegram-only and never
 * offered here. Longer words don't match a shorter coin ("grams", "tony" match nothing).
 */
export function matchTonCoins(query: string): XchainTarget[] {
  return matchCoins(query, (t) => t.chain === "ton" && isBigXchainId(t.id));
}

/**
 * Big natives on the other (non-TON) networks, same matching rules: "eth" / "ethereum" ->
 * ETH, "bnb" -> BNB, "btc" / "bitcoin" -> BTC. Stablecoins and Base match nothing.
 */
export function matchOtherChainCoins(query: string): XchainTarget[] {
  return matchCoins(query, (t) => t.chain !== "ton" && (isBigXchainId(t.id) || isXchainBuyableRegistryCoinId(t.id)));
}
