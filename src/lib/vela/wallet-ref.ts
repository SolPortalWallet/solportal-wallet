// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet referral links: https://app.solportalwallet.com/?ref=sp-xxxxxxxxxx
 *
 * NOT LIVE YET: everything here is behind VITE_REFERRAL_LINKS (claim-flags.ts, off by default).
 * With the flag off, no referral UI shows and captureWalletRef stores nothing.
 *
 * The code is derived from the wallet's PUBLIC address (SHA-256, first 50 bits, base32): short,
 * deterministic, and the same on every device. No accounts, no server user DB, no device IDs,
 * nothing sent anywhere: the opener's device keeps the first code it sees in localStorage.
 *
 * The stored code is used in two places only:
 *  (a) a claim link this device creates carries it (claim-link.ts buildClaimUrl);
 *  (b) on-chain referrer credit for swap fees, behind VITE_REFERRAL_FEE_SHARE (off by default).
 *
 * Wallet codes start with "sp-" so they never take the slot of a partner code (partner-ref.ts).
 */
import { referralLinksEnabled } from "@/lib/vela/claim-flags";

export const WALLET_REF_KEY = "solportal.wallet-ref.v1";
export const WALLET_REF_PATTERN = /^sp-[a-z2-7]{10}$/;
export const REF_ORIGIN = "https://app.solportalwallet.com";

const B32 = "abcdefghijklmnopqrstuvwxyz234567";

export function isWalletRefCode(value: unknown): value is string {
  return typeof value === "string" && WALLET_REF_PATTERN.test(value);
}

/** sp- + 10 base32 chars of SHA-256(address bytes). Throws on an invalid address. */
export async function walletRefCode(address: string): Promise<string> {
  const { PublicKey } = await import("@solana/web3.js");
  const bytes = new PublicKey(address).toBytes();
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource));
  let bits = 0;
  let acc = 0;
  let out = "";
  for (const b of digest) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < 10) {
      out += B32[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    if (out.length >= 10) break;
    acc &= (1 << bits) - 1;
  }
  return `sp-${out}`;
}

export function referralLink(code: string, origin = REF_ORIGIN): string {
  return `${origin}/?ref=${code}`;
}

export function referralShareOnX(link: string): string {
  const text = "I use SolPortal, a self-custody Solana wallet. Try it:";
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(link)}`;
}

export type StoredWalletRef = { code: string; at: number };
type KV = Pick<Storage, "getItem" | "setItem">;

export function readWalletRef(store: KV | null = safeLocal(), enabled: boolean = referralLinksEnabled()): StoredWalletRef | null {
  if (!enabled || !store) return null;
  try {
    const raw = store.getItem(WALLET_REF_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredWalletRef>;
    return isWalletRefCode(v.code) ? { code: v.code, at: typeof v.at === "number" ? v.at : 0 } : null;
  } catch {
    return null;
  }
}

/** First open with ?ref=sp-…: keep the code on this device (first touch wins). Returns the code in effect. */
export function captureWalletRef(search: string | null = safeSearch(), store: KV | null = safeLocal(), now = Date.now(), enabled: boolean = referralLinksEnabled()): string | null {
  if (!enabled) return null;
  const existing = readWalletRef(store, enabled);
  if (existing) return existing.code;
  if (!search || !store) return null;
  let code: string | null = null;
  try {
    code = new URLSearchParams(search).get("ref")?.trim().toLowerCase() ?? null;
  } catch {
    return null;
  }
  if (!isWalletRefCode(code)) return null;
  try {
    store.setItem(WALLET_REF_KEY, JSON.stringify({ code, at: now } satisfies StoredWalletRef));
  } catch {
    return null;
  }
  return code;
}

/**
 * On-chain referrer credit for swap fees. OFF unless VITE_REFERRAL_FEE_SHARE is "true".
 *
 * TODO(referral-fee-share): not built yet. Design sketch:
 *  - A short hashed code can't be turned back into the referrer's address without a lookup table,
 *    and there is no server user DB by design. So the flag needs a code that carries the address
 *    (e.g. ?ref=<base58 address>) or an on-chain registry (a PDA keyed by the code, written by the
 *    referrer's own wallet).
 *  - With the referrer address known, swap-build would pass a Jupiter referral fee account owned by
 *    the referrer (Jupiter Referral program: referralAccount + per-mint referralTokenAccount) as
 *    feeAccount, or split the platform fee in the same transaction. Only when mainnet fees are on.
 *  - Stats would come from that referral account's on-chain token balances; nothing else.
 */
export function referralFeeShareEnabled(): boolean {
  let raw: string | undefined;
  try {
    raw = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_REFERRAL_FEE_SHARE;
  } catch {
    raw = undefined;
  }
  if (!raw && typeof process !== "undefined") raw = process.env.VITE_REFERRAL_FEE_SHARE;
  return raw?.trim().toLowerCase() === "true";
}

function safeLocal(): KV | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function safeSearch(): string | null {
  return typeof window === "undefined" ? null : window.location.search;
}
