// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure rules + copy for the Practice (sandbox) pitch surfaces.
 *
 * Practice is a guided demo of the current product, never a second wallet:
 * money actions are simulated on this device only. The practice claim flow
 * here has no signer, no server call and no secret — its link carries no
 * fragment and nothing bearer-shaped, so copying it on camera leaks nothing.
 * Mainnet caps/fees/signer/claim/buy are untouched by anything in this file.
 * Practice itself has no caps (Joe 2026-12-22): fake funds are bounded only
 * by the practice balance. The fee numbers below mirror mainnet for honest
 * demo copy, and the claim honesty line still states the real mainnet cap.
 */

/** Sticky strip shown on every Practice screen so every recorded frame says so. */
export const PRACTICE_STRIP = "DEMO · PRACTICE — practice funds, no real money";

/** Fixed demo claim amount; fee mirrors for demo copy only (enforced on mainnet elsewhere). */
export const PRACTICE_CLAIM_SOL = 0.1;
export const PRACTICE_CLAIM_FEE_PCT = 0.5;
export const PRACTICE_SWAP_FEE_PCT = 0.85;

/** Fixed demo ETH claim amount; mainnet caps named in honesty copy, Practice caps removed. */
export const PRACTICE_CLAIM_ETH = 0.01;
export const PRACTICE_CLAIM_ETH_HONESTY =
  "Practice only — no real money moves, caps removed here. On mainnet, ETH claim links are 0.001–0.04 ETH with a 0.5 SOL of value beta cap and a 0.5% fee on top kept on take-back; anyone with the link can claim it, so private DM only.";
/** Fixed demo BNB claim amount; mainnet caps named in honesty copy, Practice caps removed. */
export const PRACTICE_CLAIM_BNB = 0.01;
export const PRACTICE_CLAIM_BNB_HONESTY =
  "Practice only — no real money moves, caps removed here. On mainnet, BNB claim links are 0.001–0.2 BNB on BNB Chain with a 0.5 SOL of value beta cap and a 0.5% fee on top kept on take-back; anyone with the link can claim it, so private DM only. The address format matches Ethereum — the network does not.";
/** Fixed demo BTC claim amount; mainnet caps named in honesty copy, Practice caps removed. */
export const PRACTICE_CLAIM_BTC = 0.0001;
export const PRACTICE_CLAIM_BTC_HONESTY =
  "Practice only — no real money moves, caps removed here. On mainnet, BTC claim links are 0.00005–0.002 BTC on Bitcoin with a 0.5 SOL of value beta cap and no SolPortal fee; anyone with the link can claim it, so private DM only. The link opens after Bitcoin confirms the funding, usually about 10 minutes.";
/** Fixed demo BONK claim amount; mainnet caps named in honesty copy, Practice caps removed. */
export const PRACTICE_CLAIM_BONK = 100_000;
export const PRACTICE_CLAIM_BONK_HONESTY =
  "Practice only — no real money moves, caps removed here. On mainnet, BONK claim links are capped at 1,500,000 BONK and 0.5 SOL of value in beta with a 0.5% fee on top kept on take-back, and the receiver needs no SOL; anyone with the link can claim it, so private DM only.";
/** Fixed demo PUMP claim amount; mainnet caps named in honesty copy, Practice caps removed. */
export const PRACTICE_CLAIM_PUMP = 1_000;
export const PRACTICE_CLAIM_PUMP_HONESTY =
  "Practice only — no real money moves, caps removed here. On mainnet, PUMP claim links are capped at 7,500 PUMP and 0.5 SOL of value in beta with a 0.5% fee on top kept on take-back, and the receiver needs no SOL; anyone with the link can claim it, so private DM only.";
export const PRACTICE_CLAIM_HONESTY =
  "Practice only — no real money moves. On mainnet, anyone with the link can claim it, links are capped at 0.5 SOL in beta with a 0.5% fee on top (the receiver gets the full amount), so send claim links by private DM only.";

export const PRACTICE_SWAP_SUBTITLE =
  "Practice swaps · practice funds · 0.85% fee simulated, not collected";

export const PRACTICE_BUY_COPY = {
  title: "Buy SOL — practice",
  body: "This is live only on mainnet. Nothing here in Practice opens a checkout, takes a card, or moves real money.",
  detail:
    "In Practice you already have practice funds — swap, check a coin, or seal a practice claim link instead. To buy SOL with a card, switch to your Mainnet Wallet.",
} as const;

/** Banner dismissal keys the recording reset clears (sessionStorage, web banners only). */
export const PRACTICE_BANNER_DISMISS_KEYS = [
  "solportal-home-banners-dismissed",
  "solportal-explore-banners-dismissed",
] as const;

/** Onboarding Practice chips: current surfaces only. */
export const PRACTICE_ONBOARDING_CHIPS = [
  "Claim Links",
  "Token Check + charts",
  "Incinerator",
  "Swap quote",
] as const;

/**
 * Token Check / X-ray practice shortcuts. Real read-only tools; the return
 * bar on those pages links back to the wallet, and `from=practice` lets it
 * say so. USDC is the official mint (same one Token Check examples use);
 * BONK is the risky-mint example already on that page. No practice address
 * is ever put in a URL.
 */
export const PRACTICE_TOKEN_CHECK_USDC =
  "/token-check?address=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&from=practice";
export const PRACTICE_TOKEN_CHECK_RISKY =
  "/token-check?address=DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263&from=practice";
export const PRACTICE_XRAY = "/xray?from=practice";

/** True only for the exact practice return marker; anything else is ignored. */
export function isPracticeReturn(search: string): boolean {
  try {
    return new URLSearchParams(search).get("from") === "practice";
  } catch {
    return false;
  }
}

/** Practice claim link: a fixed, secret-free demo URL. No fragment, ever. */
export function practiceClaimLink(origin: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}/claim-links?practice=1`;
}

export type PracticeClaimPhase = "ready" | "sealed" | "claimed" | "taken-back";

/**
 * Simulated claim state machine. Seal deducts nothing real (the caller
 * mirrors it in practice holdings), claim/take-back are terminal and
 * mutually exclusive, and no transition ever needs a signer or server.
 */
export function practiceClaimNext(
  phase: PracticeClaimPhase,
  action: "seal" | "claim" | "take-back" | "again",
): PracticeClaimPhase {
  if (action === "again") return "ready";
  if (phase === "ready" && action === "seal") return "sealed";
  if (phase === "sealed" && action === "claim") return "claimed";
  if (phase === "sealed" && action === "take-back") return "taken-back";
  return phase;
}

/** Chart pill / credited sheet in Practice: web sandbox wallet only, never Telegram or watch. */
export function practiceChartAllowed(input: {
  telegram: boolean;
  network: string;
  hasPracticeWallet: boolean;
  watching: boolean;
}): boolean {
  return !input.telegram && input.network === "sandbox" && input.hasPracticeWallet && !input.watching;
}

/**
 * Practice balances for the coin sheet, by exact mint. `symbolForMint`
 * resolves the practice holdings key for a mint (null = not held in
 * Practice, an honest 0). SOL is the practice SOL balance.
 */
export function practiceCoinSheetBalances(input: {
  mint: string;
  solMint: string;
  holdings: Record<string, number>;
  symbolForMint: (mint: string) => string | null;
}): { coin: number; sol: number } {
  const sol = Math.max(0, input.holdings.SOL ?? 0);
  if (input.mint === input.solMint) return { coin: sol, sol };
  const symbol = input.symbolForMint(input.mint);
  const coin = symbol ? Math.max(0, input.holdings[symbol] ?? 0) : 0;
  return { coin, sol };
}

/** Which Buy screen a network gets. Sandbox never reaches a partner or a session. */
export function practiceBuyScreen(network: string): "practice" | "mainnet" {
  return network === "sandbox" ? "practice" : "mainnet";
}
