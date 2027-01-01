// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * "My BNB claim links": sender's dispatches on this device only.
 * Secret always sealed (vault/device), never plain. Corrupt top
 * level preserved verbatim; invalid entries preserved undisplayed
 * (same rule as claim-store.ts / ton-claim-store.ts). A record is
 * saved funding-pending BEFORE broadcast; only both-legs-confirmed
 * marks it confirmed and reveals the link.
 */
export const BNB_CLAIM_LINKS_KEY = "solportal.bnb-claim-links.v1";
export const BNB_CLAIM_STORE_CORRUPT_MESSAGE =
  "Saved BNB claim links on this device could not be read, so nothing was changed. The saved data was left exactly as it is.";

export type BnbClaimSealedBlob = { iv: string; ct: string };
export type BnbClaimSecret = { kind: "sealed"; blob: BnbClaimSealedBlob } | { kind: "device"; blob: BnbClaimSealedBlob };

export type BnbClaimRecord = {
  v: 1;
  /** Envelope address (also the id). */
  id: string;
  chain: "bnb-chain";
  amountWei: string;
  senderAddress: string;
  createdAt: number;
  expiresAt: number;
  funding: "pending" | "confirmed";
  takenBack: boolean;
  /** Restored from a per-link take-back backup code (bnb-claim-backup-code.ts). */
  restored?: true;
  feeHash?: string;
  envelopeHash?: string;
  /** Signed public funding legs, saved before broadcast for resume. */
  feeRaw?: string;
  envelopeRaw?: string;
  sweepHash?: string;
  secret: BnbClaimSecret;
};

type KV = Pick<Storage, "getItem" | "setItem">;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
function validSecret(s: unknown): s is BnbClaimSecret {
  if (!isRecord(s) || (s.kind !== "sealed" && s.kind !== "device") || !isRecord(s.blob)) return false;
  const { iv, ct } = s.blob;
  return typeof iv === "string" && iv.length > 0 && iv.length <= 128 && BASE64.test(iv) &&
    typeof ct === "string" && ct.length > 0 && ct.length <= 512 && BASE64.test(ct);
}

export function validBnbClaimRecord(x: unknown): x is BnbClaimRecord {
  if (!isRecord(x) || x.v !== 1 || x.chain !== "bnb-chain") return false;
  if (typeof x.id !== "string" || !ADDRESS.test(x.id) || /^0x0+$/.test(x.id)) return false;
  if (typeof x.amountWei !== "string" || !/^\d{1,30}$/.test(x.amountWei)) return false;
  const amount = BigInt(x.amountWei);
  if (amount < 1_000_000_000_000_000n || amount > 200_000_000_000_000_000n) return false;
  if (typeof x.senderAddress !== "string" || !ADDRESS.test(x.senderAddress)) return false;
  if (x.senderAddress.toLowerCase() === x.id.toLowerCase()) return false;
  if (typeof x.createdAt !== "number" || !Number.isFinite(x.createdAt) || x.createdAt <= 0) return false;
  if (typeof x.expiresAt !== "number" || !Number.isFinite(x.expiresAt) || x.expiresAt <= x.createdAt) return false;
  if (x.funding !== "pending" && x.funding !== "confirmed") return false;
  if (typeof x.takenBack !== "boolean") return false;
  if (x.restored !== undefined && x.restored !== true) return false;
  for (const raw of [x.feeRaw, x.envelopeRaw]) {
    if (raw !== undefined && (typeof raw !== "string" || !/^0x[0-9a-fA-F]{100,2000}$/.test(raw))) return false;
  }
  for (const h of [x.feeHash, x.envelopeHash, x.sweepHash]) {
    if (h !== undefined && (typeof h !== "string" || !HASH.test(h))) return false;
  }
  return validSecret(x.secret);
}

type Raw = { kind: "empty" | "ok"; entries: unknown[] } | { kind: "corrupt" };
function readRaw(store: KV): Raw {
  let raw: string | null;
  try { raw = store.getItem(BNB_CLAIM_LINKS_KEY); } catch { return { kind: "corrupt" }; }
  if (!raw) return { kind: "empty", entries: [] };
  let list: unknown;
  try { list = JSON.parse(raw); } catch { return { kind: "corrupt" }; }
  if (!Array.isArray(list)) return { kind: "corrupt" };
  return list.length ? { kind: "ok", entries: list } : { kind: "empty", entries: [] };
}

function trusted(entries: unknown[]): BnbClaimRecord[] {
  const seen = new Set<string>();
  const out: BnbClaimRecord[] = [];
  for (const entry of entries) {
    if (!validBnbClaimRecord(entry) || seen.has(entry.id.toLowerCase())) continue;
    seen.add(entry.id.toLowerCase());
    out.push(entry);
  }
  return out;
}

export function readBnbClaimState(store: KV): { kind: "empty" | "ok"; records: BnbClaimRecord[] } | { kind: "corrupt" } {
  const raw = readRaw(store);
  return raw.kind === "corrupt" ? raw : { kind: raw.kind, records: trusted(raw.entries) };
}
export function assertBnbClaimStoreWritable(store: KV): void {
  if (readRaw(store).kind === "corrupt") throw new Error(BNB_CLAIM_STORE_CORRUPT_MESSAGE);
}
function writableEntries(store: KV): unknown[] {
  const raw = readRaw(store);
  if (raw.kind === "corrupt") throw new Error(BNB_CLAIM_STORE_CORRUPT_MESSAGE);
  return raw.entries;
}
function write(store: KV, entries: unknown[]): void {
  const text = JSON.stringify(entries);
  store.setItem(BNB_CLAIM_LINKS_KEY, text);
  let back: string | null;
  try { back = store.getItem(BNB_CLAIM_LINKS_KEY); } catch { back = null; }
  if (back !== text) throw new Error("Saved BNB claim links could not be verified on this device, so the change was not trusted.");
}
function trustedIndex(entries: unknown[], id: string): number {
  return entries.findIndex((e) => validBnbClaimRecord(e) && e.id.toLowerCase() === id.toLowerCase());
}

export function addBnbClaimRecord(store: KV, rec: BnbClaimRecord): void {
  if (!validBnbClaimRecord(rec)) throw new Error("This BNB claim link record could not be saved.");
  const entries = writableEntries(store);
  const at = trustedIndex(entries, rec.id);
  write(store, [rec, ...entries.filter((_, i) => i !== at)]);
}
export function updateBnbClaimRecord(store: KV, id: string, patch: Partial<BnbClaimRecord>): void {
  const entries = writableEntries(store);
  const at = trustedIndex(entries, id);
  if (at < 0) return;
  const { funding, takenBack, feeHash, envelopeHash, sweepHash, feeRaw, envelopeRaw } = patch;
  const next = { ...(entries[at] as BnbClaimRecord),
    ...(funding !== undefined ? { funding } : {}),
    ...(takenBack !== undefined ? { takenBack } : {}),
    ...(feeHash !== undefined ? { feeHash } : {}),
    ...(envelopeHash !== undefined ? { envelopeHash } : {}),
    ...(sweepHash !== undefined ? { sweepHash } : {}),
    ...(feeRaw !== undefined ? { feeRaw } : {}),
    ...(envelopeRaw !== undefined ? { envelopeRaw } : {}) };
  if (!validBnbClaimRecord(next)) throw new Error("This BNB claim link record could not be saved.");
  write(store, entries.map((e, i) => (i === at ? next : e)));
}
/** Atomic batch add for recall restore: validate all, existing ids skipped. */
export function addBnbClaimRecordsBatch(store: KV, recs: BnbClaimRecord[]): number {
  for (const rec of recs) {
    if (!validBnbClaimRecord(rec)) throw new Error("A saved BNB take-back copy could not be read. Nothing was restored.");
  }
  const entries = writableEntries(store);
  const existing = new Set(trusted(entries).map((r) => r.id.toLowerCase()));
  const fresh = recs.filter((r) => !existing.has(r.id.toLowerCase()));
  if (fresh.length) write(store, [...fresh, ...entries]);
  return fresh.length;
}
