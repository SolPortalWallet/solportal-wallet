// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * Solomon Pass Bronze badge record — pure rules (Joe decision 2026-12-25).
 *
 * Bronze is NOT an NFT. Minting one badge per earner costs Joe ~0.00155 SOL
 * in rent/fees (measured on devnet, draft PR #487), and Joe rejected both
 * paying that per free badge and raising the earn floor until the fee
 * covers it. Instead: paying the normal SolPortal fee on a mainnet reclaim
 * or swap enables a Bronze badge record for that address. No mint, no sale,
 * no transfer — the record is per-address by construction, so a lost wallet
 * keeps its badge on the lost address and a new address simply re-earns.
 * Gold and Diamond stay paid-NFT tiers, coming soon; an optional NFT claim
 * for Bronze holders is a later decision, not promised here.
 *
 * Earn proof: this module never decides that a transaction earned anything.
 * The wiring route must run the earn verifier (draft PR #481: exact fee leg
 * to the pinned fee wallet, floors, finalized, sole signer) server-side and
 * only then construct a VerifiedEarnProof. Client-supplied fee/kind fields
 * are never proof. The badge store consumes the earn signature atomically
 * with creating the record, so one fee-paying transaction can enable
 * exactly one badge, for exactly the wallet that paid.
 *
 * Allowance (cap approved by Joe 2026-12-25): 1 free reclaim transaction
 * every UTC calendar month, at most 10 accounts (the Incinerator
 * per-transaction max), normal fee at most MAX_FEE_WAIVED_LAMPORTS
 * (500,000 lamports = 0.0005 SOL). Above the cap there is no partial
 * waiver — the reclaim pays the normal fee in full. Fail closed always
 * means the normal fee, never a blocked reclaim.
 *
 * This module is unwired by design. The server store lives in
 * solomon-pass-bronze.server.ts and stays gated off until a separate
 * wiring PR proves the earn route, badge read, and reserve/commit/release
 * around a real reclaim. The fee waiver is UI-honest, not cryptographic
 * enforcement: a modified client can always skip a voluntary fee, and no
 * copy may imply otherwise. Beta safety caps are unchanged for every tier.
 */

/** Free reclaim transactions per Bronze address per UTC calendar month. */
export const BRONZE_FREE_RECLAIMS_PER_MONTH = 1;

/** Accounts in the one free batch: the Incinerator per-transaction max. */
export const MAX_ACCOUNTS_PER_FREE_RECLAIM = 10;

/**
 * Largest normal fee (lamports) one reservation may waive: 0.0005 SOL.
 * Joe approved this exact cap 2026-12-25. Ten typical rent-exempt closes
 * reclaim ~0.0204 SOL, whose 2% fee is ~408,000 lamports, so the cap
 * covers a full honest batch with headroom while bounding what one
 * reservation can ever be worth.
 */
export const MAX_FEE_WAIVED_LAMPORTS = 500_000;

/** How long an allowance reservation holds the month's slot. */
export const RESERVATION_TTL_MS = 15 * 60_000;

/** Signed-message clock tolerance for claim/allowance requests. */
export const BRONZE_CLOCK_SKEW_MS = 60_000;

/** A signed claim intent is only honourable inside this window. */
export const CLAIM_INTENT_TTL_MS = 10 * 60_000;

/** Server earn verification must be this fresh when the record is created. */
export const EARN_PROOF_MAX_AGE_MS = 5 * 60_000;

/** Committed/reserved allowance keys outlive their month by this long. */
export const ALLOWANCE_KEY_GRACE_MS = 48 * 3600_000;

/** Persisted pending earn-claim records live this long for settle retry. */
export const PENDING_CLAIM_TTL_MS = 30 * 24 * 3600_000;

export type BronzeEarnKind = "reclaim" | "swap";

/**
 * Server-verified earn proof. Constructed ONLY by the wiring route after
 * the earn verifier accepts the finalized mainnet transaction (exact fee
 * leg, floors, sole signer = wallet). Never built from client fields:
 * `feeLamports` is the verifier's measured SolPortal fee, and it must be
 * positive — a zero-fee action earns no badge (farming fix, PR #481).
 */
export type VerifiedEarnProof = {
  wallet: string;
  /** Earn transaction signature, canonical base58 (64 bytes). */
  signature: string;
  kind: BronzeEarnKind;
  /** Bronze is mainnet-only; devnet/Practice earns nothing. */
  network: "mainnet";
  /** Measured SolPortal fee paid, lamports (swap: SOL-value lamports). */
  feeLamports: number;
  /** When the server verified the transaction, ms epoch. */
  verifiedAtMs: number;
};

/** The stored badge record for one address. No NFT, no mint, no expiry. */
export type BronzeBadgeRecord = {
  wallet: string;
  earnSignature: string;
  earnKind: BronzeEarnKind;
  feeLamports: number;
  earnedAtMs: number;
};

export type BronzeClaimCode =
  | "earned"
  | "already_earned_same"
  | "earn_signature_replayed"
  | "invalid"
  | "unavailable"
  | "gated_off";

export type BronzeClaimDecision = {
  code: BronzeClaimCode;
  /** True when this address holds the Bronze badge after the call. */
  badge: boolean;
  record: BronzeBadgeRecord | null;
};

/** Redis key for one address's badge record. Permanent: badges don't expire. */
export function bronzeBadgeKey(wallet: string): string {
  return `sp:bronze:v1:${wallet}`;
}

/**
 * Redis key consuming one earn signature. Permanent, so a fee-paying
 * transaction can never be replayed for a second address later.
 */
export function bronzeEarnKey(signature: string): string {
  return `sp:bronze-earn:v1:${signature}`;
}

/** Redis key for one address's allowance in one UTC month. */
export function bronzeAllowanceKey(wallet: string, month: string): string {
  return `sp:bronze-allow:v1:${wallet}:${month}`;
}

/** Redis key for one persisted pending earn-claim settle (retry record). */
export function bronzePendingClaimKey(wallet: string, txSignature: string): string {
  return `sp:bronze-pending-claim:v1:${wallet}:${txSignature}`;
}

/**
 * A wallet-signed earn claim whose finalized transaction could not be
 * fetched/settled yet. Persisted server-side (and mirrored client-side)
 * so a closed tab or a finalized-fetch race cannot silently lose the
 * badge; retry re-verifies the transaction from scratch, this record
 * alone never enables anything.
 */
export type BronzePendingClaim = {
  wallet: string;
  txSignature: string;
  kind: BronzeEarnKind;
  recordedAtMs: number;
};

export function serializePendingClaim(pending: BronzePendingClaim): string {
  return `pc|${pending.wallet}|${pending.txSignature}|${pending.kind}|${pending.recordedAtMs}`;
}

export function parsePendingClaim(raw: unknown): BronzePendingClaim | null {
  if (typeof raw !== "string") return null;
  const parts = raw.split("|");
  if (parts[0] !== "pc" || parts.length !== 5) return null;
  const recordedAtMs = Number(parts[4]);
  if (!isCanonicalPubkey(parts[1]) || !isCanonicalSignature(parts[2])) return null;
  if (parts[3] !== "reclaim" && parts[3] !== "swap") return null;
  if (!Number.isFinite(recordedAtMs) || recordedAtMs < 0) return null;
  return { wallet: parts[1]!, txSignature: parts[2]!, kind: parts[3] as BronzeEarnKind, recordedAtMs };
}

/** UTC calendar month "YYYY-MM" containing `nowMs`; resets on the 1st UTC. */
export function allowanceMonth(nowMs: number): string {
  const d = new Date(nowMs);
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${d.getUTCFullYear()}-${month}`;
}

export function isAllowanceMonth(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** Previous UTC month, for settling a reservation made before midnight. */
export function previousAllowanceMonth(month: string): string {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  return mon === 1 ? `${year - 1}-12` : `${year}-${String(mon - 1).padStart(2, "0")}`;
}

/** Seconds until the month ends (UTC) plus grace; always >= 60. */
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
 * A Solana public key in canonical base58: decodes to exactly 32 bytes and
 * re-encodes to the identical string, so aliased spellings of one address
 * cannot create a second badge record or allowance key.
 */
export function isCanonicalPubkey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const decoded = base58Decode(value);
  return decoded !== null && decoded.length === 32 && base58Encode(decoded) === value;
}

/** A transaction/ed25519 signature in canonical base58 (64 bytes). */
export function isCanonicalSignature(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const decoded = base58Decode(value);
  return decoded !== null && decoded.length === 64 && base58Encode(decoded) === value;
}

/** Client-generated reservation id: the replay nonce for one signed request. */
export function isReservationId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(value);
}

/**
 * Structural + freshness validation of a server earn proof. Returns a
 * refusal code or null. This does not re-verify the transaction — that is
 * the earn verifier's job before the proof exists — it only refuses
 * proofs that are malformed, devnet, zero-fee, or stale.
 */
export function validateEarnProof(proof: VerifiedEarnProof, nowMs: number): BronzeClaimCode | null {
  if (!proof || typeof proof !== "object") return "invalid";
  if (!isCanonicalPubkey(proof.wallet) || !isCanonicalSignature(proof.signature)) return "invalid";
  if (proof.kind !== "reclaim" && proof.kind !== "swap") return "invalid";
  if (proof.network !== "mainnet") return "invalid";
  if (!Number.isInteger(proof.feeLamports) || proof.feeLamports < 1) return "invalid";
  if (!Number.isFinite(proof.verifiedAtMs)) return "invalid";
  if (proof.verifiedAtMs < nowMs - EARN_PROOF_MAX_AGE_MS) return "invalid";
  if (proof.verifiedAtMs > nowMs + BRONZE_CLOCK_SKEW_MS) return "invalid";
  return null;
}

export type BronzeClaimRequest = {
  proof: VerifiedEarnProof;
  /** Claim intent expiry, ms epoch; bound into the signed message. */
  expiresAtMs: number;
  /** Base58 ed25519 signature by proof.wallet over bronzeClaimMessage(). */
  signature: string;
};

/**
 * The exact text the earning wallet signs to enable its badge. The server
 * rebuilds it from parsed fields and verifies against the rebuild — a
 * client-supplied message is never trusted. Binding wallet + earn
 * signature + kind + network + expiry means a leaked intent cannot be
 * replayed for another address, another transaction, or after its window.
 * Plainly not transaction-shaped, so signMessage guards stay satisfied.
 */
export function bronzeClaimMessage(req: Omit<BronzeClaimRequest, "signature">): string {
  return [
    "SolPortal Solomon Pass Bronze badge v1",
    `Wallet: ${req.proof.wallet}`,
    `Earn transaction: ${req.proof.signature}`,
    `Earn kind: ${req.proof.kind}`,
    `Network: ${req.proof.network}`,
    `Expires: ${new Date(req.expiresAtMs).toISOString()}`,
  ].join("\n");
}

export function validateClaimRequest(req: BronzeClaimRequest, nowMs: number): BronzeClaimCode | null {
  if (!Number.isFinite(nowMs)) return "invalid";
  if (!req || typeof req !== "object") return "invalid";
  const proofCode = validateEarnProof(req.proof, nowMs);
  if (proofCode) return proofCode;
  if (!isCanonicalSignature(req.signature)) return "invalid";
  if (!Number.isFinite(req.expiresAtMs)) return "invalid";
  if (req.expiresAtMs < nowMs - BRONZE_CLOCK_SKEW_MS) return "invalid";
  if (req.expiresAtMs > nowMs + CLAIM_INTENT_TTL_MS + BRONZE_CLOCK_SKEW_MS) return "invalid";
  return null;
}

/** Serialised badge record; every field is validated to exclude "|". */
export function serializeBadgeRecord(record: BronzeBadgeRecord): string {
  return `b|${record.wallet}|${record.earnSignature}|${record.earnKind}|${record.feeLamports}|${record.earnedAtMs}`;
}

export function parseBadgeRecord(raw: unknown): BronzeBadgeRecord | null {
  if (typeof raw !== "string") return null;
  const parts = raw.split("|");
  if (parts[0] !== "b" || parts.length !== 6) return null;
  const feeLamports = Number(parts[4]);
  const earnedAtMs = Number(parts[5]);
  if (!isCanonicalPubkey(parts[1]) || !isCanonicalSignature(parts[2])) return null;
  if (parts[3] !== "reclaim" && parts[3] !== "swap") return null;
  if (!Number.isInteger(feeLamports) || feeLamports < 1 || !Number.isFinite(earnedAtMs)) return null;
  return {
    wallet: parts[1]!,
    earnSignature: parts[2]!,
    earnKind: parts[3] as BronzeEarnKind,
    feeLamports,
    earnedAtMs,
  };
}

export type BronzeAllowanceAction = "reserve" | "hold" | "commit" | "release";

/**
 * Every outcome the allowance can report. Only a held reservation may
 * waive a fee; everything else charges the normal fee and lets the
 * reclaim proceed.
 */
export type BronzeAllowanceCode =
  | "reserved"
  | "already_reserved_same"
  | "reserved_replaced_expired"
  | "committed"
  | "already_committed_same"
  | "pending_commit"
  | "released"
  | "active_other"
  | "used"
  | "mismatch"
  | "not_found"
  | "no_badge"
  | "invalid"
  | "unavailable"
  | "gated_off";

export type BronzeAllowanceDecision = {
  code: BronzeAllowanceCode;
  /** True only when this exact reservation holds the month's free slot. */
  waiveFee: boolean;
  /** Always false: the ledger can refuse a waiver, never a reclaim. */
  blockReclaim: false;
  month: string;
};

export function bronzeAllowanceDecision(code: BronzeAllowanceCode, month: string): BronzeAllowanceDecision {
  return {
    code,
    waiveFee: code === "reserved" || code === "already_reserved_same" || code === "reserved_replaced_expired",
    blockReclaim: false,
    month,
  };
}

export type BronzeAllowanceRequest = {
  action: BronzeAllowanceAction;
  /** Badge address; must sign the canonical message. Public, never enough alone. */
  wallet: string;
  month: string;
  reservationId: string;
  /** Accounts in the reclaim batch (reserve and commit; 1..10, signed). */
  accounts?: number;
  /** Exact normal fee being waived, lamports (reserve and commit; 1..cap, signed). */
  feeLamports?: number;
  /** Signed-request expiry, ms epoch (every action; replay window). */
  expiresAtMs?: number;
  /** Landed reclaim transaction signature (commit only, required, signed). */
  txSignature?: string;
  /** Base58 ed25519 signature by `wallet` over bronzeAllowanceMessage(). */
  signature: string;
};

/**
 * The exact text the badge wallet signs for allowance actions. Server
 * rebuilds and verifies; knowing a public badge address lets nobody
 * reserve, commit, or release (grief) its free reclaim without the
 * wallet's signature. Badge existence itself is checked atomically in
 * the store, never trusted from the client.
 */
export function bronzeAllowanceMessage(req: Omit<BronzeAllowanceRequest, "signature">): string {
  const lines = [
    "SolPortal Solomon Pass Bronze allowance v1",
    `Action: ${req.action}`,
    `Wallet: ${req.wallet}`,
    `Month: ${req.month}`,
    `Reservation: ${req.reservationId}`,
  ];
  if (req.action === "reserve" || req.action === "hold" || req.action === "commit") {
    // Commit terms are signed too: the landed batch size and the exact
    // fee being waived are bound to the reservation, never unsigned
    // client decoration the server merely compares when present.
    lines.push(`Accounts: ${req.accounts}`);
    lines.push(`Fee waived lamports: ${req.feeLamports}`);
  }
  if (req.action === "commit") lines.push(`Transaction: ${req.txSignature}`);
  lines.push(`Expires: ${new Date(req.expiresAtMs ?? 0).toISOString()}`);
  return lines.join("\n");
}

/**
 * Structural + timing validation. Reserve is current-month only;
 * commit/release may name the previous month so a reservation made just
 * before midnight UTC on the 1st can still settle.
 */
export function validateAllowanceRequest(req: BronzeAllowanceRequest, nowMs: number): BronzeAllowanceCode | null {
  if (!Number.isFinite(nowMs)) return "invalid";
  if (!req || typeof req !== "object") return "invalid";
  if (req.action !== "reserve" && req.action !== "hold" && req.action !== "commit" && req.action !== "release") return "invalid";
  if (!isCanonicalPubkey(req.wallet)) return "invalid";
  if (!isAllowanceMonth(req.month) || !isReservationId(req.reservationId)) return "invalid";
  if (!isCanonicalSignature(req.signature)) return "invalid";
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
    if (req.expiresAtMs! < nowMs - BRONZE_CLOCK_SKEW_MS) return "invalid";
    if (req.expiresAtMs! > nowMs + RESERVATION_TTL_MS + BRONZE_CLOCK_SKEW_MS) return "invalid";
  } else {
    // Commit/release signatures also expire: a leaked signed release or
    // commit must not stay replayable for the whole month.
    if (!Number.isFinite(req.expiresAtMs)) return "invalid";
    if (req.expiresAtMs! < nowMs - BRONZE_CLOCK_SKEW_MS) return "invalid";
    if (req.expiresAtMs! > nowMs + CLAIM_INTENT_TTL_MS + BRONZE_CLOCK_SKEW_MS) return "invalid";
    if (req.month !== current && req.month !== previousAllowanceMonth(current)) return "invalid";
    // Hold is current-month-only like reserve: a previous-month hold
    // broadcasting into the new month would strand settle and free a
    // second waiver. Commit/release may still name the previous month.
    if (req.action === "hold" && req.month !== current) return "invalid";
    if (req.action === "hold" || req.action === "commit") {
      if (req.action === "commit" && !isCanonicalSignature(req.txSignature)) return "invalid";
      if (!Number.isInteger(req.accounts) || req.accounts! < 1 || req.accounts! > MAX_ACCOUNTS_PER_FREE_RECLAIM) {
        return "invalid";
      }
      if (!Number.isInteger(req.feeLamports) || req.feeLamports! < 1 || req.feeLamports! > MAX_FEE_WAIVED_LAMPORTS) {
        return "invalid";
      }
    }
  }
  return null;
}

/** Stored allowance state for one address+month, pipe-delimited in Redis. */
export type BronzeAllowanceState =
  | { kind: "reserved"; reservationId: string; wallet: string; expiresAtMs: number; feeLamports: number; accounts: number }
  | {
      kind: "pending";
      reservationId: string;
      wallet: string;
      txSignature: string;
      accounts: number;
      feeLamports: number;
      pendingSinceMs: number;
    }
  | {
      kind: "held";
      reservationId: string;
      wallet: string;
      accounts: number;
      feeLamports: number;
      heldSinceMs: number;
    }
  | {
      kind: "committed";
      reservationId: string;
      wallet: string;
      txSignature: string;
      committedAtMs: number;
      accounts: number;
      feeLamports: number;
      waivedFeeLamports: number;
    };

export function serializeAllowanceState(state: BronzeAllowanceState): string {
  if (state.kind === "reserved") {
    return `r|${state.reservationId}|${state.wallet}|${state.expiresAtMs}|${state.feeLamports}|${state.accounts}`;
  }
  if (state.kind === "held") {
    return `h|${state.reservationId}|${state.wallet}|${state.accounts}|${state.feeLamports}|${state.heldSinceMs}`;
  }
  if (state.kind === "pending") {
    return `p|${state.reservationId}|${state.wallet}|${state.txSignature}|${state.accounts}|${state.feeLamports}|${state.pendingSinceMs}`;
  }
  return `c|${state.reservationId}|${state.wallet}|${state.txSignature}|${state.committedAtMs}|${state.accounts}|${state.feeLamports}|${state.waivedFeeLamports}`;
}

const validTerms = (accounts: number, feeLamports: number): boolean =>
  Number.isInteger(accounts) &&
  accounts >= 1 &&
  accounts <= MAX_ACCOUNTS_PER_FREE_RECLAIM &&
  Number.isInteger(feeLamports) &&
  feeLamports >= 1 &&
  feeLamports <= MAX_FEE_WAIVED_LAMPORTS;

export function parseAllowanceState(raw: unknown): BronzeAllowanceState | null {
  if (typeof raw !== "string") return null;
  const parts = raw.split("|");
  if (parts[0] === "r" && parts.length === 6) {
    const expiresAtMs = Number(parts[3]);
    const feeLamports = Number(parts[4]);
    const accounts = Number(parts[5]);
    if (!isReservationId(parts[1]) || !isCanonicalPubkey(parts[2])) return null;
    if (!Number.isFinite(expiresAtMs) || !validTerms(accounts, feeLamports)) return null;
    return { kind: "reserved", reservationId: parts[1]!, wallet: parts[2]!, expiresAtMs, feeLamports, accounts };
  }
  if (parts[0] === "p" && parts.length === 7) {
    const accounts = Number(parts[4]);
    const feeLamports = Number(parts[5]);
    const pendingSinceMs = Number(parts[6]);
    if (!isReservationId(parts[1]) || !isCanonicalPubkey(parts[2]) || !isCanonicalSignature(parts[3])) return null;
    if (!validTerms(accounts, feeLamports) || !Number.isFinite(pendingSinceMs) || pendingSinceMs < 0) return null;
    return {
      kind: "pending",
      reservationId: parts[1]!,
      wallet: parts[2]!,
      txSignature: parts[3]!,
      accounts,
      feeLamports,
      pendingSinceMs,
    };
  }
  if (parts[0] === "h" && parts.length === 6) {
    const accounts = Number(parts[3]);
    const feeLamports = Number(parts[4]);
    const heldSinceMs = Number(parts[5]);
    if (!isReservationId(parts[1]) || !isCanonicalPubkey(parts[2])) return null;
    if (!validTerms(accounts, feeLamports) || !Number.isFinite(heldSinceMs) || heldSinceMs < 0) return null;
    return { kind: "held", reservationId: parts[1]!, wallet: parts[2]!, accounts, feeLamports, heldSinceMs };
  }
  if (parts[0] === "c" && parts.length === 8) {
    const committedAtMs = Number(parts[4]);
    const accounts = Number(parts[5]);
    const feeLamports = Number(parts[6]);
    const waivedFeeLamports = Number(parts[7]);
    if (!isReservationId(parts[1]) || !isCanonicalPubkey(parts[2]) || !isCanonicalSignature(parts[3])) return null;
    if (!validTerms(accounts, feeLamports)) return null;
    if (!Number.isInteger(waivedFeeLamports) || waivedFeeLamports < 1 || waivedFeeLamports > feeLamports) return null;
    if (!Number.isFinite(committedAtMs) || committedAtMs < 0) return null;
    return {
      kind: "committed",
      reservationId: parts[1]!,
      wallet: parts[2]!,
      txSignature: parts[3]!,
      committedAtMs,
      accounts,
      feeLamports,
      waivedFeeLamports,
    };
  }
  return null;
}

export type BronzeAllowanceTransition = { code: BronzeAllowanceCode; next: BronzeAllowanceState | null };

/** Server-measured landed terms for commit; never client-supplied. */
export type BronzeVerifiedCommit = {
  waivedFeeLamports: number;
  /** Landed batch size when the server verified the fee-free tx itself. */
  landedAccounts?: number;
};

type AllowanceTransitionReq = Pick<
  BronzeAllowanceRequest,
  "action" | "wallet" | "reservationId" | "accounts" | "feeLamports" | "expiresAtMs" | "txSignature"
>;

/**
 * The allowance state machine as one pure transition; the Redis Lua in
 * the server store mirrors it exactly and runs atomically, so concurrent
 * reserves cannot both take the month's one free slot.
 *
 * - Same id + wallet re-reserve is idempotent (safe retry).
 * - An expired reservation may be replaced; the old holder's later commit
 *   then mismatches, so wiring must re-check the hold before broadcasting
 *   a fee-free reclaim.
 * - Commit binds to the stored reservation: same id + wallet, signed
 *   accounts/fee exactly equal to the stored terms, a landed transaction
 *   signature, and the server-measured waived fee (derived from gross
 *   rent in the landed tx) at most the stored fee and at most the cap.
 *   Commit from absent, from another reservation, or with unsigned /
 *   mismatched terms never settles the month.
 * - A pending commit (landed tx claimed, finalized fetch not yet
 *   verified) holds the month: no new reserve, no release, until the
 *   same reservation + transaction settles or the key's month+grace TTL
 *   ends. Unknown send outcome therefore cannot free a second waiver.
 * - Release can never un-commit or release a pending commit. A used
 *   month stays used.
 */
export function bronzeAllowanceTransition(
  state: BronzeAllowanceState | null,
  req: AllowanceTransitionReq,
  nowMs: number,
  verified?: BronzeVerifiedCommit,
): BronzeAllowanceTransition {
  const sameHolder = state !== null && state.reservationId === req.reservationId && state.wallet === req.wallet;
  if (req.action === "reserve") {
    const next: BronzeAllowanceState = {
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
    if (state.kind === "pending" || state.kind === "held") return { code: "pending_commit", next: state };
    if (sameHolder) {
      // One-shot terms: an active hold keeps its original fee/accounts/
      // expiry; re-reserving cannot extend or reprice it. Only an expired
      // hold may be renewed with fresh signed terms.
      return state.expiresAtMs > nowMs
        ? { code: "already_reserved_same", next: state }
        : { code: "reserved", next };
    }
    if (state.expiresAtMs <= nowMs) return { code: "reserved_replaced_expired", next };
    return { code: "active_other", next: state };
  }
  if (req.action === "hold") {
    // Pre-broadcast hold: the fee-free reclaim is about to be sent, so
    // the reservation stops expiring into a second waiver if the send
    // outcome is unknown or the tab closes mid-send. Release stays
    // possible for the same holder (provable not-landed path only).
    if (!validTerms(req.accounts ?? 0, req.feeLamports ?? 0)) return { code: "mismatch", next: state };
    if (!state) return { code: "not_found", next: null };
    if (state.kind === "committed") {
      return { code: sameHolder ? "already_committed_same" : "used", next: state };
    }
    if (state.kind === "pending") return { code: "pending_commit", next: state };
    if (!sameHolder) return { code: "mismatch", next: state };
    if (state.accounts !== req.accounts || state.feeLamports !== req.feeLamports) {
      return { code: "mismatch", next: state };
    }
    if (state.kind === "held") return { code: "pending_commit", next: state };
    return {
      code: "pending_commit",
      next: {
        kind: "held",
        reservationId: req.reservationId,
        wallet: req.wallet,
        accounts: state.accounts,
        feeLamports: state.feeLamports,
        heldSinceMs: nowMs,
      },
    };
  }
  if (req.action === "commit") {
    const waived = verified?.waivedFeeLamports;
    if (
      !isCanonicalSignature(req.txSignature) ||
      !validTerms(req.accounts ?? 0, req.feeLamports ?? 0) ||
      !Number.isInteger(waived) ||
      waived! < 1 ||
      (waived! > req.feeLamports! &&
        !(
          Number.isInteger(verified?.landedAccounts) &&
          verified!.landedAccounts! >= 1 &&
          verified!.landedAccounts! <= MAX_ACCOUNTS_PER_FREE_RECLAIM
        ))
    ) {
      return { code: "mismatch", next: state };
    }
    if (!state) return { code: "not_found", next: null };
    if (waived! > MAX_FEE_WAIVED_LAMPORTS) {
      // Landed fee-free close waived more than the cap (rent topped up
      // after reserve): hold the month pending with the landed tx so it
      // can never be released into a second waiver.
      if (state.kind === "committed") {
        const sameTx = sameHolder && state.txSignature === req.txSignature;
        return { code: sameTx ? "already_committed_same" : "used", next: state };
      }
      if (state.wallet !== req.wallet) return { code: "mismatch", next: state };
      return {
        code: "pending_commit",
        next: {
          kind: "pending",
          reservationId: state.reservationId,
          wallet: req.wallet,
          txSignature: req.txSignature,
          accounts: verified!.landedAccounts!,
          feeLamports: MAX_FEE_WAIVED_LAMPORTS,
          pendingSinceMs: nowMs,
        },
      };
    }
    if (state.kind === "committed") {
      const sameTx = sameHolder && state.txSignature === req.txSignature;
      return { code: sameTx ? "already_committed_same" : "used", next: state };
    }
    const landedAccounts = verified?.landedAccounts;
    if (
      !sameHolder ||
      state.accounts !== req.accounts ||
      state.feeLamports !== req.feeLamports ||
      waived! > state.feeLamports ||
      (state.kind === "pending" && state.txSignature !== req.txSignature)
    ) {
      // A server-verified landed fee-free close by this wallet consumed
      // the waiver even when its terms drifted from the reservation
      // (e.g. rent topped up after reserve): settle the month as used
      // with the landed terms, never leave it releasable for a second
      // waiver. Without landed proof this stays a plain mismatch.
      if (state.wallet === req.wallet && validTerms(landedAccounts ?? 0, waived!)) {
        return {
          code: "committed",
          next: {
            kind: "committed",
            reservationId: state.reservationId,
            wallet: req.wallet,
            txSignature: req.txSignature,
            committedAtMs: nowMs,
            accounts: landedAccounts!,
            feeLamports: waived!,
            waivedFeeLamports: waived!,
          },
        };
      }
      return { code: state.kind === "pending" && !sameHolder ? "pending_commit" : "mismatch", next: state };
    }
    return {
      code: "committed",
      next: {
        kind: "committed",
        reservationId: req.reservationId,
        wallet: req.wallet,
        txSignature: req.txSignature,
        committedAtMs: nowMs,
        accounts: state.accounts,
        feeLamports: state.feeLamports,
        waivedFeeLamports: waived!,
      },
    };
  }
  if (!state) return { code: "not_found", next: null };
  if (state.kind === "committed") return { code: sameHolder ? "already_committed_same" : "used", next: state };
  if (state.kind === "pending") return { code: "pending_commit", next: state };
  if (sameHolder) return { code: "released", next: null };
  return { code: "mismatch", next: state };
}

/**
 * Move a held reservation to pending-commit when the fee-free reclaim
 * has been broadcast/landed but the finalized transaction cannot be
 * fetched or verified yet. Same stored-reservation binding as commit
 * (signed terms must equal stored terms); idempotent for the same
 * reservation + transaction. Pending holds the month against any new
 * reserve or release until settle retry verifies the landed tx.
 */
export function bronzePendingCommitTransition(
  state: BronzeAllowanceState | null,
  req: AllowanceTransitionReq,
  nowMs: number,
): BronzeAllowanceTransition {
  const sameHolder = state !== null && state.reservationId === req.reservationId && state.wallet === req.wallet;
  if (!isCanonicalSignature(req.txSignature) || !validTerms(req.accounts ?? 0, req.feeLamports ?? 0)) {
    return { code: "mismatch", next: state };
  }
  if (!state) return { code: "not_found", next: null };
  if (state.kind === "committed") {
    const sameTx = sameHolder && state.txSignature === req.txSignature;
    return { code: sameTx ? "already_committed_same" : "used", next: state };
  }
  if (!sameHolder) return { code: state.kind === "pending" ? "pending_commit" : "mismatch", next: state };
  if (state.accounts !== req.accounts || state.feeLamports !== req.feeLamports) {
    return { code: "mismatch", next: state };
  }
  if (state.kind === "pending") {
    return state.txSignature === req.txSignature
      ? { code: "pending_commit", next: state }
      : { code: "mismatch", next: state };
  }
  return {
    code: "pending_commit",
    next: {
      kind: "pending",
      reservationId: req.reservationId,
      wallet: req.wallet,
      txSignature: req.txSignature,
      accounts: state.accounts,
      feeLamports: state.feeLamports,
      pendingSinceMs: nowMs,
    },
  };
}
