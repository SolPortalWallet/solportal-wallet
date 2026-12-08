// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { getRateStore } from "@/lib/rate-store";

/**
 * One shared per-minute budget per paid upstream (Helius, Jupiter), across every route that
 * spends it: rpc proxy, swap-build, quotes, prices, activity, incinerator, explore. Per-IP limits
 * stay on each route; this is the ceiling the whole app can't go over. Override with
 * UPSTREAM_HELIUS_PER_MIN / UPSTREAM_JUPITER_PER_MIN.
 */
export type Upstream = "helius" | "jupiter";

const DEFAULTS: Record<Upstream, number> = { helius: 1_500, jupiter: 600 };

export function upstreamOf(url: string): Upstream | null {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (host.endsWith("helius-rpc.com") || host.endsWith("helius.xyz") || host.endsWith("helius.dev")) return "helius";
  if (host === "jup.ag" || host.endsWith(".jup.ag")) return "jupiter";
  return null;
}

export function upstreamLimit(u: Upstream, env: Record<string, string | undefined> = process.env): number {
  const raw = Number(env[u === "helius" ? "UPSTREAM_HELIUS_PER_MIN" : "UPSTREAM_JUPITER_PER_MIN"]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULTS[u];
}

export class UpstreamBusyError extends Error {
  readonly upstream: Upstream;
  constructor(upstream: Upstream) {
    super(`${upstream} budget exhausted, try again in a minute`);
    this.upstream = upstream;
  }
}

/** Spend `n` calls of the upstream this url belongs to. Resolves true when allowed (or not a paid upstream). */
export async function spendUpstream(url: string, n = 1, now = Date.now()): Promise<boolean> {
  const u = upstreamOf(url);
  if (!u) return true;
  const r = await getRateStore().consume(now, [{ key: `upstream:${u}`, limit: upstreamLimit(u), windowMs: 60_000, n }]);
  return r.ok;
}

/** spendUpstream, throwing UpstreamBusyError when denied. */
export async function requireUpstream(url: string, n = 1): Promise<void> {
  if (!(await spendUpstream(url, n))) throw new UpstreamBusyError(upstreamOf(url)!);
}
