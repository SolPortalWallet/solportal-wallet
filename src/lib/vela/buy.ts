/**
 * Buy is MoonPay only. There is no live MoonPay key and no registered business yet, so:
 * - Mainnet (a Mainnet Wallet is active): Buy shows "Buy coming soon" and opens nothing.
 * - Sandbox / devnet: MoonPay test mode only, and only with a pk_test_ publishable key.
 *   A live (pk_live_) key is ignored everywhere until the business is registered.
 */
import type { WalletNetwork } from "@/lib/vela/network";

export const BUY_PARTNER = "MoonPay" as const;

export type BuyMode = "coming-soon" | "moonpay-test" | "preview";

export function isMoonPayTestKey(key: string | null | undefined): boolean {
  return typeof key === "string" && key.trim().startsWith("pk_test_");
}

export function buyMode(network: WalletNetwork, moonPayKey: string | null | undefined): BuyMode {
  if (network === "mainnet") return "coming-soon";
  return isMoonPayTestKey(moonPayKey) ? "moonpay-test" : "preview";
}
