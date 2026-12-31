// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server side of wallet-signed claim take-back restore.
 *
 * Stores ciphertext only, keyed by sender wallet, in Redis (same KV pair as
 * the rate store). The server never sees a claim secret, fragment, backup
 * code, or the key-derivation signature: auth is a separate signed message
 * (action + issued-at, 5-minute window) verified with ed25519. A code, email,
 * or message alone can never read or recall anything here — only the wallet
 * signature opens the index, and only the device-held key signature decrypts.
 * Fail closed: no Redis pair, no index (backup code / encrypted file remain).
 */
import { PublicKey } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { Redis } from "@upstash/redis";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { RECALL_MAX_ENTRIES, recallAuthMessage, validRecallEntry, type RecallIndexEntry } from "@/lib/vela/claim-recall-index";

const KEY_PREFIX = "claim-recall:v1:";
const TTL_SECONDS = 180 * 86_400;
const AUTH_WINDOW_MS = 5 * 60_000;
const MAX_BODY = 16_384;

export type RecallRedis = {
  hset: (key: string, field: Record<string, string>) => Promise<unknown>;
  hgetall: (key: string) => Promise<Record<string, string> | null>;
  hlen: (key: string) => Promise<number>;
  expire: (key: string, seconds: number) => Promise<unknown>;
};

export type RecallDeps = { redis?: RecallRedis | null; env?: NodeJS.Dict<string>; now?: number; rateOk?: boolean };

function redisFromEnv(env: NodeJS.Dict<string>): RecallRedis | null {
  const url = env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return new Redis({ url, token }) as unknown as RecallRedis;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function unb64(t: unknown): Uint8Array | null {
  if (typeof t !== "string" || t.length > 512 || !/^[A-Za-z0-9+/]+={0,2}$/.test(t)) return null;
  try { return Uint8Array.from(atob(t), (c) => c.charCodeAt(0)); } catch { return null; }
}

export async function handleClaimRecall(request: Request, deps: RecallDeps = {}): Promise<Response> {
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "forbidden" }, 403);
  const now = deps.now ?? Date.now();
  if (deps.rateOk === undefined) {
    const ip = clientIp(request);
    const result = await getRateStore().consume(now, [
      { key: `claim-recall:${ip}`, limit: 30, windowMs: 60_000 },
      { key: "claim-recall:global", limit: 300, windowMs: 60_000 },
    ]);
    if (!result.ok) return json({ error: "Too many tries. Wait a minute and try again." }, 429);
  } else if (!deps.rateOk) return json({ error: "Too many tries. Wait a minute and try again." }, 429);

  const text = await request.text().catch(() => "");
  if (!text || text.length > MAX_BODY) return json({ error: "bad request" }, 400);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { return json({ error: "bad request" }, 400); }

  const sender = body.sender;
  const action = body.action;
  const issuedAt = body.issuedAt;
  if (typeof sender !== "string" || (action !== "save" && action !== "list") ||
      typeof issuedAt !== "number" || !Number.isFinite(issuedAt) || Math.abs(now - issuedAt) > AUTH_WINDOW_MS) {
    return json({ error: "bad request" }, 400);
  }
  let senderBytes: Uint8Array;
  try {
    const pk = new PublicKey(sender);
    if (pk.toBase58() !== sender) return json({ error: "bad request" }, 400);
    senderBytes = pk.toBytes();
  } catch { return json({ error: "bad request" }, 400); }
  const signature = unb64(body.signature);
  if (!signature || signature.length !== 64) return json({ error: "bad request" }, 400);
  let verified = false;
  try {
    verified = ed25519.verify(signature, new TextEncoder().encode(recallAuthMessage(sender, action, issuedAt)), senderBytes);
  } catch { verified = false; }
  if (!verified) return json({ error: "That wallet signature could not be verified. Nothing was saved or shown." }, 401);

  const redis = deps.redis !== undefined ? deps.redis : redisFromEnv(deps.env ?? process.env);
  if (!redis) return json({ error: "Wallet restore saving is not available right now. Save your take-back code instead." }, 503);
  const key = KEY_PREFIX + sender;
  try {
    if (action === "save") {
      if (!validRecallEntry(body.entry)) return json({ error: "bad request" }, 400);
      const entry = body.entry as RecallIndexEntry;
      const count = await redis.hlen(key);
      const existing = await redis.hgetall(key);
      if (count >= RECALL_MAX_ENTRIES && !(existing && entry.claimAddress in existing)) {
        return json({ error: "Your saved take-back list is full. Save your take-back code instead." }, 409);
      }
      await redis.hset(key, { [entry.claimAddress]: JSON.stringify(entry) });
      await redis.expire(key, TTL_SECONDS);
      return json({ ok: true });
    }
    const all = (await redis.hgetall(key)) ?? {};
    const entries: RecallIndexEntry[] = [];
    for (const raw of Object.values(all)) {
      try {
        const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (validRecallEntry(parsed)) entries.push(parsed);
      } catch { /* malformed stored entry is skipped, never trusted */ }
    }
    entries.sort((a, b) => b.createdAt - a.createdAt);
    return json({ ok: true, entries: entries.slice(0, RECALL_MAX_ENTRIES) });
  } catch {
    return json({ error: "Wallet restore saving is not available right now. Save your take-back code instead." }, 503);
  }
}
