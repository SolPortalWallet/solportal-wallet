/**
 * TON-chain coins SolPortal can deliver through the Instaswap SOL -> TON route.
 *
 * A static whitelist (no extra API): the server only ever quotes or creates swaps to these Instaswap
 * token ids, and the Swap token picker uses the same list to show a "TON network" section. Ids are
 * Instaswap's lowercase network.token form, checked against GET /tokens-lite.
 */

export const XCHAIN_TARGET_IDS = ["ton.gram", "ton.ton", "ton.usdt"] as const;
export type XchainTargetId = (typeof XCHAIN_TARGET_IDS)[number];

/** The original (and default) target. Requests without a `to` keep going to GRAM. */
export const DEFAULT_XCHAIN_TARGET: XchainTargetId = "ton.gram";

export type XchainTarget = {
  id: XchainTargetId;
  symbol: string;
  name: string;
  /** Local icon under /public, or null for the letter mark. */
  icon: string | null;
  /** Extra words a search should treat as this coin (lowercase). */
  aliases: readonly string[];
};

export const XCHAIN_TARGETS: Record<XchainTargetId, XchainTarget> = {
  "ton.gram": { id: "ton.gram", symbol: "GRAM", name: "Gram", icon: null, aliases: ["gram"] },
  "ton.ton": { id: "ton.ton", symbol: "TON", name: "Toncoin", icon: null, aliases: ["ton", "toncoin"] },
  "ton.usdt": { id: "ton.usdt", symbol: "USDT", name: "Tether USD on TON", icon: "/tokens/usdt.webp", aliases: ["usdt", "tether", "usdt on ton", "usdt ton"] },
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

/**
 * TON coins whose symbol, name or alias starts with the query (case-insensitive, 2+ characters),
 * best match first. "ton" / "toncoin" -> TON, "gram" -> GRAM, "usdt" / "tether" -> USDT on TON.
 * Longer words don't match a shorter coin ("grams", "tony" match nothing).
 */
export function matchTonCoins(query: string): XchainTarget[] {
  const q = query.trim().toLowerCase().replace(/^\$/, "").replace(/\s+/g, " ");
  if (q.length < 2) return [];
  const scored: Array<{ t: XchainTarget; score: number }> = [];
  for (const id of XCHAIN_TARGET_IDS) {
    const t = XCHAIN_TARGETS[id];
    const words = [t.symbol.toLowerCase(), t.name.toLowerCase(), ...t.aliases];
    let score = -1;
    if (words.some((w) => w === q)) score = 0;
    else if (words.some((w) => w.startsWith(q))) score = 1;
    if (score >= 0) scored.push({ t, score });
  }
  return scored.sort((a, b) => a.score - b.score || XCHAIN_TARGET_IDS.indexOf(a.t.id) - XCHAIN_TARGET_IDS.indexOf(b.t.id)).map((s) => s.t);
}
