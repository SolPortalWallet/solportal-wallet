// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Overwrite guard for the extension vault. Creating or importing is allowed only from a
 * provably empty wallet slot: a vault that exists, or storage that cannot be read as
 * either a well-formed vault or genuinely empty, refuses in the background — hiding the
 * onboarding screen in the popup is not the guard. Corrupt or partial state (a damaged
 * blob, an unknown version, an address with no vault) is never treated as empty, because
 * "empty" is the one answer that lets a new wallet destroy whatever was there. The way
 * out of any of those states is the typed, password-free reset below, never a silent
 * overwrite. Storage keys, vault format, session length, signer, caps and Terms gates
 * are untouched.
 *
 * The same corrupt storage must not crash the popup that offers that reset: the raw
 * values decide the slot state above, but only the sanitized shapes below are ever
 * handed to the UI.
 */
import { PublicKey } from "@solana/web3.js";

/** What the user types, exactly, to remove the wallet. No password: forgot-password must work. */
export const RESET_CONFIRMATION = "REMOVE";

export const VAULT_EXISTS_MESSAGE =
  "A wallet already exists in this extension. Remove it first if you want to create or import another one.";
export const VAULT_UNKNOWN_MESSAGE =
  "The stored wallet could not be read, so SolPortal won't overwrite it. Remove the wallet first if you want to start again.";
export const RESET_NOT_CONFIRMED_MESSAGE = `Type ${RESET_CONFIRMATION} exactly to remove this wallet.`;

export type VaultSlotState = "none" | "present" | "unknown";

function isBase64(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

/** A well-formed v1 vault blob (shape only; decrypting is unlock's job, with the password). */
function isVaultBlob(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const v = raw as Record<string, unknown>;
  return (
    v.v === 1 &&
    v.kdf === "PBKDF2-SHA256" &&
    typeof v.iterations === "number" &&
    Number.isInteger(v.iterations) &&
    v.iterations > 0 &&
    isBase64(v.salt) &&
    isBase64(v.iv) &&
    isBase64(v.ct)
  );
}

/**
 * The wallet slot as stored. "none" only when there is no vault entry and no address:
 * chrome.storage omits missing keys, so a stored null, empty string or damaged blob is
 * something that was written and cannot be read back — unknown, never empty.
 */
export function vaultSlotState(stored: { vault?: unknown; address?: unknown }): VaultSlotState {
  if (stored.vault === undefined) {
    return stored.address === undefined || stored.address === null || stored.address === "" ? "none" : "unknown";
  }
  return isVaultBlob(stored.vault) ? "present" : "unknown";
}

/** Why create/import must refuse for this stored state, or null when the slot is provably empty. */
export function vaultOverwriteRefusal(stored: { vault?: unknown; address?: unknown }): string | null {
  const state = vaultSlotState(stored);
  return state === "none" ? null : state === "present" ? VAULT_EXISTS_MESSAGE : VAULT_UNKNOWN_MESSAGE;
}

/** Exact typed confirmation only — no trimming, no case folding, no password. */
export function resetConfirmed(confirmation: unknown): boolean {
  return confirmation === RESET_CONFIRMATION;
}

/**
 * The stored address as the UI may see it: a canonical Solana public key, or null.
 * Anything else storage might hold (an object, a number, an invalid string) is
 * "could not be read", never passed through — React throws on an object child, which
 * would crash the very reset dialog that is the way out of corrupt storage. A real
 * wallet address is always written as PublicKey.toBase58(), so it passes unchanged.
 * This never decides whether a wallet exists; vaultSlotState reads the raw value.
 */
export function sanitizeAddress(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    return new PublicKey(raw).toBase58() === raw ? raw : null;
  } catch {
    return null;
  }
}

/**
 * The stored connected sites as the UI may see them: the http(s) origins the
 * background actually writes, in order, without duplicates. A non-array is no
 * sites at all (the popup maps over this), and malformed entries are dropped
 * rather than rendered as connected sites.
 */
export function sanitizeConnected(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const origins: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string" || origins.includes(entry)) continue;
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      continue;
    }
    if ((url.protocol === "https:" || url.protocol === "http:") && url.origin === entry) origins.push(entry);
  }
  return origins;
}
