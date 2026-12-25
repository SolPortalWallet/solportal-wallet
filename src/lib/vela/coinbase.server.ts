// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Coinbase hosted Onramp (staging 2026-12-16; production enable 2026-12-24 after CDP approval). SOL on Solana, top-level redirect to
 * Coinbase's own checkout; card and KYC stay at Coinbase. No Offramp, headless flow, iframe,
 * third-party script, webhooks, status polling, partnerUserRef or tracking.
 *
 * Official shape, proved 2026-12-16 from Coinbase's own SDK (coinbase/cdp-sdk), not guessed:
 * generated onramp client POSTs /v2/onramp/sessions on base https://api.cdp.coinbase.com/platform;
 * withAuth.ts signs url.pathname, so the JWT uri is
 * "POST api.cdp.coinbase.com/platform/v2/onramp/sessions"; jwt.ts header {alg,kid,typ,nonce},
 * claims {sub, iss:"cdp", uris, iat, nbf, exp:+120s}; an Ed25519 secret is base64 64 bytes
 * (32-byte seed + 32-byte public key). The Solana slug "solana" is from Coinbase's official
 * onramp-v2-mobile-demo. Only an Ed25519 CDP key is accepted here; Node crypto signs it, so
 * this adds no dependency.
 *
 * Auth (Coinbase's security page asks for it, and the integrator is liable for misuse):
 * exact-origin only, then a wallet signature over a canonical message (coinbase.ts) with a
 * one-use hashed Redis nonce bound to address/host/purpose/SOL/Solana/USD amount, consumed atomically
 * before Coinbase is called. A signature proves control of the destination, not identity and
 * not scarcity of people, so layered rate limits and a small global breaker carry the volume
 * fight, and staging adds a server-side address allowlist checked after the proof. Redis
 * missing or down refuses; there is no memory fallback for this route. Nothing here logs an
 * address, nonce, signature, session URL, JWT or secret.
 *
 * Env (server-only, never VITE_): staging is COINBASE_ONRAMP_STAGING=1 in Vercel Preview
 * with COINBASE_ONRAMP_ALLOWLIST; production is COINBASE_ONRAMP_PRODUCTION=1 only with
 * VERCEL_ENV=production. Both use CDP_API_KEY_ID and CDP_API_KEY_SECRET (Ed25519).
 * Both mode flags set refuses as ambiguous. Production ignores allowlist/open values;
 * a missing staging allowlist never means open.
 * Reviewer window (2026-12-21, Joe): COINBASE_ONRAMP_STAGING_OPEN=1 in Preview only skips
 * allowlist membership so the CDP reviewer wallet works without sharing its address first.
 * Open requires staging + VERCEL_ENV=preview exactly; production/local/garbage values keep
 * the allowlist (or refuse). Signature, nonce, rate limits and clientIp still carry the gate.
 * Remove the open value after review; it is never a production enable.
 * clientIp is sent to Coinbase (its compliance field; omitting it is a violation) from
 * Vercel's trusted x-vercel-forwarded-for only — never the caller-influencable
 * x-forwarded-for/x-real-ip the rate-limit reader falls back to. Absent or invalid fails
 * closed before Coinbase is called; the IP is never logged or returned to the browser.
 *
 * Failure diagnosis (2026-12-19, CDP re-test still saw the generic unavailable message
 * after the duplicate-session fix): every challenge/session failure logs one coarse
 * reason name to the private server log, deduped per instance, never a value. The one
 * failure a caller may learn about itself is the staging allowlist: that code is
 * returned only after the wallet signature verifies, so it tells a signer about its
 * own wallet only, and the reviewer stops mistaking a test-list refusal for an outage.
 * Every other refusal stays generic.
 *
 * Rate store (2026-12-20, one click showed "Too many tries"): the shared store
 * denies as redis-unavailable on error or its 300ms timeout, and this handler
 * mapped every denial to 429 — a cold Upstash eval on a first click read as a
 * spent limit. This route now uses its own store instance with the same 3s
 * Redis budget as the nonce ops, same keys and limits, failOpen off, and a
 * store-unavailable denial is a 503 logged *-rate-store, never a fake limit.
 * True limits still 429 and log *-rate, so the next failure names itself.
 */
import { createHash, createPrivateKey, randomBytes as nodeRandomBytes, sign as nodeSign } from "node:crypto";
import { isIP } from "node:net";
import { ed25519 } from "@noble/curves/ed25519.js";
import { PublicKey } from "@solana/web3.js";
import { Redis } from "@upstash/redis";
import { RedisRateStore, clientIp, redisCredentials, type RateStore } from "@/lib/rate-store";
import {
  COINBASE_ASSET,
  COINBASE_CHALLENGE_TTL_MS,
  COINBASE_NETWORK,
  COINBASE_NONCE_RE,
  COINBASE_PURPOSE,
  coinbaseAmountUsd,
  coinbaseAuthMessage,
  isCoinbaseOnrampUrl,
} from "@/lib/vela/coinbase";

export const COINBASE_SESSION_URL = "https://api.cdp.coinbase.com/platform/v2/onramp/sessions";
export const COINBASE_JWT_URI = "POST api.cdp.coinbase.com/platform/v2/onramp/sessions";
const TIMEOUT_MS = 8_000;
const REDIS_TIMEOUT_MS = 3_000;
const MAX_BODY_BYTES = 4_096;
const MAX_UPSTREAM_BYTES = 16_384;
const NONCE_PREFIX = "coinbase:nonce:";

/** Starting limits (auth assessment 2026-12-15); tune with evidence, never silently. */
export const COINBASE_LIMITS = {
  challengePerIp: 10,
  /** Per IP+address pair, never address alone: an unauthenticated caller must not exhaust a wallet they do not control. */
  challengePerIpAddress: 5,
  challengeWindowMs: 10 * 60_000,
  sessionPerAddress: 5,
  sessionPerIp: 10,
  sessionWindowMs: 60 * 60_000,
  /** Staging circuit breaker. An attacker who passes auth can exhaust it; accepted at staging scale, named, not hidden. */
  globalPerDay: 20, // Kept as the initial production launch breaker; raising it is a separate Joe decision.
  dayMs: 24 * 60 * 60_000,
} as const;

export type CoinbaseMode = "staging" | "production";
export type CoinbaseConfig = { apiKeyId: string; apiKeySecret: string; allowlist: string[]; stagingOpen: boolean; mode: CoinbaseMode };
type RedisLike = Pick<Redis, "set" | "getdel">;
export type CoinbaseDeps = {
  fetch?: typeof fetch;
  now?: () => number;
  env?: NodeJS.Dict<string>;
  redis?: RedisLike | null;
  rateStore?: RateStore | null;
  logStatusReason?: (reason: CoinbaseStatusReason) => void;
  logFailureReason?: (reason: CoinbaseFailureReason) => void;
  randomBytes?: (n: number) => Uint8Array;
};

/** Canonical 32-byte base58 only: no trim, no EVM/TON/short lookalikes, re-encoding must match. */
export function canonicalSolanaAddress(value: unknown): string | null {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return null;
  try {
    const key = new PublicKey(value);
    return key.toBytes().length === 32 && key.toBase58() === value ? value : null;
  } catch {
    return null;
  }
}

function ed25519Secret(secret: string): { seed: Uint8Array; publicKey: Uint8Array } | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(secret)) return null;
  const decoded = Buffer.from(secret, "base64");
  if (decoded.length !== 64 || decoded.toString("base64") !== secret) return null;
  const seed = new Uint8Array(decoded.subarray(0, 32));
  const publicKey = new Uint8Array(decoded.subarray(32));
  // The public half must be the seed's own key, not a pasted-together pair.
  return Buffer.from(ed25519.getPublicKey(seed)).equals(Buffer.from(publicKey)) ? { seed, publicKey } : null;
}

/**
 * Why staging status is off, for the private server log only. Coarse gate names, never a value,
 * length, hash, address or exception, and never part of any response: strangers get the same
 * enabled true/false as before, Joe gets one log line naming the loose wire.
 */
export type CoinbaseStatusReason =
  | "both-modes"
  | "env-not-production"
  | "staging-off"
  | "fail-open"
  | "env-not-preview"
  | "id-missing"
  | "secret-missing"
  | "secret-shape"
  | "allowlist"
  | "redis-missing"
  | "rate-store-missing"
  | "ok";

type ConfigCheck = { config: CoinbaseConfig; reason: null } | { config: null; reason: CoinbaseStatusReason };

function checkCoinbaseConfig(env: NodeJS.Dict<string> = process.env): ConfigCheck {
  const staging = env.COINBASE_ONRAMP_STAGING?.trim() === "1";
  const production = env.COINBASE_ONRAMP_PRODUCTION?.trim() === "1";
  if (staging && production) return { config: null, reason: "both-modes" };
  if (!staging && !production) return { config: null, reason: "staging-off" };
  // This route never memory-falls-back its limits, so the shared store's fail-open flag disables it outright.
  if (env.RATE_STORE_FAIL_OPEN === "1") return { config: null, reason: "fail-open" };
  const vercel = env.VERCEL_ENV?.trim();
  if (production) {
    // Production is explicit and exact: Preview/local/development can never borrow it.
    if (vercel !== "production") return { config: null, reason: "env-not-production" };
  } else if (vercel ? vercel !== "preview" : env.NODE_ENV === "production") {
    return { config: null, reason: "env-not-preview" };
  }
  const apiKeyId = env.CDP_API_KEY_ID?.trim();
  if (!apiKeyId) return { config: null, reason: "id-missing" };
  const apiKeySecret = env.CDP_API_KEY_SECRET?.trim();
  if (!apiKeySecret) return { config: null, reason: "secret-missing" };
  if (!ed25519Secret(apiKeySecret)) return { config: null, reason: "secret-shape" };
  if (production) {
    // Approved production has no staging allowlist/open gate. Signature, one-use nonce,
    // trusted clientIp, Redis and rate limits below remain the gate.
    return { config: { apiKeyId, apiKeySecret, allowlist: [], stagingOpen: false, mode: "production" }, reason: null };
  }
  // Explicit reviewer-open switch: Preview only, exact "1".
  const stagingOpen = vercel === "preview" && env.COINBASE_ONRAMP_STAGING_OPEN?.trim() === "1";
  const raw = (env.COINBASE_ONRAMP_ALLOWLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if ((!stagingOpen && raw.length === 0) || raw.length > 10) return { config: null, reason: "allowlist" };
  const allowlist = raw.map(canonicalSolanaAddress);
  if (allowlist.some((a) => a === null)) return { config: null, reason: "allowlist" };
  return { config: { apiKeyId, apiKeySecret, allowlist: allowlist as string[], stagingOpen, mode: "staging" }, reason: null };
}

export function coinbaseConfig(env: NodeJS.Dict<string> = process.env): CoinbaseConfig | null {
  return checkCoinbaseConfig(env).config;
}

/**
 * One line per reason per server instance: the first Preview status read always logs, a public
 * endpoint hammered in a loop cannot flood the log, and a changed gate logs again under its new
 * name. Exported for tests.
 */
function reasonLogger<R extends string>(kind: string, write: (line: string) => void = (line) => console.warn(line)): (reason: R) => void {
  const seen = new Set<R>();
  return (reason) => {
    if (seen.has(reason)) return;
    seen.add(reason);
    write(`[coinbase] ${kind} reason=${reason}`);
  };
}

export function coinbaseStatusLogger(write?: (line: string) => void): (reason: CoinbaseStatusReason) => void {
  return reasonLogger("status", write);
}

const logStatusReason = coinbaseStatusLogger();

/**
 * Why a challenge/session failed, for the private server log only. Coarse gate names,
 * never a value, address, IP, upstream body or exception, deduped per instance like the
 * status logger so a hammered endpoint cannot flood the log. Joe reads one line in the
 * Vercel log and knows which wire is loose instead of guessing from the generic
 * "isn't available" the browser shows for every failure.
 */
export type CoinbaseFailureReason =
  | "challenge-config"
  | "challenge-rate"
  | "challenge-rate-store"
  | "challenge-redis"
  | "session-config"
  | "session-client-ip"
  | "session-binding"
  | "session-signature"
  | "session-not-allowlisted"
  | "session-rate"
  | "session-rate-store"
  | "session-upstream-4xx"
  | "session-upstream-429"
  | "session-upstream-5xx"
  | "session-bad-url"
  | "session-error";

export function coinbaseFailureLogger(write?: (line: string) => void): (reason: CoinbaseFailureReason) => void {
  return reasonLogger("failure", write);
}

const logFailureReason = coinbaseFailureLogger();

let redisCached: RedisLike | null = null;

function redisFor(deps: CoinbaseDeps): RedisLike | null {
  if (deps.redis !== undefined) return deps.redis;
  if (!redisCached) {
    const creds = redisCredentials(deps.env ?? process.env);
    if (!creds) return null;
    redisCached = new Redis({ url: creds.url, token: creds.token });
  }
  return redisCached;
}

let rateStoreCached: RateStore | null = null;

function rateStoreFor(deps: CoinbaseDeps): RateStore | null {
  if (deps.rateStore !== undefined) return deps.rateStore;
  if (rateStoreCached) return rateStoreCached;
  const creds = redisCredentials(deps.env ?? process.env);
  if (!creds) return null;
  // Own instance, same Redis/keys/limits: the shared store's 300ms timeout is
  // sized for high-volume routes and a cold Upstash eval blows it on a first
  // click, which used to surface as a fake rate limit. This low-volume money
  // route budgets the same 3s as its nonce ops. Never memory, never fail-open:
  // config already refuses RATE_STORE_FAIL_OPEN, and failOpen:false keeps a
  // Redis outage a refusal here regardless.
  try {
    rateStoreCached = new RedisRateStore({
      redis: new Redis({ url: creds.url, token: creds.token }),
      timeoutMs: REDIS_TIMEOUT_MS,
      failOpen: false,
      env: deps.env ?? process.env,
    });
  } catch {
    // Malformed Redis URL in env: refuse like a missing store, never throw.
    return null;
  }
  return rateStoreCached;
}

function json(body: unknown, status = 200, origin?: string): Response {
  const headers: Record<string, string> = { "cache-control": "no-store", vary: "Origin" };
  if (origin) headers["access-control-allow-origin"] = origin;
  return Response.json(body, { status, headers });
}

const unavailable = (origin?: string) => json({ error: "coinbase-unavailable" }, 503, origin);
const refused = (origin: string) => json({ error: "coinbase-refused" }, 401, origin);

/**
 * Exact app origin only: the Origin header must be this request's own origin. Extensions, other
 * sites and bare scripts land outside. Named limit (review Low 6): this is own-host
 * self-reference, so any Preview alias of this deployment, or a non-browser caller setting
 * Origin, passes this gate alone. The wallet signature and staging allowlist carry security,
 * and Coinbase may ignore a redirectUrl alias its own allowlist lacks. Not widened here.
 */
function exactOrigin(request: Request): { origin: string; host: string } | null {
  try {
    const url = new URL(request.url);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !local) return null;
    return request.headers.get("origin") === url.origin ? { origin: url.origin, host: url.host } : null;
  } catch {
    return null;
  }
}

/**
 * The compliance client IP for Coinbase, or null to fail closed. Rule: exactly one IP in
 * Vercel's trusted x-vercel-forwarded-for, nothing else. Caller headers (x-forwarded-for,
 * x-real-ip) are spoofable and never consulted for this field, a list/multiple value is
 * refused rather than first-picked, and malformed shapes (leading-zero or integer IPv4,
 * brackets, ports, zone ids, whitespace) are refused rather than repaired. Non-client
 * ranges (unspecified, loopback, RFC1918/ULA private, link-local, multicast/reserved)
 * are refused too: the trusted edge surfaces a public address, so one of those means the
 * header did not come from where it claims. CGNAT is left alone — a carrier egress can
 * legitimately surface it. IPv6 is canonicalized (compressed, lowercase); an IPv4-mapped
 * IPv6 is sent as the IPv4 it names. Exported for tests.
 */
function ipv4ClientIp(raw: string): string | null {
  const [a, b] = raw.split(".").map(Number) as [number, number, number, number];
  const nonClient =
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  return nonClient ? null : raw;
}

export function trustedCoinbaseClientIp(request: Request): string | null {
  const raw = request.headers.get("x-vercel-forwarded-for");
  if (!raw || raw.length > 45 || /[\s,%]/.test(raw)) return null;
  const kind = isIP(raw);
  if (kind === 4) return ipv4ClientIp(raw);
  if (kind !== 6) return null;
  let host: string;
  try {
    host = new URL(`http://[${raw}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const mapped = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const hi = Number.parseInt(mapped[1]!, 16);
    const lo = Number.parseInt(mapped[2]!, 16);
    // The IPv4 rule again, so a mapped loopback/private address cannot sneak past it.
    return ipv4ClientIp(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
  }
  // Unspecified/loopback and the deprecated IPv4-compatible ::a.b.c.d form (mapped
  // ::ffff:a.b.c.d was handled above): none of those is a client the edge saw.
  if (host.startsWith("::")) return null;
  const first = Number.parseInt(host.split(":")[0]!, 16);
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || (first & 0xff00) === 0xff00) return null;
  return host;
}

/** Read at most max bytes off a stream, cancelling the moment it goes over. A declared length is a hint, never the bound. */
async function boundedText(body: ReadableStream<Uint8Array> | null, max: number): Promise<string | null> {
  if (!body) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The one body read for this route: bounded before any JSON parse, so no peek can buffer an unbounded request. */
async function boundedBody(request: Request): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  const text = await boundedText(request.body, MAX_BODY_BYTES);
  if (!text) return null;
  try {
    const body = JSON.parse(text) as unknown;
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function strictBody(body: Record<string, unknown> | null, keys: string[]): Record<string, unknown> | null {
  if (!body) return null;
  const got = Object.keys(body).sort();
  // Extra assets, networks, amounts or tracking fields are refused, not ignored.
  return JSON.stringify(got) === JSON.stringify([...keys].sort()) ? body : null;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void work.catch(() => {});
  }
}

const b64url = (value: string | Uint8Array) => Buffer.from(value).toString("base64url");

/** CDP JWT exactly as coinbase/cdp-sdk jwt.ts builds it for an Ed25519 key. Exported for tests. */
export function buildCdpJwt(cfg: CoinbaseConfig, nowMs: number, random: (n: number) => Uint8Array = nodeRandomBytes): string {
  const key = ed25519Secret(cfg.apiKeySecret);
  if (!key) throw new Error("bad key");
  const now = Math.floor(nowMs / 1000);
  const header = { alg: "EdDSA", kid: cfg.apiKeyId, typ: "JWT", nonce: Buffer.from(random(16)).toString("hex") };
  const claims = { sub: cfg.apiKeyId, iss: "cdp", uris: [COINBASE_JWT_URI], iat: now, nbf: now, exp: now + 120 };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const privateKey = createPrivateKey({
    key: { kty: "OKP", crv: "Ed25519", d: b64url(key.seed), x: b64url(key.publicKey) },
    format: "jwk",
  });
  return `${unsigned}.${b64url(nodeSign(null, Buffer.from(unsigned), privateKey))}`;
}

/**
 * GET: whether staging Buy is configured. The response says nothing about keys or the
 * allowlist, exactly as before; the coarse gate name goes to the private server log only.
 * Gate order is unchanged, so a refused config still never constructs Redis.
 */
export function handleCoinbaseStatus(deps: CoinbaseDeps = {}): Response {
  const check = checkCoinbaseConfig(deps.env);
  const reason: CoinbaseStatusReason = check.reason ?? (!redisFor(deps) ? "redis-missing" : !rateStoreFor(deps) ? "rate-store-missing" : "ok");
  (deps.logStatusReason ?? logStatusReason)(reason);
  return json({ enabled: reason === "ok", mode: reason === "ok" ? check.config!.mode : "staging" });
}

type Binding = { address: string; host: string; purpose: string; asset: string; network: string; amountUsd: number; exp: number };

async function challenge(request: Request, raw: Record<string, unknown> | null, deps: CoinbaseDeps, at: { origin: string; host: string }): Promise<Response> {
  const log = deps.logFailureReason ?? logFailureReason;
  const cfg = coinbaseConfig(deps.env);
  const redis = redisFor(deps);
  const store = rateStoreFor(deps);
  if (!cfg || !redis || !store) { log("challenge-config"); return unavailable(at.origin); }
  const body = strictBody(raw, ["action", "address", "amountUsd"]);
  const address = canonicalSolanaAddress(body?.address);
  const amountUsd = coinbaseAmountUsd(body?.amountUsd);
  if (!body || !address || amountUsd === null) return json({ error: "bad-request" }, 400, at.origin);
  const now = (deps.now ?? Date.now)();
  try {
    const limited = await store.consume(now, [
      { key: `coinbase:ch:ip:${hash(clientIp(request))}`, limit: COINBASE_LIMITS.challengePerIp, windowMs: COINBASE_LIMITS.challengeWindowMs },
      { key: `coinbase:ch:pair:${hash(`${clientIp(request)}\n${address}`)}`, limit: COINBASE_LIMITS.challengePerIpAddress, windowMs: COINBASE_LIMITS.challengeWindowMs },
    ]);
    if (!limited.ok) {
      // Store down/timed out is an outage, not a spent limit: 503, named apart.
      if (limited.failedKey === "redis-unavailable") { log("challenge-rate-store"); return unavailable(at.origin); }
      log("challenge-rate"); return json({ error: "slow-down" }, 429, at.origin);
    }
    const nonce = Buffer.from((deps.randomBytes ?? nodeRandomBytes)(32)).toString("hex");
    const exp = now + COINBASE_CHALLENGE_TTL_MS;
    const binding: Binding = { address, host: at.host, purpose: COINBASE_PURPOSE, asset: COINBASE_ASSET, network: COINBASE_NETWORK, amountUsd, exp };
    const ok = await withTimeout(redis.set(NONCE_PREFIX + hash(nonce), JSON.stringify(binding), { nx: true, px: COINBASE_CHALLENGE_TTL_MS }), REDIS_TIMEOUT_MS);
    if (ok !== "OK") { log("challenge-redis"); return unavailable(at.origin); }
    // Nonce and expiry only. Never text to sign.
    return json({ nonce, expiresAt: exp }, 200, at.origin);
  } catch {
    log("challenge-redis");
    return unavailable(at.origin);
  }
}

async function session(request: Request, raw: Record<string, unknown> | null, deps: CoinbaseDeps, at: { origin: string; host: string }): Promise<Response> {
  const log = deps.logFailureReason ?? logFailureReason;
  const cfg = coinbaseConfig(deps.env);
  const redis = redisFor(deps);
  const store = rateStoreFor(deps);
  if (!cfg || !redis || !store) { log("session-config"); return unavailable(at.origin); }
  const body = strictBody(raw, ["action", "address", "nonce", "signature", "amountUsd"]);
  const address = canonicalSolanaAddress(body?.address);
  const nonce = typeof body?.nonce === "string" && COINBASE_NONCE_RE.test(body.nonce) ? body.nonce : null;
  const signature = typeof body?.signature === "string" ? Buffer.from(body.signature, "base64") : null;
  const amountUsd = coinbaseAmountUsd(body?.amountUsd);
  if (!body || !address || !nonce || amountUsd === null || !signature || signature.length !== 64 || signature.toString("base64") !== body.signature) {
    return json({ error: "bad-request" }, 400, at.origin);
  }
  // Compliance IP from the trusted Vercel header only, checked before the nonce is
  // consumed: absent/invalid fails closed with no Coinbase call and the challenge
  // stays spendable until expiry if a well-formed request follows.
  const ip = trustedCoinbaseClientIp(request);
  if (!ip) { log("session-client-ip"); return unavailable(at.origin); }
  const now = (deps.now ?? Date.now)();
  let binding: Binding | null;
  try {
    // One use, atomically, before anything else: a parallel replay gets nothing, and an
    // upstream failure just means a fresh challenge.
    const raw = await withTimeout(redis.getdel(NONCE_PREFIX + hash(nonce)), REDIS_TIMEOUT_MS);
    binding = (typeof raw === "string" ? JSON.parse(raw) : raw) as Binding | null;
  } catch {
    log("session-error");
    return unavailable(at.origin);
  }
  if (
    !binding ||
    binding.address !== address ||
    binding.host !== at.host ||
    binding.purpose !== COINBASE_PURPOSE ||
    binding.asset !== COINBASE_ASSET ||
    binding.network !== COINBASE_NETWORK ||
    binding.amountUsd !== amountUsd ||
    typeof binding.exp !== "number" ||
    binding.exp <= now
  ) {
    log("session-binding");
    return refused(at.origin);
  }
  const message = new TextEncoder().encode(coinbaseAuthMessage({ host: at.host, address, nonce, expiresAt: binding.exp, amountUsd }));
  let verified = false;
  try {
    verified = ed25519.verify(new Uint8Array(signature), message, new PublicKey(address).toBytes());
  } catch {
    verified = false;
  }
  if (!verified) { log("session-signature"); return refused(at.origin); }
  // Staging seatbelt, after the proof: only allowlisted wallets mint in Preview,
  // unless Joe opened the Preview reviewer window (stagingOpen, Preview-only above).
  // The distinct code is safe here and only here: the signature already verified, so
  // the caller learns about its own wallet, never anyone else's.
  if (cfg.mode === "staging" && !cfg.stagingOpen && !cfg.allowlist.includes(address)) {
    log("session-not-allowlisted");
    return json({ error: "coinbase-not-allowlisted" }, 401, at.origin);
  }
  try {
    const limited = await store.consume(now, [
      { key: `coinbase:se:addr:${hash(address)}`, limit: COINBASE_LIMITS.sessionPerAddress, windowMs: COINBASE_LIMITS.sessionWindowMs },
      { key: `coinbase:se:ip:${hash(clientIp(request))}`, limit: COINBASE_LIMITS.sessionPerIp, windowMs: COINBASE_LIMITS.sessionWindowMs },
      { key: "coinbase:se:global", limit: COINBASE_LIMITS.globalPerDay, windowMs: COINBASE_LIMITS.dayMs },
    ]);
    if (!limited.ok) {
      if (limited.failedKey === "redis-unavailable") { log("session-rate-store"); return unavailable(at.origin); }
      log("session-rate"); return json({ error: "slow-down" }, 429, at.origin);
    }
    const res = await (deps.fetch ?? globalThis.fetch)(COINBASE_SESSION_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${buildCdpJwt(cfg, now, deps.randomBytes)}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        destinationAddress: address,
        purchaseCurrency: COINBASE_ASSET,
        destinationNetwork: COINBASE_NETWORK,
        // One-click preset (CDP Create Onramp Session): exact fiat pay amount, fee-inclusive.
        paymentAmount: amountUsd.toFixed(2),
        paymentCurrency: "USD",
        // Coinbase compliance field: the end user's IP from the trusted header above.
        clientIp: ip,
        // This exact staging origin; Coinbase silently ignores a redirect its allowlist lacks.
        redirectUrl: `${at.origin}/`,
      }),
      // A followed POST redirect must never carry the JWT to another host.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      // Status class only in the log; the upstream body never leaves this function.
      log(res.status === 429 ? "session-upstream-429" : res.status >= 500 ? "session-upstream-5xx" : "session-upstream-4xx");
      return json({ error: "coinbase-error" }, 502, at.origin);
    }
    const text = await boundedText(res.body, MAX_UPSTREAM_BYTES);
    const out = (text ? (JSON.parse(text) as unknown) : null) as { session?: { onrampUrl?: unknown } } | null;
    const url = out?.session?.onrampUrl;
    if (!isCoinbaseOnrampUrl(url)) { log("session-bad-url"); return json({ error: "coinbase-error" }, 502, at.origin); }
    return json({ url }, 200, at.origin);
  } catch {
    log("session-error");
    return json({ error: "coinbase-error" }, 502, at.origin);
  }
}

/** POST {action:"challenge"|"session", ...}. One route, strict shapes, generic errors. */
export async function handleCoinbase(request: Request, deps: CoinbaseDeps = {}): Promise<Response> {
  const at = exactOrigin(request);
  if (!at) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const body = await boundedBody(request);
  if (body?.action === "challenge") return challenge(request, body, deps, at);
  if (body?.action === "session") return session(request, body, deps, at);
  return json({ error: "bad-request" }, 400, at.origin);
}
