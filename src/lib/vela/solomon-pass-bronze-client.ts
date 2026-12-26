// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * Solomon Pass Bronze wiring — browser client (gated server-side).
 *
 * Every call is best-effort and fail-closed: gated off, offline, locked,
 * or any refusal means no badge / normal Incinerator fee, and a reclaim
 * is never blocked waiting on Bronze. Signing uses the unlocked mainnet
 * session key in memory only, over the exact canonical messages the
 * server rebuilds (solomon-pass-bronze.ts) — plainly not
 * transaction-shaped, moves no funds, and the secret never leaves the
 * device. Only the public address, transaction signatures, and intent
 * signatures are sent.
 */

import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import {
  allowanceMonth,
  base58Encode,
  bronzeAllowanceMessage,
  bronzeClaimMessage,
  CLAIM_INTENT_TTL_MS,
  isCanonicalPubkey,
  isCanonicalSignature,
  isReservationId,
  MAX_ACCOUNTS_PER_FREE_RECLAIM,
  MAX_FEE_WAIVED_LAMPORTS,
  RESERVATION_TTL_MS,
  type BronzeAllowanceAction,
} from "@/lib/vela/solomon-pass-bronze";

export type BronzeStatus = { badge: boolean; gatedOff: boolean };
export type BronzeAllowanceReply = { waiveFee: boolean; code: string; month: string };
export type BronzeReservation = {
  reservationId: string;
  month: string;
  accounts: number;
  feeLamports: number;
};

const ENDPOINT = "/api/solomon-pass-bronze";

/**
 * Persisted pending settle mirror. The server persists pending earn /
 * pending-commit records too; this local copy is what drives a retry
 * with a fresh signed intent after a tab close, a finalized-fetch race,
 * or an unknown send outcome. It holds only public addresses,
 * transaction signatures, and reservation terms — never secrets.
 */
export type BronzePendingSettle =
  | { kind: "claim"; wallet: string; txSignature: string; earnKind: "reclaim" | "swap"; recordedAtMs: number }
  | { kind: "commit"; wallet: string; reservation: BronzeReservation; txSignature?: string; recordedAtMs: number };

const pendingKey = (wallet: string, kind: BronzePendingSettle["kind"]) =>
  `sp:bronze-pending-settle:v1:${wallet}:${kind}`;

function savePendingSettle(pending: BronzePendingSettle): void {
  try {
    localStorage.setItem(pendingKey(pending.wallet, pending.kind), JSON.stringify(pending));
  } catch {
    // Storage unavailable: the server pending record still holds state.
  }
}

function clearPendingSettle(wallet: string, kind: BronzePendingSettle["kind"]): void {
  try {
    localStorage.removeItem(pendingKey(wallet, kind));
  } catch {
    // Best-effort cleanup only.
  }
}

function readPendingSettle(wallet: string, kind: BronzePendingSettle["kind"]): BronzePendingSettle | null {
  try {
    const raw = localStorage.getItem(pendingKey(wallet, kind));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.wallet !== wallet || !isCanonicalPubkey(wallet)) return null;
    // Claim mirrors always carry the earn signature; commit mirrors are
    // saved pre-broadcast (hold) before any signature exists.
    if (kind === "claim" && !isCanonicalSignature(parsed.txSignature)) return null;
    if (parsed.txSignature !== undefined && !isCanonicalSignature(parsed.txSignature)) return null;
    if (kind === "claim") {
      if (parsed.earnKind !== "reclaim" && parsed.earnKind !== "swap") return null;
      return {
        kind,
        wallet,
        txSignature: parsed.txSignature as string,
        earnKind: parsed.earnKind,
        recordedAtMs: typeof parsed.recordedAtMs === "number" ? parsed.recordedAtMs : 0,
      };
    }
    const r = parsed.reservation as Record<string, unknown> | null;
    if (
      !r ||
      !isReservationId(r.reservationId) ||
      typeof r.month !== "string" ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(r.month) ||
      !Number.isInteger(r.accounts) ||
      (r.accounts as number) < 1 ||
      (r.accounts as number) > MAX_ACCOUNTS_PER_FREE_RECLAIM ||
      !Number.isInteger(r.feeLamports) ||
      (r.feeLamports as number) < 1 ||
      (r.feeLamports as number) > MAX_FEE_WAIVED_LAMPORTS
    ) {
      return null;
    }
    return {
      kind,
      wallet,
      reservation: {
        reservationId: r.reservationId,
        month: r.month,
        accounts: r.accounts as number,
        feeLamports: r.feeLamports as number,
      },
      txSignature: parsed.txSignature as string | undefined,
      recordedAtMs: typeof parsed.recordedAtMs === "number" ? parsed.recordedAtMs : 0,
    };
  } catch {
    return null;
  }
}

async function post(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/** Badge read for Home. False on gated-off/offline/error — never fake Bronze. */
export async function fetchBronzeStatus(wallet: string): Promise<BronzeStatus> {
  const data = await post({ action: "status", wallet });
  return { badge: data?.badge === true, gatedOff: data?.code === "gated_off" };
}

/** Sign one canonical Bronze message with the unlocked session key. */
async function signBronzeMessage(wallet: string, message: string): Promise<string | null> {
  try {
    const m = await loadMainnet();
    const session = m.getSession();
    if (!session || session.publicKey.toBase58() !== wallet) return null;
    // Lazy: @noble/curves is keystore-chunk-only; a static import here
    // would pull the keystore into the startup graph (import cycle).
    const { ed25519 } = await import("@noble/curves/ed25519.js");
    const sig = ed25519.sign(new TextEncoder().encode(message), session.secretKey.slice(0, 32));
    return base58Encode(sig);
  } catch {
    return null;
  }
}

/**
 * Claim Bronze from a landed fee-paying reclaim/swap signature. The
 * server verifies the finalized transaction and exact fee leg; this
 * client only proves wallet ownership with the signed intent.
 */
export async function claimBronzeEarn(
  wallet: string,
  txSignature: string,
  kind: "reclaim" | "swap",
): Promise<{ badge: boolean; code: string }> {
  const expiresAtMs = Date.now() + CLAIM_INTENT_TTL_MS;
  const message = bronzeClaimMessage({
    proof: { wallet, signature: txSignature, kind, network: "mainnet", feeLamports: 1, verifiedAtMs: Date.now() },
    expiresAtMs,
  });
  savePendingSettle({ kind: "claim", wallet, txSignature, earnKind: kind, recordedAtMs: Date.now() });
  const intentSignature = await signBronzeMessage(wallet, message);
  if (!intentSignature) return { badge: false, code: "locked" };
  const data = await post({ action: "claim", wallet, txSignature, kind, expiresAtMs, intentSignature });
  const code = typeof data?.code === "string" ? data.code : "unavailable";
  // gated_off keeps the mirror so the earn retry resumes if the flag
  // returns; only terminal outcomes clear it.
  if (data?.badge === true || code === "invalid" || code === "earn_signature_replayed") {
    clearPendingSettle(wallet, "claim");
  }
  return { badge: data?.badge === true, code };
}

/** Random reservation id (replay nonce), canonical shape only. */
export function newBronzeReservationId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return base58Encode(bytes).slice(0, 24);
}

async function allowanceCall(
  action: BronzeAllowanceAction,
  wallet: string,
  reservation: BronzeReservation,
  txSignature?: string,
): Promise<BronzeAllowanceReply> {
  const expiresAtMs = Date.now() + (action === "reserve" ? RESERVATION_TTL_MS : CLAIM_INTENT_TTL_MS);
  const message = bronzeAllowanceMessage({
    action,
    wallet,
    month: reservation.month,
    reservationId: reservation.reservationId,
    accounts: reservation.accounts,
    feeLamports: reservation.feeLamports,
    expiresAtMs,
    txSignature,
  });
  const signature = await signBronzeMessage(wallet, message);
  if (!signature) return { waiveFee: false, code: "locked", month: reservation.month };
  const data = await post({
    action,
    wallet,
    month: reservation.month,
    reservationId: reservation.reservationId,
    accounts: reservation.accounts,
    feeLamports: reservation.feeLamports,
    expiresAtMs,
    txSignature,
    signature,
  });
  return {
    waiveFee: data?.waiveFee === true,
    code: typeof data?.code === "string" ? data.code : "unavailable",
    month: typeof data?.month === "string" ? data.month : reservation.month,
  };
}

/** Reserve this month's free reclaim. waiveFee true only on a held reservation. */
export async function reserveBronzeFreeReclaim(
  wallet: string,
  accounts: number,
  feeLamports: number,
): Promise<BronzeAllowanceReply & { reservation: BronzeReservation }> {
  const month = allowanceMonth(Date.now());
  const heldMirror = readPendingSettle(wallet, "commit");
  if (heldMirror?.kind === "commit" && heldMirror.reservation.month === month) {
    // A prior fee-free reclaim this month is held/pending settle (its
    // server hold may have been lost with the tab): re-hold it and
    // refuse a second waiver until it settles or is released on a
    // provable not-landed outcome.
    if (!heldMirror.txSignature) await holdBronzeFreeReclaim(wallet, heldMirror.reservation);
    return {
      waiveFee: false,
      code: "pending_commit",
      month,
      reservation: heldMirror.reservation,
    };
  }
  const reservation: BronzeReservation = {
    reservationId: newBronzeReservationId(),
    month,
    accounts,
    feeLamports,
  };
  const reply = await allowanceCall("reserve", wallet, reservation);
  return { ...reply, reservation };
}

/**
 * Hold a reservation before broadcasting the fee-free reclaim: saves
 * the pending mirror and moves the server reservation to held, so an
 * unknown send outcome or a closed tab cannot expire into a second
 * waiver. Best-effort; never blocks the reclaim.
 */
export async function holdBronzeFreeReclaim(
  wallet: string,
  reservation: BronzeReservation,
): Promise<BronzeAllowanceReply> {
  savePendingSettle({ kind: "commit", wallet, reservation, recordedAtMs: Date.now() });
  return allowanceCall("hold", wallet, reservation);
}

/** Settle a reservation after the fee-free reclaim landed. */
export async function commitBronzeFreeReclaim(
  wallet: string,
  reservation: BronzeReservation,
  txSignature: string,
): Promise<BronzeAllowanceReply> {
  savePendingSettle({ kind: "commit", wallet, reservation, txSignature, recordedAtMs: Date.now() });
  const reply = await allowanceCall("commit", wallet, reservation, txSignature);
  if (
    reply.code === "committed" ||
    reply.code === "already_committed_same" ||
    reply.code === "used" ||
    reply.code === "not_found" ||
    reply.code === "invalid"
  ) {
    // gated_off keeps the mirror: the server pending-commit still holds
    // the month, and retry must resume if the flag returns.
    clearPendingSettle(wallet, "commit");
  }
  return reply;
}

/**
 * Retry persisted pending settles with fresh signed intents. Called on
 * Incinerator mount; every failure keeps the pending record for the
 * next visit and never blocks a reclaim.
 */
export async function retryBronzePendingSettle(wallet: string): Promise<void> {
  const claim = readPendingSettle(wallet, "claim");
  if (claim?.kind === "claim") await claimBronzeEarn(wallet, claim.txSignature, claim.earnKind);
  const commit = readPendingSettle(wallet, "commit");
  // A held mirror without a signature cannot settle yet; the server
  // hold keeps the month until a signature is known or it is released
  // on a provable not-landed outcome.
  if (commit?.kind === "commit" && commit.txSignature) {
    await commitBronzeFreeReclaim(wallet, commit.reservation, commit.txSignature);
  }
}

/**
 * True only when a send error proves the fee-free reclaim did not and
 * cannot land (pre-send refusal, provable blockhash expiry, or an
 * on-chain failure). Unknown outcomes (timeout, network drop after
 * broadcast) return false: the reservation must not be released, or a
 * landed free reclaim could be followed by a second waiver.
 */
export function bronzeSendOutcomeKnownNotLanded(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return (
    /nothing was sent/i.test(message) ||
    /blockhash expired/i.test(message) ||
    /transaction failed on mainnet/i.test(message)
  );
}

/** Give a reservation back (mismatch, failure, sheet closed). Best-effort. */
export async function releaseBronzeFreeReclaim(
  wallet: string,
  reservation: BronzeReservation,
): Promise<BronzeAllowanceReply> {
  const reply = await allowanceCall("release", wallet, reservation);
  if (reply.code === "released" || reply.code === "not_found") clearPendingSettle(wallet, "commit");
  return reply;
}
