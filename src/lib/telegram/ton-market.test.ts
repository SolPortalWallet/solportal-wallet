// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pinnedTonJettons, telegramNativeTon, telegramTonMarketCoins } from "./ton-market.ts";
import { clearTelegramTonMarketCache, loadTelegramTonMarket, PINNED_TON_POOLS_URL, type TelegramTonMarketDeps } from "./ton-market.server.ts";
import { loadSolHomeQuote, showSolHomeRow, solHomeQuote, SOL_HOME_LOGO, SOL_HOME_MINT, SOL_HOME_ROW_ACTION, telegramCoinLogo, telegramMarketCoins, telegramMarketUrl, telegramPriceText, TON_NATIVE_LOGO } from "./market.ts";
import type { MarketCoin } from "@/lib/vela/market-coins";
import { TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";

/** Real-ish pools/multi fixture: the 2026-12-13 07:32 UTC snapshot in
 * market-feed-gaps (DeDust 8 + STON.fi 3 live 2026-12-13, base = pinned master, quote = zero native). */
const SNAP: Record<string, [string, string, string, string]> = {
  usdt: ["0.998307", "0.012", "153323", "401155"], not: ["0.00023761", "-1.379", "1247", "13772"],
  dogs: ["0.000020686", "-2.477", "467", "15945"], fish: ["0.0000000022294", "4.287", "2290", "98152"],
  utya: ["0.017845", "1.261", "6393", "39820"], durev: ["0.0027051", "-0.42", "964", "61463"],
  mittens: ["0.000092788", "0.597", "741", "12871"], yoda: ["0.00041186", "-0.74", "240", "26337"], major: ["0.0176995", "13.545", "36665", "71198"],
  storm: ["0.0020205", "1.28", "1399", "151209"], px: ["0.0056829", "-1.261", "1022", "36091"],
};
type Mut = (pool: any, tokens: any[], id: string) => any;
function multi(mut?: Mut, extra: any[] = []) {
  const included: any[] = [{ type: "token", id: "ton_zero", attributes: { address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", symbol: "TON", name: "Toncoin" } }];
  const data: any[] = [];
  for (const e of TRADABLE_JETTONS) {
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
  it("11/11 pinned pools price with icons, liquidity and the traded pool; USDT is real, not $1", () => {
    const rows = pinnedTonJettons(multi());
    assert.deepEqual(rows.map((c) => c.symbol), TRADABLE_JETTONS.map((e) => e.symbol));
    assert.equal(rows[0]?.priceUsd, 0.998307);
    assert.equal(rows.find((c) => c.symbol === "NOT")?.change24hPct, -1.379); // pinned pool, not NOT/USD₮ +1.28
    for (const [i, c] of rows.entries()) {
      assert.equal(c.poolAddress, TRADABLE_JETTONS[i]?.pool);
      assert.equal(c.address, TRADABLE_JETTONS[i]?.master);
      assert.ok(c.image && (c.liquidityUsd ?? 0) > 0 && !c.verified && c.xchainTarget === null);
    }
    const listed = telegramMarketCoins(telegramTonMarketCoins(native, rows), "ton");
    assert.equal(listed.length, 12);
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
    assert.equal(pinnedTonJettons(copycat).length, 10, "only that coin dashes");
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
    assert.deepEqual(pinnedTonJettons(broken).map((c) => c.symbol), ["USDT", "FISH", "UTYA", "MAJOR", "STORM", "PX"]);
    // Reordered answer still lands in table order, by identity not position.
    const m = multi(); m.data.reverse();
    assert.deepEqual(pinnedTonJettons(m).map((c) => c.symbol), TRADABLE_JETTONS.map((e) => e.symbol));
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
    assert.equal(ok.coins.length, 12); assert.deepEqual(ok.sources, ["geckoterminal"]);
    assert.deepEqual(urls, [PINNED_TON_POOLS_URL]);
    assert.match(urls[0]!, /pools\/multi\//); assert.doesNotMatch(urls[0]!, /trending/);
    for (const e of TRADABLE_JETTONS) assert.ok(urls[0]?.includes(e.pool), e.id);
    await loadTelegramTonMarket("top", deps);
    assert.equal(urls.length, 1, "one cache entry whatever the tab");
    now += 121_000; mode = "down"; // down, 429 and budget denial all arrive as null
    const stale = await loadTelegramTonMarket("trending", deps);
    assert.equal(stale.stale, true); assert.equal(stale.coins.length, 12);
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
