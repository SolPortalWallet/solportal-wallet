// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram mode. Telegram's Mini App rules only allow TON for crypto inside a Mini App, so when SolPortal
 * runs inside Telegram it is TON-first: the Home shows the wallet's TON address, balance, receive and
 * history, and Solana dapp connections, swap promotion and Solana-centric screens are hidden. Outside
 * Telegram nothing changes.
 *
 * isTelegramMode() is the one switch every screen reads (detection lives in mini-app.ts). What each mode
 * shows is decided by the pure telegramVisibility(), which the tests pin.
 */
import { useEffect, useState } from "react";
import { openedInTelegram } from "@/lib/telegram/mini-app";
import type { Tab } from "@/lib/vela/store";

/** True when the page was opened by Telegram as a Mini App (this load or earlier in the session). */
export function isTelegramMode(): boolean {
  if (typeof window === "undefined") return false;
  return openedInTelegram();
}

/**
 * React view of isTelegramMode(). False during SSR and the first client render (so hydration matches),
 * then the real value right after mount.
 */
export function useTelegramMode(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => setOn(isTelegramMode()), []);
  return on;
}

export type Visibility = {
  /** Bottom-bar tabs, in order. */
  tabs: readonly Tab[];
  /** Home: TON address, balance, receive and history instead of the Solana portfolio. */
  tonHome: boolean;
  /** Home: the Solana portfolio (balance card, assets, Incinerator). */
  solanaHome: boolean;
  /** Promo banners on Home (they link to Solana dapps, swap, stake…). */
  homeBanners: boolean;
  /** In-app dapp browser, Explore and "Connected sites" (wallet-standard site approvals). */
  dappConnections: boolean;
  /** Swap entry points and "Go to Swap after unlock" / "Swap to other chains" promotion. */
  solanaSwap: boolean;
  /** Solana staking and the Buy (on-ramp) screen. */
  solanaEarnBuy: boolean;
  /** Solana-only tools: X-ray, Token Check, Wrapped, Incinerator / Burn, Claim links, Collectibles, Watch. */
  solanaTools: boolean;
  /** Practice mode (simulated Solana Playground). */
  practiceMode: boolean;
};

const ALL_TABS: readonly Tab[] = ["home", "market", "swap", "explore", "more"];
const TELEGRAM_TABS: readonly Tab[] = ["home", "more"];

/** What the app shows, by mode. Pure: the single place these rules live. */
export function telegramVisibility(telegram: boolean): Visibility {
  if (!telegram) {
    return {
      tabs: ALL_TABS,
      tonHome: false,
      solanaHome: true,
      homeBanners: true,
      dappConnections: true,
      solanaSwap: true,
      solanaEarnBuy: true,
      solanaTools: true,
      practiceMode: true,
    };
  }
  return {
    tabs: TELEGRAM_TABS,
    tonHome: true,
    solanaHome: false,
    homeBanners: false,
    dappConnections: false,
    solanaSwap: false,
    solanaEarnBuy: false,
    solanaTools: false,
    practiceMode: false,
  };
}

/** The tab to actually render: a tab hidden in this mode (say Swap, opened from a deep link) falls back to Home. */
export function visibleTab(tab: Tab, telegram: boolean): Tab {
  return telegramVisibility(telegram).tabs.includes(tab) ? tab : "home";
}

/** Hook form: visibility for the current mode. */
export function useVisibility(): Visibility {
  return telegramVisibility(useTelegramMode());
}
