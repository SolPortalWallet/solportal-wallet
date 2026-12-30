// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * POST /api/stonfi-quote: pinned STON.fi CP quotes. Trust order: fresh
 * deployed router/pool/master code hashes on EVERY entry (2026-12-16, B-M1
 * narrowed; first-use trust pins in mainnet-core.ts, hashed locally, no
 * cache — official docs calling pools immutable and router upgrades
 * time-locked is their claim, not our proof, and a time-locked router is
 * still upgradeable), plus VOLYA v2.1 noprovision's version/LP getters,
 * then fresh on-chain get_pool_type + get_pool_data via Toncenter (type constant_product,
 * unlocked, router and both router wallets exactly the pins in either token
 * order, fees exactly the pinned expectation), local math (v2.2 exact
 * official FunC; v2.1 unpublished source, so a model gated by the pinned
 * code hashes and this simulate cross-check, not audited),
 * then the pinned-pool STON.fi simulate as a cross-check only (returned
 * pool/router/wallets/type re-checked, ask_units within 10 bps of local net,
 * min_ask_units never trusted). Any disagreement is unavailable, never a
 * repaired quote. No wallet address is accepted or sent (simulate needs
 * none — live-verified 2026-12-13: ask_units is net of the 50 bps referral,
 * diffs vs no-referral matched ceil(base_out*50/10000) within 1 unit on all
 * three pools, both directions). Toncenter v3 shapes live-captured
 * 2026-12-13: nums hex, addresses cells, pool type a string cell. A valid
 * hash that differs is the named "code-changed" refusal (409) before any
 * pool read or simulate; frozen/missing/junk is no quote. Toncenter stays
 * trusted transport and data inside the same code still moves (the fees/
 * unlocked checks below are what bound that here); pTON, the router jetton
 * wallets and the referral Vault stay unhashed.
 */
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { pacedToncenterFetch } from "@/lib/toncenter-pacing.server";
import { clientIp } from "@/lib/vela/xchain.server";
import { DEDUST_TRADE_CAP_TON, STONFI_FEE_ADDRESS, STONFI_NATIVE_SENTINEL, STONFI_PTON_MASTER, STONFI_REF_FEE_BPS, stonfiJetton, type StonfiJetton } from "@/lib/vela/mainnet-core";
import { evaluateStonfiQuoteResult, parseStonfiQuoteRequest, stonfiSimulateAgrees, type StonfiQuote, type StonfiQuoteRequest } from "@/lib/vela/stonfi-quote";
import { stackNum, stackTrue } from "@/lib/vela/dedust-quote.server";
import { activeAccountCodeHash } from "@/lib/vela/gram-staking.server";

const NO_STORE = { "cache-control": "no-store" } as const;
export type StonfiDeps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; sleep?: (ms: number) => Promise<void> };
class RateLimited extends Error {}
type StackEntry = { type?: unknown; value?: unknown };
type Ton = typeof import("@ton/core");

async function runGet(deps: StonfiDeps, address: string, method: string): Promise<StackEntry[] | null> {
  const f = deps.fetch ?? fetch;
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  let res: Response;
  try {
    res = await f("https://toncenter.com/api/v3/runGetMethod", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { "X-API-Key": key } : {}) },
      body: JSON.stringify({ address, method, stack: [] }),
      signal: AbortSignal.timeout(8_000),
    });
  } catch { return null; }
  if (res.status === 429) throw new RateLimited("toncenter 429");
  const j = (await res.json().catch(() => null)) as { exit_code?: unknown; stack?: unknown } | null;
  return res.status >= 200 && res.status < 300 && j?.exit_code === 0 && Array.isArray(j.stack) ? (j.stack as StackEntry[]) : null;
}

function cellAddress(ton: Ton, e: StackEntry | undefined): string | null {
  if (!e || (e.type !== "cell" && e.type !== "slice") || typeof e.value !== "string" || e.value.length > 4096) return null;
  try {
    const s = ton.Cell.fromBase64(e.value).beginParse();
    const a = s.loadAddress();
    return a && s.remainingBits === 0 && s.remainingRefs === 0 && a.workChain === 0 ? a.toString() : null;
  } catch { return null; }
}
function cellString(ton: Ton, e: StackEntry | undefined): string | null {
  if (!e || (e.type !== "cell" && e.type !== "slice") || typeof e.value !== "string" || e.value.length > 4096) return null;
  try { return ton.Cell.fromBase64(e.value).beginParse().loadStringTail(); } catch { return null; }
}

export type StonfiQuoteResult = StonfiQuote & { pool: string; router: string };

/** Validate one simulate answer against pins + local net. Exported for tests. */
export function checkSimulate(raw: unknown, entry: StonfiJetton, request: StonfiQuoteRequest, localOut: bigint): boolean {
  const j = raw as Record<string, unknown> | null;
  const router = j?.router as Record<string, unknown> | undefined;
  if (!j || !router) return false;
  const buy = request.direction === "TON_TO_JETTON";
  if (
    j.pool_address !== entry.pool || j.router_address !== entry.router ||
    j.offer_address !== (buy ? STONFI_NATIVE_SENTINEL : entry.master) ||
    j.ask_address !== (buy ? entry.master : STONFI_NATIVE_SENTINEL) ||
    j.offer_jetton_wallet !== (buy ? entry.routerPtonWallet : entry.routerJettonWallet) ||
    j.ask_jetton_wallet !== (buy ? entry.routerJettonWallet : entry.routerPtonWallet) ||
    j.offer_units !== request.amountIn.toString() ||
    router.address !== entry.router || router.major_version !== entry.stonfiRouter.major || router.minor_version !== entry.stonfiRouter.minor ||
    router.router_type !== "ConstantProduct" || router.is_locked !== false ||
    router.pton_master_address !== STONFI_PTON_MASTER || router.pton_wallet_address !== entry.routerPtonWallet ||
    (entry.stonfiRouter.version === "2.1-noprovision" && (router.pton_version !== "2.1" || router.pool_creation_enabled !== false || router.liquidity_provision_disabled !== true))
  ) return false;
  return typeof j.ask_units === "string" && /^\d{1,40}$/.test(j.ask_units) && stonfiSimulateAgrees(localOut, BigInt(j.ask_units));
}

async function accountCodeHash(deps: StonfiDeps, ton: Ton, address: string): Promise<string | null> {
  const f = deps.fetch ?? fetch; const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim(); let res: Response;
  try { res = await f(`https://toncenter.com/api/v2/getAddressInformation?address=${encodeURIComponent(address)}`, { headers: key ? { "X-API-Key": key } : {}, signal: AbortSignal.timeout(8_000) }); } catch { return null; }
  if (res.status === 429) throw new RateLimited("toncenter 429"); // hard stop, no later calls
  return activeAccountCodeHash(ton, { status: res.status, json: await res.json().catch(() => null) });
}
/**
 * Fresh identity for every entry, sequential: router, pool and master code
 * against their pins, then (v2.1 only) the version and LP-disabled getters.
 * Stops at the first refusal, so a mismatch or 429 never spends a pool
 * read or a simulate. Exported for adversarial tests; production passes a
 * table entry only. A changed getter answer under unchanged code is
 * unavailable (null), not a named code change.
 */
export async function checkStonfiIdentity(deps: StonfiDeps, ton: Ton, entry: StonfiJetton): Promise<true | null | "code-changed"> {
  for (const [address, pin] of [
    [entry.router, entry.stonfiRouter.routerCodeHash],
    [entry.pool, entry.stonfiRouter.poolCodeHash],
    [entry.master, entry.masterCodeHash],
  ] as const) {
    const hash = await accountCodeHash(deps, ton, address);
    if (!hash) return null;
    if (hash !== pin) return "code-changed";
  }
  if (entry.stonfiRouter.version !== "2.1-noprovision") return true;
  const v = await runGet(deps, entry.router, "get_router_version");
  if (!v || v.length !== 3 || stackNum(v[0]) !== 2n || stackNum(v[1]) !== 1n || cellString(ton, v[2]) !== "noprovision") return null;
  const lp = await runGet(deps, entry.router, "get_liquidity_provision_disabled");
  return lp && lp.length === 1 && stackTrue(lp[0]) ? true : null;
}

export async function readStonfiQuote(deps: StonfiDeps, request: StonfiQuoteRequest): Promise<StonfiQuoteResult | null | "rate-limited" | "thin" | "sell-cap" | "code-changed"> {
  try {
    const entry = stonfiJetton(request.jettonId);
    if (!entry) return null;
    const ton = await import("@ton/core");
    const identity = await checkStonfiIdentity(deps, ton, entry);
    if (identity !== true) return identity;
    const type = await runGet(deps, entry.pool, "get_pool_type");
    if (!type || type.length !== 1 || cellString(ton, type[0]) !== "constant_product") return null;
    const d = await runGet(deps, entry.pool, "get_pool_data");
    if (!d || d.length !== 12) return null; // exactly the CP shape; typed pools append
    if (stackNum(d[0]) !== 0n) return null; // locked (or junk)
    if (cellAddress(ton, d[1]) !== entry.router) return null;
    const reserve0 = stackNum(d[3]); const reserve1 = stackNum(d[4]);
    const token0 = cellAddress(ton, d[5]); const token1 = cellAddress(ton, d[6]);
    const lp = stackNum(d[7]); const protocol = stackNum(d[8]);
    if (reserve0 === null || reserve1 === null || lp === null || protocol === null) return null;
    // Match wallets, never assume order.
    let coinReserve: bigint; let gramReserve: bigint;
    if (token0 === entry.routerJettonWallet && token1 === entry.routerPtonWallet) { coinReserve = reserve0; gramReserve = reserve1; }
    else if (token0 === entry.routerPtonWallet && token1 === entry.routerJettonWallet) { gramReserve = reserve0; coinReserve = reserve1; }
    else return null;
    const buy = request.direction === "TON_TO_JETTON";
    if (request.amountIn * 10_000n > (buy ? gramReserve : coinReserve) * 100n) return "thin";
    const quotedAtMs = deps.now ?? Date.now();
    const quote = evaluateStonfiQuoteResult({
      request, reserveIn: buy ? gramReserve : coinReserve, reserveOut: buy ? coinReserve : gramReserve,
      lpFeeBps: Number(lp), protocolFeeBps: Number(protocol), quotedAtMs, nowMs: quotedAtMs,
    });
    if (!quote) return null;
    if (quote === "sell-cap") return "sell-cap"; // named beta cap; no simulate for an untradeable size
    const params = new URLSearchParams({
      offer_address: buy ? STONFI_NATIVE_SENTINEL : entry.master,
      ask_address: buy ? entry.master : STONFI_NATIVE_SENTINEL,
      units: request.amountIn.toString(),
      slippage_tolerance: String(request.slippageBps / 10_000),
      pool_address: entry.pool,
      referral_address: STONFI_FEE_ADDRESS,
      referral_fee_bps: String(STONFI_REF_FEE_BPS),
    });
    let res: Response;
    try {
      res = await (deps.fetch ?? fetch)(`https://api.ston.fi/v1/swap/simulate?${params}`, { method: "POST", signal: AbortSignal.timeout(8_000) });
    } catch { return null; }
    if (res.status === 429) return "rate-limited";
    if (!res.ok) return null;
    const sim = await res.json().catch(() => null);
    if (!checkSimulate(sim, entry, request, BigInt(quote.amountOut))) return null;
    return { ...quote, pool: entry.pool, router: entry.router };
  } catch (e) {
    return e instanceof RateLimited ? "rate-limited" : null;
  }
}

export async function handleStonfiQuote(request: Request, deps: StonfiDeps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const read = await readBoundedBody(request, 2_048);
  if (!read.ok) return json({ error: read.reason === "too-large" ? "Too large." : "Bad request." }, read.reason === "too-large" ? 413 : 400);
  const text = read.text;
  let body: unknown;
  try { body = JSON.parse(text); } catch { return json({ error: "Bad request." }, 400); }
  const parsed = parseStonfiQuoteRequest(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const now = deps.now ?? Date.now();
  const ip = clientIp(request);
  // Tap-only like DeDust; v2.2 is 5 Toncenter calls (router/pool/master code
  // + pool type/data), VOLYA 7 (plus version/LP), each + 1 bounded STON.fi
  // simulate the route limits bound. At 5 units the 12/min route could spend
  // the whole 60/min optional tier; no ceiling was raised for the code calls.
  const rate = await getRateStore().consume(now, [
    { key: "stonfiquote:global", limit: 12, windowMs: 60_000 },
    { key: `stonfiquote:${ip}`, limit: 6, windowMs: 60_000 },
    ...toncenterBudgetOps("optional", stonfiJetton(parsed.request.jettonId)?.stonfiRouter.version === "2.1-noprovision" ? TONCENTER_COST.stonfiQuoteV21 : TONCENTER_COST.stonfiQuote, process.env, ip),
  ]);
  if (!rate.ok) return json({ error: "Too many quote requests. Wait a minute." }, 429);
  const live: StonfiDeps = {
    ...deps,
    fetch: pacedToncenterFetch(deps, Date.now() + 24_000, {
      retries: 3,
      onRetry: async () => (await getRateStore().consume(Date.now(), toncenterBudgetOps("optional", TONCENTER_COST.retry, process.env, ip))).ok,
    }),
  };
  const quote = await readStonfiQuote(live, parsed.request);
  if (quote === "code-changed") return json({ error: "Contracts changed since SolPortal verified them. Nothing was sent." }, 409);
  if (quote === "rate-limited") return json({ error: "Quote data is busy right now. Try again shortly." }, 429);
  if (quote === "thin") return json({ error: "This pool is too thin for that amount. Try smaller. Nothing was sent." }, 400);
  if (quote === "sell-cap") return json({ error: `Beta cap: up to ${DEDUST_TRADE_CAP_TON} GRAM estimated receive per ${stonfiJetton(parsed.request.jettonId)?.symbol ?? "coin"} sell. Try a smaller amount. Nothing was sent.` }, 400);
  if (!quote) return json({ error: "Couldn't get a STON.fi quote right now. Nothing was sent." }, 502);
  return json(quote);
}
