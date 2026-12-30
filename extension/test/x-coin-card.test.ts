// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import test from "node:test";
import { findCoinHits, fmtPrice, resolveMint, resolveTicker, tokenCheckUrl } from "../src/shared/x-coin-card.ts";
import { isXCoinSender, lookupXCoin } from "../src/shared/x-coin-lookup.ts";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const FAKE = "11111111111111111111111111111111";
const tok = (mint: string, verified: boolean) => ({ mint, symbol: "BONK", name: "Bonk", verified, priceUsd: 0.001, icon: null });

test("detects ticker and mint, skips plain words", () => {
  const hits = findCoinHits(`watching $BONK and ${BONK} hello`);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits[0].hit, { kind: "ticker", ticker: "BONK" });
  assert.deepEqual(hits[1].hit, { kind: "mint", mint: BONK });
});

test("ticker resolves only with exactly one verified exact symbol", () => {
  assert.equal(resolveTicker("BONK", [tok(BONK, true), tok(FAKE, false)]).state, "verified");
  assert.equal(resolveTicker("BONK", [tok(BONK, true), tok(FAKE, true)]).state, "unverified");
  assert.equal(resolveTicker("BONK", [tok(FAKE, false)]).state, "unverified");
  assert.equal(resolveTicker("BONK", []).state, "unverified");
});

test("mint resolves exact mint only; unverified mint gets no verified state", () => {
  assert.equal(resolveMint(BONK, [tok(BONK, true)]).state, "verified");
  const copycat = resolveMint(BONK, [tok(BONK, false)]);
  assert.equal(copycat.state, "unverified-mint");
  if (copycat.state === "unverified-mint") assert.equal(copycat.token.mint, BONK);
  assert.equal(resolveMint(BONK, [tok(FAKE, true)]).state, "unknown");
});

test("lookup unverified mint stays check-only and carries full mint", async () => {
  const fetchFn = async () => ({ ok: true, json: async () => ({ tokens: [{ mint: BONK, symbol: "BONK", name: "Bonk", verified: false, priceUsd: 1, icon: null }] }) });
  const r = await lookupXCoin({ mint: BONK }, fetchFn);
  assert.equal(r.state, "unverified-mint");
  if (r.state === "unverified-mint") assert.equal(r.token.mint, BONK);
});

test("lookup fails closed and sender gate is x.com only", async () => {
  const fail = async () => { throw new Error("down"); };
  assert.deepEqual(await lookupXCoin({ ticker: "BONK" }, fail), { state: "unverified", ticker: "BONK" });
  assert.equal(isXCoinSender("https://x.com/post/1"), true);
  assert.equal(isXCoinSender("https://twitter.com/post/1"), true);
  assert.equal(isXCoinSender("https://evil-x.com/"), false);
  assert.equal(isXCoinSender("https://x.com.evil.com/"), false);
  assert.equal(isXCoinSender(undefined), false);
});

test("lookup verified ticker carries real price/change", async () => {
  const fetchFn = async (url: string) => ({
    ok: true,
    json: async () => url.includes("token-search")
      ? { tokens: [{ mint: BONK, symbol: "BONK", name: "Bonk", verified: true, priceUsd: 0.001, icon: null }] }
      : { prices: { [BONK]: { priceUsd: 0.002, change24hPct: 5 } } },
  });
  const r = await lookupXCoin({ ticker: "bonk" }, fetchFn);
  assert.equal(r.state, "verified");
  if (r.state === "verified") { assert.equal(r.token.priceUsd, 0.002); assert.equal(r.change24hPct, 5); }
});

test("format + door are exact-mint", () => {
  assert.equal(fmtPrice(null), "—");
  assert.equal(tokenCheckUrl(BONK), `https://app.solportalwallet.com/token-check?address=${BONK}`);
});
