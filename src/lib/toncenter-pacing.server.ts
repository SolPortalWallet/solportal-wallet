// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pacing for read-only Toncenter calls, extracted from the TON balance graph
 * (its 2026-12-11 phone bug, below) after the same failure hit Trade review
 * on 2026-12-12: Home showed a proven 0 USDT, then Review said "Couldn't
 * read the USDT balance". Reproduced read-only with the shipped code that
 * night (public active owner, no funds): the state read's calls started
 * at 7 ms and 751 ms and both answered 200, then the USDT read's
 * get_wallet_address, started at 1,039 ms (288 ms after the second state
 * call started), answered 429 and the route returned that exact 502. A
 * spaced read of a public undeployed USDT wallet answered state
 * "uninitialized" and proven 0, and Home had just read 0 through this
 * same code, so unpaced, unretried sequential calls against the
 * anonymous tier are the reproduced failure. READ-ONLY calls only:
 * a broadcast must never go through this (an ambiguous broadcast is never
 * resent), and polling routes keep their own cadence.
 */
import { sleepMs } from "@/lib/retry-429.server";

/**
 * One paced, bounded-retry fetch for a request's read-only Toncenter calls
 * (phone, 2026-12-11: an empty 0 GRAM / 0 USDT wallet showed "Graph
 * unavailable"). Live checks that day proved every shape the parsers expect
 * — v3 transactions/jetton transfers for an uninitialized account are
 * `{transactions: [], address_book: {}}` / `{jetton_transfers: [], …}`,
 * v2 balance is `{ok: true, result: "0"}`, the derived USDT wallet is
 * `state: "uninitialized"`, and funded rows carry raw `0:<hex>` accounts,
 * string lt/amount/balances and numeric times — but only when the calls
 * were spaced out. As shipped, the two v3 calls retried once while the TON
 * balance (chain-balance) and the USDT contract reads (ton-send) had no
 * retry and nothing paced the 5-6 sequential calls, each answering in
 * ~0.2-0.8 s, against anonymous Toncenter's ~1 rps tier on shared
 * serverless egress, with Home's balance/history/jetton reads in the same
 * second. ton-history.server.ts records the same failure: "one unretried
 * call routinely lost to a 429". Any one 429 here made the whole graph
 * unavailable, empty wallet included.
 *
 * So: without an API key, Toncenter call starts are spaced past the
 * 1-second window; 429/5xx/network answers retry with a backoff that
 * clears it (a Retry-After over 3 s is respected by not retrying), at most
 * 3 attempts per call and a bounded number of retries across the whole request (6 by default, as
 * the balance graph charges; callers that pass onRetry charge each retry
 * to the shared budget as it happens and stop retrying if it is denied).
 * Read-only GETs and get-methods only — nothing here can send.
 * Each attempt gets a fresh timeout signal (a caller's signal that already
 * timed out would abort every retry instantly). Non-Toncenter URLs
 * (CoinGecko prices) pass through untouched.
 */
export type PacedToncenterDeps = { fetch?: typeof fetch; env?: NodeJS.Dict<string>; sleep?: (ms: number) => Promise<void> };

export function pacedToncenterFetch(
  deps: PacedToncenterDeps,
  deadlineAt = Number.POSITIVE_INFINITY,
  opts: { retries?: number; onRetry?: () => Promise<boolean> } = {},
): typeof fetch {
  const base = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? sleepMs;
  const keyed = Boolean((deps.env ?? process.env).TONCENTER_API_KEY?.trim());
  let lastStart = 0;
  let retriesLeft = opts.retries ?? 6;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://toncenter.com/") && !url.startsWith("https://testnet.toncenter.com/")) return base(input as never, init);
    for (let attempt = 0; ; attempt++) {
      if (!keyed && lastStart) {
        const wait = lastStart + 1_100 - Date.now();
        // Never sleep or start a call the budget cannot finish: the callers
        // all read a throw as unavailable, which beats a function timeout.
        if (wait > 0) {
          if (Date.now() + wait >= deadlineAt) throw new Error("toncenter budget");
          await sleep(wait);
        }
      }
      const remaining = deadlineAt - Date.now();
      if (remaining <= 0) throw new Error("toncenter budget");
      lastStart = Date.now();
      let res: Response;
      try {
        res = await base(input as never, { ...init, signal: AbortSignal.timeout(Math.min(8_000, remaining)) });
      } catch (e) {
        const backoff = attempt ? 1_800 : 1_200;
        if (attempt >= 2 || retriesLeft <= 0 || Date.now() + backoff >= deadlineAt) throw e;
        if (opts.onRetry && !(await opts.onRetry())) throw e;
        retriesLeft--;
        await sleep(backoff);
        continue;
      }
      if (res.status !== 429 && res.status < 500) return res;
      const retryAfter = Number(res.headers?.get("retry-after"));
      if (Number.isFinite(retryAfter) && retryAfter > 3) return res;
      const backoff = Math.max(attempt ? 1_800 : 1_200, Number.isFinite(retryAfter) ? retryAfter * 1_000 : 0);
      if (attempt >= 2 || retriesLeft <= 0 || Date.now() + backoff >= deadlineAt) return res;
      if (opts.onRetry && !(await opts.onRetry())) return res;
      retriesLeft--;
      await sleep(backoff);
    }
  }) as typeof fetch;
}
