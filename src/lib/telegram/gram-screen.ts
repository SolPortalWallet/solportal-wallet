// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Native GRAM coin-screen policy: route names and the wallet gate only.
 * This file signs nothing and quotes nothing. USDT trades stay in the
 * existing pinned DeDust panel, SOL trades stay in the existing Instaswap
 * panel, and every cap, guard and unknown-outcome rule stays with those
 * panels. Keeping the direction mapping here makes the one dangerous
 * copy mistake testable: buying GRAM with USDT is the pinned panel's
 * JETTON_TO_TON route, not its jetton-named "Buy USDT" route.
 */
import type { DedustDirection } from "@/lib/vela/mainnet-core";
import type { XchainDirection } from "@/lib/vela/xchain-targets";

export type GramTradeSide = "buy" | "sell";

/** Existing pinned USDT DeDust route for one GRAM side. */
export function gramUsdtDirection(side: GramTradeSide): DedustDirection {
  return side === "buy" ? "JETTON_TO_TON" : "TON_TO_JETTON";
}

/** Existing Instaswap direction for one GRAM side. */
export function gramSolDirection(side: GramTradeSide): XchainDirection {
  return side === "buy" ? "sol_to_other" : "ton_to_sol";
}

/** GRAM-perspective words for the existing USDT panel. Copy only. */
export function gramUsdtCopy(direction: DedustDirection): {
  tab: string;
  review: string;
  confirm: string;
  spends: "USDT" | "GRAM";
  receives: "GRAM" | "USDT";
} {
  return direction === "JETTON_TO_TON"
    ? { tab: "Buy GRAM", review: "Review buy · GRAM with USDT", confirm: "Confirm buy", spends: "USDT", receives: "GRAM" }
    : { tab: "Sell GRAM", review: "Review sell · GRAM to USDT", confirm: "Confirm sell", spends: "GRAM", receives: "USDT" };
}

export type GramWalletState = "loading" | "locked" | "no-phrase" | "ready";
export type GramActionsGate = "loading" | "ready" | "locked" | "no-phrase" | "unverified";

/**
 * Trade, Send and Receive need all of: the server-verified Telegram
 * launch, an unlocked recovery-phrase wallet, and its derived TON
 * address. Anything else is prices and chart only. Pending verification
 * is loading, never a flash of trade controls.
 */
export function gramActionsGate(args: {
  walletState: GramWalletState;
  verifiedLaunch: boolean | null;
  unlocked: boolean;
  hasTonAddress: boolean;
}): GramActionsGate {
  if (args.walletState === "loading" || args.verifiedLaunch === null) return "loading";
  if (!args.verifiedLaunch) return "unverified";
  if (args.walletState === "no-phrase") return "no-phrase";
  if (args.walletState !== "ready" || !args.unlocked || !args.hasTonAddress) return "locked";
  return "ready";
}
