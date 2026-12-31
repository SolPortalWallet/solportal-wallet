// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server-side Solana mainnet JSON-RPC proxy behind /api/rpc.
 *
 * The SolPortal extension (and anything else that needs a mainnet RPC) talks to this
 * route instead of a public RPC; the Helius API key stays here on the server. The key is
 * read only in `heliusRpcUrl()` and never appears in a response, a log line or an error:
 * upstream bodies are scrubbed of it and upstream failures are reported generically.
 */
import { MemoryRateStore, clientIp, getRateStore } from "@/lib/rate-store";
import { sleepMs, with429Retry } from "@/lib/retry-429.server";
import { spendUpstreamVerdict } from "@/lib/upstream-budget.server";
import { readBoundedBody, readBoundedResponseText } from "@/lib/vela/bounded-body.server";

/**
 * RPC methods the extension and the web app actually call through this proxy (reviewed in the
 * round-2 audit against every Connection call in src/ and extension/src/). Everything else is refused.
 * A guard test re-checks every client Connection caller against this list, so a new caller
 * fails CI instead of failing silently on a phone (getTransaction, 2026-12-18).
 * Server-side features (X-ray, incinerator, swap build) call Helius directly and don't need any of these.
 */
export const RPC_ALLOWED_METHODS: ReadonlySet<string> = new Set([
  // Reads
  "getAccountInfo", // also Connection.getAddressLookupTable
  "getBalance",
  "getBlockHeight",
  "getFeeForMessage",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getMultipleAccounts", // Connection.getMultipleAccountsInfo
  "getRecentPrioritizationFees",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getTokenAccountsByOwner", // Connection.getParsedTokenAccountsByOwner
  "getTransaction", // also Connection.getParsedTransactions (one call per signature, batched)
  // Transactions
  "simulateTransaction",
  "sendTransaction", // Connection.sendRawTransaction
]);

/** Reads that scan history or many accounts, and simulations: a tighter per-IP budget. */
export const RPC_EXPENSIVE_METHODS: ReadonlySet<string> = new Set([
  "getSignaturesForAddress",
  "getTransaction",
  "getTokenAccountsByOwner",
  "getMultipleAccounts",
  "simulateTransaction",
]);

/** The app batches at most 2 calls (status + block height while landing a transaction). */
export const RPC_MAX_BATCH = 5;
/** A max-size transaction is ~1.7 KB as base64; 100 account keys are ~4.5 KB. */
export const RPC_MAX_BODY_BYTES = 32 * 1024;
/** Per IP, per window, per serverless instance: JSON-RPC calls (each call in a batch counts). */
export const RPC_RATE_LIMIT = 90;
/** Per IP, per window, per instance: calls to RPC_EXPENSIVE_METHODS. */
export const RPC_EXPENSIVE_LIMIT = 30;
/** Per IP, per window, per instance: sendTransaction. Landing rebroadcasts every ~2 s (~30 a minute). */
export const RPC_SEND_LIMIT = 40;
/** All callers together, per window, per instance: a ceiling on what one instance forwards to Helius. */
export const RPC_GLOBAL_LIMIT = 900;
/** Global sub-budgets: spoofed-Origin scripts cannot spend the whole ceiling on heavy reads or sends. */
export const RPC_GLOBAL_EXPENSIVE_LIMIT = 300;
export const RPC_GLOBAL_SEND_LIMIT = 300;
/**
 * M8 anon bucket: callers whose Origin is not an exact app/listed origin
 * (generic moz-extension://<uuid>, same-origin preview shapes) share a
 * smaller sub-budget, so they cannot spend the whole global ceiling.
 * Reserved/authenticated capacity is deferred; an app-Origin spoofer is
 * still bounded by the global + per-IP budgets.
 */
export const RPC_ANON_LIMIT = 300;
export const RPC_ANON_EXPENSIVE_LIMIT = 100;
export const RPC_ANON_SEND_LIMIT = 100;
/** Bounded upstream body (M8): largest legit replies (token accounts, tx) fit; a flood cancels. */
export const RPC_MAX_UPSTREAM_BYTES = 8 * 1024 * 1024;
export const RPC_RATE_WINDOW_MS = 60_000;
/**
 * Redis budget for this route's rate consumes. The shared store denies as
 * redis-unavailable past 300ms, and a cold Upstash eval on a first tap read
 * as "RPC is rate-limiting" (2026-12-20) while Helius credits sat at 4.8%.
 * Same Redis, keys and limits, fail-closed — only the wait is longer, and a
 * store outage answers 503 named rpc-rate-store, never a fake 429.
 */
export const RPC_RATE_STORE_TIMEOUT_MS = 3_000;
/** Whole upstream exchange (429 retries and body read included), matching the other Helius helpers: a hung upstream answers 502 instead of holding the function to the platform timeout. */
export const RPC_UPSTREAM_TIMEOUT_MS = 8_000;

/** Per-method parameter caps (the upstream maxima are higher, and cost credits). */
export const RPC_MAX_SIGNATURES_PAGE = 100;
export const RPC_MAX_ACCOUNT_KEYS = 100;
export const RPC_MAX_STATUS_SIGNATURES = 256;
export const RPC_MAX_FEE_ACCOUNTS = 128;
export const RPC_MAX_SIM_ACCOUNTS = 64;
/** A serialized transaction is at most 1232 bytes: ~1644 chars base64, ~1700 base58. */
export const RPC_MAX_TX_CHARS = 1_700;
/** Canonical public origin (app subdomain). */
export const APP_ORIGIN = "https://app.solportalwallet.com";
/** Canonical origin plus the apex, www host and the Vercel alias, so the landing domain and older clients still work. */
export const APP_ORIGINS = [
  APP_ORIGIN,
  "https://solportalwallet.com",
  "https://www.solportalwallet.com",
  "https://solportal-wallet.vercel.app",
] as const;

const HELIUS_MAINNET = "https://mainnet.helius-rpc.com/";

/** The upstream URL with the key, or null when HELIUS_API_KEY is not set. Server-only. */
export function heliusRpcUrl(): string | null {
  const key = process.env.HELIUS_API_KEY?.trim();
  return key ? `${HELIUS_MAINNET}?api-key=${encodeURIComponent(key)}` : null;
}

type Id = string | number | null;
type RpcCall = { jsonrpc: "2.0"; id?: Id; method: string; params?: unknown };
type RpcError = { jsonrpc: "2.0"; id: Id; error: { code: number; message: string } };

function rpcError(id: Id, code: number, message: string): RpcError {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

const MOZ_EXTENSION_ORIGIN = /^moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Extra origins allowed to call the proxy, from RPC_ALLOWED_ORIGINS (comma-separated exact origins,
 * e.g. the published extension's `chrome-extension://<id>`). Nothing else outside the app itself.
 */
export function extraAllowedOrigins(): string[] {
  return (process.env.RPC_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter((o) => /^(https:\/\/[a-z0-9.-]+(:\d+)?|(chrome|moz)-extension:\/\/[a-z0-9-]+)$/i.test(o));
}

/**
 * Is this Origin allowed to call the proxy? The app's own origin, the request's own origin
 * (preview deployments, local dev) and explicitly listed origins only. Extension origins are
 * refused unless listed: any installed extension could otherwise spend the Helius plan.
 */
export function isAllowedOrigin(origin: string, requestUrl: string, extra: string[] = extraAllowedOrigins()): boolean {
  if (!origin || origin === "null") return false;
  if ((APP_ORIGINS as readonly string[]).includes(origin)) return true;
  if (extra.includes(origin)) return true;
  // Firefox gives every install its own random moz-extension://<uuid> origin, so it can't be listed.
  // Allow that exact shape; the method allowlist, param caps and per-IP/global rate limits still apply.
  if (MOZ_EXTENSION_ORIGIN.test(origin)) return true;
  try {
    return origin === new URL(requestUrl).origin;
  } catch {
    return false;
  }
}

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  const h: Record<string, string> = { vary: "Origin" };
  if (origin && isAllowedOrigin(origin, request.url)) {
    h["access-control-allow-origin"] = origin;
    h["access-control-allow-methods"] = "POST, OPTIONS";
    h["access-control-allow-headers"] = "content-type, solana-client";
    h["access-control-max-age"] = "86400";
  }
  return h;
}

function json(request: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...corsHeaders(request) },
  });
}

/** CORS preflight. Allowed origins get 204 with the CORS headers; others get 403. */
export function rpcPreflight(request: Request): Response {
  const origin = request.headers.get("origin");
  const ok = !!origin && isAllowedOrigin(origin, request.url);
  return new Response(null, { status: ok ? 204 : 403, headers: corsHeaders(request) });
}

// First-hit fixed-window limiters, shared across instances when Upstash Redis is configured
// (audit L1). Falls back to in-memory counters otherwise; Helius usage alerts remain a backstop.
// See README "RPC proxy limits". Each call in a batch counts.
export function resetRpcRateLimit(): void {
  getRateStore(RPC_RATE_STORE_TIMEOUT_MS).reset("rpc:");
  fallbackStore.reset("rpc:");
  fallbackStore.reset("upstream:");
}

/**
 * Per-instance counter for RPC reads (Redis burn fix 2026-12-31). A read
 * batch used to spend one Redis Lua eval over 6-9 ops (a GET+SET each,
 * ~13-19 Upstash commands) plus the upstream-budget eval, so ordinary
 * holdings/balance polling burned the free command budget money paths
 * need. Reads now count the SAME ops/limits in memory; the residual is
 * per-instance multiplication of the read ceilings, bounded by the shared
 * upstream budget below, which stays on Redis. Any batch carrying a
 * sendTransaction still consumes the shared Redis store and stays
 * fail-closed 503 on outage (live 2026-12-20: reads must not 503 for
 * everyone when the store denies; sends must never ride the fallback).
 */
const fallbackStore = new MemoryRateStore();

export type RpcDenialReason =
  | "rpc-rate-global"
  | "rpc-rate-ip"
  | "rpc-rate-heavy"
  | "rpc-rate-sends"
  | "rpc-rate-store"
  | "rpc-rate-store-fallback"
  | "rpc-upstream-rate-minute"
  | "rpc-upstream-rate-hour"
  | "rpc-upstream-rate-day"
  | "rpc-upstream-rate-store"
  | "rpc-upstream-429";

const denialLoggedAt = new Map<RpcDenialReason, number>();
/** Throttled operator signal, reason name only: never an IP, address or key. */
export function noteRpcDenial(reason: RpcDenialReason, now = Date.now()): void {
  if (now - (denialLoggedAt.get(reason) ?? 0) < 60_000) return;
  denialLoggedAt.set(reason, now);
  console.warn(`[solportal] rpc denied: ${reason}`);
}

export type RateVerdict =
  | { ok: true }
  | { ok: false; message: string; status: 429 | 503; reason: RpcDenialReason };

/** Exact app/listed origin = known; anything else allowed is anon-bucketed. */
export function isAnonRpcOrigin(origin: string): boolean {
  return !(APP_ORIGINS as readonly string[]).includes(origin) && !extraAllowedOrigins().includes(origin);
}

export async function takeRateBudget(ip: string, calls: number, heavy: number, now: number, sends = 0, anon = false): Promise<RateVerdict> {
  const ops = [
    { key: "rpc:global", limit: RPC_GLOBAL_LIMIT, windowMs: RPC_RATE_WINDOW_MS, n: calls },
    { key: `rpc:${ip}`, limit: RPC_RATE_LIMIT, windowMs: RPC_RATE_WINDOW_MS, n: calls },
    { key: `rpc:${ip}:heavy`, limit: RPC_EXPENSIVE_LIMIT, windowMs: RPC_RATE_WINDOW_MS, n: heavy },
    { key: `rpc:${ip}:sends`, limit: RPC_SEND_LIMIT, windowMs: RPC_RATE_WINDOW_MS, n: sends },
    { key: "rpc:global:heavy", limit: RPC_GLOBAL_EXPENSIVE_LIMIT, windowMs: RPC_RATE_WINDOW_MS, n: heavy },
    { key: "rpc:global:sends", limit: RPC_GLOBAL_SEND_LIMIT, windowMs: RPC_RATE_WINDOW_MS, n: sends },
    ...(anon
      ? [
          { key: "rpc:anon", limit: RPC_ANON_LIMIT, windowMs: RPC_RATE_WINDOW_MS, n: calls },
          { key: "rpc:anon:heavy", limit: RPC_ANON_EXPENSIVE_LIMIT, windowMs: RPC_RATE_WINDOW_MS, n: heavy },
          { key: "rpc:anon:sends", limit: RPC_ANON_SEND_LIMIT, windowMs: RPC_RATE_WINDOW_MS, n: sends },
        ]
      : []),
  ];
  // Reads count per instance (see fallbackStore); only send batches spend
  // the shared Redis store, fail-closed.
  const result =
    sends === 0
      ? await fallbackStore.consume(now, ops)
      : await getRateStore(RPC_RATE_STORE_TIMEOUT_MS).consume(now, ops);
  if (result.ok) return { ok: true };
  if (result.failedKey === "redis-unavailable") {
    noteRpcDenial("rpc-rate-store", now);
    return { ok: false, message: "RPC unavailable, try again shortly", status: 503, reason: "rpc-rate-store" };
  }
  if (result.failedKey === "rpc:global" || result.failedKey === "rpc:anon") {
    noteRpcDenial("rpc-rate-global", now);
    return { ok: false, message: "RPC is busy, try again in a minute", status: 429, reason: "rpc-rate-global" };
  }
  if (result.failedKey?.endsWith(":heavy")) {
    noteRpcDenial("rpc-rate-heavy", now);
    return { ok: false, message: "Too many heavy requests, slow down", status: 429, reason: "rpc-rate-heavy" };
  }
  if (result.failedKey?.endsWith(":sends")) {
    noteRpcDenial("rpc-rate-sends", now);
    return { ok: false, message: "Too many transactions sent, slow down", status: 429, reason: "rpc-rate-sends" };
  }
  noteRpcDenial("rpc-rate-ip", now);
  return { ok: false, message: "Too many requests, slow down", status: 429, reason: "rpc-rate-ip" };
}

function idOf(item: unknown): Id {
  if (item && typeof item === "object" && "id" in item) {
    const id = (item as { id: unknown }).id;
    if (typeof id === "string" || typeof id === "number" || id === null) return id;
  }
  return null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Per-method parameter caps + config allowlists (M8). Only shapes the app/extension send. */
const BASE58_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_SIG = /^[1-9A-HJ-NP-Za-km-z]{64,96}$/;
const COMMITMENTS = new Set(["processed", "confirmed", "finalized"]);

function configProblem(cfg: unknown, allowed: Record<string, (v: unknown) => boolean>): string | null {
  if (cfg === undefined) return null;
  if (!isObj(cfg)) return "config must be an object";
  for (const [key, value] of Object.entries(cfg)) {
    if (!Object.hasOwn(allowed, key)) return `config key not allowed: ${key.slice(0, 32)}`;
    const check = allowed[key]!;
    if (!check(value)) return `config value not allowed: ${key}`;
  }
  return null;
}
const isCommitment = (v: unknown) => typeof v === "string" && COMMITMENTS.has(v);
const isMinSlot = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isBool = (v: unknown) => typeof v === "boolean";
function accountConfigProblem(cfg: unknown, encodings: string[]): string | null {
  return configProblem(cfg, {
    commitment: isCommitment,
    minContextSlot: isMinSlot,
    encoding: (v) => typeof v === "string" && encodings.includes(v),
  });
}

export function paramProblem(method: string, params: unknown): string | null {
  const list = Array.isArray(params) ? params : params === undefined ? [] : null;
  if (!list) return "params must be an array";
  const [first, second, third] = list;
  const addr = (v: unknown) => typeof v === "string" && BASE58_ADDR.test(v);
  switch (method) {
    case "getAccountInfo": {
      if (list.length > 2 || !addr(first)) return "address must be base58";
      return accountConfigProblem(second, ["base58", "base64", "base64+zstd", "jsonParsed"]);
    }
    case "getBalance": {
      if (list.length > 2 || !addr(first)) return "address must be base58";
      return configProblem(second, { commitment: isCommitment, minContextSlot: isMinSlot });
    }
    case "getBlockHeight":
    case "getLatestBlockhash":
    case "getSlot": {
      if (list.length > 1) return "too many params";
      return configProblem(first, { commitment: isCommitment, minContextSlot: isMinSlot });
    }
    case "getVersion":
      return list.length === 0 ? null : "too many params";
    case "getFeeForMessage": {
      if (list.length > 2 || typeof first !== "string" || first.length === 0 || first.length > RPC_MAX_TX_CHARS)
        return "message too large";
      return configProblem(second, { commitment: isCommitment, minContextSlot: isMinSlot });
    }
    case "getMinimumBalanceForRentExemption": {
      if (list.length > 2 || typeof first !== "number" || !Number.isSafeInteger(first) || first < 0 || first > 10 * 1024 * 1024)
        return "data size out of range";
      return configProblem(second, { commitment: isCommitment });
    }
    case "getMultipleAccounts": {
      if (list.length > 2 || !Array.isArray(first) || first.length === 0 || first.length > RPC_MAX_ACCOUNT_KEYS || !first.every(addr))
        return `at most ${RPC_MAX_ACCOUNT_KEYS} accounts`;
      return accountConfigProblem(second, ["base58", "base64", "base64+zstd", "jsonParsed"]);
    }
    case "getRecentPrioritizationFees": {
      if (list.length > 1) return "too many params";
      if (first === undefined) return null;
      return Array.isArray(first) && first.length <= RPC_MAX_FEE_ACCOUNTS && first.every(addr)
        ? null
        : `at most ${RPC_MAX_FEE_ACCOUNTS} accounts`;
    }
    case "getSignatureStatuses": {
      if (
        list.length > 2 ||
        !Array.isArray(first) ||
        first.length === 0 ||
        first.length > RPC_MAX_STATUS_SIGNATURES ||
        !first.every((v) => typeof v === "string" && BASE58_SIG.test(v))
      )
        return `at most ${RPC_MAX_STATUS_SIGNATURES} signatures`;
      return configProblem(second, { searchTransactionHistory: isBool });
    }
    case "getSignaturesForAddress": {
      if (list.length > 2 || !addr(first)) return "address must be base58";
      const limit = isObj(second) ? second.limit : undefined;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > RPC_MAX_SIGNATURES_PAGE) {
        return `limit must be 1-${RPC_MAX_SIGNATURES_PAGE}`;
      }
      return configProblem(second, {
        limit: () => true,
        commitment: isCommitment,
        minContextSlot: isMinSlot,
        before: (v) => typeof v === "string" && BASE58_SIG.test(v),
        until: (v) => typeof v === "string" && BASE58_SIG.test(v),
      });
    }
    case "getTokenAccountsByOwner":
    case "getParsedTokenAccountsByOwner": {
      if (list.length > 3 || !addr(first) || !isObj(second)) return "owner and filter required";
      const keys = Object.keys(second);
      if (keys.length !== 1 || (keys[0] !== "programId" && keys[0] !== "mint") || !addr(second[keys[0]!]))
        return "filter must be one programId or mint";
      return accountConfigProblem(third, ["jsonParsed", "base64"]);
    }
    case "requestAirdrop": {
      if (list.length > 3 || !addr(first)) return "address must be base58";
      if (typeof second !== "number" || !Number.isSafeInteger(second) || second < 1 || second > 5_000_000_000)
        return "airdrop amount out of range";
      return configProblem(third, { commitment: isCommitment });
    }
    case "sendTransaction": {
      if (list.length > 2 || typeof first !== "string" || first.length === 0 || first.length > RPC_MAX_TX_CHARS)
        return "transaction too large";
      return configProblem(second, {
        skipPreflight: isBool,
        preflightCommitment: isCommitment,
        commitment: isCommitment,
        encoding: (v) => v === "base64" || v === "base58",
        maxRetries: (v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 10,
        minContextSlot: isMinSlot,
      });
    }
    case "simulateTransaction": {
      if (list.length > 2 || typeof first !== "string" || first.length === 0 || first.length > RPC_MAX_TX_CHARS)
        return "transaction too large";
      return configProblem(second, {
        sigVerify: isBool,
        replaceRecentBlockhash: isBool,
        commitment: isCommitment,
        encoding: (v) => v === "base64" || v === "base58",
        minContextSlot: isMinSlot,
        accounts: (v) => {
          if (!isObj(v)) return false;
          const keys = Object.keys(v);
          if (!keys.every((k) => k === "encoding" || k === "addresses")) return false;
          if (v.encoding !== undefined && v.encoding !== "base64" && v.encoding !== "base58" && v.encoding !== "jsonParsed") return false;
          return Array.isArray(v.addresses) && v.addresses.length <= RPC_MAX_SIM_ACCOUNTS && v.addresses.every(addr);
        },
      });
    }
    case "getTransaction": {
      if (list.length > 2) return "too many params";
      if (typeof first !== "string" || !BASE58_SIG.test(first)) return "signature must be base58";
      return configProblem(second, {
        commitment: isCommitment,
        maxSupportedTransactionVersion: (v) => v === 0,
        encoding: (v) => v === "json" || v === "jsonParsed",
      });
    }
    default:
      return null;
  }
}

/** Validate one call: a JSON-RPC 2.0 object whose method is on the allowlist, within the param caps. */
function check(item: unknown): { call: RpcCall } | { error: RpcError } {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return { error: rpcError(null, -32600, "Invalid request") };
  }
  const o = item as Record<string, unknown>;
  const id = idOf(o);
  if (o.jsonrpc !== "2.0" || typeof o.method !== "string") {
    return { error: rpcError(id, -32600, "Invalid request") };
  }
  if (!RPC_ALLOWED_METHODS.has(o.method)) {
    return { error: rpcError(id, -32601, `Method not allowed: ${o.method.slice(0, 64)}`) };
  }
  const problem = paramProblem(o.method, o.params);
  if (problem) return { error: rpcError(id, -32602, `Invalid params for ${o.method}: ${problem}`) };
  const call: RpcCall = { jsonrpc: "2.0", method: o.method };
  if ("id" in o) call.id = id;
  if ("params" in o) call.params = o.params;
  return { call };
}

export type RpcProxyDeps = { fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; timeoutMs?: number };

/** POST /api/rpc */
export async function handleRpcProxy(request: Request, deps: RpcProxyDeps = {}): Promise<Response> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const now = (deps.now ?? Date.now)();

  const origin = request.headers.get("origin");
  // Browsers always send Origin on POST. No Origin means a script or server: refused.
  if (!origin) return json(request, rpcError(null, -32600, "Origin required"), 403);
  if (!isAllowedOrigin(origin, request.url)) {
    return json(request, rpcError(null, -32600, "Origin not allowed"), 403);
  }
  const upstream = heliusRpcUrl();
  if (!upstream) return json(request, rpcError(null, -32603, "RPC not configured"), 503);

  const read = await readBoundedBody(request, RPC_MAX_BODY_BYTES);
  if (!read.ok) return json(request, rpcError(null, -32600, "Request too large"), 413);
  const raw = read.text;

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(request, rpcError(null, -32700, "Parse error"), 400);
  }

  const batch = Array.isArray(body);
  const items = batch ? (body as unknown[]) : [body];
  if (batch && items.length === 0) return json(request, rpcError(null, -32600, "Empty batch"), 400);
  if (items.length > RPC_MAX_BATCH) {
    return json(request, rpcError(null, -32600, `Batch too large (max ${RPC_MAX_BATCH})`), 400);
  }

  const calls: RpcCall[] = [];
  const errors: RpcError[] = [];
  for (const item of items) {
    const r = check(item);
    if ("call" in r) calls.push(r.call);
    else errors.push(r.error);
  }

  if (calls.length === 0) {
    if (!batch) return json(request, errors[0], 400);
    return json(request, errors);
  }

  const heavy = calls.filter((c) => RPC_EXPENSIVE_METHODS.has(c.method)).length;
  const sends = calls.filter((c) => c.method === "sendTransaction").length;
  const budget = await takeRateBudget(clientIp(request), calls.length, heavy, now, sends, isAnonRpcOrigin(origin));
  if (!budget.ok) return json(request, rpcError(null, -32005, budget.message), budget.status);
  let upstreamBudget = await spendUpstreamVerdict(
    upstream,
    calls.length,
    now,
    getRateStore(RPC_RATE_STORE_TIMEOUT_MS),
  );
  if (!upstreamBudget.ok && upstreamBudget.failedKey === "redis-unavailable" && sends === 0) {
    noteRpcDenial("rpc-rate-store-fallback", now);
    upstreamBudget = await spendUpstreamVerdict(upstream, calls.length, now, fallbackStore);
  }
  if (!upstreamBudget.ok) {
    if (upstreamBudget.failedKey === "redis-unavailable") {
      noteRpcDenial("rpc-upstream-rate-store", now);
      return json(request, rpcError(null, -32005, "RPC unavailable, try again shortly"), 503);
    }
    const window = upstreamBudget.failedKey?.startsWith("upstream:hour:")
      ? "hour"
      : upstreamBudget.failedKey?.startsWith("upstream:day:")
        ? "day"
        : "minute";
    noteRpcDenial(`rpc-upstream-rate-${window}`, now);
    return json(request, rpcError(null, -32005, "RPC is busy, try again in a minute"), 429);
  }

  // Helius free plan is ~10 requests/second, so a burst (Home load) trips 429 even with credits
  // to spare. Retry the upstream call with a short backoff; the per-IP and global budgets above
  // were already spent once for these calls and are not re-spent. Only after the retries are
  // exhausted does the client see 429 (and its own fetch retries it the same way).
  // One signal for every attempt, not one per attempt: three near-timeout
  // 429s must not add up past the serverless budget. A timeout throws, so
  // with429Retry never resends it — a timed-out sendTransaction is ambiguous
  // like any network error, and the client's landing loop owns what happens
  // next. The body read is inside the same try: the signal aborts a slow
  // body too, and that must answer 502, not escape as an unhandled throw.
  const signal = AbortSignal.timeout(deps.timeoutMs ?? RPC_UPSTREAM_TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await with429Retry(
      () =>
        doFetch(upstream, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(batch ? calls : calls[0]),
          signal,
        }),
      deps.sleep ?? sleepMs,
    );
    if (res.status === 429) {
      noteRpcDenial("rpc-upstream-429", now);
      return json(request, rpcError(null, -32005, "Upstream RPC rate limit, slow down"), 429);
    }
    const bounded = await readBoundedResponseText(res, RPC_MAX_UPSTREAM_BYTES);
    if (bounded === null) return json(request, rpcError(null, -32603, "Upstream RPC response too large"), 502);
    text = bounded;
  } catch {
    // Never surface the upstream error: it may contain the URL with the key.
    return json(request, rpcError(null, -32603, "Upstream RPC unavailable"), 502);
  }

  const key = process.env.HELIUS_API_KEY?.trim();
  if (key && text.includes(key)) text = text.split(key).join("[redacted]");

  if (!res.ok) {
    return json(request, rpcError(null, -32603, `Upstream RPC error (HTTP ${res.status})`), res.status >= 500 ? 502 : res.status);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return json(request, rpcError(null, -32603, "Upstream RPC returned invalid JSON"), 502);
  }

  if (!batch) return json(request, parsed);
  const merged = Array.isArray(parsed) ? [...parsed, ...errors] : [parsed, ...errors];
  return json(request, merged);
}
