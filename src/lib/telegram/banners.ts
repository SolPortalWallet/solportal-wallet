// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * TON-first highlights for Telegram Home. Pure policy, pinned by tests.
 *
 * These are not the web promo banners: no Incinerator, staking, X-ray, Token Check or other
 * Solana promotion appears on Telegram Home (those stay under Assets), and nothing links out.
 * The only Solana mention is bringing SOL into TON, in the app. Every slide names a real
 * in-app destination; the component maps the destination to the store action.
 *
 * Shown only to a ready TON wallet. Locked, loading, private-key and no-wallet states get no
 * banners at all, so no balance or address is implied and no tap can dead-end.
 */
import type { TonWalletState } from "./mode.ts";

export type TonBannerDestination = "ton-receive" | "sol-to-ton" | "ton-market" | "security";

export type TonBanner = {
  id: string;
  kicker: string;
  title: string;
  body: string;
  cta: string;
  /** Existing engraved art already in the repo; no new or plain slide art. */
  image: string;
  destination: TonBannerDestination;
};

export const TON_HOME_BANNERS: readonly TonBanner[] = [
  {
    id: "ton-wallet",
    kicker: "TON",
    title: "Your TON wallet, inside Telegram",
    body: "Send, receive and history.",
    cta: "Receive TON",
    image: "/skins/portal-dragon.webp",
    destination: "ton-receive",
  },
  {
    id: "sol-to-ton",
    kicker: "SOL → TON",
    title: "Bring SOL into TON",
    body: "In the app. No bridge site.",
    cta: "Open SOL to TON",
    image: "/banners/buy.webp",
    destination: "sol-to-ton",
  },
  {
    id: "ton-market",
    kicker: "Market",
    title: "TON Market",
    body: "Live TON prices, one tap.",
    cta: "Open TON Market",
    image: "/banners/market.webp",
    destination: "ton-market",
  },
];

/** Small safety line under the carousel; taps to Recovery & security. No safe/audited claim. */
export const TON_SAFETY_BANNER = {
  title: "Your keys stay on your phone.",
  body: "Recovery & security",
  destination: "security" as const,
};

/** Banners for a TON wallet state: the three highlights when ready, nothing otherwise. */
export function tonBannersForState(state: TonWalletState | "no-wallet"): readonly TonBanner[] {
  return state === "ready" ? TON_HOME_BANNERS : [];
}
