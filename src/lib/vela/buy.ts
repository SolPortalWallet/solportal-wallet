// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Buy with a card. Nothing is live on mainnet yet (no KYB-approved partner), so:
 * - Mainnet (a Mainnet Wallet is active): Buy shows "Buy coming soon" and opens nothing.
 * - Sandbox / devnet: Transak STAGING when the server has it configured (test cards, no real
 *   money), else MoonPay test mode with a pk_test_ key, else a preview with no partner.
 *   Live keys are ignored everywhere until a partner approves the business.
 */
import type { WalletNetwork } from "@/lib/vela/network";

export type BuyPartner = "Transak" | "MoonPay";
export type BuyMode = "coming-soon" | "transak-test" | "moonpay-test" | "preview";

export function isMoonPayTestKey(key: string | null | undefined): boolean {
  return typeof key === "string" && key.trim().startsWith("pk_test_");
}

export function buyMode(
  network: WalletNetwork,
  moonPayKey: string | null | undefined,
  transakTest = false,
): BuyMode {
  if (network === "mainnet") return "coming-soon";
  if (transakTest) return "transak-test";
  return isMoonPayTestKey(moonPayKey) ? "moonpay-test" : "preview";
}

export function buyPartner(mode: BuyMode): BuyPartner {
  return mode === "transak-test" ? "Transak" : "MoonPay";
}

/** Only ever open Transak's staging widget from the client. */
export function isTransakStagingUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "global-stg.transak.com";
  } catch {
    return false;
  }
}
