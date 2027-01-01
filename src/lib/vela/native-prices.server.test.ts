// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { clearNativePricesCache, loadNativePrices, type NativePricesDeps } from "./native-prices.server.ts";

const okPayload = (address: string, price: string, change: string) => ({
  data: { attributes: { token_prices: { [address]: price }, h24_price_change_percentage: { [address]: change } } },
});

function deps(over: Partial<NativePricesDeps> = {}): NativePricesDeps & { calls: string[]; spends: string[] } {
  const calls: string[] = [];
  const spends: string[] = [];
  return {
    calls,
    spends,
    now: () => 1_000_000,
    spend: async (url) => {
      spends.push(url);
      return true;
    },
    fetchJson: async (url) => {
      calls.push(url);
      const address = url.split("/token_price/")[1]!.split("?")[0]!;
      return url.includes("/bsc/")
        ? okPayload(address.toLowerCase(), address.toLowerCase().includes("bb4c") ? "442.19" : "0.4", "0.85")
        : okPayload("EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "0.716692", "-1.83");
    },
    ...over,
  };
}

beforeEach(() => clearNativePricesCache());

test("loadNativePrices fetches only the fixed GeckoTerminal URLs (BNB/GRAM + BSC Market 5 tokens), budgeted, with timestamps", async () => {
  const d = deps();
  const got = await loadNativePrices(d);
  assert.deepEqual(got.bnb, { priceUsd: 442.19, change24hPct: 0.85, at: 1_000_000 });
  assert.deepEqual(got.gram, { priceUsd: 0.716692, change24hPct: -1.83, at: 1_000_000 });
  assert.equal(d.calls.length, 5);
  assert.equal(d.spends.length, 5, "every attempt spends the shared budget");
  assert.equal(got.bscTokens["bsc.aster"].priceUsd, 0.4, "ASTER priced by exact contract");
  assert.equal(got.bscTokens["bsc.cake"].at, 1_000_000);
  assert.equal(got.bscTokens["bsc.twt"].priceUsd, 0.4);
  for (const url of d.calls) assert.match(url, /^https:\/\/api\.geckoterminal\.com\/api\/v2\/simple\/networks\/(bsc|ton)\/token_price\//);
});

test("loadNativePrices caches 45s: a second Home poll spends nothing upstream", async () => {
  const d = deps();
  await loadNativePrices(d);
  const again = await loadNativePrices({ ...d, now: () => 1_000_000 + 44_000 });
  assert.equal(again.bnb.priceUsd, 442.19);
  assert.equal(d.calls.length, 5, "no refetch inside the cache window");
});

test("upstream failure, budget denial and malformed answers are unknown, never 0", async () => {
  const failed = await loadNativePrices(deps({ fetchJson: async () => null }));
  assert.deepEqual(failed.bnb, { priceUsd: null, change24hPct: null, at: null });
  assert.deepEqual(failed.gram, { priceUsd: null, change24hPct: null, at: null });

  clearNativePricesCache();
  const denied = deps({ spend: async () => false });
  const got = await loadNativePrices(denied);
  assert.equal(got.bnb.priceUsd, null);
  assert.equal(denied.calls.length, 0, "budget denial never reaches upstream");

  clearNativePricesCache();
  const junk = await loadNativePrices(deps({ fetchJson: async () => ({ data: { attributes: { token_prices: { x: "0" } } } }) }));
  assert.equal(junk.bnb.priceUsd, null);
  assert.equal(junk.gram.at, null);
});

test("a failed refresh keeps the last value with its OLD timestamp so the client can dash it", async () => {
  await loadNativePrices(deps());
  const later = await loadNativePrices(deps({ now: () => 1_000_000 + 60_000, fetchJson: async () => null }));
  assert.equal(later.bnb.priceUsd, 442.19);
  assert.equal(later.bnb.at, 1_000_000, "timestamp does not move on failure — stale never poses as live");
});

/** Counting scenario: mutable clock + per-coin failure switches. */
function scenario() {
  const state = { now: 1_000_000, failBnb: false, failGram: false, denySpend: false, gramDelayMs: 0 };
  const calls: string[] = [];
  const spends: string[] = [];
  const d: NativePricesDeps = {
    now: () => state.now,
    spend: async (url) => {
      spends.push(url);
      return !state.denySpend;
    },
    fetchJson: async (url) => {
      calls.push(url);
      const bnb = url.includes("/bsc/");
      if (!bnb && state.gramDelayMs) {
        // Let BNB's attempt finish and record its time first, then GRAM's
        // slow answer lands 10s later — as real fetch durations would.
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        state.now += state.gramDelayMs;
      }
      if (bnb ? state.failBnb : state.failGram) return null;
      const address = url.split("/token_price/")[1]!.split("?")[0]!;
      return bnb
        ? okPayload(address.toLowerCase(), address.toLowerCase().includes("bb4c") ? "442.19" : "0.4", "0.85")
        : okPayload("EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "0.716692", "-1.83");
    },
  };
  const count = (net: string) => calls.filter((url) => url.includes(net)).length;
  return { state, d, calls, spends, count };
}

test("all legs failing: 5 calls spend 5 fetches total, not 25 (negative cache)", async () => {
  const s = scenario();
  s.state.failBnb = true;
  s.state.failGram = true;
  for (let i = 0; i < 5; i++) {
    const got = await loadNativePrices(s.d);
    assert.equal(got.bnb.priceUsd, null);
    assert.equal(got.gram.priceUsd, null);
  }
  assert.equal(s.calls.length, 5, "failed attempts are cached ~45s per coin");
  assert.equal(s.spends.length, 5, "shared GeckoTerminal budget is not re-spent per call");
});

test("GRAM-only failing: BNB is fetched once, GRAM once, across 5 calls", async () => {
  const s = scenario();
  s.state.failGram = true;
  for (let i = 0; i < 5; i++) {
    const got = await loadNativePrices(s.d);
    assert.equal(got.bnb.priceUsd, 442.19);
    assert.equal(got.gram.priceUsd, null);
  }
  assert.equal(s.count("/bsc/"), 4, "GRAM failure must not refetch the BSC legs");
  assert.equal(s.count("/ton/"), 1, "GRAM failure is negative-cached");
  assert.equal(s.spends.length, 5);
});

test("BNB-only failing: GRAM is fetched once, BNB once, across 5 calls", async () => {
  const s = scenario();
  s.state.failBnb = true;
  for (let i = 0; i < 5; i++) {
    const got = await loadNativePrices(s.d);
    assert.equal(got.bnb.priceUsd, null);
    assert.equal(got.gram.priceUsd, 0.716692);
  }
  assert.equal(s.count("/bsc/"), 4, "BSC failures are negative-cached");
  assert.equal(s.count("/ton/"), 1, "BNB failure must not refetch GRAM");
  assert.equal(s.spends.length, 5);
});

test("all legs OK: 5 calls inside the window fetch five times total", async () => {
  const s = scenario();
  for (let i = 0; i < 5; i++) await loadNativePrices(s.d);
  assert.equal(s.calls.length, 5);
  assert.equal(s.spends.length, 5);
});

test("recovery: no retry before 45s, retry at expiry, recovered coin prices again", async () => {
  const s = scenario();
  s.state.failGram = true;
  await loadNativePrices(s.d);
  assert.equal(s.calls.length, 5);
  s.state.now += 44_999;
  s.state.failGram = false;
  const early = await loadNativePrices(s.d);
  assert.equal(s.calls.length, 5, "negative cache holds until 45s after the failed attempt");
  assert.equal(early.gram.priceUsd, null);
  s.state.now += 1;
  const recovered = await loadNativePrices(s.d);
  assert.equal(recovered.gram.priceUsd, 0.716692, "GRAM recovers after negative-cache expiry");
  assert.equal(s.count("/ton/"), 2);
});

test("per-coin windows are independent: a slow GRAM failure does not hold or free BNB", async () => {
  const s = scenario();
  s.state.failGram = true;
  s.state.gramDelayMs = 10_000; // GRAM attempt completes 10s after BNB's
  await loadNativePrices(s.d);
  assert.equal(s.calls.length, 5);
  s.state.gramDelayMs = 0;
  // 45s after BNB's attempt, only 35s after GRAM's failed attempt.
  s.state.now = 1_000_000 + 45_000;
  await loadNativePrices(s.d);
  assert.equal(s.count("/bsc/"), 5, "BNB retries on its own window (token legs recorded with the slow GRAM attempt)");
  assert.equal(s.count("/ton/"), 1, "GRAM still negative-cached on its own window");
});

test("429 (mapped to null by the default fetch, no retry) is not hammered", async () => {
  const s = scenario();
  s.state.failBnb = true;
  s.state.failGram = true;
  for (let i = 0; i < 5; i++) await loadNativePrices(s.d);
  assert.equal(s.calls.length, 5, "a 429 answer is negative-cached like any failure");
  s.state.now += 45_000;
  await loadNativePrices(s.d);
  assert.equal(s.calls.length, 10, "one retry per coin after the window, still no loop");
});

test("budget denial is an attempt too: 5 denied calls spend-check five times, fetch never", async () => {
  const s = scenario();
  s.state.denySpend = true;
  for (let i = 0; i < 5; i++) await loadNativePrices(s.d);
  assert.equal(s.calls.length, 0);
  assert.equal(s.spends.length, 5, "denied attempts are negative-cached, not re-checked per call");
  s.state.now += 45_000;
  s.state.denySpend = false;
  const got = await loadNativePrices(s.d);
  assert.equal(got.bnb.priceUsd, 442.19, "recovers once budget returns and window expires");
});

test("concurrent calls share one attempt per coin even when failing", async () => {
  const s = scenario();
  s.state.failBnb = true;
  s.state.failGram = true;
  await Promise.all(Array.from({ length: 5 }, () => loadNativePrices(s.d)));
  assert.equal(s.calls.length, 5);
  assert.equal(s.spends.length, 5);
});

test("route order: native loading happens after the per-IP limit, never before it", () => {
  const route = readFileSync(new URL("../../routes/api/prices.ts", import.meta.url), "utf8");
  const limitAt = route.indexOf("await limitPerIp");
  const nativeAt = route.indexOf("await loadNativePrices");
  assert.ok(limitAt >= 0 && nativeAt >= 0, "both calls exist in the route");
  assert.ok(limitAt < nativeAt, "an unauthenticated IP hits limitPerIp before any native upstream spend");
});

test("expired in-memory quote adopts a fresher shared last-good instead of dashing (budget drought)", async () => {
  const map = new Map<string, unknown>();
  const kv = {
    get: async (k: string) => map.get(k) ?? null,
    set: async (k: string, v: unknown) => { map.set(k, v); },
  };
  const t0 = 1_000_000;
  await loadNativePrices({ ...deps(), kv, now: () => t0 });
  // Another instance priced BNB/GRAM 70 minutes later; this instance's own
  // attempts keep failing (shared budget drought), so its memory is expired.
  const t1 = t0 + 70 * 60_000;
  map.set("nativeprice:v1:bnb", { priceUsd: 460, change24hPct: 2, at: t1 - 5 * 60_000 });
  map.set("nativeprice:v1:gram", { priceUsd: 0.73, change24hPct: -1, at: t1 - 5 * 60_000 });
  const got = await loadNativePrices({ ...deps({ fetchJson: async () => null }), kv, now: () => t1 });
  assert.equal(got.bnb.priceUsd, 460, "fresher shared BNB adopted over expired memory");
  assert.equal(got.bnb.at, t1 - 5 * 60_000, "stored fetch time kept, labelled by age");
  assert.equal(got.gram.priceUsd, 0.73, "fresher shared GRAM adopted over expired memory");
  // Cache-only (per-IP limited) caller gets the same adoption, spending nothing.
  clearNativePricesCache();
  await loadNativePrices({ ...deps(), kv, now: () => t0 });
  map.set("nativeprice:v1:bnb", { priceUsd: 460, change24hPct: 2, at: t1 - 5 * 60_000 });
  map.set("nativeprice:v1:gram", { priceUsd: 0.73, change24hPct: -1, at: t1 - 5 * 60_000 });
  let spends = 0;
  const limited = await loadNativePrices(
    { ...deps(), kv, now: () => t1, spend: async () => { spends += 1; return true; } },
    { cacheOnly: true },
  );
  assert.equal(limited.bnb.priceUsd, 460, "cache-only adopts fresher shared quote over expired memory");
  assert.equal(spends, 0, "cache-only never spends upstream budget");
});

test("ETH/BTC mint quotes get the same bounded labelled last-good as BNB/GRAM", async () => {
  const map = new Map<string, unknown>();
  const kv = {
    get: async (k: string) => map.get(k) ?? null,
    set: async (k: string, v: unknown) => { map.set(k, v); },
  };
  const t0 = 2_000_000;
  const first = await loadNativePrices(
    { ...deps(), kv, now: () => t0 },
    { mintQuotes: { eth: { priceUsd: 1526.79, change24hPct: 0.06, at: t0 }, btc: { priceUsd: 47099.94, change24hPct: -0.77, at: t0 } } },
  );
  assert.equal(first.eth.priceUsd, 1526.79);
  assert.equal(first.btc.priceUsd, 47099.94);
  assert.ok(map.has("nativeprice:v1:eth") && map.has("nativeprice:v1:btc"), "mint last-good persisted shared");
  // Fresh instance, Jupiter leg down (no mint quotes), Gecko leg down too:
  // all four still show bounded-delayed from the shared store.
  clearNativePricesCache();
  const down = await loadNativePrices(
    { ...deps({ fetchJson: async () => null }), kv, now: () => t0 + 10 * 60_000 },
    { mintQuotes: { eth: { priceUsd: null, change24hPct: null, at: null }, btc: { priceUsd: null, change24hPct: null, at: null } } },
  );
  assert.equal(down.eth.priceUsd, 1526.79, "ETH last-good survives a Jupiter failure window");
  assert.equal(down.eth.at, t0, "original fetch time kept, never relabelled fresh");
  assert.equal(down.btc.priceUsd, 47099.94, "BTC last-good survives a Jupiter failure window");
  assert.equal(down.bnb.priceUsd, 442.19);
  assert.equal(down.gram.priceUsd, 0.716692);
  // Past the bound every leg dashes; a junk mint quote never writes the store.
  clearNativePricesCache();
  const expired = await loadNativePrices(
    { ...deps({ fetchJson: async () => null }), kv, now: () => t0 + 61 * 60_000 },
    { mintQuotes: { eth: { priceUsd: -5, change24hPct: 0, at: t0 + 61 * 60_000 } } },
  );
  assert.equal(expired.eth.priceUsd, null, "expired/junk ETH dashes, never fake or stale-as-live");
  assert.equal(expired.btc.priceUsd, null);
  assert.equal(expired.bnb.priceUsd, null);
  assert.equal(expired.gram.priceUsd, null);
});

test("route wiring: limited native poll is cache-only, mint quotes feed ETH/BTC last-good", () => {
  const route = readFileSync(new URL("../../routes/api/prices.ts", import.meta.url), "utf8");
  assert.match(route, /cacheOnly: true/, "per-IP limited native caller spends nothing upstream");
  assert.match(route, /mintQuotes:/, "Portal-mint quotes handed to the shared last-good store");
  assert.match(route, /PORTAL_ETH_MINT/);
  assert.match(route, /PORTAL_BTC_MINT/);
  const useLive = readFileSync(new URL("./use-live.ts", import.meta.url), "utf8");
  assert.match(useLive, /mergeNativeWireQuotes\(prev, body\.native/, "client never overwrites a displayable quote with a dashed poll");
  assert.match(useLive, /BIG_FOUR_PRICE_IDS\.every/, "retry when any of the four legs misses, not only when all miss");
});
