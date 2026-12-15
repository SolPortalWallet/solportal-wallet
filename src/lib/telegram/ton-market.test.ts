// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cleanTonMarketLastGood, pinnedTonJettons, telegramNativeTon, telegramTonMarketCacheControl, telegramTonMarketCoins, TON_MARKET_FAILURE_COOLDOWN_MS, TON_MARKET_LAST_GOOD_MAX_AGE_MS } from "./ton-market.ts";
import { clearTelegramTonMarketCache, loadTelegramTonMarket, PINNED_TON_POOLS_URL, type TelegramTonMarketDeps } from "./ton-market.server.ts";
import { loadSolHomeQuote, showSolHomeRow, solHomeQuote, SOL_HOME_LOGO, SOL_HOME_MINT, SOL_HOME_ROW_ACTION, telegramCoinLogo, telegramMarketCoins, telegramMarketUrl, marketStaleAgeText, telegramMarketStaleNotice, telegramMarketStatus, telegramPriceText, tonMarketRetryDelayMs, TON_NATIVE_LOGO } from "./market.ts";
import type { MarketCoin } from "@/lib/vela/market-coins";
import { MARKET_JETTONS, TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";

/** Real-ish pools/multi fixture: the 2026-12-13 07:32 UTC snapshot in
 * market-feed-gaps (DeDust 8 + STON.fi 3 live 2026-12-13, base = pinned master, quote = zero native). */
const SNAP: Record<string, [string, string, string, string]> = {
  usdt: ["0.998307", "0.012", "153323", "401155"], not: ["0.00023761", "-1.379", "1247", "13772"],
  dogs: ["0.000020686", "-2.477", "467", "15945"], fish: ["0.0000000022294", "4.287", "2290", "98152"],
  utya: ["0.017845", "1.261", "6393", "39820"], durev: ["0.0027051", "-0.42", "964", "61463"],
  mittens: ["0.000092788", "0.597", "741", "12871"], yoda: ["0.00041186", "-0.74", "240", "26337"], major: ["0.0176995", "13.545", "36665", "71198"],
  storm: ["0.0020205", "1.28", "1399", "151209"], px: ["0.0056829", "-1.261", "1022", "36091"], volya: ["0.0000140136", "-24.763", "1310", "3816"],
};
type Mut = (pool: any, tokens: any[], id: string) => any;
function multi(mut?: Mut, extra: any[] = []) {
  const included: any[] = [{ type: "token", id: "ton_zero", attributes: { address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", symbol: "TON", name: "Toncoin" } }];
  const data: any[] = [];
  for (const e of MARKET_JETTONS) {
    const [price, change, vol, liq] = SNAP[e.id]!;
    included.push({ type: "token", id: `t_${e.id}`, attributes: { address: e.master, symbol: e.symbol, name: e.name, decimals: e.decimals, image_url: `https://img.example/${e.id}.png` } });
    let pool: any = {
      id: `ton_${e.pool}`,
      attributes: { address: e.pool, base_token_price_usd: price, reserve_in_usd: liq, market_cap_usd: "100000",
        price_change_percentage: { h1: "0.1", h24: change }, volume_usd: { h1: "10", h24: vol },
        transactions: { h1: { buys: 2, sells: 1 }, h24: { buys: 9, sells: 2 } } },
      relationships: { base_token: { data: { id: `t_${e.id}` } }, quote_token: { data: { id: "ton_zero" } } },
    };
    if (mut) pool = mut(pool, included, e.id);
    if (pool) data.push(pool);
  }
  return { data: [...data, ...extra], included };
}
const native: MarketCoin = {
  id: "ton:native:TON", network: "ton", address: null, symbol: "TON", name: "Toncoin", image: null, decimals: 9,
  verified: true, priceUsd: 0.78, change1hPct: 9, change24hPct: 9, volume1hUsd: null, volume24hUsd: null,
  marketCapUsd: null, txns1h: null, txns24h: null, xchainTarget: "ton.ton", native: true, rank: 500,
};

describe("telegram pinned TON market", () => {
  it("12/12 pinned pools price with icons, liquidity and the traded pool; USDT is real, not $1", () => {
    const rows = pinnedTonJettons(multi());
    assert.deepEqual(rows.map((c) => c.symbol), MARKET_JETTONS.map((e) => e.symbol));
    assert.equal(rows[0]?.priceUsd, 0.998307);
    assert.equal(rows.find((c) => c.symbol === "NOT")?.change24hPct, -1.379); // pinned pool, not NOT/USD₮ +1.28
    for (const [i, c] of rows.entries()) {
      assert.equal(c.poolAddress, MARKET_JETTONS[i]?.pool);
      assert.equal(c.address, MARKET_JETTONS[i]?.master);
      assert.ok(c.image && (c.liquidityUsd ?? 0) > 0 && !c.verified && c.xchainTarget === null);
    }
    const listed = telegramMarketCoins(telegramTonMarketCoins(native, rows), "ton");
    assert.equal(listed.length, 13);
    assert.ok(listed.every((c) => c.priceUsd !== null));
    assert.equal(listed[0]?.change24hPct, null, "GRAM 24h stays an honest dash");
    assert.equal(listed[0]?.priceUsd, 0.78);
    assert.equal(telegramMarketUrl("ton", "top"), "/api/telegram-ton-market?tab=top");
  });

  it("fail closed per coin: copycat, swapped, substituted, extra, missing, zero/NaN/wild", () => {
    const copycat = multi((pool, tokens, id) => {
      if (id === "fish") tokens.find((t) => t.id === "t_fish").attributes.address = `0:${"1".repeat(64)}`;
      return pool;
    });
    assert.ok(!pinnedTonJettons(copycat).some((c) => c.symbol === "FISH"));
    assert.equal(pinnedTonJettons(copycat).length, 11, "only that coin dashes");
    const swapped = multi((pool, _t, id) => id === "utya"
      ? { ...pool, relationships: { base_token: pool.relationships.quote_token, quote_token: pool.relationships.base_token } } : pool);
    assert.ok(!pinnedTonJettons(swapped).some((c) => c.symbol === "UTYA"));
    const broken = multi((pool, _t, id) => {
      if (id === "yoda") return null; // delisted/missing
      if (id === "dogs") pool.attributes.base_token_price_usd = "0";
      if (id === "durev") pool.attributes.base_token_price_usd = "NaN";
      if (id === "mittens") pool.attributes.price_change_percentage.h24 = "99999";
      if (id === "not") pool.attributes.address = TRADABLE_JETTONS[0]?.pool; // substituted slot
      return pool;
    }, [{ id: "ton_extra", attributes: { address: `0:${"2".repeat(64)}`, base_token_price_usd: "5", reserve_in_usd: "999999", volume_usd: { h24: "9999" }, price_change_percentage: { h24: "1" } },
      relationships: { base_token: { data: { id: "t_not" } }, quote_token: { data: { id: "t_usdt" } } } }]);
    assert.deepEqual(pinnedTonJettons(broken).map((c) => c.symbol), ["USDT", "FISH", "UTYA", "MAJOR", "STORM", "PX", "VOLYA"]);
    // Reordered answer still lands in table order, by identity not position.
    const m = multi(); m.data.reverse();
    assert.deepEqual(pinnedTonJettons(m).map((c) => c.symbol), MARKET_JETTONS.map((e) => e.symbol));
    assert.deepEqual(pinnedTonJettons(null), []); assert.deepEqual(pinnedTonJettons({ data: "junk" }), []);
  });

  it("no discovery floor: quiet Yoda under the old $1k/$100 floor still prices", () => {
    const quiet = multi((pool, _t, id) => {
      if (id === "yoda") { pool.attributes.reserve_in_usd = "500"; pool.attributes.volume_usd.h24 = "3"; }
      return pool;
    });
    assert.equal(pinnedTonJettons(quiet).find((c) => c.symbol === "Yoda")?.priceUsd, 0.00041186);
  });

  it("server: ONE pinned multi call, no trending URL, cache, stale on down/429, honest unavailable", async () => {
    clearTelegramTonMarketCache();
    let mode: "ok" | "down" = "ok"; let now = 1_000_000; const urls: string[] = [];
    const deps: TelegramTonMarketDeps = {
      pinnedPools: async (u) => { urls.push(u); return mode === "ok" ? multi() : null; },
      natives: async () => [native], now: () => now,
    };
    const ok = await loadTelegramTonMarket("trending", deps);
    assert.equal(ok.coins.length, 13); assert.deepEqual(ok.sources, ["geckoterminal"]);
    assert.deepEqual(urls, [PINNED_TON_POOLS_URL]);
    assert.match(urls[0]!, /pools\/multi\//); assert.doesNotMatch(urls[0]!, /trending/);
    for (const e of MARKET_JETTONS) assert.ok(urls[0]?.includes(e.pool), e.id);
    await loadTelegramTonMarket("top", deps);
    assert.equal(urls.length, 1, "one cache entry whatever the tab");
    now += 121_000; mode = "down"; // down, 429 and budget denial all arrive as null
    const stale = await loadTelegramTonMarket("trending", deps);
    assert.equal(stale.stale, true); assert.equal(stale.coins.length, 13);
    clearTelegramTonMarketCache();
    const cold = await loadTelegramTonMarket("nonsense", { ...deps, natives: async () => [] });
    assert.equal(cold.unavailable, true); assert.equal(cold.tab, "trending");
    clearTelegramTonMarketCache();
  });

  it("SOL row: unlocked only, never in search, Assets tap, honest quote", () => {
    assert.equal(showSolHomeRow({ query: "", unlocked: true, solAddress: "Addr" }), true);
    assert.equal(showSolHomeRow({ query: "", unlocked: false, solAddress: "Addr" }), false); // locked / loading
    assert.equal(showSolHomeRow({ query: "", unlocked: true, solAddress: null }), false); // no wallet
    assert.equal(showSolHomeRow({ query: "not", unlocked: true, solAddress: "Addr" }), false); // TON search
    assert.equal(SOL_HOME_ROW_ACTION, "assets");
    const now = 1_000_000;
    assert.deepEqual(
      solHomeQuote({ at: now, prices: { [SOL_HOME_MINT]: { priceUsd: 57.5, change24hPct: -1.2 } } }, now),
      { priceUsd: 57.5, change24hPct: -1.2 },
    );
    assert.deepEqual(solHomeQuote({ at: now - 10 * 60_000, prices: { [SOL_HOME_MINT]: { priceUsd: 57.5, change24hPct: 1 } } }, now), { priceUsd: null, change24hPct: null });
    assert.deepEqual(solHomeQuote({ prices: { [SOL_HOME_MINT]: { priceUsd: 0, change24hPct: 1 } } }, now), { priceUsd: null, change24hPct: null });
    assert.deepEqual(solHomeQuote(null, now), { priceUsd: null, change24hPct: null });
    // Symbol-only answers are never read: the quote is keyed by mint.
    assert.deepEqual(solHomeQuote({ at: now, prices: { SOL: { priceUsd: 1, change24hPct: 1 } } }, now), { priceUsd: null, change24hPct: null });
  });


  it("native is ton.ton exactly: GRAM is never renamed or shown, copycats get no logo", () => {
    const gram = { ...native, id: "ton:native:GRAM", symbol: "GRAM", name: "Gram", xchainTarget: "ton.gram" };
    assert.equal(telegramNativeTon([gram, native])?.symbol, "TON");
    assert.equal(telegramNativeTon([gram]), null);
    assert.deepEqual(telegramTonMarketCoins(gram, []), []);
    assert.equal(telegramCoinLogo(native), TON_NATIVE_LOGO);
    assert.equal(telegramCoinLogo({ network: "ton", native: false, image: null }), null);
    assert.equal(telegramCoinLogo({ network: "ton", native: false, image: "https://img.example/f.png" }), "https://img.example/f.png");
    assert.equal(SOL_HOME_LOGO, "/networks/sol.svg");
  });


  it("tiny positive prices never render as zero", () => {
    assert.equal(telegramPriceText(0.76), "$0.76");
    assert.ok(!/^\$0\.0+$/.test(telegramPriceText(0.0000000042)));
    assert.match(telegramPriceText(0.0000000042), /42/);
    assert.equal(telegramPriceText(1e-12), "$0.0₁₁1");
    assert.equal(telegramPriceText(0), "$0.00");
    assert.equal(telegramPriceText(null), "—");
  });

  it("SOL quote: batch, then single fallback, then one delayed retry; stale never shown", async () => {
    const now = 1_000_000;
    const good = { at: now, prices: { [SOL_HOME_MINT]: { priceUsd: 57.5, change24hPct: -1.2 } } };
    const run = (answers: unknown[]) => {
      const urls: string[] = []; let sleeps = 0;
      return loadSolHomeQuote({ get: async (u) => { urls.push(u); return answers[urls.length - 1] ?? null; },
        sleep: async () => { sleeps += 1; }, now: () => now }).then((q) => ({ q, urls, sleeps }));
    };
    let r = await run([good]); assert.equal(r.q.priceUsd, 57.5); assert.equal(r.urls.length, 1);
    r = await run([null, { mint: SOL_HOME_MINT, priceUsd: 58, at: now }]);
    assert.deepEqual(r.q, { priceUsd: 58, change24hPct: null }); assert.match(r.urls[1]!, /\/api\/price\?/);
    r = await run([null, { mint: "Other", priceUsd: 9, at: now }, good]);
    assert.equal(r.q.priceUsd, 57.5); assert.equal(r.sleeps, 1); assert.equal(r.urls.length, 3);
    r = await run([{ at: now - 999999, prices: good.prices }, { mint: SOL_HOME_MINT, priceUsd: 58, at: now - 999999 }, null]);
    assert.deepEqual(r.q, { priceUsd: null, change24hPct: null });
  });
});

/** Blanking fix (phone 2026-12-13): shared last-good, degraded cached nowhere, bounded client retry. */
describe("telegram TON market last-good", () => {
  const T = 1_765_000_000_000;
  const partial = () => multi((pool, _t, id) => (id === "usdt" || id === "not" ? pool : null));
  /** A Redis stand-in that really serializes, so only stored JSON can come back. */
  function fakeStore(initial: unknown = null) {
    let stored = initial;
    const sets: any[] = [];
    let gets = 0;
    return {
      sets,
      gets: () => gets,
      read: () => stored as any,
      store: {
        get: async () => { gets += 1; return stored; },
        set: async (v: unknown) => { sets.push(v); stored = JSON.parse(JSON.stringify(v)); },
      },
    };
  }

  it("cold instance: shared last-good prices and icons, stale said out loud, GRAM fresh", async () => {
    clearTelegramTonMarketCache();
    let now = T; let mode: "ok" | "down" = "ok"; let calls = 0;
    const fake = fakeStore();
    const deps: TelegramTonMarketDeps = {
      pinnedPools: async () => { calls += 1; return mode === "ok" ? multi() : null; },
      natives: async () => [{ ...native, priceUsd: 0.7754 }], now: () => now, store: fake.store,
    };
    await loadTelegramTonMarket("trending", deps);
    assert.equal(fake.sets.length, 1);
    assert.equal(fake.read().jettons.length, 12);
    assert.ok(!fake.read().jettons.some((c: any) => c.native), "GRAM is never stored");
    clearTelegramTonMarketCache(); // a cold serverless instance: no memory at all
    now += 10 * 60_000; mode = "down"; // transient failure / budget denial, both null
    const stale = await loadTelegramTonMarket("trending", deps);
    assert.equal(stale.stale, true); assert.equal(stale.unavailable, false);
    assert.equal(stale.coins.length, 13);
    assert.ok(stale.coins.every((c) => c.priceUsd !== null));
    assert.ok(stale.coins.filter((c) => !c.native).every((c) => c.image), "icons ride last-good");
    assert.deepEqual(stale.coins.filter((c) => !c.native).map((c) => c.poolAddress), MARKET_JETTONS.map((e) => e.pool),
      "exact pools ride last-good, so route sparks and client seed/prewarm draw stale graphs too");
    assert.equal(stale.coins[0]?.priceUsd, 0.7754, "GRAM read fresh, not stored");
    assert.equal(stale.updatedAt, T, "original fetch time, never dressed as just loaded");
    assert.equal(telegramTonMarketCacheControl(stale), "no-store", "no CDN copy extends a stale list");
    // Cooldown: however many clients ask, no upstream (or store) call at
    // all; the first ask past it really asks again.
    const before = calls; const getsBefore = fake.gets();
    for (let i = 0; i < 5; i++) assert.equal((await loadTelegramTonMarket("trending", deps)).coins.length, 13);
    now += TON_MARKET_FAILURE_COOLDOWN_MS - 1;
    await loadTelegramTonMarket("trending", deps);
    assert.equal(calls, before, "inside the cooldown the Gecko budget is untouched");
    assert.equal(fake.gets(), getsBefore);
    now += 1;
    await loadTelegramTonMarket("trending", deps);
    assert.equal(calls, before + 1, "past the cooldown the next open asks upstream again");
    clearTelegramTonMarketCache();
  });

  it("native-only is unavailable and no-store; cooldown bounds calls, then recovery lands", async () => {
    clearTelegramTonMarketCache();
    let now = T; let mode: "ok" | "down" = "down"; let calls = 0;
    const fake = fakeStore();
    const deps: TelegramTonMarketDeps = {
      pinnedPools: async () => { calls += 1; return mode === "ok" ? multi() : null; },
      natives: async () => [native], now: () => now, store: fake.store,
    };
    const blank = await loadTelegramTonMarket("trending", deps);
    assert.equal(blank.unavailable, true, "GRAM alone is not a Market");
    assert.deepEqual(blank.coins.map((c) => c.symbol), ["GRAM"], "the row still renders, with Try again");
    assert.deepEqual(blank.sources, []);
    assert.equal(telegramTonMarketCacheControl(blank), "no-store", "no CDN copy of a blank");
    assert.equal(fake.sets.length, 0, "a blank is never last-good");
    mode = "ok"; // upstream recovers at once, but the cooldown still holds
    for (let i = 0; i < 10; i++) assert.equal((await loadTelegramTonMarket("trending", deps)).unavailable, true);
    assert.equal(calls, 1, "ten asks inside the cooldown, one upstream call total");
    now += TON_MARKET_FAILURE_COOLDOWN_MS;
    const back = await loadTelegramTonMarket("trending", deps);
    assert.equal(calls, 2, "the first ask past the cooldown really asks");
    assert.equal(back.coins.length, 13); assert.equal(back.unavailable, false);
    assert.match(telegramTonMarketCacheControl(back), /^public, /, "only a fresh full answer may be shared");
    clearTelegramTonMarketCache();
  });

  it("poisoned storage: copycat, wrong pool and broken rows drop; identity is local; age binds", () => {
    const good = pinnedTonJettons(multi());
    const by = (symbol: string) => good.find((c) => c.symbol === symbol)!;
    const poisoned = good.map((c) => {
      if (c.symbol === "FISH") return { ...c, address: `0:${"1".repeat(64)}` }; // copycat master
      if (c.symbol === "UTYA") return { ...c, poolAddress: TRADABLE_JETTONS[0]?.pool }; // another pin's pool
      if (c.symbol === "DOGS") return { ...c, priceUsd: "5" }; // a stored string is junk
      if (c.symbol === "DUREV") return { ...c, change24hPct: 99_999 };
      if (c.symbol === "Yoda") return { ...c, native: true };
      if (c.symbol === "NOT") return { ...c, symbol: "GRAM", name: "Gram", decimals: 0, verified: true, xchainTarget: "ton.ton" };
      if (c.symbol === "Mittens") return { ...c, image: "javascript:alert(1)", volume24hUsd: -5, liquidityUsd: 1e99 };
      return c;
    });
    const clean = cleanTonMarketLastGood({ at: T, jettons: poisoned }, T + 60_000);
    assert.deepEqual(clean?.jettons.map((c) => c.symbol), ["USDT", "NOT", "Mittens", "MAJOR", "STORM", "PX", "VOLYA"]);
    const not = clean?.jettons.find((c) => c.symbol === "NOT");
    assert.equal(not?.name, "Notcoin"); assert.equal(not?.decimals, 9);
    assert.equal(not?.verified, false); assert.equal(not?.xchainTarget, null);
    assert.equal(not?.priceUsd, by("NOT").priceUsd, "the real price survives the rename attempt");
    const mittens = clean?.jettons.find((c) => c.symbol === "Mittens");
    assert.equal(mittens?.image, null); assert.equal(mittens?.volume24hUsd, null); assert.equal(mittens?.liquidityUsd, null);
    // Duplicate pin: first valid row wins. Oversized, empty, junk, old and future copies are nothing.
    assert.equal(cleanTonMarketLastGood({ at: T, jettons: [by("USDT"), { ...by("USDT"), priceUsd: 999 }] }, T)?.jettons[0]?.priceUsd, by("USDT").priceUsd);
    assert.equal(cleanTonMarketLastGood({ at: T, jettons: [...good, by("USDT")] }, T), null);
    assert.equal(cleanTonMarketLastGood({ at: T, jettons: [] }, T), null);
    assert.equal(cleanTonMarketLastGood("junk", T), null);
    assert.equal(cleanTonMarketLastGood({ at: "now", jettons: good }, T), null);
    assert.ok(cleanTonMarketLastGood({ at: T, jettons: good }, T + TON_MARKET_LAST_GOOD_MAX_AGE_MS));
    assert.equal(cleanTonMarketLastGood({ at: T, jettons: good }, T + TON_MARKET_LAST_GOOD_MAX_AGE_MS + 1), null, "older than a day is unavailable, not prices");
    assert.equal(cleanTonMarketLastGood({ at: T + 6 * 60_000, jettons: good }, T), null);
  });

  it("fuller stale beats a thin partial; memory and shared copies survive it", async () => {
    clearTelegramTonMarketCache();
    let now = T; let mode: "partial" | "down" | "ok" = "partial"; let calls = 0;
    const fake = fakeStore({ at: T - 60 * 60_000, jettons: pinnedTonJettons(multi()) });
    const deps: TelegramTonMarketDeps = {
      pinnedPools: async () => { calls += 1; return mode === "partial" ? partial() : mode === "ok" ? multi() : null; },
      natives: async () => [native], now: () => now, store: fake.store,
    };
    const served = await loadTelegramTonMarket("trending", deps);
    assert.equal(served.coins.length, 13, "one complete snapshot, not two fresh coins and nine dashes");
    assert.equal(served.stale, true); assert.equal(served.updatedAt, T - 60 * 60_000);
    assert.equal(telegramTonMarketCacheControl(served), "no-store");
    assert.equal(fake.sets.length, 0, "two coins cannot replace the stored eleven");
    // Recovery is a cooldown away, never the 120s TTL.
    mode = "ok"; now += TON_MARKET_FAILURE_COOLDOWN_MS;
    assert.equal((await loadTelegramTonMarket("trending", deps)).stale, false);
    assert.equal(calls, 2);
    // Memory alone, no store: a partial after the TTL cannot overwrite
    // the separate fullest copy, and a later blank still stands in full.
    clearTelegramTonMarketCache(); now = T; mode = "ok";
    await loadTelegramTonMarket("trending", { ...deps, store: null });
    now += 121_000; mode = "partial";
    const thin = await loadTelegramTonMarket("trending", { ...deps, store: null });
    assert.equal(thin.coins.length, 13); assert.equal(thin.stale, true); assert.equal(thin.updatedAt, T);
    now += TON_MARKET_FAILURE_COOLDOWN_MS; mode = "down";
    assert.equal((await loadTelegramTonMarket("trending", { ...deps, store: null })).coins.length, 13,
      "the thin partial never became memory last-good");
    // An expired copy no longer protects anything: the partial is served
    // fresh and becomes last-good, for the cooldown only.
    clearTelegramTonMarketCache();
    const old = fakeStore({ at: T - TON_MARKET_LAST_GOOD_MAX_AGE_MS - 1, jettons: pinnedTonJettons(multi()) });
    mode = "partial"; now = T; calls = 0;
    const fresh = await loadTelegramTonMarket("trending", { ...deps, store: old.store });
    assert.equal(fresh.coins.length, 3); assert.equal(fresh.stale, false);
    assert.equal(telegramTonMarketCacheControl(fresh), "no-store", "a thin partial is never CDN-shared");
    assert.equal(old.sets.length, 1); assert.equal(old.read().jettons.length, 2);
    mode = "ok"; now += TON_MARKET_FAILURE_COOLDOWN_MS - 1;
    assert.equal((await loadTelegramTonMarket("trending", { ...deps, store: old.store })).coins.length, 3);
    assert.equal(calls, 1, "the partial is parked for the cooldown");
    now += 1;
    assert.equal((await loadTelegramTonMarket("trending", { ...deps, store: old.store })).coins.length, 13,
      "and recovery lands at 30s, not behind a 120s TTL");
    // As full as the copy, fresh wins and replaces it.
    clearTelegramTonMarketCache(); now = T; mode = "partial";
    const equal = fakeStore({ at: T - 60 * 60_000, jettons: pinnedTonJettons(partial()) });
    const replaced = await loadTelegramTonMarket("trending", { ...deps, store: equal.store });
    assert.equal(replaced.stale, false); assert.equal(replaced.updatedAt, T); assert.equal(equal.sets.length, 1);
    clearTelegramTonMarketCache();
  });

  it("a store read error or timeout is not absent: no partial write; a full answer still writes", async () => {
    let now = T; let mode: "partial" | "ok" = "partial";
    const base: TelegramTonMarketDeps = {
      pinnedPools: async () => (mode === "partial" ? partial() : multi()),
      natives: async () => [native], now: () => now,
    };
    for (const get of [
      async () => { throw new Error("redis down"); },
      // Slower than the bounded read, holding the full eleven all along.
      () => new Promise((resolve) => { setTimeout(() => resolve({ at: T, jettons: pinnedTonJettons(multi()) }), 5_000).unref(); }),
    ]) {
      clearTelegramTonMarketCache(); now = T; mode = "partial";
      const sets: unknown[] = [];
      const feed = await loadTelegramTonMarket("trending", { ...base, store: { get, set: async (v) => { sets.push(v); } } });
      assert.equal(feed.coins.length, 3, "the partial in hand is still served");
      assert.equal(sets.length, 0, "never write over a copy that could not be read");
    }
    clearTelegramTonMarketCache(); now = T; mode = "ok";
    let gets = 0; const sets: any[] = [];
    const full = await loadTelegramTonMarket("trending", { ...base, store: {
      get: async () => { gets += 1; throw new Error("redis down"); }, set: async (v) => { sets.push(v); },
    } });
    assert.equal(full.coins.length, 13); assert.equal(gets, 0, "a full answer needs no read");
    assert.equal(sets[0]?.jettons.length, 12, "and repairs the shared copy");
    clearTelegramTonMarketCache();
  });

  it("a last-good crossing its age bound mid-cooldown stops being prices", async () => {
    clearTelegramTonMarketCache();
    let now = T; let calls = 0;
    const fake = fakeStore({ at: T - TON_MARKET_LAST_GOOD_MAX_AGE_MS + 10_000, jettons: pinnedTonJettons(multi()) });
    const deps: TelegramTonMarketDeps = {
      pinnedPools: async () => { calls += 1; return null; },
      natives: async () => [native], now: () => now, store: fake.store,
    };
    assert.equal((await loadTelegramTonMarket("trending", deps)).coins.length, 13);
    now += 10_001; // past the age bound, still inside the cooldown
    const aged = await loadTelegramTonMarket("trending", deps);
    assert.equal(aged.unavailable, true); assert.deepEqual(aged.coins.map((c) => c.symbol), ["GRAM"]);
    assert.equal(calls, 1, "and upstream is still not asked early");
    clearTelegramTonMarketCache();
  });

  it("a throwing store fails open, and memory last-good has the same age bound", async () => {
    clearTelegramTonMarketCache();
    let now = T; let mode: "ok" | "down" = "ok";
    const deps: TelegramTonMarketDeps = {
      pinnedPools: async () => (mode === "ok" ? multi() : null),
      natives: async () => [native], now: () => now,
      store: { get: async () => { throw new Error("redis down"); }, set: async () => { throw new Error("redis down"); } },
    };
    assert.equal((await loadTelegramTonMarket("trending", deps)).coins.length, 13);
    clearTelegramTonMarketCache(); mode = "down";
    assert.equal((await loadTelegramTonMarket("trending", deps)).unavailable, true, "no crash, honest blank");
    now += TON_MARKET_FAILURE_COOLDOWN_MS;
    mode = "ok"; await loadTelegramTonMarket("trending", { ...deps, store: null });
    now += TON_MARKET_LAST_GOOD_MAX_AGE_MS + 1; mode = "down";
    const aged = await loadTelegramTonMarket("trending", { ...deps, store: null });
    assert.equal(aged.unavailable, true, "memory does not serve yesterday's prices either");
    clearTelegramTonMarketCache();
  });

  it("client retry: TON unavailable twice, past the cooldown plus jitter; real answers and Solana never", () => {
    assert.equal(tonMarketRetryDelayMs("ton", { unavailable: true }, 0), TON_MARKET_FAILURE_COOLDOWN_MS + 5_000);
    assert.equal(tonMarketRetryDelayMs("ton", { unavailable: true }, 1), TON_MARKET_FAILURE_COOLDOWN_MS + 15_000);
    assert.equal(tonMarketRetryDelayMs("ton", { unavailable: true }, 0, 0.5), TON_MARKET_FAILURE_COOLDOWN_MS + 10_000);
    assert.equal(tonMarketRetryDelayMs("ton", { unavailable: true }, 0, 1), TON_MARKET_FAILURE_COOLDOWN_MS + 15_000);
    for (const jitter of [-5, Number.NaN, Number.POSITIVE_INFINITY])
      assert.ok(tonMarketRetryDelayMs("ton", { unavailable: true }, 0, jitter)! > TON_MARKET_FAILURE_COOLDOWN_MS,
        "no jitter, however junk, pulls a retry inside the cooldown");
    assert.equal(tonMarketRetryDelayMs("ton", { unavailable: true }, 0, 99), TON_MARKET_FAILURE_COOLDOWN_MS + 15_000, "jitter is clamped");
    assert.equal(tonMarketRetryDelayMs("ton", { unavailable: true }, 2), null, "bounded: Try again stays, no storm");
    assert.equal(tonMarketRetryDelayMs("ton", { unavailable: true }, 99), null);
    assert.equal(tonMarketRetryDelayMs("ton", { unavailable: false }, 0), null, "fresh, partial and stale all say available");
    assert.equal(tonMarketRetryDelayMs("sol", { unavailable: true }, 0), null);
    assert.equal(tonMarketRetryDelayMs("ton", null, 0), null);
  });

  it("stale age is said out loud in the status line and the sheet notice, never invented", () => {
    assert.equal(marketStaleAgeText(T, T + 30_000), "less than a minute ago");
    assert.equal(marketStaleAgeText(T, T + 60_000), "1 minute ago");
    assert.equal(marketStaleAgeText(T, T + 12 * 60_000), "12 minutes ago");
    assert.equal(marketStaleAgeText(T, T + 60 * 60_000), "1 hour ago");
    assert.equal(marketStaleAgeText(T, T + 119 * 60_000), "1 hour 59 minutes ago", "never rounded younger");
    assert.equal(marketStaleAgeText(T, T + 23 * 60 * 60_000), "23 hours ago");
    assert.equal(marketStaleAgeText(T, T + 24 * 60 * 60_000), "1 day ago");
    assert.equal(marketStaleAgeText(T + 5 * 60_000, T), "less than a minute ago", "a clock ahead is never negative");
    for (const junk of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(marketStaleAgeText(junk, T), null);
    const stale = { stale: true, updatedAt: T - 2 * 60 * 60_000, sources: ["geckoterminal"] };
    assert.equal(telegramMarketStaleNotice(stale, T),
      "Showing the last prices we could load, from 2 hours ago. They may be out of date.");
    assert.equal(telegramMarketStatus(stale, T), `${telegramMarketStaleNotice(stale, T)} Prices from GeckoTerminal.`,
      "one wording for list and sheet");
    assert.match(telegramMarketStatus({ stale: true, sources: ["geckoterminal"] }, T), /out of date.*GeckoTerminal/);
    assert.doesNotMatch(telegramMarketStatus({ stale: true }, T), /ago/, "no time, no invented age");
    assert.equal(telegramMarketStaleNotice({ stale: false, updatedAt: T }, T), null);
    assert.equal(telegramMarketStaleNotice({ stale: true, unavailable: true, updatedAt: T }, T), null);
    assert.equal(telegramMarketStaleNotice(null, T), null);
  });
});
