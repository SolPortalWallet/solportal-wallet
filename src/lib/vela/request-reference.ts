// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Request references + receipts, pure half (Solana + Ethereum + BNB
 * Chain + Bitcoin slices; core asset tags defined for later chains,
 * only SOL/USDC/ETH/BNB/BTC/BONK/PUMP wired).
 *
 * A reference is reconciliation only: it pairs a payer receipt with the
 * requester's saved outgoing request. It is NOT a secret, password, claim
 * or take-back authority, and it proves nothing on-chain. Anyone holding
 * the request link can see it, so it rides the URL fragment only — never
 * the query, public card, OG path, server, analytics or logs.
 *
 * Stores are device-only localStorage records with no secret in them.
 * Corrupt storage is preserved and every write refuses (fail closed),
 * the same rule claim-store.ts uses: a referenced payment whose receipt
 * cannot be saved refuses before broadcast.
 */

import { sha256 } from "@/lib/vela/sha256";

export const REQUEST_OUTGOING_KEY = "solportal.request-outgoing.v1";
export const REQUEST_RECEIPTS_KEY = "solportal.request-receipts.v1";
export const REQUEST_OUTGOING_CAP = 50;
export const REQUEST_RECEIPTS_CAP = 100;
export const REQUEST_EXPIRY_DAYS = 7;
export const REQUEST_STORE_CORRUPT_MESSAGE =
  "Saved request records on this device could not be read, so nothing was changed. The saved data was left exactly as it is.";

export type RequestAsset = "SOL" | "USDC" | "ETH" | "BNB" | "BTC" | "GRAM" | "BONK" | "PUMP";
// BONK, then PUMP, appended at the END: the checksum binds each asset's index
// here, so inserting would change every existing reference's check character.
export const REQUEST_ASSETS: readonly RequestAsset[] = ["SOL", "USDC", "ETH", "BNB", "BTC", "GRAM", "BONK", "PUMP"];

/** Crockford base32: no I, L, O, U — nothing that reads as 1 or 0. */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const REFERENCE_RE = /^SP-(SOL|USDC|ETH|BNB|BTC|GRAM|BONK|PUMP)-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z])$/;

function checksumChar(asset: RequestAsset, payload: string): string {
  // Odd weights over Crockford indexes: a single-character change moves the
  // sum by odd * delta (delta in -31..31, never 0 mod 32), so EVERY
  // single-character mutant and every asset-tag swap changes the check
  // character. (The first cut weighted char codes 1..n and let 38 of 496
  // mutants through — caught in review before merge, no live references.)
  let sum = REQUEST_ASSETS.indexOf(asset) * 7;
  for (let i = 0; i < payload.length; i++) sum += (2 * i + 1) * CROCKFORD.indexOf(payload[i]!);
  return CROCKFORD[sum % 32]!;
}

export type ParsedReference = { asset: RequestAsset; reference: string; short: string };

/** Short display form shown before sharing; the full reference is in the link and the saved list. */
export function shortRequestReference(reference: string): string {
  const parsed = parseRequestReference(reference);
  if (!parsed) return reference;
  const groups = reference.split("-");
  return `SP-${parsed.asset}-${groups[2]}…${groups[5]}-${groups[6]}`;
}

/** Strict canonical parse. Lowercase, aliases (O/0, I/1), extra or missing groups all refuse. */
export function parseRequestReference(text: string | null | undefined, expectedAsset?: RequestAsset): ParsedReference | null {
  if (typeof text !== "string") return null;
  const m = REFERENCE_RE.exec(text);
  if (!m) return null;
  const asset = m[1] as RequestAsset;
  if (expectedAsset && asset !== expectedAsset) return null;
  const payload = `${m[2]}${m[3]}${m[4]}${m[5]}`;
  if (checksumChar(asset, payload) !== m[6]) return null;
  return { asset, reference: text, short: shortRequestReferenceUnchecked(asset, m) };
}

function shortRequestReferenceUnchecked(asset: RequestAsset, m: RegExpExecArray): string {
  return `SP-${asset}-${m[2]}…${m[5]}-${m[6]}`;
}

export type RandomBytes = (length: number) => Uint8Array;

function secureRandomBytes(length: number): Uint8Array {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c || typeof c.getRandomValues !== "function") {
    throw new Error("Secure randomness is not available here, so no request reference was made. Nothing was shared.");
  }
  return c.getRandomValues(new Uint8Array(length));
}

/**
 * Mints SP-<ASSET>-XXXX-XXXX-XXXX-XXXX-C from 80 bits of secure randomness.
 * Fails closed when secure randomness is unavailable — never Math.random,
 * never time-derived.
 */
export function mintRequestReference(asset: RequestAsset, randomBytes: RandomBytes = secureRandomBytes): string {
  const bytes = randomBytes(10);
  if (!bytes || bytes.length !== 10) throw new Error("Secure randomness failed, so no request reference was made. Nothing was shared.");
  // 80 bits -> sixteen 5-bit Crockford characters, big-endian.
  let bits = 0n;
  for (const b of bytes) bits = (bits << 8n) | BigInt(b);
  let payload = "";
  for (let i = 15; i >= 0; i--) payload += CROCKFORD[Number((bits >> BigInt(i * 5)) & 31n)];
  const groups = [payload.slice(0, 4), payload.slice(4, 8), payload.slice(8, 12), payload.slice(12, 16)];
  return `SP-${asset}-${groups.join("-")}-${checksumChar(asset, payload)}`;
}

/** 7-day soft expiry from mint time (unix ms, whole seconds so the fragment round-trips exactly). */
export function requestExpiresAt(nowMs: number): number {
  return Math.floor((nowMs + REQUEST_EXPIRY_DAYS * 86_400_000) / 1000) * 1000;
}

export function requestExpired(expiresAt: number | null, nowMs: number): boolean {
  return expiresAt !== null && nowMs > expiresAt;
}

// ---------------------------------------------------------------------------
// Outgoing requests (requester device) and payer receipts (payer device)
// ---------------------------------------------------------------------------

export type RequestMode = "direct" | "seal";

export type RequestChain = "solana" | "ethereum" | "bnb-chain" | "bitcoin";
export type WiredRequestAsset = "SOL" | "USDC" | "ETH" | "BNB" | "BTC" | "BONK" | "PUMP";

export type OutgoingRequest = {
  v: 1;
  reference: string;
  chain: RequestChain;
  asset: WiredRequestAsset;
  amount: string;
  handle: string | null;
  note: string | null;
  address: string | null;
  mode: RequestMode;
  createdAt: number;
  expiresAt: number;
};

export type ReceiptStatus = "prepared" | "broadcast" | "confirmed" | "ambiguous" | "failed-known";

export type RequestReceipt = {
  v: 1;
  id: string;
  /** Null only for an old no-reference request link. */
  reference: string | null;
  chain: RequestChain;
  asset: WiredRequestAsset;
  amount: string;
  mode: RequestMode;
  from: string | null;
  /** Direct-pay destination; null for seal-back. */
  to: string | null;
  /** Seal-back claim account (public); null for direct pay. Never the claim link or secret. */
  envelope: string | null;
  claimRecordId: string | null;
  tx: string | null;
  status: ReceiptStatus;
  /** Warn-only fingerprint for old no-reference links; null for referenced. */
  fingerprint: string | null;
  createdAt: number;
  updatedAt: number;
};

type KV = Pick<Storage, "getItem" | "setItem">;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

const AMOUNT_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SOLANA_TX_RE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const ETH_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ETH_TX_RE = /^0x[0-9a-fA-F]{64}$/;
const BTC_TX_RE = /^[0-9a-f]{64}$/;

// Bitcoin address checksum, local pure code (importing btc-claim-request
// here would cycle: that codec imports parseRequestReference from this
// module). Mirrors cleanBtcRequestAddress: bc1q/bc1p segwit/taproot
// (bech32/bech32m polymod) or legacy 1…/3… base58check, mainnet only.
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function bech32Polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= gen[i]!;
  }
  return chk >>> 0;
}
function validBtcSegwitAddress(raw: string): boolean {
  const lower = raw.toLowerCase();
  if (raw !== lower && raw !== raw.toUpperCase()) return false;
  const pos = lower.lastIndexOf("1");
  if (pos !== 2 || lower.slice(0, pos) !== "bc" || lower.length > 90) return false;
  const data: number[] = [];
  for (const ch of lower.slice(pos + 1)) {
    const idx = BECH32_CHARSET.indexOf(ch);
    if (idx < 0) return false;
    data.push(idx);
  }
  const hrp: number[] = [];
  for (const ch of "bc") hrp.push(ch.charCodeAt(0) >> 5);
  hrp.push(0);
  for (const ch of "bc") hrp.push(ch.charCodeAt(0) & 31);
  const polymod = bech32Polymod([...hrp, ...data]);
  const version = data[0]!;
  if (version === 0) return polymod === 1 && (lower.length === 42 || lower.length === 62);
  if (version === 1) return polymod === 0x2bc830a3 && lower.length === 62;
  return false;
}
const BTC_BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function validBtcBase58Address(raw: string): boolean {
  if (!/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(raw)) return false;
  let n = 0n;
  for (const ch of raw) n = n * 58n + BigInt(BTC_BASE58.indexOf(ch));
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const body: number[] = [];
  for (const ch of raw) { if (ch === "1") body.push(0); else break; }
  for (let i = 0; i < hex.length; i += 2) body.push(parseInt(hex.slice(i, i + 2), 16));
  if (body.length !== 25) return false;
  const payload = new Uint8Array(body.slice(0, 21));
  if (payload[0] !== 0x00 && payload[0] !== 0x05) return false;
  const check = sha256(sha256(payload)).subarray(0, 4);
  return check.every((b, i) => b === body[21 + i]);
}
function validBtcAddress(raw: string): boolean {
  if (/^(tb1|bcrt1)/i.test(raw)) return false;
  if (/^bc1/i.test(raw)) return validBtcSegwitAddress(raw);
  return validBtcBase58Address(raw);
}

/** Chain and asset must agree: a tampered record pairing ETH with Solana (or the reverse) is untrusted. */
function chainAssetOk(chain: unknown, asset: unknown): chain is RequestChain {
  return (chain === "solana" && (asset === "SOL" || asset === "USDC" || asset === "BONK" || asset === "PUMP")) ||
    (chain === "ethereum" && asset === "ETH") ||
    (chain === "bnb-chain" && asset === "BNB") ||
    (chain === "bitcoin" && asset === "BTC");
}

/** 0x chains (Ethereum + BNB Chain) share address/tx shapes and case-folding. */
function isEvmChain(chain: RequestChain): boolean {
  return chain === "ethereum" || chain === "bnb-chain";
}
function validChainAddress(chain: RequestChain, x: unknown): x is string {
  if (typeof x !== "string") return false;
  if (chain === "solana") return SOLANA_ADDRESS_RE.test(x);
  if (chain === "bitcoin") return validBtcAddress(x);
  // Zero + precompiles refuse, same rule the ETH/BNB request codecs apply.
  return ETH_ADDRESS_RE.test(x) && BigInt(x) >= 256n;
}
function validChainTx(chain: RequestChain, x: unknown): x is string {
  return typeof x === "string" &&
    (chain === "solana" ? SOLANA_TX_RE.test(x) : chain === "bitcoin" ? BTC_TX_RE.test(x) : ETH_TX_RE.test(x));
}
/**
 * Address equality: exact on Solana (base58 is case-sensitive) and for
 * legacy Bitcoin base58check, case-folded for 0x addresses and for
 * bech32 Bitcoin addresses (bc1… is case-insensitive by spec; the
 * codec stores the lowercase form).
 */
export function requestAddressEqual(chain: RequestChain, a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  if (isEvmChain(chain)) return a.toLowerCase() === b.toLowerCase();
  if (chain === "bitcoin" && /^bc1/i.test(a) && /^bc1/i.test(b)) return a.toLowerCase() === b.toLowerCase();
  return a === b;
}
const HANDLE_RE = /^@[A-Za-z0-9_]{1,15}$/;

/**
 * Amount bounds mirror the request codecs that mint these records: ETH
 * 0.001-0.04, BNB 0.001-0.2, BTC 0.00005-0.002, SOL at most the 0.5 claim cap, USDC at most the codec's
 * 10,000 hard ceiling. A tampered store record outside them is untrusted,
 * never a guard/match input. Compared in raw units, never floats.
 */
const AMOUNT_BOUNDS: Record<string, { decimals: number; minRaw: bigint; maxRaw: bigint }> = {
  SOL: { decimals: 9, minRaw: 1n, maxRaw: 500_000_000n },
  USDC: { decimals: 6, minRaw: 1n, maxRaw: 10_000_000_000n },
  ETH: { decimals: 18, minRaw: 1_000_000_000_000_000n, maxRaw: 40_000_000_000_000_000n },
  BNB: { decimals: 18, minRaw: 1_000_000_000_000_000n, maxRaw: 200_000_000_000_000_000n },
  BTC: { decimals: 8, minRaw: 5_000n, maxRaw: 200_000n },
  BONK: { decimals: 5, minRaw: 1n, maxRaw: 150_000_000_000n },
  PUMP: { decimals: 6, minRaw: 1n, maxRaw: 7_500_000_000n },
};

function validAmount(asset: string, amount: unknown): amount is string {
  const bounds = AMOUNT_BOUNDS[asset];
  if (!bounds) return false;
  if (typeof amount !== "string" || amount.length > 20 || !AMOUNT_RE.test(amount)) return false;
  const [whole, frac = ""] = amount.split(".");
  if (frac.length > bounds.decimals) return false;
  const raw = BigInt(whole!) * 10n ** BigInt(bounds.decimals) + BigInt(frac.padEnd(bounds.decimals, "0") || "0");
  return raw >= bounds.minRaw && raw <= bounds.maxRaw;
}

/** Transaction equality: exact on Solana (base58) and Bitcoin (canonical lowercase txid), case-folded for 0x hashes. */
export function requestTxEqual(chain: RequestChain, a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return isEvmChain(chain) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function validNullableAddress(chain: RequestChain, x: unknown): x is string | null {
  return x === null || validChainAddress(chain, x);
}

export function validOutgoingRequest(x: unknown): x is OutgoingRequest {
  if (!isRecord(x) || x.v !== 1 || !chainAssetOk(x.chain, x.asset)) return false;
  if (!parseRequestReference(typeof x.reference === "string" ? x.reference : null, x.asset as WiredRequestAsset)) return false;
  if (!validAmount(x.asset as string, x.amount)) return false;
  if (x.handle !== null && (typeof x.handle !== "string" || !HANDLE_RE.test(x.handle))) return false;
  if (x.note !== null && (typeof x.note !== "string" || x.note.length > 80 || [...x.note].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))) return false;
  if (!validNullableAddress(x.chain, x.address)) return false;
  if (x.mode !== "direct" && x.mode !== "seal") return false;
  // Mode and address must agree: direct carries the address, seal carries none,
  // and direct pay is SOL/ETH-only (no guarded USDC send). A disagreement is tampered.
  if (x.mode === "direct" && (!x.address || x.asset === "USDC" || x.asset === "BONK" || x.asset === "PUMP")) return false;
  if (x.mode === "seal" && x.address !== null) return false;
  if (typeof x.createdAt !== "number" || !Number.isFinite(x.createdAt) || x.createdAt <= 0) return false;
  if (typeof x.expiresAt !== "number" || !Number.isFinite(x.expiresAt) || x.expiresAt <= x.createdAt) return false;
  return true;
}

export function validRequestReceipt(x: unknown): x is RequestReceipt {
  if (!isRecord(x) || x.v !== 1 || !chainAssetOk(x.chain, x.asset)) return false;
  if (typeof x.id !== "string" || !x.id || x.id.length > 128) return false;
  if (x.reference !== null && !parseRequestReference(typeof x.reference === "string" ? x.reference : null, x.asset as WiredRequestAsset)) return false;
  if (!validAmount(x.asset as string, x.amount)) return false;
  if (x.mode !== "direct" && x.mode !== "seal") return false;
  if (!validNullableAddress(x.chain, x.from) || !validNullableAddress(x.chain, x.to) || !validNullableAddress(x.chain, x.envelope)) return false;
  if (x.mode === "direct" && (!x.to || x.envelope !== null || x.asset === "USDC" || x.asset === "BONK" || x.asset === "PUMP")) return false;
  if (x.mode === "seal" && (x.to !== null || !x.envelope)) return false;
  if (x.claimRecordId !== null && !validChainAddress(x.chain, x.claimRecordId)) return false;
  // An ETH/BNB/BTC seal receipt's claim record id IS its envelope address; a
  // disagreement would reconcile against the wrong dispatch.
  if ((isEvmChain(x.chain) || x.chain === "bitcoin") && x.mode === "seal" &&
      !requestAddressEqual(x.chain, x.claimRecordId as string | null, x.envelope as string | null)) return false;
  if (x.tx !== null && !validChainTx(x.chain, x.tx)) return false;
  if (!["prepared", "broadcast", "confirmed", "ambiguous", "failed-known"].includes(x.status as string)) return false;
  // A confirmed/broadcast receipt without a transaction is a claim, not a receipt.
  if ((x.status === "confirmed" || x.status === "broadcast") && !x.tx) return false;
  if (x.fingerprint !== null && (typeof x.fingerprint !== "string" || !/^[0-9a-f]{16}$/.test(x.fingerprint))) return false;
  if (x.reference !== null && x.fingerprint !== null) return false;
  if (typeof x.createdAt !== "number" || !Number.isFinite(x.createdAt) || x.createdAt <= 0) return false;
  if (typeof x.updatedAt !== "number" || !Number.isFinite(x.updatedAt) || x.updatedAt < x.createdAt) return false;
  return true;
}

type RawStore = { kind: "empty" | "ok"; entries: unknown[] } | { kind: "corrupt" };

function readRaw(store: KV, key: string): RawStore {
  let raw: string | null;
  try {
    raw = store.getItem(key);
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

function writeRaw(store: KV, key: string, entries: unknown[]): void {
  const text = JSON.stringify(entries);
  store.setItem(key, text);
  let back: string | null;
  try {
    back = store.getItem(key);
  } catch {
    back = null;
  }
  if (back !== text) throw new Error("Saved request records could not be verified on this device, so the change was not trusted.");
}

function writableEntries(store: KV, key: string): unknown[] {
  const raw = readRaw(store, key);
  if (raw.kind === "corrupt") throw new Error(REQUEST_STORE_CORRUPT_MESSAGE);
  return raw.entries;
}

export function readOutgoingRequests(store: KV): { kind: "empty" | "ok"; records: OutgoingRequest[] } | { kind: "corrupt" } {
  const raw = readRaw(store, REQUEST_OUTGOING_KEY);
  if (raw.kind === "corrupt") return raw;
  const seen = new Set<string>();
  const records: OutgoingRequest[] = [];
  for (const entry of raw.entries) {
    if (!validOutgoingRequest(entry) || seen.has(entry.reference)) continue;
    seen.add(entry.reference);
    records.push(entry);
  }
  return { kind: raw.kind, records };
}

/** Saves an outgoing request (newest first, capped per chain; oldest fall off). Throws on corrupt/quota. */
export function addOutgoingRequest(store: KV, rec: OutgoingRequest): void {
  if (!validOutgoingRequest(rec)) throw new Error("This request could not be saved on this device. Nothing was shared.");
  const entries = writableEntries(store, REQUEST_OUTGOING_KEY);
  const rest = entries.filter((e) => !(validOutgoingRequest(e) && e.reference === rec.reference));
  // Cap is per chain, so one chain's requests can never evict the other's
  // matching records; unknown entries are preserved verbatim (bounded).
  const seenPerChain = new Map<RequestChain, number>();
  const trusted = rest.filter(validOutgoingRequest).filter((e) => {
    const cap = e.chain === rec.chain ? REQUEST_OUTGOING_CAP - 1 : REQUEST_OUTGOING_CAP;
    const seen = seenPerChain.get(e.chain) ?? 0;
    if (seen >= cap) return false;
    seenPerChain.set(e.chain, seen + 1);
    return true;
  });
  // Unknown entries ride along verbatim but bounded, so a bloated store
  // cannot grow without limit on every write.
  const unknown = rest.filter((e) => !validOutgoingRequest(e)).slice(0, REQUEST_OUTGOING_CAP);
  writeRaw(store, REQUEST_OUTGOING_KEY, [rec, ...trusted, ...unknown]);
}

export function removeOutgoingRequest(store: KV, reference: string): void {
  const entries = writableEntries(store, REQUEST_OUTGOING_KEY);
  writeRaw(store, REQUEST_OUTGOING_KEY, entries.filter((e) => !(validOutgoingRequest(e) && e.reference === reference)));
}

export function readRequestReceipts(store: KV): { kind: "empty" | "ok"; records: RequestReceipt[] } | { kind: "corrupt" } {
  const raw = readRaw(store, REQUEST_RECEIPTS_KEY);
  if (raw.kind === "corrupt") return raw;
  const seen = new Set<string>();
  const records: RequestReceipt[] = [];
  for (const entry of raw.entries) {
    if (!validRequestReceipt(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    records.push(entry);
  }
  return { kind: raw.kind, records };
}

/** Throws when the receipt store is corrupt. Referenced payments call this before broadcast. */
export function assertReceiptStoreWritable(store: KV): void {
  if (readRaw(store, REQUEST_RECEIPTS_KEY).kind === "corrupt") throw new Error(REQUEST_STORE_CORRUPT_MESSAGE);
}

/**
 * Cap eviction keeps the records the guards and matching still need:
 * in-flight/ambiguous receipts first, then confirmed, and failed-known
 * (proved non-payments) fall off first. Within a class, newest wins;
 * the kept records stay newest-first. The cap is per chain, so one
 * chain's receipts can never evict the other's guard records.
 */
function capReceipts(records: RequestReceipt[], capForChain: (chain: RequestChain) => number): RequestReceipt[] {
  const rank = (r: RequestReceipt) => (r.status === "failed-known" ? 2 : r.status === "confirmed" ? 1 : 0);
  const keep = new Set<number>();
  for (const chain of ["solana", "ethereum", "bnb-chain", "bitcoin"] as const) {
    const inChain = records.map((r, i) => ({ r, i })).filter((x) => x.r.chain === chain);
    inChain.sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i);
    for (const x of inChain.slice(0, capForChain(chain))) keep.add(x.i);
  }
  return records.filter((_, i) => keep.has(i));
}

/** Deletes one payer receipt on this device. Corrupt store refuses, bytes preserved. */
export function removeRequestReceipt(store: KV, id: string): void {
  const entries = writableEntries(store, REQUEST_RECEIPTS_KEY);
  writeRaw(store, REQUEST_RECEIPTS_KEY, entries.filter((e) => !(validRequestReceipt(e) && e.id === id)));
}

/**
 * Deletes every active (guard-triggering) receipt for one reference, so
 * the delete copy can honestly say the already-paid warning goes away —
 * deleting only the newest of two active receipts would keep the guard.
 * Failed-known history and other references stay. Returns how many went.
 */
export function removeActiveReceiptsForReference(store: KV, reference: string): number {
  const entries = writableEntries(store, REQUEST_RECEIPTS_KEY);
  const kept = entries.filter(
    (e) => !(validRequestReceipt(e) && e.reference === reference && e.status !== "failed-known"),
  );
  writeRaw(store, REQUEST_RECEIPTS_KEY, kept);
  return entries.length - kept.length;
}

/**
 * Saves a prepared receipt before broadcast. A second active receipt for the
 * same reference in EITHER mode is refused unless the payer explicitly chose
 * pay-again (allowSecond) — the direct and seal-back doors pay the same
 * request, so a stale second tab sealing after a direct pay (or the reverse)
 * must refuse here, at write time, against fresh storage. Double-taps and
 * two tabs racing produce one prepared record or a named refusal, never two
 * payments quietly prepared. A failed-known receipt (proved non-payment)
 * never blocks a fresh attempt.
 */
export function addPreparedReceipt(store: KV, rec: RequestReceipt, opts: { allowSecond?: boolean } = {}): void {
  if (!validRequestReceipt(rec) || rec.status !== "prepared") throw new Error("This receipt could not be saved on this device.");
  const entries = writableEntries(store, REQUEST_RECEIPTS_KEY);
  const trusted = entries.filter(validRequestReceipt);
  if (trusted.some((r) => r.id === rec.id)) return; // idempotent retry of the same prepared record
  if (rec.reference && !opts.allowSecond) {
    const active = trusted.some(
      (r) => r.reference === rec.reference && r.status !== "failed-known",
    );
    if (active) throw new Error("A receipt for this request already exists on this device. Check it before paying again.");
  }
  const kept = capReceipts(trusted, (chain) => (chain === rec.chain ? REQUEST_RECEIPTS_CAP - 1 : REQUEST_RECEIPTS_CAP));
  const unknown = entries.filter((e) => !validRequestReceipt(e)).slice(0, REQUEST_RECEIPTS_CAP);
  writeRaw(store, REQUEST_RECEIPTS_KEY, [rec, ...kept, ...unknown]);
}

const RECEIPT_TRANSITIONS: Record<ReceiptStatus, ReceiptStatus[]> = {
  prepared: ["broadcast", "confirmed", "ambiguous", "failed-known"],
  broadcast: ["confirmed", "ambiguous", "failed-known"],
  ambiguous: ["confirmed", "failed-known"],
  confirmed: [],
  "failed-known": [],
};

/**
 * Moves a receipt to a new status on existing evidence only. Amount,
 * destination, reference and mode never change here — a mismatch with the
 * request can never be upgraded into a paid receipt by editing fields.
 */
export function updateReceiptStatus(
  store: KV,
  id: string,
  status: ReceiptStatus,
  patch: { tx?: string; nowMs?: number } = {},
): RequestReceipt | null {
  const entries = writableEntries(store, REQUEST_RECEIPTS_KEY);
  const at = entries.findIndex((e) => validRequestReceipt(e) && e.id === id);
  if (at < 0) return null;
  const current = entries[at] as RequestReceipt;
  if (current.status === status && (!patch.tx || requestTxEqual(current.chain, patch.tx, current.tx))) return current;
  // Same-status signature capture: a signature known before the status can
  // honestly move (signed bytes in hand, broadcast not yet accepted) is
  // recorded on the prepared/ambiguous receipt instead of being lost if the
  // tab closes. Status itself never moves without evidence.
  if (patch.tx !== undefined && !validChainTx(current.chain, patch.tx)) throw new Error("That transaction could not be saved on the receipt.");
  if (current.tx && patch.tx && !requestTxEqual(current.chain, current.tx, patch.tx)) {
    throw new Error("This receipt already names a different transaction.");
  }
  const captureOnly = current.status === status && Boolean(patch.tx) && !current.tx;
  if (!captureOnly && !RECEIPT_TRANSITIONS[current.status].includes(status)) {
    throw new Error(`A ${current.status} receipt cannot become ${status}.`);
  }
  const next: RequestReceipt = {
    ...current,
    status,
    tx: patch.tx ?? current.tx,
    updatedAt: Math.max(patch.nowMs ?? Date.now(), current.updatedAt),
  };
  if (!validRequestReceipt(next)) throw new Error("This receipt update could not be saved.");
  writeRaw(store, REQUEST_RECEIPTS_KEY, entries.map((e, i) => (i === at ? next : e)));
  return next;
}

/**
 * Captures the signed transaction hash on the prepared receipt BEFORE
 * broadcast (the signer's onSigned callback). A referenced payment whose
 * hash cannot be saved throws here, so the signer aborts before anything
 * is broadcast instead of landing a payment its receipt cannot pair. An
 * old no-reference link returns null and may proceed with a warning
 * (compatibility). Status stays prepared: signed is not broadcast.
 */
export function captureSignedReceiptTx(
  store: KV,
  rec: RequestReceipt,
  tx: string,
  opts: { referenced: boolean },
): RequestReceipt | null {
  try {
    const updated = updateReceiptStatus(store, rec.id, rec.status, { tx });
    if (!updated) throw new Error("That receipt is no longer saved on this device.");
    return updated;
  } catch (e) {
    if (opts.referenced) {
      throw new Error(
        "Your receipt could not save this payment's transaction on this device, so nothing was sent. " +
          (e instanceof Error ? e.message : ""),
      );
    }
    return null;
  }
}

/**
 * The receipt that may render under a made seal: same mode, same envelope,
 * same reference. A stale receipt from an earlier attempt (or a seal that
 * prepared no receipt) never renders under a later link.
 */
export function receiptForSeal(
  receipt: RequestReceipt | null,
  envelope: string,
  reference: string | null,
): RequestReceipt | null {
  if (!receipt || receipt.mode !== "seal" || receipt.reference !== reference) return null;
  return requestAddressEqual(receipt.chain, receipt.envelope, envelope) ? receipt : null;
}

/** The receipt that may render under a direct payment: same mode, same tx, same reference. */
export function receiptForDirect(
  receipt: RequestReceipt | null,
  tx: string,
  reference: string | null,
): RequestReceipt | null {
  if (!receipt || receipt.mode !== "direct" || receipt.reference !== reference) return null;
  return requestTxEqual(receipt.chain, receipt.tx, tx) ? receipt : null;
}

/** Receipts that should trigger the already-paid guard for a reference. */
export function activeReceiptsFor(records: RequestReceipt[], reference: string): RequestReceipt[] {
  return records.filter((r) => r.reference === reference && r.status !== "failed-known");
}

/**
 * Warn-only fingerprint for old no-reference links: same chain, asset,
 * amount, address, handle and note. Not a security hash — it only decides
 * whether to warn "you may have paid this before" on this device.
 */
export function oldRequestFingerprint(fields: {
  chain?: RequestChain;
  asset: string;
  amount: string;
  address: string | null;
  handle: string | null;
  note: string | null;
}): string {
  const chain = fields.chain ?? "solana";
  const rawAddress = fields.address ?? "";
  const address = isEvmChain(chain) || (chain === "bitcoin" && /^bc1/i.test(rawAddress))
    ? rawAddress.toLowerCase() : rawAddress;
  const text = [chain, fields.asset, fields.amount, address, fields.handle ?? "", fields.note ?? ""].join("|");
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

/** Unique receipt id from secure randomness; fails closed like minting. */
export function newReceiptId(randomBytes: RandomBytes = secureRandomBytes): string {
  const bytes = randomBytes(12);
  if (!bytes || bytes.length !== 12) throw new Error("Secure randomness failed, so no receipt was made.");
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// Mint-on-share snapshot
// ---------------------------------------------------------------------------

export type MintedRequest = { snapshot: string; reference: string; expiresAt: number };

/** Frozen field snapshot: any field change is a different snapshot and forces a new reference. */
export function requestSnapshotKey(fields: {
  asset: string;
  amount: string;
  handle: string | null;
  note: string | null;
  address: string | null;
}): string {
  return JSON.stringify([fields.asset, fields.amount, fields.handle, fields.note, fields.address]);
}

/**
 * Mint once per snapshot. Same fields reuse the minted reference (copy then
 * post share the same link); changed fields regenerate. A collision with a
 * saved outgoing reference regenerates instead of reusing someone's pairing.
 */
export function ensureMintedRequest(
  existing: MintedRequest | null,
  fields: { asset: WiredRequestAsset; amount: string; handle: string | null; note: string | null; address: string | null },
  opts: { nowMs: number; takenReferences: ReadonlySet<string>; randomBytes?: RandomBytes },
): MintedRequest {
  const snapshot = requestSnapshotKey(fields);
  if (existing && existing.snapshot === snapshot) return existing;
  for (let attempt = 0; attempt < 8; attempt++) {
    const reference = mintRequestReference(fields.asset, opts.randomBytes);
    if (!opts.takenReferences.has(reference)) {
      return { snapshot, reference, expiresAt: requestExpiresAt(opts.nowMs) };
    }
  }
  throw new Error("A fresh request reference could not be made. Nothing was shared.");
}

// ---------------------------------------------------------------------------
// Plain-text receipt export + paste-a-receipt matching
// ---------------------------------------------------------------------------

export type ReceiptTextFields = {
  reference: string | null;
  chain: RequestChain;
  asset: WiredRequestAsset;
  amount: string;
  mode: RequestMode;
  from: string | null;
  to: string | null;
  envelope: string | null;
  tx: string | null;
  status: ReceiptStatus;
  timeMs: number;
};

/**
 * Exportable receipt: public facts only. Never the note, the full request
 * URL, a claim link, a secret, or a backup code. Practice receipts are
 * watermarked on every line and can never parse as real.
 */
export function formatReceiptText(fields: ReceiptTextFields, opts: { practice?: boolean } = {}): string {
  const lines = [
    "SolPortal request receipt",
    `Reference: ${fields.reference ?? "none (old request link)"}`,
    `Chain: ${fields.chain === "ethereum" ? "Ethereum" : fields.chain === "bnb-chain" ? "BNB Chain" : fields.chain === "bitcoin" ? "Bitcoin" : "Solana"}`,
    `Amount: ${fields.amount} ${fields.asset}`,
    `Mode: ${fields.mode === "direct" ? "direct pay" : "sealed claim link"}`,
    `From: ${fields.from ?? "not recorded"}`,
    fields.mode === "direct" ? `To: ${fields.to ?? "not recorded"}` : `Envelope: ${fields.envelope ?? "not recorded"}`,
    `Transaction: ${fields.tx ?? "not recorded yet"}`,
    `Status: ${fields.status}`,
    `Time: ${new Date(fields.timeMs).toISOString()}`,
    "Check the transaction before trusting this receipt. It pairs a payment with a request; it is not proof by itself.",
  ];
  return opts.practice ? lines.map((l) => `PRACTICE ${l}`).join("\n") : lines.join("\n");
}

export function receiptTextFields(rec: RequestReceipt): ReceiptTextFields {
  return {
    reference: rec.reference,
    chain: rec.chain,
    asset: rec.asset,
    amount: rec.amount,
    mode: rec.mode,
    from: rec.from,
    to: rec.to,
    envelope: rec.envelope,
    tx: rec.tx,
    status: rec.status,
    timeMs: rec.updatedAt,
  };
}

const RECEIPT_LABELS = ["Reference", "Chain", "Amount", "Mode", "From", "To", "Envelope", "Transaction", "Status", "Time"] as const;

/** Strict parse of an exported receipt. Anything extra, missing, or secret-shaped refuses whole. */
export function parseReceiptText(text: string | null | undefined): ReceiptTextFields | null {
  if (typeof text !== "string" || text.length > 4000) return null;
  if (/practice/i.test(text)) return null; // simulated receipts never parse as real
  if (/#(?:claim|request)|https?:\/\/|c1[md][1-9A-HJ-NP-Za-km-z]{30,}|[ebx]1m[A-Za-z0-9_-]{43}|SP[ENT]1-[0-9A-HJKMNP-TV-Z-]{20,}/.test(text)) return null;
  const lines = text.replace(/\r\n/g, "\n").trim().split("\n").map((l) => l.trim());
  if (lines.length !== 11 || lines[0] !== "SolPortal request receipt") return null;
  if (!lines[10]!.startsWith("Check the transaction")) return null;
  const values = new Map<string, string>();
  for (const line of lines.slice(1, 10)) {
    const at = line.indexOf(": ");
    if (at < 0) return null;
    const label = line.slice(0, at);
    if (!(RECEIPT_LABELS as readonly string[]).includes(label) || values.has(label)) return null;
    values.set(label, line.slice(at + 2).trim());
  }
  const chainRaw = values.get("Chain");
  const chain: RequestChain | null = chainRaw === "Solana" ? "solana" : chainRaw === "Ethereum" ? "ethereum" : chainRaw === "BNB Chain" ? "bnb-chain" : chainRaw === "Bitcoin" ? "bitcoin" : null;
  if (!chain) return null;
  const amountMatch = /^(\S+) (SOL|USDC|ETH|BNB|BTC|BONK|PUMP)$/.exec(values.get("Amount") ?? "");
  if (!amountMatch || !validAmount(amountMatch[2]!, amountMatch[1])) return null;
  const asset = amountMatch[2] as WiredRequestAsset;
  if (!chainAssetOk(chain, asset)) return null;
  const refRaw = values.get("Reference") ?? "";
  const reference = refRaw === "none (old request link)" ? null : refRaw;
  if (reference !== null && !parseRequestReference(reference, asset)) return null;
  const modeRaw = values.get("Mode");
  const mode: RequestMode | null = modeRaw === "direct pay" ? "direct" : modeRaw === "sealed claim link" ? "seal" : null;
  if (!mode) return null;
  if (mode === "direct" && (asset === "USDC" || asset === "BONK" || asset === "PUMP")) return null;
  const addr = (v: string | undefined): string | null | "invalid" =>
    v === "not recorded" ? null : v && validChainAddress(chain, v) ? v : "invalid";
  const from = addr(values.get("From"));
  const to = mode === "direct" ? addr(values.get("To")) : null;
  const envelope = mode === "seal" ? addr(values.get("Envelope")) : null;
  if (from === "invalid" || to === "invalid" || envelope === "invalid") return null;
  if (mode === "direct" && (values.has("Envelope") || !to)) return null;
  if (mode === "seal" && (values.has("To") || !envelope)) return null;
  const txRaw = values.get("Transaction") ?? "";
  const tx = txRaw === "not recorded yet" ? null : txRaw;
  if (tx !== null && !validChainTx(chain, tx)) return null;
  const status = values.get("Status") as ReceiptStatus;
  if (!["prepared", "broadcast", "confirmed", "ambiguous", "failed-known"].includes(status)) return null;
  if ((status === "confirmed" || status === "broadcast") && !tx) return null;
  const timeMs = Date.parse(values.get("Time") ?? "");
  if (!Number.isFinite(timeMs) || timeMs <= 0) return null;
  return { reference, chain, asset, amount: amountMatch[1]!, mode, from, to, envelope, tx, status, timeMs };
}

export type ReceiptMatch =
  | { kind: "matches"; outgoing: OutgoingRequest; status: "broadcast" | "confirmed" }
  | { kind: "prepared"; outgoing: OutgoingRequest }
  | { kind: "ambiguous"; outgoing: OutgoingRequest }
  | { kind: "failed-known"; outgoing: OutgoingRequest }
  | { kind: "no-saved" }
  | { kind: "fields-mismatch"; outgoing: OutgoingRequest }
  | { kind: "unreadable" };

/**
 * Matches a pasted receipt against saved outgoing requests. Honest states
 * only: "matches your saved request — check the transaction", never
 * "verified paid" (the text can be forged by anyone holding the link).
 */
export function matchReceiptText(text: string | null | undefined, outgoing: OutgoingRequest[]): ReceiptMatch {
  const parsed = parseReceiptText(text);
  if (!parsed) return { kind: "unreadable" };
  if (!parsed.reference) return { kind: "no-saved" };
  const saved = outgoing.find((o) => o.reference === parsed.reference);
  if (!saved) return { kind: "no-saved" };
  // A direct-offered request may still be paid by sealing back (the payer
  // screen offers both doors), so either door matches when the destination
  // agrees. A seal-only request has no address to pay directly.
  const destinationOk = saved.mode === "direct"
    ? (parsed.mode === "direct" && requestAddressEqual(saved.chain, parsed.to, saved.address)) || (parsed.mode === "seal" && parsed.envelope !== null)
    : parsed.mode === "seal" && parsed.envelope !== null;
  const fieldsOk = saved.chain === parsed.chain && saved.asset === parsed.asset && saved.amount === parsed.amount && destinationOk;
  if (!fieldsOk) return { kind: "fields-mismatch", outgoing: saved };
  // Status-blind matching was a review Medium: a prepared or failed-known
  // receipt is not a payment. Only broadcast/confirmed with a transaction
  // matches; every other status is its own named non-match state.
  if ((parsed.status === "broadcast" || parsed.status === "confirmed") && parsed.tx) {
    // Broadcast-accepted is not confirmed (Bitcoin especially): the
    // status rides along so match wording can never blur the two.
    return { kind: "matches", outgoing: saved, status: parsed.status };
  }
  return { kind: parsed.status as "prepared" | "ambiguous" | "failed-known", outgoing: saved };
}

// ---------------------------------------------------------------------------
// Door guard, failure classification, seal reconcile, minted usability
// ---------------------------------------------------------------------------

export type RequestDoorGuard = {
  payerReceipts: RequestReceipt[];
  alreadyPaidGuard: boolean;
  expiredGuard: boolean;
  doorsBlocked: boolean;
};

/**
 * Already-paid + expired door guard. The payer's own receipt exempts the
 * guard ONLY while that payment attempt is in flight; the moment the
 * attempt ends (paid, ambiguous, back, make-another) the guard re-arms.
 * A pay-again or expired acknowledgement is consumed when the next receipt
 * is prepared, so one acknowledgement authorizes exactly one payment.
 */
export function requestDoorGuard(input: {
  receipts: RequestReceipt[];
  reference: string | null;
  expired: boolean;
  payAgainAck: boolean;
  expiredAck: boolean;
  attemptInFlight: boolean;
  attemptReceiptId: string | null;
}): RequestDoorGuard {
  const payerReceipts = input.reference ? activeReceiptsFor(input.receipts, input.reference) : [];
  const inFlightOwn = input.attemptInFlight && Boolean(input.attemptReceiptId) &&
    payerReceipts.some((r) => r.id === input.attemptReceiptId);
  const alreadyPaidGuard = payerReceipts.length > 0 && !input.payAgainAck && !inFlightOwn;
  const expiredGuard = Boolean(input.reference) && input.expired && !input.expiredAck && !inFlightOwn;
  return { payerReceipts, alreadyPaidGuard, expiredGuard, doorsBlocked: alreadyPaidGuard || expiredGuard };
}

/**
 * Where a payment attempt stopped, structurally — never inferred from
 * error text (a wallet error saying "rejected" can still have landed).
 * - pre-broadcast: nothing was signed or handed to the network.
 * - signing-only: an outside wallet was asked to SIGN only and no signed
 *   bytes were ever broadcast by us; the attempt provably did not pay.
 * - broadcast-unknown: a wallet/network send was started and its outcome
 *   is unknown.
 * - sent: a signature is known; landing/verification is unresolved.
 */
export type ReceiptAttemptStage = "pre-broadcast" | "signing-only" | "broadcast-unknown" | "sent";

/** failed-known only on proof of non-broadcast; anything else is ambiguous. */
export function receiptFailureStatus(
  stage: ReceiptAttemptStage,
  sentTx: string | null,
): { status: "failed-known" | "ambiguous"; tx?: string } {
  if (stage === "pre-broadcast" || stage === "signing-only") {
    return sentTx ? { status: "failed-known", tx: sentTx } : { status: "failed-known" };
  }
  return sentTx ? { status: "ambiguous", tx: sentTx } : { status: "ambiguous" };
}

export type ClaimFundingEvidence = {
  id: string;
  claimAddress?: string;
  funding?: string;
  fundingSignature?: string | null;
};

/**
 * Reconciles seal-back receipts from their claim records on load: a receipt
 * left prepared/ambiguous (or misclassified failed-known by an older build)
 * by a closed tab or a verify failure upgrades to
 * confirmed only when its own claim record carries the confirmed funding
 * signature for the same envelope. Anything else is left exactly as is.
 * Returns how many receipts changed. Throws on a corrupt receipt store
 * (caller reads that as corrupt, never as empty).
 */
export function reconcileSealReceipts(store: KV, claims: ClaimFundingEvidence[], nowMs: number = Date.now()): number {
  const entries = writableEntries(store, REQUEST_RECEIPTS_KEY);
  const byId = new Map(claims.map((c) => [c.id, c]));
  let changed = 0;
  const next = entries.map((entry) => {
    if (!validRequestReceipt(entry) || entry.chain !== "solana" || entry.mode !== "seal" || entry.status === "confirmed" || !entry.claimRecordId) return entry;
    const claim = byId.get(entry.claimRecordId);
    if (!claim || (claim.claimAddress && claim.claimAddress !== entry.envelope)) return entry;
    const sig = claim.fundingSignature ?? null;
    if (!sig || !SOLANA_TX_RE.test(sig)) return entry;
    if (entry.tx && entry.tx !== sig) return entry;
    changed++;
    return { ...entry, status: "confirmed" as const, tx: sig, updatedAt: Math.max(nowMs, entry.updatedAt) };
  });
  if (changed) writeRaw(store, REQUEST_RECEIPTS_KEY, next);
  return changed;
}

/**
 * A minted reference is shareable only while its outgoing record is still
 * saved on this device and unexpired. After a delete or past expiry the
 * next share tap must mint fresh — sharing the old link would promise
 * receipt matching the device can no longer do.
 */
export function mintedRequestUsable(
  minted: MintedRequest | null,
  fields: { asset: string; amount: string; handle: string | null; note: string | null; address: string | null },
  outgoing: OutgoingRequest[],
  nowMs: number,
): boolean {
  return Boolean(minted) && minted!.snapshot === requestSnapshotKey(fields) &&
    nowMs <= minted!.expiresAt && outgoing.some((o) => o.reference === minted!.reference);
}

/**
 * Adopts a saved outgoing request as the minted snapshot when the form
 * fields match it exactly and it is unexpired — after a reload, retyping
 * the same request shares the same reference instead of minting a second
 * outgoing record for one ask. A changed field, a deleted record, or an
 * expired record adopts nothing and the next tap mints fresh.
 */
export function mintedFromOutgoing(
  outgoing: OutgoingRequest[],
  fields: { asset: WiredRequestAsset; amount: string; handle: string | null; note: string | null; address: string | null },
  nowMs: number,
): MintedRequest | null {
  const chain: RequestChain = fields.asset === "ETH" ? "ethereum" : fields.asset === "BNB" ? "bnb-chain" : fields.asset === "BTC" ? "bitcoin" : "solana";
  const found = outgoing.find((o) =>
    o.chain === chain && o.asset === fields.asset && o.amount === fields.amount &&
    o.handle === fields.handle && o.note === fields.note &&
    (o.address === null && fields.address === null
      ? true
      : requestAddressEqual(chain, o.address, fields.address)) &&
    nowMs <= o.expiresAt);
  if (!found) return null;
  return { snapshot: requestSnapshotKey(fields), reference: found.reference, expiresAt: found.expiresAt };
}

export type EthClaimFundingEvidence = {
  id: string;
  funding?: string;
  envelopeHash?: string;
};

/**
 * ETH/BNB twin of reconcileSealReceipts. The envelope hash alone proves
 * nothing here — it is saved from the signed legs BEFORE broadcast for
 * resume — so a receipt upgrades only when its own claim record says
 * funding "confirmed" (both legs landed) with that envelope hash. The
 * chain is bound exactly: an Ethereum claim record can never reconcile a
 * BNB Chain receipt or the reverse, even though the address format and
 * the envelope could coincide.
 */
function reconcileEvmSealReceipts(
  store: KV, chain: "ethereum" | "bnb-chain", claims: EthClaimFundingEvidence[], nowMs: number,
): number {
  const entries = writableEntries(store, REQUEST_RECEIPTS_KEY);
  const byId = new Map(claims.map((c) => [c.id.toLowerCase(), c]));
  let changed = 0;
  const next = entries.map((entry) => {
    if (!validRequestReceipt(entry) || entry.chain !== chain || entry.mode !== "seal" || entry.status === "confirmed" || !entry.claimRecordId) return entry;
    const claim = byId.get(entry.claimRecordId.toLowerCase());
    if (!claim || claim.funding !== "confirmed") return entry;
    if (!requestAddressEqual(chain, claim.id, entry.envelope)) return entry;
    const hash = claim.envelopeHash ?? null;
    if (!hash || !ETH_TX_RE.test(hash)) return entry;
    if (entry.tx && entry.tx.toLowerCase() !== hash.toLowerCase()) return entry;
    changed++;
    return { ...entry, status: "confirmed" as const, tx: hash, updatedAt: Math.max(nowMs, entry.updatedAt) };
  });
  if (changed) writeRaw(store, REQUEST_RECEIPTS_KEY, next);
  return changed;
}

export function reconcileEthSealReceipts(store: KV, claims: EthClaimFundingEvidence[], nowMs: number = Date.now()): number {
  return reconcileEvmSealReceipts(store, "ethereum", claims, nowMs);
}

export function reconcileBnbSealReceipts(store: KV, claims: EthClaimFundingEvidence[], nowMs: number = Date.now()): number {
  return reconcileEvmSealReceipts(store, "bnb-chain", claims, nowMs);
}

export type BtcClaimFundingEvidence = {
  id: string;
  funding?: string;
  fundingTxid?: string;
};

/**
 * BTC twin of reconcileSealReceipts. Broadcast-accepted is NOT
 * confirmed on Bitcoin, so a receipt upgrades only when its own claim
 * record says funding "confirmed" (two-source confirmed read) with
 * that funding txid. A funding "broadcast" record, a pending record,
 * or another chain's record never moves a BTC receipt. Returns how
 * many receipts changed.
 */
export function reconcileBtcSealReceipts(store: KV, claims: BtcClaimFundingEvidence[], nowMs: number = Date.now()): number {
  const entries = writableEntries(store, REQUEST_RECEIPTS_KEY);
  const byId = new Map(claims.map((c) => [c.id.toLowerCase(), c]));
  let changed = 0;
  const next = entries.map((entry) => {
    if (!validRequestReceipt(entry) || entry.chain !== "bitcoin" || entry.mode !== "seal" || entry.status === "confirmed" || !entry.claimRecordId) return entry;
    const claim = byId.get(entry.claimRecordId.toLowerCase());
    if (!claim || claim.funding !== "confirmed") return entry;
    if (!requestAddressEqual("bitcoin", claim.id, entry.envelope)) return entry;
    const txid = claim.fundingTxid ?? null;
    if (!txid || !BTC_TX_RE.test(txid)) return entry;
    if (entry.tx && entry.tx !== txid) return entry;
    changed++;
    return { ...entry, status: "confirmed" as const, tx: txid, updatedAt: Math.max(nowMs, entry.updatedAt) };
  });
  if (changed) writeRaw(store, REQUEST_RECEIPTS_KEY, next);
  return changed;
}

/** Simulated Practice reference + receipt text. Watermarked; never stored as real. */
export function practiceReceiptText(amount: string, asset: WiredRequestAsset, nowMs: number, randomBytes?: RandomBytes): string {
  return formatReceiptText(
    {
      reference: mintRequestReference(asset, randomBytes),
      chain: asset === "ETH" ? "ethereum" : asset === "BNB" ? "bnb-chain" : asset === "BTC" ? "bitcoin" : "solana",
      asset,
      amount,
      mode: "seal",
      from: null,
      to: null,
      // bc1q… shape only; Practice text is watermarked and parse-refused.
      envelope: asset === "ETH" || asset === "BNB" ? "0x1111111111111111111111111111111111111111"
        : asset === "BTC" ? "bc1q11111111111111111111111111111111111111" : "11111111111111111111111111111112",
      tx: null,
      status: "confirmed",
      timeMs: nowMs,
    },
    { practice: true },
  );
}
