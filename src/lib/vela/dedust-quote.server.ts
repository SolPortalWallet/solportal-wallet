// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * POST /api/dedust-quote: DeDust TON <-> pinned jetton quotes for the Telegram
 * trade panel. Read-only Toncenter get-methods; no signing, no swap message, no
 * broadcast here (the device signer builds it from pins), no wallet address
 * accepted or needed, no tracking, no new env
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
 * - Pool get_assets -> [native, pinned jetton], is_stable -> 0x0,
 *   get_reserves -> [num, num] (hex), estimate_swap_out(asset_in, amount_in)
 *   -> [asset_out, amount_out, trade_fee] in both directions.
 * - get_start_at is documented but the deployed pool exits 11 for it and the
 *   official @dedust/sdk never calls it (checked 2026-12-12). Readiness is the
 *   SDK's own rule instead, checked fresh per quote: pool active with reserves
 *   above zero, BOTH vaults active, jetton vault is_ready true (-0x1).
 * - Derived pool/vaults must also equal the pins in mainnet-core.ts: a lying
 *   or buggy RPC naming a different pool through the factory gets no quote.
 * - Deployed code hashes (2026-12-16, B-M1 narrowed): pool, native vault,
 *   jetton vault and master are read fresh FIRST on every quote, before the
 *   identity cache is even consulted, and each active code cell is hashed
 *   locally against its pin (first-use trust — mainnet-core.ts). The pool
 *   and vault responses already carried those cells and the old active
 *   check discarded them, so only the master is a new call. A valid hash
 *   that differs is the named "code-changed" refusal (409), distinct from
 *   busy/unavailable; frozen, missing or junk code is simply no quote. No
 *   cache and no auto-accept: a legitimate upgrade takes that coin down
 *   until a reviewed PR re-pins. Honest limit: Toncenter stays trusted
 *   transport, so this stops a real upgrade seen through it, not a lying
 *   RPC echoing pinned cells; data inside the same code still moves.
 *
 * Derived identity (pool, both vaults, asset order, volatile) is cached in
 * memory for 5 minutes PER ENTRY (a warm USDT identity never warms NOT)
 * because derivation is deterministic and anonymous
 * Toncenter is ~1 rps; contract code hashes, reserves and the estimate are
 * read fresh for every quote (a warm identity never skips a code check). Requests are sequential and, at the route, paced
 * past anonymous Toncenter's ~1 rps window with at most three budgeted
 * 429/5xx/network retries (toncenter-pacing.server.ts — unpaced, the USDT
 * read right before this quote 429d on the phone 2026-12-12, and this
 * then-6-11-call quote was next); a 429 that survives those retries still stops
 * the whole quote immediately. Toncenter remains trusted transport for
 * get-methods (same residual as the USDT read); a quote can be
 * understated by a lying RPC, but the signer pins destination/recipient and
 * the reviewed minimum is enforced on-chain by the pool.
 */
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { pacedToncenterFetch } from "@/lib/toncenter-pacing.server";
import { clientIp } from "@/lib/vela/xchain.server";
import {
  DEDUST_FACTORY, DEDUST_NATIVE_VAULT, DEDUST_POOL_TYPE_VOLATILE,
  checkPoolAssets, dedustJetton, directionAssets,
  evaluateDedustQuoteResult, parseDedustQuoteRequest,
  type DedustAsset, type DedustJetton, type DedustQuote, type DedustQuoteRequest,
} from "@/lib/vela/dedust-quote";
import { DEDUST_NATIVE_VAULT_CODE_HASH, DEDUST_TRADE_CAP_TON } from "@/lib/vela/mainnet-core";
import { activeAccountCodeHash } from "@/lib/vela/gram-staking.server";

const TIMEOUT_MS = 8_000;
const IDENTITY_TTL_MS = 5 * 60_000;
const NO_STORE = { "cache-control": "no-store" } as const;

export type DedustIdentity = { pool: string; nativeVault: string; jettonVault: string; nativeIndex: 0 | 1; atMs: number };
export type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; cache?: Map<string, DedustIdentity>; sleep?: (ms: number) => Promise<void> };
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

/** TVM true is -1; Toncenter v3 spells it "-0x1". Anything else (0, junk) is not ready. */
export function stackTrue(e: StackEntry | undefined): boolean {
  return e?.type === "num" && (e.value === "-0x1" || e.value === "-1");
}

type Ton = typeof import("@ton/core");

/**
 * Fresh deployed-code check, sequential and in this exact order: pool,
 * native vault, jetton vault, master. Stops at the first refusal, so a
 * mismatch or a 429 (thrown by the transport) never spends a later call —
 * no identity derivation, readiness, reserves or estimate after it.
 */
async function checkDedustCode(deps: Deps, ton: Ton, entry: DedustJetton): Promise<true | null | "code-changed"> {
  for (const [address, pin] of [
    [entry.pool, entry.poolCodeHash],
    [DEDUST_NATIVE_VAULT, DEDUST_NATIVE_VAULT_CODE_HASH],
    [entry.jettonVault, entry.jettonVaultCodeHash],
    [entry.master, entry.masterCodeHash],
  ] as const) {
    const hash = activeAccountCodeHash(ton, await toncenter(deps, `getAddressInformation?address=${encodeURIComponent(address)}`));
    if (!hash) return null; // frozen/uninitialized/missing/junk/non-2xx: no quote, not a named change
    if (hash !== pin) return "code-changed";
  }
  return true;
}

/** Asset cell per official TL-B. Only native or the quoted table entry can be built. */
export function assetCell(ton: Ton, asset: DedustAsset, entry: DedustJetton) {
  if (asset === "native") return ton.beginCell().storeUint(0, 4).endCell();
  const master = ton.Address.parse(entry.master);
  return ton.beginCell().storeUint(1, 4).storeInt(master.workChain, 8).storeBuffer(master.hash).endCell();
}

/** Strict Asset parse: native, or the quoted entry's master exactly (another pinned jetton is still the wrong asset here). Trailing bits/refs, extra currencies and copycats = null. */
export function parseAssetCell(ton: Ton, e: StackEntry | undefined, entry: DedustJetton): DedustAsset | null {
  if (!e || (e.type !== "cell" && e.type !== "slice") || typeof e.value !== "string" || e.value.length > 4096) return null;
  try {
    const s = ton.Cell.fromBase64(e.value).beginParse();
    const tag = s.loadUint(4);
    if (tag === 0) return s.remainingBits === 0 && s.remainingRefs === 0 ? "native" : null;
    if (tag !== 1) return null;
    const workChain = s.loadInt(8);
    const hash = s.loadBuffer(32);
    if (s.remainingBits !== 0 || s.remainingRefs !== 0) return null;
    return new ton.Address(workChain, hash).toRawString() === ton.Address.parse(entry.master).toRawString() ? "jetton" : null;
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

async function identity(deps: Deps, ton: Ton, entry: DedustJetton, nowMs: number): Promise<DedustIdentity | null> {
  const cache = deps.cache ?? identityCache;
  const key = `${DEDUST_FACTORY}|${entry.id}`;
  const hit = cache.get(key);
  if (hit && nowMs - hit.atMs < IDENTITY_TTL_MS && nowMs >= hit.atMs) return hit;
  const native = slice(assetCell(ton, "native", entry));
  const jetton = slice(assetCell(ton, "jetton", entry));
  const poolStack = await runGet(deps, DEDUST_FACTORY, "get_pool_address", [{ type: "num", value: String(DEDUST_POOL_TYPE_VOLATILE) }, native, jetton]);
  const pool = poolStack?.length === 1 ? cellAddress(ton, poolStack[0]) : null;
  if (!pool) return null;
  const nativeVaultStack = await runGet(deps, DEDUST_FACTORY, "get_vault_address", [native]);
  const nativeVault = nativeVaultStack?.length === 1 ? cellAddress(ton, nativeVaultStack[0]) : null;
  if (!nativeVault) return null;
  const jettonVaultStack = await runGet(deps, DEDUST_FACTORY, "get_vault_address", [jetton]);
  const jettonVault = jettonVaultStack?.length === 1 ? cellAddress(ton, jettonVaultStack[0]) : null;
  if (!jettonVault) return null;
  if (pool !== entry.pool || nativeVault !== DEDUST_NATIVE_VAULT || jettonVault !== entry.jettonVault) return null;
  const assets = await runGet(deps, pool, "get_assets", []);
  const checked = assets ? checkPoolAssets(assets.map((e) => parseAssetCell(ton, e, entry))) : null;
  if (!checked) return null;
  const stable = await runGet(deps, pool, "is_stable", []);
  if (!stable || stable.length !== 1 || stackNum(stable[0]) !== 0n) return null; // volatile only
  const value: DedustIdentity = { pool, nativeVault, jettonVault, nativeIndex: checked.nativeIndex, atMs: nowMs };
  cache.set(key, value);
  return value;
}

export type DedustQuoteResult = DedustQuote & { pool: string; vault: string; factory: string };

/**
 * One fresh quote, or null when unavailable. Throws nothing; 429 surfaces as
 * "rate-limited". startedMs is the caller's one clock: the identity-cache TTL
 * is judged at the same instant the budget cost was, so a cache expiring
 * between the two can never make 12 upstream calls charged as 7.
 */
export async function readDedustQuote(deps: Deps, request: DedustQuoteRequest, startedMs = deps.now ?? Date.now()): Promise<DedustQuoteResult | null | "rate-limited" | "sell-cap" | "code-changed"> {
  try {
    const entry = dedustJetton(request.jettonId);
    if (!entry) return null;
    const ton = await import("@ton/core");
    // Code before identity: a warm 5-minute identity must never carry a
    // quote past a contract that changed, and a cold quote must not spend
    // five derivation calls on one either. The pins checked are the table
    // addresses identity() must then re-derive exactly.
    const code = await checkDedustCode(deps, ton, entry);
    if (code !== true) return code;
    const id = await identity(deps, ton, entry, startedMs);
    if (!id) return null;
    const { assetIn } = directionAssets(request.direction);
    const vault = assetIn === "native" ? id.nativeVault : id.jettonVault;
    const ready = await runGet(deps, id.jettonVault, "is_ready", []);
    if (!ready || ready.length !== 1 || !stackTrue(ready[0])) return null;
    const reserves = await runGet(deps, id.pool, "get_reserves", []);
    if (!reserves || reserves.length !== 2) return null;
    const reserve0 = stackNum(reserves[0]);
    const reserve1 = stackNum(reserves[1]);
    if (reserve0 === null || reserve1 === null) return null;
    const nativeReserve = id.nativeIndex === 0 ? reserve0 : reserve1;
    const jettonReserve = id.nativeIndex === 0 ? reserve1 : reserve0;
    const estimate = await runGet(deps, id.pool, "estimate_swap_out", [
      slice(assetCell(ton, assetIn, entry)),
      { type: "num", value: request.amountIn.toString() },
    ]);
    if (!estimate || estimate.length !== 3) return null;
    const amountOut = stackNum(estimate[1]);
    const tradeFee = stackNum(estimate[2]);
    if (amountOut === null || tradeFee === null) return null;
    // Quoted at the moment the estimate returned; evaluate re-checks freshness
    // against the same clock so a slow upstream cannot mint an old quote.
    const quotedAtMs = deps.now ?? Date.now();
    const quote = evaluateDedustQuoteResult({
      request,
      reserveIn: assetIn === "native" ? nativeReserve : jettonReserve,
      reserveOut: assetIn === "native" ? jettonReserve : nativeReserve,
      assetOut: parseAssetCell(ton, estimate[0], entry),
      amountOut, tradeFee, quotedAtMs, nowMs: quotedAtMs,
    });
    if (quote === "sell-cap") return "sell-cap";
    return quote ? { ...quote, pool: id.pool, vault, factory: DEDUST_FACTORY } : null;
  } catch (e) {
    if (e instanceof RateLimited) return "rate-limited";
    return null;
  }
}

/** Worst-case upstream calls for this request: 7 fresh (pool, both vaults
 *  and master code, is_ready, reserves, estimate), plus 5 identity calls
 *  on a cold cache. */
export function dedustQuoteCost(deps: Deps, nowMs: number, jettonId: string): number {
  const hit = (deps.cache ?? identityCache).get(`${DEDUST_FACTORY}|${jettonId}`);
  return hit && nowMs >= hit.atMs && nowMs - hit.atMs < IDENTITY_TTL_MS ? TONCENTER_COST.dedustQuoteWarm : TONCENTER_COST.dedustQuoteCold;
}

export async function handleDedustQuote(request: Request, deps: Deps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const read = await readBoundedBody(request, 2_048);
  if (!read.ok) return json({ error: read.reason === "too-large" ? "Too large." : "Bad request." }, read.reason === "too-large" ? 413 : 400);
  const text = read.text;
  let body: unknown;
  try { body = JSON.parse(text); } catch { return json({ error: "Bad request." }, 400); }
  const parsed = parseDedustQuoteRequest(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const now = deps.now ?? Date.now();
  // The trade panel quotes only on a tap (review, then one re-quote before
  // signing) — no polling. Budget math at the defaults: a warm quote costs 7
  // and the optional tier is 60/min, so about 8 warm quotes a minute globally
  // while send/read headroom stays untouched; a cold identity costs 12, per
  // entry (eight entries, never pre-warmed by polling). No ceiling was raised
  // for the master code call. Route limits sit just above that so the shared
  // budget binds.
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: "dedustquote:global", limit: 12, windowMs: 60_000 },
    { key: `dedustquote:${ip}`, limit: 6, windowMs: 60_000 },
    ...toncenterBudgetOps("optional", dedustQuoteCost(deps, now, parsed.request.jettonId), process.env, ip),
  ]);
  if (!rate.ok) return json({ error: "Too many quote requests. Wait a minute." }, 429);
  // Read-only get-methods, paced like the state/USDT reads before them;
  // each retry is charged one optional-tier unit as it happens and a denied
  // charge stops retrying, so a quiet quote costs exactly dedustQuoteCost.
  const live: Deps = {
    ...deps,
    fetch: pacedToncenterFetch(deps, Date.now() + 24_000, { // inside the route's 30 s function limit
      retries: 3,
      onRetry: async () => (await getRateStore().consume(Date.now(), toncenterBudgetOps("optional", TONCENTER_COST.retry, process.env, ip))).ok,
    }),
  };
  const quote = await readDedustQuote(live, parsed.request, now);
  if (quote === "sell-cap") return json({ error: `Beta cap: up to ${DEDUST_TRADE_CAP_TON} GRAM estimated receive per ${dedustJetton(parsed.request.jettonId)?.symbol ?? "coin"} sell. Try a smaller amount. Nothing was sent.` }, 400);
  if (quote === "code-changed") return json({ error: "Contracts changed since SolPortal verified them. Nothing was sent." }, 409);
  if (quote === "rate-limited") return json({ error: "Quote data is busy right now. Try again shortly." }, 429);
  if (!quote) return json({ error: "Couldn't get a DeDust quote right now. Nothing was sent." }, 502);
  return json(quote);
}
