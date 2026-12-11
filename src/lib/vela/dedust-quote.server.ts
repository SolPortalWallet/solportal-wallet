// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * POST /api/dedust-quote: DeDust TON <-> USDT QUOTES ONLY — swapping is not
 * enabled. Read-only Toncenter get-methods; no signing, no swap message, no
 * broadcast, no wallet address accepted or needed, no tracking, no new env
 * (the existing optional TONCENTER_API_KEY is read exactly as ton-send.server
 * reads it). Instaswap USDT -> SOL is deliberately absent: its TON jetton
 * deposit spec (master, destination semantics, memo/forward) is unconfirmed.
 *
 * Get-method stacks verified, not guessed (official DeDust hub reference plus
 * a bounded live read-only capture 2026-12-11, sequential, no funds):
 * - Factory get_pool_address(pool_type:int, asset0:slice, asset1:slice)
 *   -> [pool_addr slice]; volatile = 0. get_vault_address(asset:slice)
 *   -> [vault_addr slice]. Toncenter v3 returns slices as {type:"cell"}.
 * - Asset TL-B: native$0000; jetton$0001 workchain_id:int8 address:uint256.
 * - Pool get_assets -> [native, pinned USDT], is_stable -> 0x0,
 *   get_reserves -> [num, num] (hex), estimate_swap_out(asset_in, amount_in)
 *   -> [asset_out, amount_out, trade_fee] in both directions.
 * - get_start_at is documented but the deployed pool exits 11 for it, so it is
 *   NOT required here; a signing PR must resolve readiness/start-time first.
 *
 * Derived identity (pool, both vaults, asset order, volatile) is cached in
 * memory for 5 minutes because derivation is deterministic and anonymous
 * Toncenter is ~1 rps; account states, reserves and the estimate are read
 * fresh for every quote. Requests are sequential, never retried, and a 429
 * stops the whole quote immediately. Toncenter remains trusted transport for
 * get-methods (same residual as the USDT read); a quote is display data.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { clientIp } from "@/lib/vela/xchain.server";
import {
  DEDUST_FACTORY, DEDUST_POOL_TYPE_VOLATILE, USDT_MASTER, checkPoolAssets, directionAssets,
  evaluateDedustQuote, parseDedustQuoteRequest,
  type DedustAsset, type DedustQuote, type DedustQuoteRequest,
} from "@/lib/vela/dedust-quote";

const TIMEOUT_MS = 8_000;
const IDENTITY_TTL_MS = 5 * 60_000;
const NO_STORE = { "cache-control": "no-store" } as const;

export type DedustIdentity = { pool: string; nativeVault: string; usdtVault: string; nativeIndex: 0 | 1; atMs: number };
export type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; cache?: Map<string, DedustIdentity> };
const identityCache = new Map<string, DedustIdentity>();

class RateLimited extends Error {}

async function toncenter(deps: Deps, path: string, body?: unknown, version = "v2"): Promise<{ status: number; json: unknown } | null> {
  const f = deps.fetch ?? fetch;
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  let res: Response;
  try {
    res = await f(`https://toncenter.com/api/${version}/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(key ? { "X-API-Key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (res.status === 429) throw new RateLimited("toncenter 429"); // hard stop, no retry, no further calls
  return { status: res.status, json: await res.json().catch(() => null) };
}

type StackEntry = { type?: unknown; value?: unknown };
async function runGet(deps: Deps, address: string, method: string, stack: unknown[]): Promise<StackEntry[] | null> {
  const r = await toncenter(deps, "runGetMethod", { address, method, stack }, "v3");
  const j = r?.json as { exit_code?: unknown; stack?: unknown } | null;
  return r && r.status >= 200 && r.status < 300 && j?.exit_code === 0 && Array.isArray(j.stack) ? (j.stack as StackEntry[]) : null;
}

/** Toncenter v3 numbers arrive hex ("0x…"); decimal also accepted. Negative/huge/junk = null. */
export function stackNum(e: StackEntry | undefined): bigint | null {
  return e?.type === "num" && typeof e.value === "string" && /^(0x[0-9a-fA-F]{1,64}|\d{1,40})$/.test(e.value) ? BigInt(e.value) : null;
}

async function accountActive(deps: Deps, address: string): Promise<boolean> {
  const r = await toncenter(deps, `getAddressInformation?address=${encodeURIComponent(address)}`);
  const j = r?.json as { ok?: unknown; result?: { state?: unknown } } | null;
  return j?.ok === true && j.result?.state === "active"; // uninitialized/frozen/malformed: no quote
}

type Ton = typeof import("@ton/core");

/** Asset cell per official TL-B. Only the two pinned assets can be built. */
export function assetCell(ton: Ton, asset: DedustAsset) {
  if (asset === "native") return ton.beginCell().storeUint(0, 4).endCell();
  const master = ton.Address.parse(USDT_MASTER);
  return ton.beginCell().storeUint(1, 4).storeInt(master.workChain, 8).storeBuffer(master.hash).endCell();
}

/** Strict Asset parse: native, or the pinned USDT master exactly. Trailing bits/refs, extra currencies and copycats = null. */
export function parseAssetCell(ton: Ton, e: StackEntry | undefined): DedustAsset | null {
  if (!e || (e.type !== "cell" && e.type !== "slice") || typeof e.value !== "string" || e.value.length > 4096) return null;
  try {
    const s = ton.Cell.fromBase64(e.value).beginParse();
    const tag = s.loadUint(4);
    if (tag === 0) return s.remainingBits === 0 && s.remainingRefs === 0 ? "native" : null;
    if (tag !== 1) return null;
    const workChain = s.loadInt(8);
    const hash = s.loadBuffer(32);
    if (s.remainingBits !== 0 || s.remainingRefs !== 0) return null;
    return new ton.Address(workChain, hash).toRawString() === ton.Address.parse(USDT_MASTER).toRawString() ? "usdt" : null;
  } catch {
    return null;
  }
}

function cellAddress(ton: Ton, e: StackEntry | undefined): string | null {
  if (!e || (e.type !== "cell" && e.type !== "slice") || typeof e.value !== "string" || e.value.length > 4096) return null;
  try {
    const s = ton.Cell.fromBase64(e.value).beginParse();
    const address = s.loadAddress();
    return address && s.remainingBits === 0 && s.remainingRefs === 0 && address.workChain === 0 ? address.toString() : null;
  } catch {
    return null;
  }
}

const slice = (cell: { toBoc(): Buffer }) => ({ type: "slice", value: cell.toBoc().toString("base64") });

async function identity(deps: Deps, ton: Ton, nowMs: number): Promise<DedustIdentity | null> {
  const cache = deps.cache ?? identityCache;
  const hit = cache.get(DEDUST_FACTORY);
  if (hit && nowMs - hit.atMs < IDENTITY_TTL_MS && nowMs >= hit.atMs) return hit;
  const native = slice(assetCell(ton, "native"));
  const usdt = slice(assetCell(ton, "usdt"));
  const poolStack = await runGet(deps, DEDUST_FACTORY, "get_pool_address", [{ type: "num", value: String(DEDUST_POOL_TYPE_VOLATILE) }, native, usdt]);
  const pool = poolStack?.length === 1 ? cellAddress(ton, poolStack[0]) : null;
  if (!pool) return null;
  const nativeVaultStack = await runGet(deps, DEDUST_FACTORY, "get_vault_address", [native]);
  const nativeVault = nativeVaultStack?.length === 1 ? cellAddress(ton, nativeVaultStack[0]) : null;
  if (!nativeVault) return null;
  const usdtVaultStack = await runGet(deps, DEDUST_FACTORY, "get_vault_address", [usdt]);
  const usdtVault = usdtVaultStack?.length === 1 ? cellAddress(ton, usdtVaultStack[0]) : null;
  if (!usdtVault) return null;
  const assets = await runGet(deps, pool, "get_assets", []);
  const checked = assets ? checkPoolAssets(assets.map((e) => parseAssetCell(ton, e))) : null;
  if (!checked) return null;
  const stable = await runGet(deps, pool, "is_stable", []);
  if (!stable || stable.length !== 1 || stackNum(stable[0]) !== 0n) return null; // volatile only
  const value: DedustIdentity = { pool, nativeVault, usdtVault, nativeIndex: checked.nativeIndex, atMs: nowMs };
  cache.set(DEDUST_FACTORY, value);
  return value;
}

export type DedustQuoteResult = DedustQuote & { pool: string; vault: string; factory: string };

/** One fresh quote, or null when unavailable. Throws nothing; 429 surfaces as "rate-limited". */
export async function readDedustQuote(deps: Deps, request: DedustQuoteRequest): Promise<DedustQuoteResult | null | "rate-limited"> {
  try {
    const ton = await import("@ton/core");
    const nowMs = deps.now ?? Date.now();
    const id = await identity(deps, ton, nowMs);
    if (!id) return null;
    const { assetIn } = directionAssets(request.direction);
    const vault = assetIn === "native" ? id.nativeVault : id.usdtVault;
    if (!(await accountActive(deps, id.pool))) return null;
    if (!(await accountActive(deps, vault))) return null;
    const reserves = await runGet(deps, id.pool, "get_reserves", []);
    if (!reserves || reserves.length !== 2) return null;
    const reserve0 = stackNum(reserves[0]);
    const reserve1 = stackNum(reserves[1]);
    if (reserve0 === null || reserve1 === null) return null;
    const nativeReserve = id.nativeIndex === 0 ? reserve0 : reserve1;
    const usdtReserve = id.nativeIndex === 0 ? reserve1 : reserve0;
    const estimate = await runGet(deps, id.pool, "estimate_swap_out", [
      slice(assetCell(ton, assetIn)),
      { type: "num", value: request.amountIn.toString() },
    ]);
    if (!estimate || estimate.length !== 3) return null;
    const amountOut = stackNum(estimate[1]);
    const tradeFee = stackNum(estimate[2]);
    if (amountOut === null || tradeFee === null) return null;
    // Quoted at the moment the estimate returned; evaluate re-checks freshness
    // against the same clock so a slow upstream cannot mint an old quote.
    const quotedAtMs = deps.now ?? Date.now();
    const quote = evaluateDedustQuote({
      request,
      reserveIn: assetIn === "native" ? nativeReserve : usdtReserve,
      reserveOut: assetIn === "native" ? usdtReserve : nativeReserve,
      assetOut: parseAssetCell(ton, estimate[0]),
      amountOut, tradeFee, quotedAtMs, nowMs: quotedAtMs,
    });
    return quote ? { ...quote, pool: id.pool, vault, factory: DEDUST_FACTORY } : null;
  } catch (e) {
    if (e instanceof RateLimited) return "rate-limited";
    return null;
  }
}

export async function handleDedustQuote(request: Request, deps: Deps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const text = await request.text().catch(() => "");
  if (text.length > 2_048) return json({ error: "Too large." }, 413);
  let body: unknown;
  try { body = JSON.parse(text); } catch { return json({ error: "Bad request." }, 400); }
  const parsed = parseDedustQuoteRequest(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const now = deps.now ?? Date.now();
  // Each quote is 4-9 upstream get-methods and no UI calls this yet (audit
  // C-M1: the live API was the best Toncenter amplifier), so single digits
  // per minute globally, charged at worst-case cost to the optional tier,
  // which can never take the send/read headroom. Raise when a UI ships.
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: "dedustquote:global", limit: 8, windowMs: 60_000 },
    { key: `dedustquote:${ip}`, limit: 4, windowMs: 60_000 },
    ...toncenterBudgetOps("optional", 9, process.env, ip),
  ]);
  if (!rate.ok) return json({ error: "Too many quote requests. Wait a minute." }, 429);
  const quote = await readDedustQuote(deps, parsed.request);
  if (quote === "rate-limited") return json({ error: "Quote data is busy right now. Try again shortly." }, 429);
  if (!quote) return json({ error: "Couldn't get a DeDust quote right now. Quotes only — swapping not enabled." }, 502);
  return json(quote);
}
