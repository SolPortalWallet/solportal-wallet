// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wiring between TON Home and the full-screen TonSendScreen (components/vela/ton-send-screen.tsx).
 * Pure, so the entry rules are tested without a DOM (ton-send-entry.test.ts).
 *
 * Entries: Home's gold Send opens GRAM; the USDT coin sheet in Home's Market section opens USDT;
 * the native GRAM coin screen's smaller Send opens GRAM. Only a ready wallet (unlocked phrase
 * wallet with a TON address) gets any entry: Home renders its two inside its ready branch, the
 * GRAM actions gate on the verified launch plus that same ready wallet, and locked / private-key
 * wallets get none. The screen re-checks with its own gate.
 *
 * Balances are only what Home already proved. Anything else is null (unknown): never "0", and
 * never a reason to keep the screen from opening; prepare re-reads fresh state and fails closed.
 * No USD price is passed (Home holds none of its own), so USD stays hidden. No network read here.
 */
import type { TonWalletState } from "@/lib/telegram/mode";
import type { SendAsset } from "@/lib/vela/ton-send-rules";

/** Where the Send screen was opened from; closing it returns there (Home, or the Market coin sheet left open beneath). */
export type TonSendOrigin = "home" | "market";
export type TonSendOpen = { asset: SendAsset; origin: TonSendOrigin };

/** Home's gold Send button. */
export const TON_SEND_FROM_HOME: TonSendOpen = { asset: "GRAM", origin: "home" };
/** The native GRAM coin screen's secondary Send button (Market tab or Home). */
export const TON_SEND_FROM_MARKET_GRAM: TonSendOpen = { asset: "GRAM", origin: "market" };
/** The USDT coin sheet's Send USDT button (Home's Market section). */
export const TON_SEND_FROM_MARKET_USDT: TonSendOpen = { asset: "USDT", origin: "market" };

export type TonSendScreenInput = {
  from: string | null;
  walletState: TonWalletState;
  unlocked: boolean;
  initialAsset: SendAsset;
  gramBalance: string | null;
  usdtUnits: string | null;
  jettonUnits?: Partial<Record<SendAsset, string | null>>;
};

/**
 * The data props for TonSendScreen from Home's state. `gramBalance` undefined (loading) or null
 * (unavailable) → null; `usdtWallet` undefined/null → null. Only exact strings pass through.
 */
export function tonSendScreenInput(
  open: TonSendOpen,
  home: {
    from: string | null;
    walletState: TonWalletState;
    unlocked: boolean;
    gramBalance: string | null | undefined;
    usdtWallet: { units: string } | null | undefined;
    jettonUnits?: Partial<Record<SendAsset, string | null>>;
  },
): TonSendScreenInput {
  return {
    from: home.from,
    walletState: home.walletState,
    unlocked: home.unlocked,
    initialAsset: open.asset,
    gramBalance: typeof home.gramBalance === "string" ? home.gramBalance : null,
    usdtUnits: home.usdtWallet && typeof home.usdtWallet.units === "string" ? home.usdtWallet.units : null,
    jettonUnits: home.jettonUnits,
  };
}
