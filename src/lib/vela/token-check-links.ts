// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Real destinations for Token Check numbers and addresses (Joe, Dec 11: "anything and
 * everything you can"). Only formats already established in this repo: Solscan token/account
 * pages and GeckoTerminal's Solana pool page (explore-parse.ts). Upstream addresses are
 * validated as 32-byte base58 before a link exists — never an arbitrary upstream URL.
 */
import { isSolanaAddress } from "@/lib/vela/address";

const ok = (a: string | null | undefined): a is string => Boolean(a && isSolanaAddress(a.trim()));
const enc = (a: string) => encodeURIComponent(a.trim());

export const solscanTokenUrl = (mint: string | null | undefined) => (ok(mint) ? `https://solscan.io/token/${enc(mint)}` : null);
export const solscanAccountUrl = (address: string | null | undefined) => (ok(address) ? `https://solscan.io/account/${enc(address)}` : null);
export const geckoPoolUrl = (address: string | null | undefined) => (ok(address) ? `https://www.geckoterminal.com/solana/pools/${enc(address)}` : null);

/** In-page detail section for each Trap Map check. Compact sheets only carry exit + numbers. */
export function trapSectionId(key: "liquidity" | "holders" | "controls" | "age" | "trading", compact = false): string {
  if (compact) return key === "liquidity" ? "tc-exit" : "tc-numbers";
  return { liquidity: "tc-pool-map", holders: "tc-whale", controls: "tc-numbers", age: "tc-pool-map", trading: "tc-flow" }[key];
}
