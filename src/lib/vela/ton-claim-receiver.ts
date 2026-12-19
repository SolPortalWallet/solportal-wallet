// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GRAM claim receiver: pure decisions for /claim-ton, per fragment network.
 *
 * The bearer secret arrives in the fragment, is lifted out of the address bar
 * by the head guard (claim-scrub.ts) before anything else runs, and lives in
 * page memory only — never query, startapp, server, logs, analytics, OG or
 * clipboard readback. The fragment's network letter (t1m mainnet, t1t
 * testnet) decides route, address form and explorer — never converted.
 * Amount truth comes from chain after the pull, never the
 * link. Paste-address everywhere in v1: claim-to-my-wallet would pull the
 * keystore onto the bearer page, so it stays out until separately reviewed.
 */
import {
  TON_CLAIM_FEE_RESERVE_NANO,
  checkTonClaimRecipient,
  decodeTonClaimFragment,
  parseTonFriendlyAddress,
  sameTonAccount,
} from "./ton-address-codec.ts";

/** Generic GRAM envelope preview. Versioned; identical for every link. */
export const TON_CLAIM_OG_PATH = "/api/claim-ton/og?v=2";

export type TonClaimFragmentClass =
  | { kind: "testnet"; seed: Uint8Array }
  | { kind: "mainnet"; seed: Uint8Array }
  | { kind: "malformed" }
  | { kind: "none" };

/**
 * Strict fragment classification. Only a canonical t1t/t1m payload opens
 * the gate, on its own network; anything else present is malformed.
 */
export function classifyTonClaimFragment(fragment: string | null | undefined): TonClaimFragmentClass {
  if (typeof fragment !== "string" || fragment.trim() === "") return { kind: "none" };
  const f = fragment.trim().replace(/^#/, "");
  const secret = decodeTonClaimFragment(f);
  if (!secret) return { kind: "malformed" };
  return { kind: secret.network, seed: secret.seed };
}

/**
 * About-amount: balance minus the 0.05 reserve, truncated to 4 decimals so
 * the page never promises more than the balance can pay. Never negative,
 * never above the balance.
 */
export function tonClaimAboutNano(balanceNano: bigint): bigint {
  const about = balanceNano - TON_CLAIM_FEE_RESERVE_NANO;
  if (about <= 0n) return 0n;
  return (about / 100_000n) * 100_000n; // floor to 0.0001 GRAM
}

export function formatAboutGram(balanceNano: bigint): string {
  const about = tonClaimAboutNano(balanceNano);
  if (about === 0n && balanceNano > TON_CLAIM_FEE_RESERVE_NANO) return "under 0.0001";
  const whole = about / 1_000_000_000n;
  const frac = (about % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Seed-phrase / private-key shapes. Refused and cleared, never echoed. */
export function looksSeedShaped(value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  const words = v.split(/\s+/);
  // BIP39-style phrase: 12/15/18/21/24 short lowercase words.
  if ([12, 15, 18, 21, 24].includes(words.length) && words.every((w) => /^[a-z]{3,8}$/.test(w))) return true;
  // Raw private key hex (with or without 0x).
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(v)) return true;
  // Long base64/base58 secret blob that is not a TON address (48) or claim fragment.
  if (/^[A-Za-z0-9+/=_-]{64,}$/.test(v)) return true;
  return false;
}

export const SEED_REFUSAL =
  "That looks like a seed phrase or private key. Never paste that here — SolPortal never asks for it. It was cleared.";

/**
 * Receiver address check: the link network's friendly form only. The other
 * network's form, raw and self are refused and never auto-converted.
 */
export function checkTonClaimReceiverAddress(
  value: unknown,
  claimAddress: string,
  network: "mainnet" | "testnet" = "testnet",
): { ok: true; address: string } | { ok: false; error: string } {
  const v = typeof value === "string" ? value.trim() : "";
  const form = network === "testnet" ? "testnet address (kQ… or 0Q…)" : "mainnet address (EQ… or UQ…)";
  if (!v) return { ok: false, error: `Paste the TON ${form} it should land at.` };
  if (looksSeedShaped(v)) return { ok: false, error: SEED_REFUSAL };
  if (/^-?\d+:[0-9a-fA-F]{64}$/.test(v))
    return { ok: false, error: `Use the full ${form}, not the raw form.` };
  if (v.length !== 48 || !/^[A-Za-z0-9+/_-]+$/.test(v))
    return { ok: false, error: `Use the full ${form}. Copy it again from your wallet.` };
  const parsed = parseTonFriendlyAddress(v);
  if (!parsed) return { ok: false, error: "That address has a typo (checksum failed). Copy it again from your wallet." };
  if (parsed.testOnly !== (network === "testnet"))
    return { ok: false, error: network === "testnet"
      ? "That's a mainnet TON address. This is a testnet claim link — use a testnet address (kQ… or 0Q…). It won't be converted."
      : "That's a testnet TON address. This is a real GRAM claim link — use a mainnet address (EQ… or UQ…). It won't be converted." };
  if (claimAddress && sameTonAccount(parsed.address, claimAddress))
    return { ok: false, error: `That's the claim link's own address. Paste your wallet's ${form} instead.` };
  const check = checkTonClaimRecipient(v, network);
  if (!check.ok) return { ok: false, error: check.error };
  return { ok: true, address: check.recipient.address };
}

export type LifeboatResult =
  | { ok: true; seed: Uint8Array; network: "mainnet" | "testnet" }
  | { ok: false; error: string };

/**
 * Lifeboat paste-box: the full DM link (app.solportalwallet.com/claim-ton#…)
 * or the bare fragment. Seed-shaped input is refused; the caller clears the
 * box on every submit and never echoes what was pasted.
 */
export function parseLifeboatPaste(value: string): LifeboatResult {
  const v = value.trim();
  if (!v) return { ok: false, error: "Paste the whole claim link from your DM." };
  if (looksSeedShaped(v)) return { ok: false, error: SEED_REFUSAL };
  let fragment: string | null = null;
  if (/^t1[mt][A-Za-z0-9_-]*$/.test(v)) {
    fragment = v;
  } else {
    let url: URL;
    try {
      url = new URL(v);
    } catch {
      return { ok: false, error: "That isn't a claim link. Copy the whole link from your DM and paste it here." };
    }
    if (url.protocol !== "https:" || url.hostname !== "app.solportalwallet.com" || !/^\/claim-ton\/?$/.test(url.pathname))
      return { ok: false, error: "That isn't a SolPortal claim link. Copy the whole link from your DM and paste it here." };
    fragment = url.hash.replace(/^#/, "");
    if (!fragment) return { ok: false, error: "That link is missing its claim part. Copy the whole link from your DM." };
  }
  const cls = classifyTonClaimFragment(fragment);
  if (cls.kind === "testnet" || cls.kind === "mainnet") return { ok: true, seed: cls.seed, network: cls.kind };
  return { ok: false, error: MALFORMED_REFUSAL };
}

/** Plain state sentences. Stamps don't guess; empty ≠ not checked. */
export const MALFORMED_REFUSAL =
  "This claim link isn't readable — part of it may have been cut off in the DM. Ask the sender to copy it again. Nothing was checked or sent.";
export const EMPTY_SENTENCE =
  "This link is empty. It may have already been claimed, or the sender took it back — can't tell from the link alone.";
export const FROZEN_SENTENCE =
  "This claim account is frozen, so it can't be claimed. Ask the sender to check it.";
export const NOT_CHECKED_SENTENCE =
  "TON didn't answer, so this link was not checked. That doesn't mean it's empty or invalid — wait a minute and pull again.";
export const RATE_LIMITED_SENTENCE =
  "Too many TON requests right now, so this link was not checked. That doesn't mean it's empty or invalid — wait a minute and pull again.";
export const CLAIM_UNKNOWN_SENTENCE =
  "Sent, but not confirmed yet. It may still land — check the link status in a minute. Don't claim again.";

/** A failed chain read is NOT CHECKED, never empty/invalid. 429 gets its own words. */
export function classifyTonClaimReadError(err: unknown): { stamp: "NOT CHECKED"; sentence: string } {
  const msg = err instanceof Error ? err.message : "";
  return {
    stamp: "NOT CHECKED",
    sentence: /too many|rate.?limit/i.test(msg) ? RATE_LIMITED_SENTENCE : NOT_CHECKED_SENTENCE,
  };
}

/** Explorer link only for a proved tx hash (64 lowercase hex), host pinned per network. */
export function tonClaimExplorerUrl(hash: unknown, network: "mainnet" | "testnet" = "testnet"): string | null {
  if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) return null;
  return `https://${network === "testnet" ? "testnet." : ""}tonviewer.com/transaction/${hash}`;
}

/** Truncated address for confirm/claimed screens. Full form never rendered. */
export function truncateTonAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * Single-flight guard: a double-tap (or impatient second tap) joins the one
 * running claim instead of starting a second sweep. The engine's inFlight
 * guard is the second lock; this one keeps the UI honest.
 */
export function makeSingleFlight<T>(fn: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  return () => {
    if (!running) {
      running = fn().finally(() => {
        running = null;
      });
    }
    return running;
  };
}
