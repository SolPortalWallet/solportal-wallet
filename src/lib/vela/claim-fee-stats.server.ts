// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server side of partner claim-fee stats (POST /api/partner/claim-fee).
 *
 * The sender's client posts {ref, token, partnerFeeRaw, signature} after a
 * split claim link confirms. Nothing is recorded on the client's word: the
 * transaction is fetched from Helius (same keyed RPC + shared upstream budget
 * as the rest of the app) and must prove the exact split on-chain
 * (claim-fee-stats.ts). Records dedupe by signature, aggregate per ref/month,
 * and store no sender address — link-level only, like the swap ledger.
 *
 * With no partner wallet pinned (partner-wallets.ts ships empty) every post
 * is refused before any chain read, so the endpoint is inert until the first
 * partner is pinned. Storage is the same Upstash Redis as the swap ledger,
 * with a memory fallback for local/preview.
 */
import { Redis } from "@upstash/redis";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore, redisCredentials } from "@/lib/rate-store";
import { heliusRpc } from "@/lib/vela/helius.server";
import { clientIp, readJsonBody } from "@/lib/vela/xchain.server";
import { pinnedPartnerWallet } from "@/lib/vela/partner-wallets";
import {
  parseClaimFeePost,
  parseClaimFeeRecord,
  verifyClaimFeeTx,
  type ClaimFeeRecord,
} from "@/lib/vela/claim-fee-stats";

export interface ClaimFeeStore {
  /** Records one verified split. False when the signature was already recorded (replay). */
  put(rec: ClaimFeeRecord): Promise<boolean>;
  month(month: string): Promise<ClaimFeeRecord[]>;
}

const REC_PREFIX = "claimfee:tx:";
const MONTH_PREFIX = "claimfee:month:";
/** Same retention as the swap ledger (~13 months). */
const TTL_SEC = 400 * 24 * 3600;

export class MemoryClaimFeeStore implements ClaimFeeStore {
  private readonly recs = new Map<string, ClaimFeeRecord>();
  async put(rec: ClaimFeeRecord) {
    if (this.recs.has(rec.signature)) return false;
    this.recs.set(rec.signature, { ...rec });
    return true;
  }
  async month(month: string) {
    return [...this.recs.values()].filter((r) => r.month === month).map((r) => ({ ...r }));
  }
}

type RedisLike = Pick<Redis, "set" | "sadd" | "smembers" | "mget" | "expire">;

export class RedisClaimFeeStore implements ClaimFeeStore {
  private readonly redis: RedisLike;
  constructor(redis: RedisLike) {
    this.redis = redis;
  }
  async put(rec: ClaimFeeRecord) {
    // Index first, then the NX set is the dedupe: only the first post of a
    // signature records it, even when two posts race, and a crash between the
    // two writes leaves an index id a replay can still complete (month()
    // skips ids with no record). The index only ever gains verified ids.
    const idx = MONTH_PREFIX + rec.month;
    await this.redis.sadd(idx, rec.signature);
    await this.redis.expire(idx, TTL_SEC);
    const set = await this.redis.set(REC_PREFIX + rec.signature, JSON.stringify(rec), { ex: TTL_SEC, nx: true });
    return Boolean(set);
  }
  async month(month: string) {
    const ids = (await this.redis.smembers(MONTH_PREFIX + month)) as string[];
    const out: ClaimFeeRecord[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      if (!chunk.length) continue;
      const rows = (await this.redis.mget(...chunk.map((id) => REC_PREFIX + id))) as unknown[];
      for (const row of rows) {
        const rec = parseClaimFeeRecord(row);
        if (rec) out.push(rec);
      }
    }
    return out;
  }
}

let storeOverride: ClaimFeeStore | null = null;
let storeCached: ClaimFeeStore | null = null;

export function getClaimFeeStore(): ClaimFeeStore {
  if (storeOverride) return storeOverride;
  if (!storeCached) {
    const creds = redisCredentials(process.env);
    storeCached = creds ? new RedisClaimFeeStore(new Redis({ url: creds.url, token: creds.token })) : new MemoryClaimFeeStore();
  }
  return storeCached;
}

/** Test hook. */
export function setClaimFeeStore(s: ClaimFeeStore | null): void {
  storeOverride = s;
  storeCached = null;
}

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

export type ClaimFeeDeps = {
  now?: number;
  /** Fetches the jsonParsed getTransaction result; injectable for tests. */
  fetchTx?: (signature: string) => Promise<unknown>;
  store?: ClaimFeeStore;
  partnerWallets?: Readonly<Record<string, string>>;
};

async function fetchTxOnChain(signature: string): Promise<unknown> {
  const rpc = (await heliusRpc("getTransaction", [
    signature,
    { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
  ])) as { result?: unknown } | null;
  return rpc?.result ?? null;
}

/**
 * POST /api/partner/claim-fee {ref, token, partnerFeeRaw, signature}.
 * Records the split only when the confirmed transaction proves it on-chain.
 * Every refusal is the same plain 400 (no oracle for probing refs/wallets);
 * a replayed signature answers {recorded:false, duplicate:true} and changes
 * nothing. 20 posts per IP per minute, first-party only.
 */
export async function handleClaimFeePost(request: Request, deps: ClaimFeeDeps = {}): Promise<Response> {
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const now = deps.now ?? Date.now();
  const rate = await getRateStore().consume(now, [{ key: `partner:claim-fee:${clientIp(request)}`, limit: 20, windowMs: 60_000 }]);
  if (!rate.ok) return json({ error: "Too many requests." }, 429);
  const post = parseClaimFeePost(await readJsonBody(request));
  if (!post) return json({ error: "Bad request." }, 400);
  // Inert until a partner wallet is pinned for this ref: no chain read, no record.
  if (!pinnedPartnerWallet(post.ref, deps.partnerWallets)) return json({ error: "Bad request." }, 400);
  let result: unknown;
  try {
    result = await (deps.fetchTx ?? fetchTxOnChain)(post.signature);
  } catch {
    return json({ error: "Couldn't check that transaction just now." }, 503);
  }
  const rec = verifyClaimFeeTx(result, post, now, deps.partnerWallets);
  if (!rec) return json({ error: "Bad request." }, 400);
  const recorded = await (deps.store ?? getClaimFeeStore()).put(rec);
  return json({ recorded, duplicate: !recorded });
}
