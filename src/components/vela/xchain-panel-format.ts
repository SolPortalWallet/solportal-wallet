// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Figures both cross-chain directions spell the same way. */
import type { XchainChainId } from "@/lib/vela/xchain";

export const XCHAIN_GOLD = "#e0b86a";

/** Missing or unparseable expiry counts as expired: an order whose life can't be checked is never signable. */
export function xchainExpired(iso: string | null): boolean {
  if (!iso) return true;
  const t = new Date(iso).getTime();
  return !Number.isFinite(t) || t <= Date.now();
}

export function xchainEtaText(sec: number | null): string {
  if (sec === null || sec <= 0) return "—";
  return sec < 90 ? `~${Math.round(sec)} s` : `~${Math.round(sec / 60)} min`;
}

/* Option 2 revised (Joe-approved 2026-12-26) shared classes: yellow/black. */
export const XCHAIN_OPTION2_YELLOW = "#ffd21f";

/** Double-hairline YOU PAY / YOU RECEIVE card. */
export const xchainOption2CardCls =
  "rounded-[20px] border border-[#ffd21f]/80 bg-black p-4 shadow-[inset_0_0_0_1px_#000,inset_0_0_0_2px_rgba(255,210,31,0.35)]";

/** Yellow percent pill (25/50/75/100). */
export const xchainOption2PercentCls =
  "h-7 rounded-full border border-[#ffd21f]/70 px-2 text-xs font-semibold text-[#ffd21f] tabular-nums active:bg-[#ffd21f]/15 disabled:opacity-40";

/** Dark coin pill inside the pay/receive cards. */
export const xchainOption2CoinPillCls =
  "inline-flex h-11 shrink-0 items-center gap-2 rounded-full border border-[#ffd21f]/50 bg-[#111111] py-1 pr-3 pl-1";

/** Yellow medallion arrow between the cards. */
export const xchainOption2MedallionCls =
  "absolute top-1/2 left-1/2 z-10 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-black bg-[#ffd21f] text-black shadow-[0_0_0_1px_rgba(255,210,31,0.8)]";

/** Bundled chain marks. No remote images. */
export const XCHAIN_CHAIN_ICON: Record<XchainChainId, string> = {
  ton: "/tokens/gram-v2.svg",
  eth: "/tokens/eth.webp",
  bsc: "/tokens/bnb-v2.svg",
  btc: "/tokens/btc.webp",
};

/** Bundled SOL mark, so a flipped panel never borrows the other coin's logo. */
export const XCHAIN_SOL_ICON = "/networks/sol.svg";

/**
 * Coin logo by coin, never by panel position: flipping direction swaps the
 * symbols, and each symbol must carry its own mark with it. Unknown coins
 * return null and fall back to the letter mark.
 */
export function xchainCoinIcon(symbol: string): string | null {
  switch (symbol.toUpperCase()) {
    case "SOL": return XCHAIN_SOL_ICON;
    case "ETH": return XCHAIN_CHAIN_ICON.eth;
    case "BNB": return XCHAIN_CHAIN_ICON.bsc;
    case "BTC": return XCHAIN_CHAIN_ICON.btc;
    case "GRAM":
    case "TON": return XCHAIN_CHAIN_ICON.ton;
    case "USDT": return "/tokens/usdt.webp";
    default: return null;
  }
}
