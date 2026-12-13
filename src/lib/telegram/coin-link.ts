// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Partner coin links (Joe, 2026-12-13): a project posts
 * https://t.me/SolPortalWalletbot?startapp=coin_fish and its community
 * lands on that exact pinned coin's chart and Buy/Sell.
 *
 * The intent comes ONLY from the signed, server-verified start_param
 * (mini-app.ts); the unsigned tgWebAppStartParam copy is never read here,
 * so a crafted web link does nothing. Exact match against the local
 * pinned table and nothing else: no aliases, contracts, amounts,
 * direction, recipients, referrals or suffixes. The intent lives in
 * page-load memory only — no storage, analytics, logs or tracking —
 * and opening the coin never quotes, signs or broadcasts.
 */
import { TRADABLE_JETTONS, type TradableJettonId } from "@/lib/vela/mainnet-core";
import type { TonWalletState } from "@/lib/telegram/mode";

/** Exact, case-sensitive `coin_<pinned id>` from a signed start_param, or null. No trimming or decoding. */
export function coinLinkIdFromSignedStartParam(value: unknown): TradableJettonId | null {
  if (typeof value !== "string") return null;
  return TRADABLE_JETTONS.find((e) => value === `coin_${e.id}`)?.id ?? null;
}

/** The one link for a pinned coin: constant bot, pinned id, no tracking parameters. */
export function coinDeepLink(id: TradableJettonId): string {
  return `https://t.me/SolPortalWalletbot?startapp=coin_${id}`;
}

/**
 * Pure step for a pending intent: open Market only once the app gate is
 * in and the TON wallet is ready. Onboarding, loading, locked and
 * private-key wallets wait without consuming; a ready phrase wallet
 * later in the same load still opens the coin.
 */
export function coinLinkStep(input: {
  intent: TradableJettonId | null;
  consumed: boolean;
  inApp: boolean;
  wallet: TonWalletState;
}): "none" | "wait" | "open" {
  if (!input.intent || input.consumed) return "none";
  return input.inApp && input.wallet === "ready" ? "open" : "wait";
}

/**
 * What the Market does with a delivered intent. While the feed loads it
 * waits (opening then would capture a blank coin and lose the real
 * graph); once settled it opens the row whose LOCAL pinned id matches —
 * never symbol, name or feed pool — with honest blanks on a feed miss.
 * A row that defensively cannot be found is consumed, never looped on.
 */
export function coinLinkOpening<Row>(
  rows: readonly Row[],
  id: TradableJettonId,
  loading: boolean,
  pinnedIdFor: (row: Row) => TradableJettonId | null,
): { kind: "wait" } | { kind: "open"; row: Row } | { kind: "consume" } {
  if (loading) return { kind: "wait" };
  const row = rows.find((r) => pinnedIdFor(r) === id);
  return row ? { kind: "open", row } : { kind: "consume" };
}
