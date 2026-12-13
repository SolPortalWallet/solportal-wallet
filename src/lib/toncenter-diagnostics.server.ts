// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Status-only Toncenter failure signal (phone, 2026-12-13: Home showed
 * "— GRAM" while Vercel saw only HTTP 200s, because unavailable lives in
 * the body and no route logged why). One throttled line per route+reason:
 * which budget refused, or the upstream status class. NEVER an address,
 * IP, key, query, URL or response body — budget keys (which can carry a
 * normalised IP) are classified here and the raw key is dropped.
 */
export type ToncenterRoute = "chain-balance" | "ton-history" | "ton-jettons";
export type ToncenterFailure =
  | "budget-shared-minute" | "budget-shared-day" | "budget-ip-minute" | "budget-ip-day"
  | "budget-route-global" | "budget-route-ip" | "rate-store-unavailable"
  | "upstream-401" | "upstream-403" | "upstream-429" | "upstream-4xx" | "upstream-5xx"
  | "upstream-timeout" | "upstream-network" | "upstream-parse";

const loggedAt = new Map<string, number>();
export function clearToncenterDiagnostics(): void { loggedAt.clear(); }

export function noteToncenterFailure(route: ToncenterRoute, failure: ToncenterFailure, now = Date.now()): void {
  const id = `${route}|${failure}`;
  if (now - (loggedAt.get(id) ?? 0) < 60_000) return;
  loggedAt.set(id, now);
  console.warn(`[solportal] toncenter route=${route} failure=${failure}`);
}

/** Classify a rate-store failedKey without ever returning or logging it. */
export function toncenterBudgetFailure(failedKey: string | undefined): ToncenterFailure {
  if (failedKey === "redis-unavailable") return "rate-store-unavailable";
  if (failedKey === "upstream:toncenter") return "budget-shared-minute";
  if (failedKey === "upstream:day:toncenter") return "budget-shared-day";
  if (failedKey?.startsWith("upstream:day:toncenter:ip:")) return "budget-ip-day";
  if (failedKey?.startsWith("upstream:toncenter:ip:")) return "budget-ip-minute";
  if (failedKey?.endsWith(":global")) return "budget-route-global";
  return "budget-route-ip";
}

function statusFailure(status: number): ToncenterFailure | null {
  if (status === 401) return "upstream-401";
  if (status === 403) return "upstream-403";
  if (status === 429) return "upstream-429";
  if (status >= 500) return "upstream-5xx";
  if (status >= 400) return "upstream-4xx";
  return null;
}

/**
 * Wrap the raw fetch under a route's existing pacing/retries and remember
 * only the last bad status/error class. The caller logs it only if the
 * route's final answer is unavailable, so a 429 a retry recovered from
 * stays silent; a 200 the parser refused reads upstream-parse.
 */
export function observeToncenterFetch(base: typeof fetch): { fetch: typeof fetch; failure: () => ToncenterFailure } {
  let bad: ToncenterFailure | null = null;
  let answered = false;
  const wrapped = (async (...args: Parameters<typeof fetch>) => {
    try {
      const res = await base(...args);
      answered = true;
      bad = statusFailure(res.status) ?? bad;
      return res;
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      bad = name === "TimeoutError" || name === "AbortError" ? "upstream-timeout" : "upstream-network";
      throw e;
    }
  }) as typeof fetch;
  return { fetch: wrapped, failure: () => bad ?? (answered ? "upstream-parse" : "upstream-timeout") };
}
