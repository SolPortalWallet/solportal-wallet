// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { clientIp, getRateStore, type RateConsume } from "@/lib/rate-store";
import { noteBudgetDenial, upstreamBudgetOps, upstreamOf } from "@/lib/upstream-budget.server";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";

/**
 * Optional in-app devnet faucet. Solana closed the public RPC faucet, so this drips a little
 * devnet SOL from a SolPortal-owned devnet wallet when DEVNET_FAUCET_SECRET (a JSON array of the
 * devnet keypair's 64 secret-key bytes) is set in Vercel. Devnet SOL has no value.
 * Without it, the app sends people to faucet.solana.com.
 */
const DRIP_SOL = 0.5;
export const FAUCET_COOLDOWN_MS = 60 * 60_000;
/** The client sends one address and nothing else: 58 bytes of JSON at most. */
export const FAUCET_MAX_BODY_BYTES = 1024;
/**
 * Attempt ceilings + reservation (quota, 2026-12-16). Before, the cooldown
 * was peeked before the send and consumed only after success, so parallel
 * requests all passed the peek and a script could race drips and make
 * unbounded RPC calls (failed sends charged nothing at all). Now one atomic
 * rate-store consume, before any RPC, charges every valid attempt and takes
 * a short reservation on both the IP and the address; the hour cooldown is
 * still recorded only after a successful send, so a failed drip does not
 * lock a person out for an hour — it holds only the 2-minute reservation.
 *
 * Numbers: one drip per IP/address per hour already, so 5 attempts/hour per
 * IP is room for failures, not use. 60/hour and 300/day globally are far
 * above beta Practice use and bound faucet drain (at most 150 devnet SOL a
 * day if every attempt succeeded, devnet only) and RPC calls. A Helius
 * attempt also spends its 3 named calls (balance, blockhash, broadcast)
 * from the shared Helius budget in the same consume, so the
 * faucet is not an uncharged way around that ceiling; the public devnet RPC
 * spends no paid budget and is bounded by the attempt caps alone. Residuals:
 * a send still running after the 2-minute reservation, or a Redis outage
 * exactly when the success cooldown is consumed, can allow one extra drip;
 * without shared Redis counters are per-instance (rate-store.ts). Malformed
 * or oversize bodies charge nothing — they reach no RPC.
 */
export const FAUCET_RESERVATION_MS = 2 * 60_000;
export const FAUCET_IP_ATTEMPTS_PER_HOUR = 5;
export const FAUCET_GLOBAL_ATTEMPTS_PER_HOUR = 60;
export const FAUCET_GLOBAL_ATTEMPTS_PER_DAY = 300;
export const FAUCET_DAY_MS = 24 * 60 * 60_000;
/** Named RPC calls charged per attempt: getBalance + getLatestBlockhash + sendRawTransaction (any transport retry inside the RPC client is not extra-charged). */
export const FAUCET_HELIUS_CALLS = 3;

/** Attempts, IP+address reservation and (on Helius) shared budget, for one atomic consume: a denial charges nothing. */
export function faucetAttemptOps(ip: string, address: string, helius: boolean): RateConsume[] {
  return [
    { key: `faucet:attempt:ip:${ip}`, limit: FAUCET_IP_ATTEMPTS_PER_HOUR, windowMs: FAUCET_COOLDOWN_MS },
    { key: "faucet:attempt:global:hour", limit: FAUCET_GLOBAL_ATTEMPTS_PER_HOUR, windowMs: FAUCET_COOLDOWN_MS },
    { key: "faucet:attempt:global:day", limit: FAUCET_GLOBAL_ATTEMPTS_PER_DAY, windowMs: FAUCET_DAY_MS },
    { key: `faucet:reserve:ip:${ip}`, limit: 1, windowMs: FAUCET_RESERVATION_MS },
    { key: `faucet:reserve:addr:${address}`, limit: 1, windowMs: FAUCET_RESERVATION_MS },
    ...(helius ? upstreamBudgetOps("helius", FAUCET_HELIUS_CALLS) : []),
  ];
}

function faucetKey(): Keypair | null {
  const raw = process.env.DEVNET_FAUCET_SECRET?.trim();
  if (!raw) return null;
  try {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[]));
  } catch {
    return null;
  }
}

function rpc(): string {
  const key = process.env.HELIUS_API_KEY?.trim();
  return key ? `https://devnet.helius-rpc.com/?api-key=${key}` : "https://api.devnet.solana.com";
}

export type FaucetDeps = {
  now?: () => number;
  send?: (to: PublicKey, faucet: Keypair) => Promise<string>;
  /** Test seam: whether the RPC is Helius. Production reads it from the RPC host. */
  helius?: boolean;
};

async function defaultSend(to: PublicKey, faucet: Keypair): Promise<string> {
  const connection = new Connection(rpc(), "confirmed");
  const balance = await connection.getBalance(faucet.publicKey);
  if (balance < (DRIP_SOL + 0.01) * LAMPORTS_PER_SOL) {
    const error = new Error("faucet-empty");
    error.name = "FaucetEmpty";
    throw error;
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: faucet.publicKey, blockhash, lastValidBlockHeight }).add(
    SystemProgram.transfer({ fromPubkey: faucet.publicKey, toPubkey: to, lamports: Math.round(DRIP_SOL * LAMPORTS_PER_SOL) }),
  );
  tx.sign(faucet);
  return connection.sendRawTransaction(tx.serialize());
}

/** POST /api/devnet-faucet. Attempts and the reservation charge before any RPC; the hour cooldown only after a successful send. */
export async function handleDevnetFaucet(request: Request, deps: FaucetDeps = {}): Promise<Response> {
  if (!isFirstPartyBrowserRequest(request)) return Response.json({ error: "origin-not-allowed" }, { status: 403 });
  const faucet = faucetKey();
  if (!faucet) return Response.json({ error: "faucet-off" }, { status: 503 });
  const read = await readBoundedBody(request, FAUCET_MAX_BODY_BYTES);
  if (!read.ok && read.reason === "too-large") return Response.json({ error: "too-large" }, { status: 413 });
  let to: PublicKey;
  try {
    const body = JSON.parse(read.ok ? read.text : "") as { address?: string };
    to = new PublicKey(String(body.address ?? ""));
  } catch {
    return Response.json({ error: "bad-address" }, { status: 400 });
  }
  const ip = clientIp(request);
  const now = (deps.now ?? Date.now)();
  const ops = [
    { key: `faucet:addr:${to.toBase58()}`, limit: 1, windowMs: FAUCET_COOLDOWN_MS, n: 1 },
    { key: `faucet:ip:${ip}`, limit: 1, windowMs: FAUCET_COOLDOWN_MS, n: 1 },
  ];
  const peeked = await getRateStore().peek(now, ops);
  if (!peeked.ok) return Response.json({ error: "cooldown" }, { status: 429, headers: { "retry-after": String(Math.max(1, peeked.retryAfterSec)) } });
  // Atomic in Redis (one Lua script) and in memory (synchronous evaluate +
  // apply), so parallel requests cannot slip between the cooldown peek and
  // the reservation: exactly one takes it, the rest charge nothing.
  const helius = deps.helius ?? (upstreamOf(rpc()) === "helius");
  const attempt = await getRateStore().consume(now, faucetAttemptOps(ip, to.toBase58(), helius));
  if (!attempt.ok) {
    if (attempt.failedKey?.startsWith("upstream:")) noteBudgetDenial("helius", now);
    const error = attempt.failedKey?.startsWith("faucet:reserve:") ? "in-progress" : "rate-limited";
    return Response.json({ error }, { status: 429, headers: { "retry-after": String(Math.max(1, attempt.retryAfterSec)) } });
  }
  try {
    const signature = await (deps.send ?? defaultSend)(to, faucet);
    await getRateStore().consume(now, ops);
    return Response.json({ signature });
  } catch (error) {
    if (error instanceof Error && error.name === "FaucetEmpty") return Response.json({ error: "faucet-empty" }, { status: 503 });
    return Response.json({ error: "send-failed" }, { status: 502 });
  }
}

export const Route = createFileRoute("/api/devnet-faucet")({
  server: {
    handlers: {
      GET: async () => Response.json({ enabled: Boolean(faucetKey()), dripSol: DRIP_SOL }, { headers: { "cache-control": "no-store" } }),
      POST: async ({ request }) => handleDevnetFaucet(request),
    },
  },
});
