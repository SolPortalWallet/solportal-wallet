// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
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
      return url.includes("/bsc/")
        ? okPayload("0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c", "442.19", "0.85")
        : okPayload("EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "0.716692", "-1.83");
    },
    ...over,
  };
}

beforeEach(() => clearNativePricesCache());

test("loadNativePrices fetches only the two fixed GeckoTerminal URLs, budgeted, with timestamps", async () => {
  const d = deps();
  const got = await loadNativePrices(d);
  assert.deepEqual(got.bnb, { priceUsd: 442.19, change24hPct: 0.85, at: 1_000_000 });
  assert.deepEqual(got.gram, { priceUsd: 0.716692, change24hPct: -1.83, at: 1_000_000 });
  assert.equal(d.calls.length, 2);
  assert.equal(d.spends.length, 2, "every attempt spends the shared budget");
  for (const url of d.calls) assert.match(url, /^https:\/\/api\.geckoterminal\.com\/api\/v2\/simple\/networks\/(bsc|ton)\/token_price\//);
});

test("loadNativePrices caches 45s: a second Home poll spends nothing upstream", async () => {
  const d = deps();
  await loadNativePrices(d);
  const again = await loadNativePrices({ ...d, now: () => 1_000_000 + 44_000 });
  assert.equal(again.bnb.priceUsd, 442.19);
  assert.equal(d.calls.length, 2, "no refetch inside the cache window");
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
