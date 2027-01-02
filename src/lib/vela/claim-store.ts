// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * "My claim links": the sender's own list, on this device only (localStorage). Never sent anywhere.
 *
 * The link secret is sealed with the SolPortal vault (mainnet.sealDeviceData: AES-GCM under a key
 * derived from the unlocked master key), so viewing or taking back a link needs the app unlocked.
 * Mainnet links are ALWAYS sealed (SolPortal password, or device key for outside-wallet senders). A devnet link made on a device with no SolPortal password yet
 * is kept unsealed, like the devnet wallet key itself (devnet SOL has no value).
 *
 * Corrupt storage is preserved, never "repaired" by overwriting it (audit M6): a top level that
 * cannot be read as an array reads as `corrupt`, every write refuses, and creation must check
 * assertClaimStoreWritable BEFORE funding so a link is never funded into a store that cannot save
 * it. Individually invalid or unknown entries, and duplicate ids beyond the first, are kept
 * verbatim on every successful write and simply not displayed as trusted records. No storage-key
 * rename, no migration that deletes first.
 */
import { PublicKey } from "@solana/web3.js";
import { decodeClaimFragment, tokenDecimals, type ClaimNetwork, type ClaimToken } from "@/lib/vela/claim-link";
import { validTxSignature } from "@/lib/vela/claim-proof";

export const CLAIM_LINKS_KEY = "solportal.claim-links.v1";
export const CLAIM_STORE_CORRUPT_MESSAGE = "Saved claim links on this device could not be read, so nothing was changed. The saved data was left exactly as it is.";

export type SealedBlob = { iv: string; ct: string };
export type StoredClaimSecret = { kind: "sealed"; blob: SealedBlob } | { kind: "device"; blob: SealedBlob } | { kind: "plain"; fragment: string };

export type ClaimLinkRecord = {
  v: 1;
  id: string;
  network: ClaimNetwork;
  token: ClaimToken;
  /** Display amount, e.g. "0.05". */
  amount: string;
  /** Optional label: "@handle" and/or a short note. Local only. */
  handle: string | null;
  note: string | null;
  createdAt: number;
  /** The one-time account's public address (status is read from chain with it). */
  claimAddress: string;
  /** Referral code the link carried, if any (public). */
  ref: string | null;
  takenBack: boolean;
  /**
   * Restored from a per-claim take-back backup code (claim-backup-code.ts), which carries
   * network + claim address + seed only — no amount or token. Such a record stores
   * amount "0" as an explicit unknown (never displayed as a balance; status reads from
   * chain) and is the only record allowed a zero amount.
   */
  restored?: boolean;
  /**
   * New records only: "pending" from the moment the link is saved before funding, "confirmed"
   * only on a confirmed funding success. A send error stays pending, because landing can be
   * ambiguous. Absent on legacy records, which are never rewritten to guess.
   */
  funding?: "pending" | "confirmed";
  /** Confirmed funding / take-back transaction signatures, for the detail sheet's Solscan proof. */
  fundingSignature?: string;
  sweepSignature?: string;
  /** Sender-side expiry deadline (honest v1): after it the row surfaces "Take back now" first. Nothing auto-returns on-chain. */
  expiresAt?: number;
  secret: StoredClaimSecret;
};

type KV = Pick<Storage, "getItem" | "setItem">;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function canonicalAddress(x: unknown): x is string {
  if (typeof x !== "string" || !x) return false;
  try {
    return new PublicKey(x).toBase58() === x;
  } catch {
    return false;
  }
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function validSecret(secret: unknown, network: ClaimNetwork): secret is StoredClaimSecret {
  if (!isRecord(secret)) return false;
  if (secret.kind === "sealed" || secret.kind === "device") {
    const blob = secret.blob;
    return (
      isRecord(blob) &&
      typeof blob.iv === "string" && blob.iv.length > 0 && blob.iv.length <= 128 && BASE64.test(blob.iv) &&
      typeof blob.ct === "string" && blob.ct.length > 0 && blob.ct.length <= 512 && BASE64.test(blob.ct)
    );
  }
  if (secret.kind === "plain") {
    // Mainnet is sealed only, always. A plain secret must be a real devnet claim fragment.
    return network === "devnet" && typeof secret.fragment === "string" && decodeClaimFragment(secret.fragment)?.network === "devnet";
  }
  return false;
}

/** Strict record validation; anything short of this is preserved verbatim but never trusted. */
export function validClaimLink(x: unknown): x is ClaimLinkRecord {
  if (!isRecord(x) || x.v !== 1) return false;
  if (typeof x.id !== "string" || !x.id || x.id.length > 128) return false;
  if (x.network !== "mainnet" && x.network !== "devnet") return false;
  if (x.token !== "SOL" && x.token !== "USDC" && x.token !== "BONK" && x.token !== "PUMP") return false;
  // BONK/PUMP are mainnet only; a devnet record for either is not a shape this code makes.
  if ((x.token === "BONK" || x.token === "PUMP") && x.network !== "mainnet") return false;
  if (x.restored !== undefined && typeof x.restored !== "boolean") return false;
  if (typeof x.amount !== "string" || x.amount.length > 32 || !/^\d+(\.\d+)?$/.test(x.amount)) return false;
  // Zero amount is the restored-from-code unknown, and only that: a made link always has one.
  if (/^0+(\.0+)?$/.test(x.amount) && x.restored !== true) return false;
  if ((x.amount.split(".")[1] ?? "").length > tokenDecimals(x.token)) return false;
  if (x.handle !== null && (typeof x.handle !== "string" || !/^@[A-Za-z0-9_]{1,15}$/.test(x.handle))) return false;
  if (x.note !== null && (typeof x.note !== "string" || x.note.length > 80)) return false;
  if (typeof x.createdAt !== "number" || !Number.isFinite(x.createdAt) || x.createdAt <= 0) return false;
  if (!canonicalAddress(x.claimAddress)) return false;
  if (x.ref !== null && (typeof x.ref !== "string" || !/^sp-[a-z2-7]{10}$/.test(x.ref))) return false;
  if (typeof x.takenBack !== "boolean") return false;
  if (x.funding !== undefined && x.funding !== "pending" && x.funding !== "confirmed") return false;
  if (x.expiresAt !== undefined && (typeof x.expiresAt !== "number" || !Number.isFinite(x.expiresAt) || x.expiresAt <= x.createdAt)) return false;
  return validSecret(x.secret, x.network);
}

type RawStore = { kind: "empty" | "ok"; entries: unknown[] } | { kind: "corrupt" };

function readRaw(store: KV): RawStore {
  let raw: string | null;
  try {
    raw = store.getItem(CLAIM_LINKS_KEY);
  } catch {
    return { kind: "corrupt" };
  }
  if (!raw) return { kind: "empty", entries: [] };
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return { kind: "corrupt" };
  }
  if (!Array.isArray(list)) return { kind: "corrupt" };
  return list.length ? { kind: "ok", entries: list } : { kind: "empty", entries: [] };
}

/** Trusted records: strictly valid, first of any duplicate id. The rest stay preserved, undisplayed. */
function trusted(entries: unknown[]): ClaimLinkRecord[] {
  const seen = new Set<string>();
  const out: ClaimLinkRecord[] = [];
  for (const entry of entries) {
    if (!validClaimLink(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    // A corrupted display-only proof signature is dropped, never a reason to hide the
    // whole record (and its Copy / Take back) from the sender.
    const clean = { ...entry };
    if (!validTxSignature(clean.fundingSignature)) delete clean.fundingSignature;
    if (!validTxSignature(clean.sweepSignature)) delete clean.sweepSignature;
    out.push(clean);
  }
  return out;
}

export function readClaimLinksState(store: KV): { kind: "empty" | "ok"; records: ClaimLinkRecord[] } | { kind: "corrupt" } {
  const raw = readRaw(store);
  return raw.kind === "corrupt" ? raw : { kind: raw.kind, records: trusted(raw.entries) };
}

/** Trusted records only; a corrupt store reads as none here, so screens that can say so use the state. */
export function readClaimLinks(store: KV): ClaimLinkRecord[] {
  const state = readClaimLinksState(store);
  return state.kind === "corrupt" ? [] : state.records;
}

/** Throws when the saved list is corrupt. Creation calls this before any money moves. */
export function assertClaimStoreWritable(store: KV): void {
  if (readRaw(store).kind === "corrupt") throw new Error(CLAIM_STORE_CORRUPT_MESSAGE);
}

function writableEntries(store: KV): unknown[] {
  const raw = readRaw(store);
  if (raw.kind === "corrupt") throw new Error(CLAIM_STORE_CORRUPT_MESSAGE);
  return raw.entries;
}

/** Writes, then reads back and verifies the exact bytes landed (records and preserved unknowns alike). */
function write(store: KV, entries: unknown[]): void {
  const text = JSON.stringify(entries);
  store.setItem(CLAIM_LINKS_KEY, text);
  let back: string | null;
  try {
    back = store.getItem(CLAIM_LINKS_KEY);
  } catch {
    back = null;
  }
  if (back !== text) throw new Error("Saved claim links could not be verified on this device, so the change was not trusted.");
}

/** Index of the trusted (first valid) entry with this id, or -1. Duplicates beyond it stay verbatim. */
function trustedIndex(entries: unknown[], id: string): number {
  return entries.findIndex((e) => validClaimLink(e) && e.id === id);
}

export function addClaimLink(store: KV, rec: ClaimLinkRecord): void {
  if (rec.network === "mainnet" && rec.secret.kind === "plain") throw new Error("A mainnet claim link must be sealed on this device.");
  if (!validClaimLink(rec)) throw new Error("This claim link record could not be saved.");
  const entries = writableEntries(store);
  // A retry of the same link replaces its own trusted entry; unknowns and duplicates ride along.
  const at = trustedIndex(entries, rec.id);
  write(store, [rec, ...entries.filter((_, i) => i !== at)]);
}

function updateClaimLink(store: KV, id: string, patch: Partial<ClaimLinkRecord>): void {
  const entries = writableEntries(store);
  const at = trustedIndex(entries, id);
  if (at < 0) return;
  write(store, entries.map((e, i) => (i === at ? { ...(e as ClaimLinkRecord), ...patch } : e)));
}

export function markTakenBack(store: KV, id: string, sweepSignature?: string): void {
  const sig = validTxSignature(sweepSignature);
  updateClaimLink(store, id, sig ? { takenBack: true, sweepSignature: sig } : { takenBack: true });
}

/** Only a confirmed funding success marks a record confirmed; errors leave it pending. */
export function markFundingConfirmed(store: KV, id: string, fundingSignature?: string): void {
  const sig = validTxSignature(fundingSignature);
  updateClaimLink(store, id, sig ? { funding: "confirmed", fundingSignature: sig } : { funding: "confirmed" });
}

export function removeClaimLink(store: KV, id: string): void {
  const entries = writableEntries(store);
  const at = trustedIndex(entries, id);
  if (at < 0) return;
  write(store, entries.filter((_, i) => i !== at));
}

/** Atomic batch add: validate all first, single write with readback. Existing ids skipped. */
export function addClaimLinksBatch(store: KV, recs: ClaimLinkRecord[]): number {
  for (const rec of recs) {
    if (rec.network === "mainnet" && rec.secret.kind === "plain") throw new Error("A mainnet claim link must be sealed on this device.");
    if (!validClaimLink(rec)) throw new Error("This claim link record could not be saved. Nothing was imported.");
  }
  const entries = writableEntries(store);
  const existing = new Set(trusted(entries).map((r) => r.id));
  const fresh = recs.filter((r) => !existing.has(r.id));
  if (fresh.length) write(store, [...fresh, ...entries]);
  return fresh.length;
}
