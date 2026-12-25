// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Coinbase hosted Onramp, pure shared rules (staging build, 2026-12-16).
 *
 * The server never sends text to sign. It sends a nonce and an expiry; the client and the
 * server each build this exact canonical message from fields they already know, and the
 * client refuses a response that carries any other message. The signed text says plainly
 * that it is not a transaction and cannot move funds, and binds the host, the full wallet
 * address, Solana mainnet, SOL, the USD amount, the nonce and the expiry.
 */
import type { WalletNetwork } from "@/lib/vela/network";

export const COINBASE_PURPOSE = "coinbase-buy-sol";
export const COINBASE_ASSET = "SOL";
/** Official slug: coinbase/onramp-v2-mobile-demo hooks/useOnramp.ts passes network name "solana" as destinationNetwork. */
export const COINBASE_NETWORK = "solana";
export const COINBASE_NONCE_RE = /^[0-9a-f]{64}$/;
/** Challenge lifetime: long enough to read a sheet, short enough to be worthless later. */
export const COINBASE_CHALLENGE_TTL_MS = 3 * 60_000;
/** SolPortal picker range only (whole USD); Coinbase sets the final account/payment limit. */
export const COINBASE_AMOUNT_PRESETS_USD = [10, 25, 50, 100, 250] as const;
export const COINBASE_AMOUNT_MIN_USD = 5;
export const COINBASE_AMOUNT_MAX_USD = 2_500;
export const COINBASE_AMOUNT_DEFAULT_USD = 50;

/** Exact whole-dollar amount in the picker range; strings, decimals and coercion tricks refuse. */
export function coinbaseAmountUsd(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= COINBASE_AMOUNT_MIN_USD && value <= COINBASE_AMOUNT_MAX_USD ? value : null;
}

export function coinbaseAuthMessage(input: { host: string; address: string; nonce: string; expiresAt: number; amountUsd: number }): string {
  return [
    "SolPortal Wallet — Coinbase Buy SOL.",
    "Prove you control this wallet. This is not a transaction and cannot move funds.",
    "",
    `Site: ${input.host}`,
    `Wallet: ${input.address}`,
    "Network: Solana mainnet",
    "Asset: SOL",
    `Amount: ${input.amountUsd} USD`,
    `Nonce: ${input.nonce}`,
    `Expires: ${new Date(input.expiresAt).toISOString()}`,
  ].join("\n");
}

/** Only ever leave for Coinbase's own hosted checkout host, over https on the default port. */
export function isCoinbaseOnrampUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "pay.coinbase.com" && !parsed.port && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export type CoinbaseGateInput = {
  network: WalletNetwork;
  telegram: boolean;
  /** The active Mainnet Wallet address, or null. */
  address: string | null;
  /** True only when that exact wallet is unlocked on this device. Watch-only has no key, so it lands here false. */
  unlocked: boolean;
  /** True when the shown address is a watched address rather than the unlocked wallet. */
  watchOnly: boolean;
};

/**
 * v1 is the web Mainnet Wallet only: no Telegram, no practice/devnet, no watch-only, no
 * extension (the extension has no Buy screen, and the server requires the exact app origin).
 */
export function coinbaseGate(input: CoinbaseGateInput): "ok" | "hidden" | "locked" {
  if (input.telegram || input.network !== "mainnet" || input.watchOnly || !input.address) return "hidden";
  return input.unlocked ? "ok" : "locked";
}
