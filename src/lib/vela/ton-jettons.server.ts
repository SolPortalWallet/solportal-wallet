// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GET /api/ton-jettons?address=…: read-only jetton discovery + pinned-jetton
 * history for the wallet's own TON address, through Toncenter v3 (anonymous tier
 * 1 rps; the existing optional TONCENTER_API_KEY is read if set, never added).
 *   /jetton/wallets?owner_address=…&exclude_zero_balance=true  (unverified rows)
 *   /jetton/transfers?owner_address=…&jetton_master=<pinned>   (JETTON_HISTORY_IDS only)
 * Proxied so the page CSP stays as it is, one short cache serves everyone, and
 * addresses are not logged or tracked. The indexer is display-only: nothing here
 * can send, price into a total, or promote a symbol to an identity (ton-jettons.ts).
 * A slow/broken/rate-limited upstream is 200 with that part null — unavailable is
 * never drawn as zero or "no tokens". Calls are sequential, not a burst, because
 * anonymous Toncenter is 1 rps.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { pacedToncenterFetch } from "@/lib/toncenter-pacing.server";
import { noteToncenterFailure, observeToncenterFetch, toncenterBudgetFailure } from "@/lib/toncenter-diagnostics.server";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import { PINNED_JETTONS } from "@/lib/vela/ton-jetton-registry";
import {
  MAX_JETTON_HISTORY,
  JETTON_HISTORY_IDS,
  MAX_OTHER_JETTONS,
  JETTON_WALLETS_LIMIT,
  parseOtherJettons,
  parsePinnedJettonHoldings,
  parsePinnedJettonTransfers,
  type JettonTransfer,
  type OtherJetton,
  type PinnedJettonHoldings,
} from "@/lib/vela/ton-jettons";

const TIMEOUT_MS = 6_000;
const CACHE_MS = 30_000;
const NO_STORE = { "cache-control": "no-store" } as const;

export type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; sleep?: (ms: number) => Promise<void> };
export type TonJettonsServerReply = {
  other: OtherJetton[] | null;
  history: JettonTransfer[] | null;
  /** Pinned non-USDT display balances (proven zero included) from the same wallets answer; no extra read. */
  pinned: PinnedJettonHoldings | null;
  at: number;
};
type TonJettonsParts = Omit<TonJettonsServerReply, "at">;

async function toncenterV3(deps: Deps, path: string): Promise<unknown | null> {
  const f = deps.fetch ?? fetch;
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  try {
    const res = await f(`https://toncenter.com/api/v3/${path}`, {
      ...(key ? { headers: { "X-API-Key": key } } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null; // includes 429: unavailable, never retried in a loop
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

export async function fetchTonJettons(
  address: string,
  deps: Deps = {},
): Promise<TonJettonsParts> {
  const owner = encodeURIComponent(address);
  const wallets = await toncenterV3(
    deps,
    `jetton/wallets?owner_address=${owner}&exclude_zero_balance=true&limit=${JETTON_WALLETS_LIMIT}&offset=0`,
  );
  const other = wallets === null ? null : parseOtherJettons(wallets, address, MAX_OTHER_JETTONS);
  // Same answer, second parser: pinned display holdings cost no extra
  // Toncenter call and no extra budget charge.
  const pinned = wallets === null ? null : parsePinnedJettonHoldings(wallets, address);
  // History only for JETTON_HISTORY_IDS (never the whole registry: each
  // entry is an automatic Toncenter read, and the budget test sums them),
  // formatted with registry decimals in the UI. If any read fails the
  // whole history is unavailable rather than partial.
  let history: JettonTransfer[] | null = [];
  for (const entry of PINNED_JETTONS.filter((e) => JETTON_HISTORY_IDS.includes(e.id as (typeof JETTON_HISTORY_IDS)[number]))) {
    const json = await toncenterV3(
      deps,
      `jetton/transfers?owner_address=${owner}&jetton_master=${encodeURIComponent(entry.master)}&limit=${MAX_JETTON_HISTORY}&offset=0&sort=desc`,
    );
    const rows = json === null ? null : parsePinnedJettonTransfers(json, address, entry);
    if (rows === null) {
      history = null;
      break;
    }
    history.push(...rows);
  }
  if (history) {
    history.sort(
      (a, b) =>
        b.utime - a.utime ||
        (BigInt(b.lt) === BigInt(a.lt) ? 0 : BigInt(b.lt) > BigInt(a.lt) ? 1 : -1),
    );
    history = history.slice(0, MAX_JETTON_HISTORY);
  }
  return { other, history, pinned };
}

const cache = new Map<
  string,
  { at: number; reply: TonJettonsParts }
>();
export function clearTonJettonsCache(): void {
  cache.clear();
}

export async function handleTonJettons(request: Request, deps: Deps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
  if (!isFirstPartyBrowserRequest(request))
    return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const check = validateTonAddress(new URL(request.url).searchParams.get("address"));
  if (!check.ok || check.address.length !== 48) return json({ error: "Bad address." }, 400);
  const address = check.address;
  const now = deps.now ?? Date.now();
  const hit = cache.get(address);
  if (hit && now - hit.at < CACHE_MS)
    return json({ ...hit.reply, at: hit.at } satisfies TonJettonsServerReply);
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: "tonjettons:global", limit: 300, windowMs: 60_000 },
    { key: `tonjettons:${ip}`, limit: 20, windowMs: 60_000 },
    ...toncenterBudgetOps("read", TONCENTER_COST.jettonsBase + JETTON_HISTORY_IDS.length, process.env, ip),
  ]);
  if (!rate.ok) {
    noteToncenterFailure("ton-jettons", toncenterBudgetFailure(rate.failedKey), now);
    return json({ other: null, history: null, pinned: null, at: now } satisfies TonJettonsServerReply);
  }
  // Three history entries = four sequential reads, however many coins are
  // pinned; space them past anonymous
  // Toncenter's 1 rps window (#216 pacing, no retries so the budget charge
  // above stays exact — a 429 still reads unavailable, never a loop).
  const seen = observeToncenterFetch(deps.fetch ?? fetch);
  const reply = await fetchTonJettons(address, { ...deps, fetch: pacedToncenterFetch({ ...deps, fetch: seen.fetch }, Date.now() + 24_000, { retries: 0 }) });
  if (reply.other === null || reply.history === null) noteToncenterFailure("ton-jettons", seen.failure(), now);
  // Cache failures briefly too, so a flaky upstream isn't hammered by retries.
  const failed = reply.other === null || reply.history === null;
  cache.set(address, { at: failed ? now - CACHE_MS + 10_000 : now, reply });
  if (cache.size > 2_000) cache.delete(cache.keys().next().value!);
  return json({ ...reply, at: now } satisfies TonJettonsServerReply);
}
