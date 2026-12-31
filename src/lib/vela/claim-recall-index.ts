// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet-signed claim take-back restore (honest expiry v1).
 *
 * At creation the sender may save a recall entry to SolPortal's server index,
 * keyed by sender wallet. The entry is ciphertext only: the claim fragment and
 * record metadata are AES-GCM encrypted under a key derived from a wallet
 * signature over a fixed, domain-separated, human-clear message. That key
 * signature NEVER leaves the device — server auth uses a second, separate
 * signed message (action + timestamp), so the server can verify the wallet
 * without ever holding key material. On a new phone the same wallet signs the
 * same key message, re-derives the key, and decrypts locally.
 *
 * Expiry is a sender-side deadline only: after it, the link surfaces
 * "Take back now" first. Nothing auto-returns on-chain (that needs an audited
 * escrow program); copy must never claim it does.
 */
import { PublicKey } from "@solana/web3.js";
import { claimKeypair, decodeClaimFragment, type ClaimNetwork, type ClaimToken } from "@/lib/vela/claim-link";
import type { ClaimLinkRecord } from "@/lib/vela/claim-store";

export const RECALL_INDEX_VERSION = 1;
export const RECALL_EXPIRY_DAYS = [1, 7, 30] as const;
export const RECALL_DEFAULT_EXPIRY_DAYS = 7;
export const RECALL_MAX_ENTRIES = 100;

/** Fixed key-derivation message. Changing it orphans every saved entry: version, never edit. */
export function recallKeyMessage(sender: string): string {
  return [
    "SolPortal claim take-back restore key v1",
    "app.solportalwallet.com",
    `Wallet: ${sender}`,
    "Signing this does not move money and is not a transaction.",
    "It only unlocks your saved claim-link take-back copies on this device.",
    "Never sign this anywhere except SolPortal.",
  ].join("\n");
}

/** Separate server-auth message. This signature may leave the device; the key one may not. */
export function recallAuthMessage(sender: string, action: "save" | "list", issuedAt: number): string {
  return [
    "SolPortal claim take-back index v1",
    "app.solportalwallet.com",
    `Wallet: ${sender}`,
    `Action: ${action}`,
    `Issued: ${issuedAt}`,
    "Signing this does not move money and is not a transaction.",
  ].join("\n");
}

export type RecallIndexEntry = {
  v: 1;
  claimAddress: string;
  network: ClaimNetwork;
  token: ClaimToken;
  amount: string;
  createdAt: number;
  expiresAt: number;
  iv: string;
  ct: string;
};

const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (t: string) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
export const recallB64 = b64;
export const recallUnb64 = unb64;

function aad(sender: string, claimAddress: string): Uint8Array {
  return new TextEncoder().encode(`solportal.claim-recall-index.v1:${sender}:${claimAddress}`);
}

async function keyFromSignature(signature: Uint8Array): Promise<CryptoKey> {
  if (signature.length !== 64) throw new Error("That wallet signature could not be used. Nothing was saved or restored.");
  const material = new Uint8Array(64 + 32);
  material.set(new TextEncoder().encode("solportal.claim-recall-key.v1\0\0"), 0);
  material.set(signature, 32);
  const digest = await crypto.subtle.digest("SHA-256", material as BufferSource);
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

type RecallPayload = Omit<ClaimLinkRecord, "secret"> & { fragment: string };

export async function encryptRecallEntry(
  sender: string,
  record: Omit<ClaimLinkRecord, "secret">,
  fragment: string,
  keySignature: Uint8Array,
): Promise<RecallIndexEntry> {
  const decoded = decodeClaimFragment(fragment);
  if (!decoded || decoded.network !== record.network || claimKeypair(decoded.seed).publicKey.toBase58() !== record.claimAddress || record.id !== record.claimAddress) {
    throw new Error("That claim link could not be saved for restore. Nothing was saved.");
  }
  const expiresAt = record.expiresAt ?? record.createdAt + RECALL_DEFAULT_EXPIRY_DAYS * 86_400_000;
  const payload: RecallPayload = { ...record, expiresAt, fragment };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFromSignature(keySignature);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad(sender, record.claimAddress) as BufferSource },
    key,
    new TextEncoder().encode(JSON.stringify(payload)) as BufferSource,
  ));
  return { v: 1, claimAddress: record.claimAddress, network: record.network, token: record.token, amount: record.amount, createdAt: record.createdAt, expiresAt, iv: b64(iv), ct: b64(ct) };
}

export async function decryptRecallEntry(sender: string, entry: RecallIndexEntry, keySignature: Uint8Array): Promise<RecallPayload> {
  if (!validRecallEntry(entry)) throw new Error("A saved take-back copy could not be read. Nothing was restored from it.");
  let plain: ArrayBuffer;
  try {
    const key = await keyFromSignature(keySignature);
    plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(entry.iv) as BufferSource, additionalData: aad(sender, entry.claimAddress) as BufferSource },
      key,
      unb64(entry.ct) as BufferSource,
    );
  } catch {
    throw new Error("That wallet could not unlock the saved take-back copies. Nothing was restored.");
  }
  let payload: RecallPayload;
  try { payload = JSON.parse(new TextDecoder().decode(plain)) as RecallPayload; } catch {
    throw new Error("A saved take-back copy could not be read. Nothing was restored from it.");
  }
  const decoded = typeof payload.fragment === "string" ? decodeClaimFragment(payload.fragment) : null;
  if (!decoded || decoded.network !== payload.network || payload.network !== entry.network ||
      claimKeypair(decoded.seed).publicKey.toBase58() !== entry.claimAddress ||
      payload.claimAddress !== entry.claimAddress || payload.id !== entry.claimAddress) {
    throw new Error("A saved take-back copy did not match its link. Nothing was restored from it.");
  }
  return payload;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Strict entry validation, shared by client and server. Ciphertext only, bounded sizes. */
export function validRecallEntry(x: unknown): x is RecallIndexEntry {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const e = x as Record<string, unknown>;
  if (e.v !== 1) return false;
  if (typeof e.claimAddress !== "string") return false;
  try { if (new PublicKey(e.claimAddress).toBase58() !== e.claimAddress) return false; } catch { return false; }
  if (e.network !== "mainnet" && e.network !== "devnet") return false;
  if (e.token !== "SOL" && e.token !== "USDC") return false;
  if (typeof e.amount !== "string" || !/^\d+(\.\d+)?$/.test(e.amount) || e.amount.length > 32) return false;
  if (typeof e.createdAt !== "number" || !Number.isFinite(e.createdAt) || e.createdAt <= 0) return false;
  if (typeof e.expiresAt !== "number" || !Number.isFinite(e.expiresAt) || e.expiresAt <= e.createdAt) return false;
  if (typeof e.iv !== "string" || e.iv.length > 64 || !BASE64.test(e.iv)) return false;
  if (typeof e.ct !== "string" || e.ct.length < 32 || e.ct.length > 4096 || !BASE64.test(e.ct)) return false;
  return true;
}

export function recallExpired(entry: Pick<RecallIndexEntry, "expiresAt">, now = Date.now()): boolean {
  return now >= entry.expiresAt;
}

/** Expired first (take back now), then newest. Pure; used by rows and restore list. */
export function sortRecallFirst<T extends { expiresAt?: number; createdAt: number }>(rows: T[], now = Date.now()): T[] {
  return [...rows].sort((a, b) => {
    const ae = a.expiresAt !== undefined && now >= a.expiresAt ? 0 : 1;
    const be = b.expiresAt !== undefined && now >= b.expiresAt ? 0 : 1;
    return ae - be || b.createdAt - a.createdAt;
  });
}
