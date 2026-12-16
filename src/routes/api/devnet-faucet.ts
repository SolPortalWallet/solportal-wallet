// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";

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

/** POST /api/devnet-faucet. Cooldown is recorded only after a successful send. */
export async function handleDevnetFaucet(request: Request, deps: FaucetDeps = {}): Promise<Response> {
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
  if (!peeked.ok) return Response.json({ error: "cooldown" }, { status: 429 });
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
