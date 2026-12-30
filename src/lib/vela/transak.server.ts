// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Transak on-ramp, STAGING ONLY. Transak no longer accepts widget settings in the URL: the
 * backend trades the API key + secret for a Partner Access Token (valid 7 days), then asks for a
 * single-use widget URL (valid 5 minutes) per purchase. The secret never reaches the browser.
 *
 * Env (server-only, never VITE_):
 *   TRANSAK_ENV=staging            required; anything else (incl. production) keeps Buy off
 *   TRANSAK_API_KEY                staging API key from dashboard.transak.com, Developers
 *   TRANSAK_API_SECRET             staging API secret from the same page
 *   TRANSAK_REFERRER_DOMAIN        optional, defaults to app.solportalwallet.com
 *
 * Production stays off on purpose until KYB is approved and Joe says go.
 */
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { readBoundedBody, readBoundedResponseJson } from "@/lib/vela/bounded-body.server";

export const TRANSAK_STAGING = {
  tokenUrl: "https://api-stg.transak.com/partners/api/v2/refresh-token",
  sessionUrl: "https://api-gateway-stg.transak.com/api/v2/auth/session",
  widgetOrigin: "https://global-stg.transak.com",
} as const;

export const TRANSAK_DEFAULT_REFERRER = "app.solportalwallet.com";
export const TRANSAK_MIN_USD = 1;
export const TRANSAK_MAX_USD = 30_000;
export const TRANSAK_RATE_LIMIT = 10;
export const TRANSAK_RATE_WINDOW_MS = 60_000;
/** M7 narrowed limits (signature challenge deferred): global + per-address + per-IP hour. */
export const TRANSAK_GLOBAL_PER_HOUR = 60;
export const TRANSAK_ADDRESS_PER_HOUR = 10;
export const TRANSAK_IP_PER_HOUR = 30;
/** The client sends one address and a USD amount: under 100 bytes of JSON. */
export const TRANSAK_MAX_BODY_BYTES = 1024;
/** Refresh the partner token this long before Transak says it expires. */
const TOKEN_MARGIN_MS = 10 * 60_000;
const TIMEOUT_MS = 8_000;

export type TransakConfig = { apiKey: string; apiSecret: string; referrerDomain: string };

export function transakConfig(env: NodeJS.Dict<string> = process.env): TransakConfig | null {
  if (env.TRANSAK_ENV?.trim().toLowerCase() !== "staging") return null;
  // M7: staging keys must never mint sessions from a production deploy,
  // even if TRANSAK_ENV=staging is set there by mistake. Preview/dev only.
  if (env.VERCEL_ENV === "production") return null;
  if (!env.VERCEL_ENV && env.NODE_ENV === "production") return null;
  const apiKey = env.TRANSAK_API_KEY?.trim();
  const apiSecret = env.TRANSAK_API_SECRET?.trim();
  if (!apiKey || !apiSecret) return null;
  const referrerDomain = env.TRANSAK_REFERRER_DOMAIN?.trim() || TRANSAK_DEFAULT_REFERRER;
  return { apiKey, apiSecret, referrerDomain };
}

let token: { value: string; expiresAt: number } | null = null;

export function resetTransakToken(): void {
  token = null;
  getRateStore().reset("transak:");
}

async function partnerToken(cfg: TransakConfig, doFetch: typeof fetch, now: number): Promise<string> {
  if (token && token.expiresAt - TOKEN_MARGIN_MS > now) return token.value;
  const res = await doFetch(TRANSAK_STAGING.tokenUrl, {
    method: "POST",
    headers: { "api-secret": cfg.apiSecret, "x-api-key": cfg.apiKey, "content-type": "application/json" },
    body: JSON.stringify({ apiKey: cfg.apiKey }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`token ${res.status}`);
  const body = (await readBoundedResponseJson(res, 65_536)) as { data?: { accessToken?: string; expiresAt?: number } };
  const value = body.data?.accessToken;
  if (!value) throw new Error("token missing");
  const expiresAt = typeof body.data?.expiresAt === "number" ? body.data.expiresAt * 1000 : now + 6 * 24 * 3600_000;
  token = { value, expiresAt };
  return value;
}

export type TransakDeps = { fetch?: typeof fetch; now?: () => number; env?: NodeJS.Dict<string> };

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** GET /api/transak-session: whether test-mode Buy is available. Says nothing about keys. */
export function handleTransakStatus(deps: TransakDeps = {}): Response {
  return json({ enabled: Boolean(transakConfig(deps.env)), mode: "staging" });
}

/** POST /api/transak-session { address, usd } -> { widgetUrl } (single use, 5 minutes). */
export async function handleTransakSession(request: Request, deps: TransakDeps = {}): Promise<Response> {
  // Same first-party check as the paid routes, before any Transak work (Manus audit 2026-12-11 M-01).
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const cfg = transakConfig(deps.env);
  if (!cfg) return json({ error: "transak-off" }, 503);
  const doFetch = deps.fetch ?? globalThis.fetch;
  const now = (deps.now ?? Date.now)();

  const read = await readBoundedBody(request, TRANSAK_MAX_BODY_BYTES);
  if (!read.ok && read.reason === "too-large") return json({ error: "too-large" }, 413);
  let address: string;
  let usd: number;
  try {
    const body = JSON.parse(read.ok ? read.text : "") as { address?: unknown; usd?: unknown };
    address = new PublicKey(String(body.address ?? "")).toBase58();
    usd = Number(body.usd);
  } catch {
    return json({ error: "bad-address" }, 400);
  }
  if (!Number.isFinite(usd) || usd < TRANSAK_MIN_USD || usd > TRANSAK_MAX_USD) return json({ error: "bad-amount" }, 400);

  // Only the trusted edge header is forwarded as x-user-ip (M7/L15);
  // caller-spoofable fallback headers never reach Transak.
  const rawIp = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ?? "";
  const ip = clientIp(request);
  const addressHash = createHash("sha256").update(address).digest("hex").slice(0, 32);
  const limited = await getRateStore().consume(now, [
    { key: `transak:${ip}`, limit: TRANSAK_RATE_LIMIT, windowMs: TRANSAK_RATE_WINDOW_MS, n: 1 },
    { key: `transak:hour:${ip}`, limit: TRANSAK_IP_PER_HOUR, windowMs: 3_600_000, n: 1 },
    { key: `transak:addr:${addressHash}`, limit: TRANSAK_ADDRESS_PER_HOUR, windowMs: 3_600_000, n: 1 },
    { key: "transak:global", limit: TRANSAK_GLOBAL_PER_HOUR, windowMs: 3_600_000, n: 1 },
  ]);
  if (!limited.ok) return json({ error: "slow-down" }, 429);

  try {
    const access = await partnerToken(cfg, doFetch, now);
    const headers: Record<string, string> = {
      "access-token": access,
      "x-api-key": cfg.apiKey,
      "content-type": "application/json",
      accept: "application/json",
    };
    if (rawIp) headers["x-user-ip"] = rawIp;
    const res = await doFetch(TRANSAK_STAGING.sessionUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        widgetParams: {
          apiKey: cfg.apiKey,
          referrerDomain: cfg.referrerDomain,
          productsAvailed: "BUY",
          cryptoCurrencyCode: "SOL",
          network: "solana",
          walletAddress: address,
          disableWalletAddressForm: true,
          fiatCurrency: "USD",
          fiatAmount: Math.round(usd * 100) / 100,
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 401) token = null;
    if (!res.ok) return json({ error: "transak-error" }, 502);
    const body = (await readBoundedResponseJson(res, 65_536)) as { data?: { widgetUrl?: string } };
    const widgetUrl = body.data?.widgetUrl ?? "";
    // Only ever hand the browser a Transak staging URL.
    if (!widgetUrl.startsWith(`${TRANSAK_STAGING.widgetOrigin}/`) && !widgetUrl.startsWith(`${TRANSAK_STAGING.widgetOrigin}?`)) {
      return json({ error: "transak-error" }, 502);
    }
    return json({ widgetUrl });
  } catch {
    return json({ error: "transak-error" }, 502);
  }
}
