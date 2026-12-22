// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  freshNativeQuote,
  NATIVE_PRICE_SOURCES,
  NATIVE_QUOTE_FRESH_MS,
  parseGeckoSimplePrice,
} from "./native-prices.ts";

const payload = (prices: Record<string, unknown>, changes: Record<string, unknown> = {}) => ({
  data: { type: "simple_token_price", attributes: { token_prices: prices, h24_price_change_percentage: changes } },
});

test("native price identities are exact contracts, never symbols", () => {
  // WBNB on BNB Chain (wrapped native, price == BNB) and GeckoTerminal's TON native placeholder.
  assert.deepEqual(NATIVE_PRICE_SOURCES.bnb, { network: "bsc", address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c" });
  assert.deepEqual(NATIVE_PRICE_SOURCES.gram, { network: "ton", address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c" });
});

test("parseGeckoSimplePrice reads the exact address key, case-insensitively for EVM", () => {
  const bnb = parseGeckoSimplePrice(
    payload({ "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c": "442.19" }, { "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c": "0.85" }),
    NATIVE_PRICE_SOURCES.bnb.address,
  );
  assert.deepEqual(bnb, { priceUsd: 442.19, change24hPct: 0.85 });
  const gram = parseGeckoSimplePrice(
    payload({ EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c: "0.716692" }, { EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c: "-1.83" }),
    NATIVE_PRICE_SOURCES.gram.address,
  );
  assert.deepEqual(gram, { priceUsd: 0.716692, change24hPct: -1.83 });
});

test("parseGeckoSimplePrice: malformed, missing, zero, negative and absurd prices are unknown, never 0", () => {
  const addr = NATIVE_PRICE_SOURCES.bnb.address;
  const none = { priceUsd: null, change24hPct: null };
  assert.deepEqual(parseGeckoSimplePrice(null, addr), none);
  assert.deepEqual(parseGeckoSimplePrice("junk", addr), none);
  assert.deepEqual(parseGeckoSimplePrice({}, addr), none);
  assert.deepEqual(parseGeckoSimplePrice(payload({}), addr), none, "missing key");
  assert.deepEqual(parseGeckoSimplePrice(payload({ "0x0000000000000000000000000000000000000000": "442" }), addr), none, "wrong contract never prices BNB");
  for (const bad of ["0", "0.0", "-5", "", "abc", "1,5", "0x10", "NaN", "Infinity", "1000001", null, true, {}, []]) {
    assert.deepEqual(parseGeckoSimplePrice(payload({ [addr.toLowerCase()]: bad }), addr), none, `bad price ${JSON.stringify(bad)}`);
  }
});

test("parseGeckoSimplePrice: a junk 24h change drops the change, not the real price", () => {
  const addr = NATIVE_PRICE_SOURCES.gram.address;
  for (const bad of ["abc", "10001", "-10001", null, {}]) {
    assert.deepEqual(parseGeckoSimplePrice(payload({ [addr]: "0.72" }, { [addr]: bad }), addr), { priceUsd: 0.72, change24hPct: null });
  }
  assert.deepEqual(parseGeckoSimplePrice(payload({ [addr]: "0.72" }), addr), { priceUsd: 0.72, change24hPct: null }, "no change field is fine");
});

test("freshNativeQuote: only a quote inside the fresh window may price a row", () => {
  const quote = { priceUsd: 442.19, change24hPct: 0.85 };
  const now = 1_000_000;
  assert.deepEqual(freshNativeQuote(quote, now, now), quote);
  assert.deepEqual(freshNativeQuote(quote, now - NATIVE_QUOTE_FRESH_MS, now), quote, "boundary is still fresh");
  assert.deepEqual(freshNativeQuote(quote, now - NATIVE_QUOTE_FRESH_MS - 1, now), { priceUsd: null, change24hPct: null }, "stale dashes, never stale-as-live");
  assert.deepEqual(freshNativeQuote(quote, null, now), { priceUsd: null, change24hPct: null }, "no timestamp is unknown");
  assert.deepEqual(freshNativeQuote(quote, now + 60_000, now), { priceUsd: null, change24hPct: null }, "future timestamp is junk");
  assert.deepEqual(freshNativeQuote(null, now, now), { priceUsd: null, change24hPct: null });
});
