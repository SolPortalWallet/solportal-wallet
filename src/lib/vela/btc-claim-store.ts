// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * "My BTC claim links": sender's dispatches on this device only.
 * Secret always sealed (vault/device), never plain. Corrupt top
 * level preserved verbatim; invalid entries preserved undisplayed
 * (same rule as claim-store.ts / bnb-claim-store.ts). A record is
 * saved funding-pending BEFORE broadcast; broadcast-accepted marks
 * it "broadcast" and reveals the link (receiver stays sealing
 * until 1 confirmation); "confirmed" only after a two-source
 * confirmed read. Signed public funding bytes are saved before
 * broadcast for rebroadcast-identical recovery.
 */
export const BTC_CLAIM_LINKS_KEY = "solportal.btc-claim-links.v1";
export const BTC_CLAIM_STORE_CORRUPT_MESSAGE =
  "Saved BTC claim links on this device could not be read, so nothing was changed. The saved data was left exactly as it is.";

export type BtcClaimSealedBlob = { iv: string; ct: string };
export type BtcClaimSecret = { kind: "sealed"; blob: BtcClaimSealedBlob } | { kind: "device"; blob: BtcClaimSealedBlob };

export type BtcClaimRecord = {
  v: 1;
  /** Envelope bc1q address (also the id). */
  id: string;
  chain: "bitcoin";
  amountSats: string;
  senderAddress: string;
  createdAt: number;
  expiresAt: number;
  funding: "pending" | "broadcast" | "confirmed";
  takenBack: boolean;
  /** Restored from a per-link take-back backup code (btc-claim-backup-code.ts). */
  restored?: true;
  fundingTxid?: string;
  /** Signed public funding transaction, saved before broadcast for resume. */
  fundingRaw?: string;
  sweepTxid?: string;
  secret: BtcClaimSecret;
};

type KV = Pick<Storage, "getItem" | "setItem">;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const BC1Q = /^bc1q[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{38}$/;
const TXID = /^[0-9a-f]{64}$/;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
function validSecret(s: unknown): s is BtcClaimSecret {
  if (!isRecord(s) || (s.kind !== "sealed" && s.kind !== "device") || !isRecord(s.blob)) return false;
  const { iv, ct } = s.blob;
  return typeof iv === "string" && iv.length > 0 && iv.length <= 128 && BASE64.test(iv) &&
    typeof ct === "string" && ct.length > 0 && ct.length <= 512 && BASE64.test(ct);
}

export function validBtcClaimRecord(x: unknown): x is BtcClaimRecord {
  if (!isRecord(x) || x.v !== 1 || x.chain !== "bitcoin") return false;
  if (typeof x.id !== "string" || !BC1Q.test(x.id)) return false;
  if (typeof x.amountSats !== "string" || !/^\d{1,10}$/.test(x.amountSats)) return false;
  const amount = BigInt(x.amountSats);
  if (amount < 5_000n || amount > 200_000n) return false;
  if (typeof x.senderAddress !== "string" || !BC1Q.test(x.senderAddress)) return false;
  if (x.senderAddress === x.id) return false;
  if (typeof x.createdAt !== "number" || !Number.isFinite(x.createdAt) || x.createdAt <= 0) return false;
  if (typeof x.expiresAt !== "number" || !Number.isFinite(x.expiresAt) || x.expiresAt <= x.createdAt) return false;
  if (x.funding !== "pending" && x.funding !== "broadcast" && x.funding !== "confirmed") return false;
  if (typeof x.takenBack !== "boolean") return false;
  if (x.restored !== undefined && x.restored !== true) return false;
  if (x.fundingRaw !== undefined &&
      (typeof x.fundingRaw !== "string" || !/^[0-9a-f]{100,8192}$/.test(x.fundingRaw) || x.fundingRaw.length % 2 !== 0))
    return false;
  for (const h of [x.fundingTxid, x.sweepTxid]) {
    if (h !== undefined && (typeof h !== "string" || !TXID.test(h))) return false;
  }
  return validSecret(x.secret);
}

type Raw = { kind: "empty" | "ok"; entries: unknown[] } | { kind: "corrupt" };
function readRaw(store: KV): Raw {
  let raw: string | null;
  try { raw = store.getItem(BTC_CLAIM_LINKS_KEY); } catch { return { kind: "corrupt" }; }
  if (!raw) return { kind: "empty", entries: [] };
  let list: unknown;
  try { list = JSON.parse(raw); } catch { return { kind: "corrupt" }; }
  if (!Array.isArray(list)) return { kind: "corrupt" };
  return list.length ? { kind: "ok", entries: list } : { kind: "empty", entries: [] };
}

function trusted(entries: unknown[]): BtcClaimRecord[] {
  const seen = new Set<string>();
  const out: BtcClaimRecord[] = [];
  for (const entry of entries) {
    if (!validBtcClaimRecord(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  return out;
}

export function readBtcClaimState(store: KV): { kind: "empty" | "ok"; records: BtcClaimRecord[] } | { kind: "corrupt" } {
  const raw = readRaw(store);
  return raw.kind === "corrupt" ? raw : { kind: raw.kind, records: trusted(raw.entries) };
}
export function assertBtcClaimStoreWritable(store: KV): void {
  if (readRaw(store).kind === "corrupt") throw new Error(BTC_CLAIM_STORE_CORRUPT_MESSAGE);
}
function writableEntries(store: KV): unknown[] {
  const raw = readRaw(store);
  if (raw.kind === "corrupt") throw new Error(BTC_CLAIM_STORE_CORRUPT_MESSAGE);
  return raw.entries;
}
function write(store: KV, entries: unknown[]): void {
  const text = JSON.stringify(entries);
  store.setItem(BTC_CLAIM_LINKS_KEY, text);
  let back: string | null;
  try { back = store.getItem(BTC_CLAIM_LINKS_KEY); } catch { back = null; }
  if (back !== text) throw new Error("Saved BTC claim links could not be verified on this device, so the change was not trusted.");
}
function trustedIndex(entries: unknown[], id: string): number {
  return entries.findIndex((e) => validBtcClaimRecord(e) && e.id === id);
}

export function addBtcClaimRecord(store: KV, rec: BtcClaimRecord): void {
  if (!validBtcClaimRecord(rec)) throw new Error("This BTC claim link record could not be saved.");
  const entries = writableEntries(store);
  const at = trustedIndex(entries, rec.id);
  write(store, [rec, ...entries.filter((_, i) => i !== at)]);
}
export function updateBtcClaimRecord(store: KV, id: string, patch: Partial<BtcClaimRecord>): void {
  const entries = writableEntries(store);
  const at = trustedIndex(entries, id);
  if (at < 0) return;
  const { funding, takenBack, fundingTxid, fundingRaw, sweepTxid } = patch;
  const next = { ...(entries[at] as BtcClaimRecord),
    ...(funding !== undefined ? { funding } : {}),
    ...(takenBack !== undefined ? { takenBack } : {}),
    ...(fundingTxid !== undefined ? { fundingTxid } : {}),
    ...(fundingRaw !== undefined ? { fundingRaw } : {}),
    ...(sweepTxid !== undefined ? { sweepTxid } : {}) };
  if (!validBtcClaimRecord(next)) throw new Error("This BTC claim link record could not be saved.");
  write(store, entries.map((e, i) => (i === at ? next : e)));
}
/** Atomic batch add for recall restore: validate all, existing ids skipped. */
export function addBtcClaimRecordsBatch(store: KV, recs: BtcClaimRecord[]): number {
  for (const rec of recs) {
    if (!validBtcClaimRecord(rec)) throw new Error("A saved BTC take-back copy could not be read. Nothing was restored.");
  }
  const entries = writableEntries(store);
  const existing = new Set(trusted(entries).map((r) => r.id));
  const fresh = recs.filter((r) => !existing.has(r.id));
  if (fresh.length) write(store, [...fresh, ...entries]);
  return fresh.length;
}
