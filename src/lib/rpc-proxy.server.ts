/**
 * Server-side Solana mainnet JSON-RPC proxy behind /api/rpc.
 *
 * The SolPortal extension (and anything else that needs a mainnet RPC) talks to this
 * route instead of a public RPC; the Helius API key stays here on the server. The key is
 * read only in `heliusRpcUrl()` and never appears in a response, a log line or an error:
 * upstream bodies are scrubbed of it and upstream failures are reported generically.
 */

/** RPC methods the extension and the web app use. Everything else is refused. */
export const RPC_ALLOWED_METHODS: ReadonlySet<string> = new Set([
  // Reads
  "getAccountInfo", // also Connection.getAddressLookupTable
  "getBalance",
  "getBlockHeight",
  "getEpochInfo",
  "getFeeForMessage",
  "getHealth",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getMultipleAccounts", // Connection.getMultipleAccountsInfo
  "getRecentPrioritizationFees",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getSlot",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getTransaction",
  "isBlockhashValid",
  // Transactions
  "simulateTransaction",
  "sendTransaction", // Connection.sendRawTransaction
]);

/** Reads that scan history or many accounts: a tighter per-IP budget so the Helius plan can't be drained. */
export const RPC_EXPENSIVE_METHODS: ReadonlySet<string> = new Set([
  "getTransaction",
  "getSignaturesForAddress",
  "getTokenAccountsByOwner",
  "getMultipleAccounts",
  "simulateTransaction",
  "sendTransaction",
]);

export const RPC_MAX_BATCH = 10;
export const RPC_MAX_BODY_BYTES = 100 * 1024;
/** Per IP, per window, per serverless instance: JSON-RPC calls (each call in a batch counts). */
export const RPC_RATE_LIMIT = 120;
/** Per IP, per window, per instance: calls to RPC_EXPENSIVE_METHODS. */
export const RPC_EXPENSIVE_LIMIT = 40;
/** All callers together, per window, per instance: a ceiling on what one instance forwards to Helius. */
export const RPC_GLOBAL_LIMIT = 3_000;
export const RPC_RATE_WINDOW_MS = 60_000;
export const APP_ORIGIN = "https://solportal-wallet.vercel.app";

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
  if (origin === APP_ORIGIN) return true;
  if (extra.includes(origin)) return true;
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

// Fixed-window limiters, per serverless instance (best effort: Vercel runs several instances, and
// a cold start resets them). A shared store or a Vercel WAF rate-limit rule is the durable layer
// on top; see docs in README "RPC proxy limits". Each call in a batch counts.
type Window = { n: number; heavy: number; t: number };
const hits = new Map<string, Window>();
let global: { n: number; t: number } = { n: 0, t: 0 };

export function resetRpcRateLimit(): void {
  hits.clear();
  global = { n: 0, t: 0 };
}

export type RateVerdict = { ok: true } | { ok: false; message: string };

export function takeRateBudget(ip: string, calls: number, heavy: number, now: number): RateVerdict {
  if (now - global.t >= RPC_RATE_WINDOW_MS) global = { n: 0, t: now };
  if (global.n + calls > RPC_GLOBAL_LIMIT) return { ok: false, message: "RPC is busy, try again in a minute" };
  if (hits.size > 10_000) {
    for (const [k, v] of hits) if (now - v.t >= RPC_RATE_WINDOW_MS) hits.delete(k);
  }
  let w = hits.get(ip);
  if (!w || now - w.t >= RPC_RATE_WINDOW_MS) {
    w = { n: 0, heavy: 0, t: now };
    hits.set(ip, w);
  }
  if (w.n + calls > RPC_RATE_LIMIT) return { ok: false, message: "Too many requests, slow down" };
  if (w.heavy + heavy > RPC_EXPENSIVE_LIMIT) return { ok: false, message: "Too many heavy requests, slow down" };
  w.n += calls;
  w.heavy += heavy;
  global.n += calls;
  return { ok: true };
}

function clientIp(request: Request): string {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown"
  );
}

function idOf(item: unknown): Id {
  if (item && typeof item === "object" && "id" in item) {
    const id = (item as { id: unknown }).id;
    if (typeof id === "string" || typeof id === "number" || id === null) return id;
  }
  return null;
}

/** Validate one call: a JSON-RPC 2.0 object whose method is on the allowlist. */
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
  const call: RpcCall = { jsonrpc: "2.0", method: o.method };
  if ("id" in o) call.id = id;
  if ("params" in o) call.params = o.params;
  return { call };
}

export type RpcProxyDeps = { fetch?: typeof fetch; now?: () => number };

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

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > RPC_MAX_BODY_BYTES) return json(request, rpcError(null, -32600, "Request too large"), 413);
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > RPC_MAX_BODY_BYTES) {
    return json(request, rpcError(null, -32600, "Request too large"), 413);
  }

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
  const budget = takeRateBudget(clientIp(request), calls.length, heavy, now);
  if (!budget.ok) return json(request, rpcError(null, -32005, budget.message), 429);

  let res: Response;
  try {
    res = await doFetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(batch ? calls : calls[0]),
    });
  } catch {
    // Never surface the upstream error: it may contain the URL with the key.
    return json(request, rpcError(null, -32603, "Upstream RPC unavailable"), 502);
  }

  if (res.status === 429) return json(request, rpcError(null, -32005, "Upstream RPC rate limit, slow down"), 429);

  const key = process.env.HELIUS_API_KEY?.trim();
  let text = await res.text();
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
