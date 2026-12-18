// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Fail-open public chart store in the existing shared Redis/KV, same model
 * as the sparkline stores: a slow, absent or down Redis never delays or
 * breaks a chart, it only means this instance is less warm. Keys carry a
 * public mint/pool/timeframe and values public market data — nothing
 * about a user. Callers validate everything they read back; this file
 * trusts nothing and decides nothing.
 */
import { Redis } from "@upstash/redis";
import { redisCredentials } from "@/lib/rate-store";

export type ChartKv = {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown, ttlMs: number) => Promise<void>;
};

let redis: Redis | null | undefined;
function sharedRedis(): Redis | null {
  if (redis === undefined) {
    const c = redisCredentials(process.env);
    redis = c ? new Redis({ url: c.url, token: c.token }) : null;
  }
  return redis;
}
const timed = <T,>(p: Promise<T>) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timeout")), 600))]);

export const sharedChartKv: ChartKv = {
  get: async (key) => {
    const r = sharedRedis();
    return r ? timed(r.get(key)).catch(() => null) : null;
  },
  set: async (key, value, ttlMs) => {
    const r = sharedRedis();
    if (r) await timed(r.set(key, value, { ex: Math.max(1, Math.round(ttlMs / 1000)) })).catch(() => {});
  },
};
