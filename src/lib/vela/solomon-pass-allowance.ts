// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * Solomon Pass Tier 1 allowance ledger — pure rules (Phase 2, devnet/design).
 *
 * Locked with Joe 2026-12-25: Tier 1 gets 1 free reclaim every month, usage
 * is tracked by NFT mint (never by wallet, so moving a pass never resets a
 * cap), and monthly caps reset on the 1st of the calendar month (UTC).
 * "1 free reclaim" is exact here: one reclaim transaction batch of at most
 * 10 accounts (the Incinerator per-transaction max) whose normal fee is at
 * most MAX_FEE_WAIVED_LAMPORTS. A batch whose fee is above the cap is not
 * partly waived — it simply pays the normal fee.
 *
 * Fail closed means the normal fee, never a blocked reclaim: every refusal,
 * outage, expiry or malformed input in this module resolves to
 * { waiveFee: false, blockReclaim: false }. The reclaim always proceeds;
 * only the waiver is at stake.
 *
 * This module is unwired by design. Nothing here touches Incinerator fee
 * logic, signing, caps, or any route. The server store lives in
 * solomon-pass-allowance.server.ts and stays gated off (see there) until a
 * separate wiring PR proves holder verification plus reserve/commit/release
 * around a real reclaim. The fee waiver is UI-honest, not cryptographic
 * enforcement: a modified client can always skip a voluntary fee, and no
 * copy may imply otherwise.
 */

/** Free reclaim transactions per mint per UTC calendar month (Tier 1). */
export const TIER1_FREE_RECLAIMS_PER_MONTH = 1;

/** Accounts in the one free batch: the Incinerator per-transaction max. */
export const MAX_ACCOUNTS_PER_FREE_RECLAIM = 10;

/**
 * Largest normal fee (lamports) one reservation may waive: 0.0005 SOL.
 * Ten typical rent-exempt closes reclaim ~0.0204 SOL, whose 2% fee is
 * ~408,000 lamports, so the cap covers a full honest batch with headroom
 * while bounding what one reservation can ever be worth. A quoted fee
 * above the cap pays the normal fee in full (never a partial waiver).
 */
export const MAX_FEE_WAIVED_LAMPORTS = 500_000;

/** How long a reservation holds the month's slot before it can be replaced. */
export const RESERVATION_TTL_MS = 15 * 60_000;

/** Signed-message clock tolerance for reserve/commit/release requests. */
export const ALLOWANCE_CLOCK_SKEW_MS = 60_000;

/** Committed/reserved keys outlive their month by this long, then expire. */
export const ALLOWANCE_KEY_GRACE_MS = 48 * 3600_000;

export type AllowanceAction = "reserve" | "commit" | "release";

/**
 * Every outcome the ledger can report. Only "reserved" (and its idempotent
 * twin "already_reserved_same") may waive a fee; everything else charges
 * the normal fee and lets the reclaim proceed.
 */
export type AllowanceCode =
  | "reserved"
  | "already_reserved_same"
  | "reserved_replaced_expired"
  | "committed"
  | "already_committed_same"
  | "released"
  | "active_other"
  | "used"
  | "mismatch"
  | "not_found"
  | "invalid"
  | "unavailable"
  | "gated_off";

export type AllowanceDecision = {
  code: AllowanceCode;
  /** True only when this exact reservation holds the month's free slot. */
  waiveFee: boolean;
  /** Always false: the ledger can refuse a waiver, never a reclaim. */
  blockReclaim: false;
  month: string;
};

/** The one fee rule: waive only on a held reservation, otherwise normal fee. */
export function allowanceDecision(code: AllowanceCode, month: string): AllowanceDecision {
  return {
    code,
    waiveFee: code === "reserved" || code === "already_reserved_same" || code === "reserved_replaced_expired",
    blockReclaim: false,
    month,
  };
}

/** UTC calendar month "YYYY-MM" containing `nowMs`; the cap resets on the 1st UTC. */
export function allowanceMonth(nowMs: number): string {
  const d = new Date(nowMs);
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${d.getUTCFullYear()}-${month}`;
}

export function isAllowanceMonth(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** Previous UTC month, for commit/release of a reservation made before midnight on the 1st. */
export function previousAllowanceMonth(month: string): string {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  return mon === 1 ? `${year - 1}-12` : `${year}-${String(mon - 1).padStart(2, "0")}`;
}

/** Redis key for one mint's allowance in one month. Mint-keyed, never wallet-keyed. */
export function allowanceKey(mint: string, month: string): string {
  return `sp:allow:v1:${mint}:${month}`;
}

/** Seconds until the month ends (UTC) plus the grace window; always >= 60. */
export function allowanceKeyTtlSec(month: string, nowMs: number): number {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  const monthEndMs = Date.UTC(mon === 12 ? year + 1 : year, mon === 12 ? 0 : mon, 1);
  return Math.max(60, Math.ceil((monthEndMs + ALLOWANCE_KEY_GRACE_MS - nowMs) / 1000));
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Decode base58, or null on any non-alphabet character / empty input. */
export function base58Decode(value: string): Uint8Array | null {
  if (!value || value.length > 128) return null;
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros += 1;
  const bytes: number[] = [];
  for (let i = zeros; i < value.length; i += 1) {
    const digit = BASE58_ALPHABET.indexOf(value[i]!);
    if (digit < 0) return null;
    let carry = digit;
    for (let j = 0; j < bytes.length; j += 1) {
      carry += bytes[j]! * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i += 1) out[zeros + i] = bytes[bytes.length - 1 - i]!;
  return out;
}

/** Encode bytes as base58 (canonical form). */
export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i += 1) {
    let carry = bytes[i]!;
    for (let j = 0; j < digits.length; j += 1) {
      carry += digits[j]! * 256;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i -= 1) out += BASE58_ALPHABET[digits[i]!];
  return out;
}

/**
 * A Solana public key / mint in canonical base58: decodes to exactly 32
 * bytes and re-encodes to the identical string, so padded or aliased
 * spellings of the same key cannot mint a second ledger key.
 */
export function isCanonicalPubkey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const decoded = base58Decode(value);
  return decoded !== null && decoded.length === 32 && base58Encode(decoded) === value;
}

/** A transaction signature in canonical base58 (64 bytes), when one is supplied. */
export function isCanonicalSignature(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const decoded = base58Decode(value);
  return decoded !== null && decoded.length === 64 && base58Encode(decoded) === value;
}

/** Client-generated reservation id: the replay nonce for one signed request. */
export function isReservationId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(value);
}

export type AllowanceRequest = {
  action: AllowanceAction;
  /** NFT mint the allowance is keyed by. Public, so never sufficient alone. */
  mint: string;
  /** Wallet claiming to hold the mint; must sign the canonical message. */
  wallet: string;
  month: string;
  reservationId: string;
  /** Accounts in the reclaim batch (reserve only; 1..10). */
  accounts?: number;
  /** Exact normal fee being waived, lamports (reserve only; 1..cap). */
  feeLamports?: number;
  /** Reservation expiry, ms epoch (reserve only). */
  expiresAtMs?: number;
  /** Landed reclaim transaction signature (commit only, optional). */
  txSignature?: string;
  /** Base58 ed25519 signature by `wallet` over allowanceMessage(request). */
  signature: string;
  /**
   * When the wiring route verified on-chain that `wallet` holds `mint`.
   * Required so a route cannot forget the holder check and still compile;
   * must be fresh (see validateAllowanceRequest). Server-side attestation,
   * deliberately not part of the signed message.
   */
  holderVerifiedAtMs: number;
};

/**
 * The exact human-readable text the holding wallet signs. The server
 * rebuilds this from parsed fields and verifies against the rebuild —
 * a client-supplied message string is never trusted. Domain-separated and
 * plainly not transaction-shaped, so signMessage guards stay satisfied.
 * Binding mint + wallet + month + reservation id is what stops griefing:
 * knowing a public mint address lets nobody reserve, commit, or release
 * its allowance without the holding wallet's signature.
 */
export function allowanceMessage(req: Omit<AllowanceRequest, "signature" | "holderVerifiedAtMs">): string {
  const lines = [
    "SolPortal Solomon Pass allowance v1",
    `Action: ${req.action}`,
    `Mint: ${req.mint}`,
    `Wallet: ${req.wallet}`,
    `Month: ${req.month}`,
    `Reservation: ${req.reservationId}`,
  ];
  if (req.action === "reserve") {
    lines.push(`Accounts: ${req.accounts}`);
    lines.push(`Fee waived lamports: ${req.feeLamports}`);
    lines.push(`Expires: ${new Date(req.expiresAtMs ?? 0).toISOString()}`);
  }
  if (req.action === "commit" && req.txSignature) lines.push(`Transaction: ${req.txSignature}`);
  return lines.join("\n");
}

/**
 * Structural + timing validation shared by every store. Returns a refusal
 * code or null. Reserve is current-month only; commit/release may also
 * name the previous month so a reservation made just before midnight UTC
 * on the 1st can still settle. Signature verification is the server
 * store's job (it needs node:crypto); holder verification (the wallet
 * really holds this mint on-chain) is the future wiring route's job and
 * must happen before any store call.
 */
export function validateAllowanceRequest(req: AllowanceRequest, nowMs: number): AllowanceCode | null {
  if (!req || typeof req !== "object") return "invalid";
  if (req.action !== "reserve" && req.action !== "commit" && req.action !== "release") return "invalid";
  if (!isCanonicalPubkey(req.mint) || !isCanonicalPubkey(req.wallet)) return "invalid";
  if (!isAllowanceMonth(req.month) || !isReservationId(req.reservationId)) return "invalid";
  if (!isCanonicalSignature(req.signature)) return "invalid";
  if (!Number.isFinite(req.holderVerifiedAtMs)) return "invalid";
  if (req.holderVerifiedAtMs < nowMs - 5 * 60_000 || req.holderVerifiedAtMs > nowMs + ALLOWANCE_CLOCK_SKEW_MS) {
    return "invalid";
  }
  const current = allowanceMonth(nowMs);
  if (req.action === "reserve") {
    if (req.month !== current) return "invalid";
    if (!Number.isInteger(req.accounts) || req.accounts! < 1 || req.accounts! > MAX_ACCOUNTS_PER_FREE_RECLAIM) {
      return "invalid";
    }
    if (!Number.isInteger(req.feeLamports) || req.feeLamports! < 1 || req.feeLamports! > MAX_FEE_WAIVED_LAMPORTS) {
      return "invalid";
    }
    if (!Number.isFinite(req.expiresAtMs)) return "invalid";
    // The signed expiry must be in the near future: a replayed reserve
    // message dies with its expiry, and nobody can pre-sign a far-future
    // reservation that squats a later slot.
    if (req.expiresAtMs! < nowMs - ALLOWANCE_CLOCK_SKEW_MS) return "invalid";
    if (req.expiresAtMs! > nowMs + RESERVATION_TTL_MS + ALLOWANCE_CLOCK_SKEW_MS) return "invalid";
  } else {
    if (req.month !== current && req.month !== previousAllowanceMonth(current)) return "invalid";
    if (req.action === "commit" && req.txSignature !== undefined && !isCanonicalSignature(req.txSignature)) {
      return "invalid";
    }
  }
  return null;
}

/**
 * Stored ledger state for one mint+month. Serialised pipe-delimited in
 * Redis; every field is validated to exclude "|" before it can be stored.
 */
export type AllowanceState =
  | { kind: "reserved"; reservationId: string; wallet: string; expiresAtMs: number; feeLamports: number; accounts: number }
  | { kind: "committed"; reservationId: string; wallet: string; txSignature: string; committedAtMs: number };

export function serializeAllowanceState(state: AllowanceState): string {
  return state.kind === "reserved"
    ? `r|${state.reservationId}|${state.wallet}|${state.expiresAtMs}|${state.feeLamports}|${state.accounts}`
    : `c|${state.reservationId}|${state.wallet}|${state.txSignature}|${state.committedAtMs}`;
}

export function parseAllowanceState(raw: unknown): AllowanceState | null {
  if (typeof raw !== "string") return null;
  const parts = raw.split("|");
  if (parts[0] === "r" && parts.length === 6) {
    const expiresAtMs = Number(parts[3]);
    const feeLamports = Number(parts[4]);
    const accounts = Number(parts[5]);
    if (!isReservationId(parts[1]) || !isCanonicalPubkey(parts[2])) return null;
    if (!Number.isFinite(expiresAtMs) || !Number.isInteger(feeLamports) || !Number.isInteger(accounts)) return null;
    return { kind: "reserved", reservationId: parts[1]!, wallet: parts[2]!, expiresAtMs, feeLamports, accounts };
  }
  if (parts[0] === "c" && parts.length === 5) {
    const committedAtMs = Number(parts[4]);
    if (!isReservationId(parts[1]) || !isCanonicalPubkey(parts[2])) return null;
    if (parts[3] !== "" && !isCanonicalSignature(parts[3])) return null;
    if (!Number.isFinite(committedAtMs)) return null;
    return { kind: "committed", reservationId: parts[1]!, wallet: parts[2]!, txSignature: parts[3]!, committedAtMs };
  }
  return null;
}

export type AllowanceTransition = { code: AllowanceCode; next: AllowanceState | null };

/**
 * The whole state machine as one pure transition. The Redis Lua script in
 * the server store mirrors this exactly and runs it atomically on the
 * single mint+month key, which is what makes concurrent reserves safe:
 * exactly one racer can observe "absent" and take the slot.
 *
 * Rules worth naming:
 * - Re-reserving with the same id + wallet is idempotent (safe retry) and
 *   may renew an expired hold only with a fresh signed expiry.
 * - An expired reservation held by someone else may be replaced; the old
 *   holder's later commit then mismatches, so wiring must re-check the
 *   reservation is still held before broadcasting a fee-free reclaim.
 * - Commit from absent succeeds (signed by the holding wallet): if a
 *   reservation expired and was evicted after the fee-free reclaim landed,
 *   marking the month used is what prevents a second free reclaim.
 * - Release can never un-commit. A used month stays used.
 */
export function allowanceTransition(
  state: AllowanceState | null,
  req: Pick<AllowanceRequest, "action" | "wallet" | "reservationId" | "accounts" | "feeLamports" | "expiresAtMs" | "txSignature">,
  nowMs: number,
): AllowanceTransition {
  const sameHolder = state !== null && state.reservationId === req.reservationId && state.wallet === req.wallet;
  if (req.action === "reserve") {
    const next: AllowanceState = {
      kind: "reserved",
      reservationId: req.reservationId,
      wallet: req.wallet,
      expiresAtMs: req.expiresAtMs!,
      feeLamports: req.feeLamports!,
      accounts: req.accounts!,
    };
    if (!state) return { code: "reserved", next };
    if (state.kind === "committed") {
      return { code: sameHolder ? "already_committed_same" : "used", next: state };
    }
    if (sameHolder) {
      // Idempotent retry; a fresh signed expiry also renews an expired hold.
      return { code: state.expiresAtMs > nowMs ? "already_reserved_same" : "reserved", next };
    }
    if (state.expiresAtMs <= nowMs) return { code: "reserved_replaced_expired", next };
    return { code: "active_other", next: state };
  }
  if (req.action === "commit") {
    const next: AllowanceState = {
      kind: "committed",
      reservationId: req.reservationId,
      wallet: req.wallet,
      txSignature: req.txSignature ?? "",
      committedAtMs: nowMs,
    };
    if (!state) return { code: "committed", next };
    if (state.kind === "committed") {
      return { code: sameHolder ? "already_committed_same" : "used", next: state };
    }
    if (sameHolder) return { code: "committed", next };
    if (state.expiresAtMs <= nowMs) return { code: "committed", next };
    return { code: "mismatch", next: state };
  }
  // release
  if (!state) return { code: "not_found", next: null };
  if (state.kind === "committed") return { code: sameHolder ? "already_committed_same" : "used", next: state };
  if (sameHolder) return { code: "released", next: null };
  return { code: "mismatch", next: state };
}
