// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GET /api/chain-balance?chain=eth|bsc|btc|ton&address=…: read-only native balance of one of the
 * wallet's own receive addresses on another chain, through free public endpoints:
 *   eth  eth_getBalance  ETH_RPC_URL  (default https://ethereum-rpc.publicnode.com)
 *   bsc  eth_getBalance  BSC_RPC_URL  (default https://bsc-rpc.publicnode.com)
 *   btc  mempool.space   GET /api/address/{addr} (confirmed + mempool)
 *   ton  toncenter       GET /api/v2/getAddressBalance (anonymous tier, 1 rps; TONCENTER_API_KEY optional)
 * Proxied (not fetched by the browser) so the page's CSP stays as it is and one cache serves everyone.
 * A slow or broken endpoint is never an error for the screen: the answer is 200 with balance null ("—").
 * Nothing is signed or sent; addresses are not logged.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { pacedToncenterFetch } from "@/lib/toncenter-pacing.server";
import { noteToncenterFailure, observeToncenterFetch, toncenterBudgetFailure } from "@/lib/toncenter-diagnostics.server";
import { validateBtcAddress, validateEvmAddress } from "@/lib/vela/chain-address";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import { parseToncenterBalance } from "@/lib/vela/ton-parse";
import { otherEcosystemCoin, type OtherEcosystemCoin } from "@/lib/vela/other-ecosystem-registry";

export const BALANCE_CHAINS = ["eth", "bsc", "btc", "ton"] as const;
export type BalanceChain = (typeof BALANCE_CHAINS)[number];

const SYMBOL: Record<BalanceChain, string> = { eth: "ETH", bsc: "BNB", btc: "BTC", ton: "GRAM" }; // coin renamed Gram/GRAM 2026-06-15; chain id stays "ton"
const DECIMALS: Record<BalanceChain, number> = { eth: 18, bsc: 18, btc: 8, ton: 9 };
const TIMEOUT_MS = 6_000;
const CACHE_MS = 30_000;
const NO_STORE = { "cache-control": "no-store" } as const;

export type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; sleep?: (ms: number) => Promise<void> };

/** Smallest units (bigint) -> plain decimal string, trailing zeros trimmed ("0" for zero). */
export function formatUnits(units: bigint, decimals: number): string {
  if (units < 0n) return "0";
  const base = 10n ** BigInt(decimals);
  const whole = units / base;
  const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

const EVM_RPC: Record<"eth" | "bsc", { env: string; fallback: string }> = {
  eth: { env: "ETH_RPC_URL", fallback: "https://ethereum-rpc.publicnode.com" },
  bsc: { env: "BSC_RPC_URL", fallback: "https://bsc-rpc.publicnode.com" },
};

function rpcUrl(chain: "eth" | "bsc", env: NodeJS.Dict<string>): string {
  const { env: name, fallback } = EVM_RPC[chain];
  const v = env[name]?.trim();
  return v && /^https:\/\//.test(v) ? v : fallback;
}

async function getJson(f: typeof fetch, url: string, init?: RequestInit): Promise<unknown> {
  const res = await f(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  return res.json();
}

/** Balance in the chain's smallest unit, or null when the endpoint didn't give a usable answer. */
export async function fetchNativeUnits(chain: BalanceChain, address: string, deps: Deps = {}): Promise<bigint | null> {
  const f = deps.fetch ?? fetch;
  const env = deps.env ?? process.env;
  try {
    if (chain === "eth" || chain === "bsc") {
      const j = (await getJson(f, rpcUrl(chain, env), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [address, "latest"] }),
      })) as { result?: unknown };
      return typeof j?.result === "string" && /^0x[0-9a-fA-F]{1,64}$/.test(j.result) ? BigInt(j.result) : null;
    }
    if (chain === "btc") {
      const j = (await getJson(f, `https://mempool.space/api/address/${encodeURIComponent(address)}`)) as Record<string, Record<string, unknown> | undefined>;
      const n = (o: Record<string, unknown> | undefined, k: string) => (typeof o?.[k] === "number" && Number.isSafeInteger(o[k]) ? BigInt(o[k] as number) : null);
      const parts = [n(j?.chain_stats, "funded_txo_sum"), n(j?.chain_stats, "spent_txo_sum"), n(j?.mempool_stats, "funded_txo_sum"), n(j?.mempool_stats, "spent_txo_sum")];
      if (parts.some((p) => p === null)) return null;
      const [cf, cs, mf, ms] = parts as bigint[];
      return cf! - cs! + mf! - ms!;
    }
    const key = env.TONCENTER_API_KEY?.trim();
    return parseToncenterBalance(await getJson(f, `https://toncenter.com/api/v2/getAddressBalance?address=${encodeURIComponent(address)}`, key ? { headers: { "X-API-Key": key } } : undefined));
  } catch {
    return null;
  }
}

function checkAddress(chain: BalanceChain, address: string | null): string | null {
  if (!address) return null;
  if (chain === "btc") {
    const r = validateBtcAddress(address);
    return r.ok ? r.address : null;
  }
  if (chain === "ton") {
    const r = validateTonAddress(address);
    return r.ok ? r.address : null;
  }
  const r = validateEvmAddress(address);
  return r.ok ? r.address : null;
}

/** ERC-20 balanceOf for a PINNED registry contract only — never a caller-supplied contract. */
export async function fetchTokenUnits(coin: OtherEcosystemCoin, address: string, deps: Deps = {}): Promise<bigint | null> {
  const f = deps.fetch ?? fetch;
  const env = deps.env ?? process.env;
  try {
    const data = `0x70a08231${address.slice(2).toLowerCase().padStart(64, "0")}`;
    const j = (await getJson(f, rpcUrl(coin.chain, env), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: coin.contract, data }, "latest"] }),
    })) as { result?: unknown };
    return typeof j?.result === "string" && /^0x[0-9a-fA-F]{1,64}$/.test(j.result) ? BigInt(j.result) : null;
  } catch {
    return null;
  }
}

const cache = new Map<string, { at: number; balance: string | null }>();
export function clearBalanceCache(): void {
  cache.clear();
}

export type BalanceReply = { chain: BalanceChain; symbol: string; balance: string | null; at: number };

export async function handleChainBalance(request: Request, deps: Deps = {}): Promise<Response> {
  const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...extra } });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const url = new URL(request.url);
  const chain = url.searchParams.get("chain") as BalanceChain | null;
  if (!chain || !(BALANCE_CHAINS as readonly string[]).includes(chain)) return json({ error: "Unsupported chain." }, 400);
  const address = checkAddress(chain, url.searchParams.get("address"));
  if (!address) return json({ error: "Bad address." }, 400);
  const tokenParam = url.searchParams.get("token");
  const token = tokenParam ? otherEcosystemCoin(tokenParam) : null;
  if (tokenParam && (!token || token.chain !== chain)) return json({ error: "Unsupported token." }, 400);
  const now = deps.now ?? Date.now();
  const key = `${chain}|${token?.id ?? "native"}|${address}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return json({ chain, symbol: token?.symbol ?? SYMBOL[chain], balance: hit.balance, at: hit.at } satisfies BalanceReply);
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: `chainbal:global`, limit: 600, windowMs: 60_000 },
    // One Home load is 17 reads (5 native legs incl. BTC change + 12 pinned
    // registry tokens) and Home/Market/Receive/send each re-fire them, so
    // the old 30/min per IP exhausted itself on normal navigation and the
    // overflow answered balance null — Joe's phone 2027-01-02 showed most
    // rows "Couldn't read" until the window rolled. 120/min covers several
    // legitimate loads plus the one bounded retry; the global cap above is
    // unchanged and still bounds total upstream load.
    { key: `chainbal:${ip}`, limit: 120, windowMs: 60_000 },
    ...(chain === "ton" ? toncenterBudgetOps("balance", TONCENTER_COST.chainBalance, process.env, ip) : []), // TON: one call + up to two bounded retries (#218), like ton-history
  ]);
  if (!rate.ok) {
    if (chain === "ton") noteToncenterFailure("chain-balance", toncenterBudgetFailure(rate.failedKey), now);
    return json({ chain, symbol: token?.symbol ?? SYMBOL[chain], balance: null, at: now } satisfies BalanceReply, 200);
  }
  // TON Home fires balance + history + USDT + jettons at once against
  // Toncenter's ~1 rps anonymous tier, and this was the one read with no
  // retry at all (phone, 2026-12-12: "— GRAM" over a loading graph while
  // USDT had already landed). Read-only, so the shared paced bounded retry
  // is safe; the graph route passes its own paced fetch into
  // fetchNativeUnits directly and never comes through here. 8 s stays
  // inside this route's 10 s function default (vite.config.ts).
  const seen = chain === "ton" ? observeToncenterFetch(deps.fetch ?? fetch) : null;
  const live = seen ? { ...deps, fetch: pacedToncenterFetch({ ...deps, fetch: seen.fetch }, Date.now() + 8_000, { retries: 2 }) } : deps;
  const units = token ? await fetchTokenUnits(token, address, deps) : await fetchNativeUnits(chain, address, live);
  if (seen && units === null) noteToncenterFailure("chain-balance", seen.failure(), now);
  const balance = units === null ? null : formatUnits(units, token?.decimals ?? DECIMALS[chain]);
  // Failures are not cached: a cached "—" made refresh a no-op for ten
  // seconds. The bounded retry plus per-IP/global limits protect upstream.
  if (units !== null) cache.set(key, { at: now, balance });
  if (cache.size > 2_000) cache.delete(cache.keys().next().value!);
  return json({ chain, symbol: token?.symbol ?? SYMBOL[chain], balance, at: now } satisfies BalanceReply);
}
