// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * POST /api/x/user-search — live X people suggestions via the house account.
 *
 * Fail-closed and silent: missing env, budget spent, or any upstream error
 * returns { users: [] } and the claim form falls back to typed/recent handles.
 * Sealing is never blocked by search. Queries are never logged or stored;
 * results cache in memory only (10 min). Cost guard: max_results pinned at 5
 * ($0.05/call at $0.010/user), per-IP 30/10min, global 100 calls/day (~$5).
 *
 * Env (Joe sets in Vercel, values never in chat/repo):
 * X_CLIENT_ID, X_CLIENT_SECRET, X_ACCESS_TOKEN, X_REFRESH_TOKEN.
 * Optional kill switch: X_SEARCH_DISABLED=1.
 * Refresh: on 401 we refresh once and keep rotated tokens in memory only.
 * If the instance dies after rotation the env refresh token may be stale —
 * search then silently stops until Joe regenerates tokens in the X console
 * and updates Vercel. Typed handles keep working either way.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import {
  X_SEARCH_MAX_RESULTS,
  normalizeXSearchQuery,
  rankXSuggestions,
  stripXUser,
  type XUserSuggestion,
} from "@/lib/vela/x-user-search";

export const X_SEARCH_CACHE_MS = 10 * 60_000;
export const X_SEARCH_IP_PER_10MIN = 30;
export const X_SEARCH_GLOBAL_PER_DAY = 100;

type Env = Record<string, string | undefined>;
type FetchFn = typeof fetch;

const cache = new Map<string, { at: number; users: XUserSuggestion[] }>();
let memAccess: string | null = null;
let memRefresh: string | null = null;
let refreshInFlight: Promise<string | null> | null = null;

export function resetXSearchStateForTests(): void {
  cache.clear();
  memAccess = null;
  memRefresh = null;
  refreshInFlight = null;
}

function envReady(env: Env): boolean {
  return Boolean(env.X_CLIENT_ID && env.X_CLIENT_SECRET && (memAccess || env.X_ACCESS_TOKEN) && (memRefresh || env.X_REFRESH_TOKEN));
}

function refreshAccess(env: Env, fetchFn: FetchFn): Promise<string | null> {
  // Single-flight: concurrent 401s share one refresh so a rotating refresh
  // token is never spent twice by this instance.
  refreshInFlight ??= doRefreshAccess(env, fetchFn).finally(() => { refreshInFlight = null; });
  return refreshInFlight;
}

async function doRefreshAccess(env: Env, fetchFn: FetchFn): Promise<string | null> {
  const refresh = memRefresh || env.X_REFRESH_TOKEN;
  if (!refresh || !env.X_CLIENT_ID || !env.X_CLIENT_SECRET) return null;
  try {
    const basic = Buffer.from(`${env.X_CLIENT_ID}:${env.X_CLIENT_SECRET}`).toString("base64");
    const res = await fetchFn("https://api.x.com/2/oauth2/token", {
      method: "POST",
      headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as Record<string, unknown>;
    if (typeof body.access_token !== "string" || !body.access_token) return null;
    memAccess = body.access_token;
    if (typeof body.refresh_token === "string" && body.refresh_token) memRefresh = body.refresh_token;
    return memAccess;
  } catch {
    return null;
  }
}

async function searchUpstream(query: string, token: string, fetchFn: FetchFn): Promise<Response | null> {
  const url = new URL("https://api.x.com/2/users/search");
  url.searchParams.set("query", query);
  url.searchParams.set("max_results", String(X_SEARCH_MAX_RESULTS));
  url.searchParams.set("user.fields", "profile_image_url,verified,public_metrics,created_at");
  try {
    return await fetchFn(url, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return null;
  }
}

const empty = () => Response.json({ users: [] }, { headers: { "cache-control": "no-store" } });

export async function handleXUserSearch(
  request: Request,
  deps: { env?: Env; fetchFn?: FetchFn; now?: number } = {},
): Promise<Response> {
  const env = deps.env ?? process.env;
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? Date.now();
  if (env.X_SEARCH_DISABLED === "1" || !envReady(env)) return empty();
  if (!isFirstPartyBrowserRequest(request)) return empty();

  let query: string | null = null;
  try {
    const raw = await readBoundedBody(request, 1024);
    if (!raw.ok) return empty();
    query = normalizeXSearchQuery((JSON.parse(raw.text) as Record<string, unknown>)?.query);
  } catch {
    return empty();
  }
  if (!query) return empty();

  const key = query.toLowerCase();
  const hit = cache.get(key);
  if (hit && now - hit.at < X_SEARCH_CACHE_MS) {
    return Response.json({ users: hit.users }, { headers: { "cache-control": "no-store" } });
  }

  const budget = await getRateStore().consume(now, [
    { key: "xsearch:global:day", limit: X_SEARCH_GLOBAL_PER_DAY, windowMs: 24 * 60 * 60_000 },
    { key: `xsearch:ip:${clientIp(request)}`, limit: X_SEARCH_IP_PER_10MIN, windowMs: 10 * 60_000 },
  ]);
  if (!budget.ok) return empty();

  let token = memAccess || env.X_ACCESS_TOKEN!;
  let res = await searchUpstream(query, token, fetchFn);
  if (res?.status === 401) {
    const fresh = await refreshAccess(env, fetchFn);
    if (!fresh) return empty();
    token = fresh;
    res = await searchUpstream(query, token, fetchFn);
  }
  if (!res || !res.ok) return empty();

  let users: XUserSuggestion[] = [];
  try {
    const body = (await res.json()) as Record<string, unknown>;
    const data = Array.isArray(body.data) ? body.data.slice(0, 20) : [];
    users = rankXSuggestions(data.map(stripXUser).filter((u): u is XUserSuggestion => u !== null), query);
  } catch {
    return empty();
  }
  if (cache.size > 500) cache.clear();
  cache.set(key, { at: now, users });
  return Response.json({ users }, { headers: { "cache-control": "no-store" } });
}
