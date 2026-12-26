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
  const intentSignature = await signBronzeMessage(wallet, message);
  if (!intentSignature) return { badge: false, code: "locked" };
  const data = await post({ action: "claim", wallet, txSignature, kind, expiresAtMs, intentSignature });
  return { badge: data?.badge === true, code: typeof data?.code === "string" ? data.code : "unavailable" };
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
  const reservation: BronzeReservation = {
    reservationId: newBronzeReservationId(),
    month: allowanceMonth(Date.now()),
    accounts,
    feeLamports,
  };
  const reply = await allowanceCall("reserve", wallet, reservation);
  return { ...reply, reservation };
}

/** Settle a reservation after the fee-free reclaim landed. */
export function commitBronzeFreeReclaim(
  wallet: string,
  reservation: BronzeReservation,
  txSignature: string,
): Promise<BronzeAllowanceReply> {
  return allowanceCall("commit", wallet, reservation, txSignature);
}

/** Give a reservation back (mismatch, failure, sheet closed). Best-effort. */
export function releaseBronzeFreeReclaim(
  wallet: string,
  reservation: BronzeReservation,
): Promise<BronzeAllowanceReply> {
  return allowanceCall("release", wallet, reservation);
}
