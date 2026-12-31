// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** VOLYA v2.1 pin (2026-12-15): exact graph/prices/balance/Jetton
 * Check, and exact STON.fi v2.1 noprovision door only. */
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { dedustJetton, marketJetton, stonfiJetton, TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";
import { pinnedJetton } from "@/lib/vela/ton-jetton-registry";
import { parseDedustQuoteRequest } from "@/lib/vela/dedust-quote";
import { parseStonfiQuoteRequest } from "@/lib/vela/stonfi-quote";
import { jettonSheetCopy, marketJettonIdForCoin, telegramMarketCoins, tonMarketBalanceText, tonMarketBannerCoin, tradableJettonIdForCoin } from "./market.ts";
import { clearTonSparkCache, loadPinnedCoinCandles } from "./ton-sparklines.server.ts";

const MASTER = "EQDz7AtdWnyX2hi9FO3svybgVji2IYp-OQYeVlBPRpA1s2Dz";
const POOL = "EQA6iSEwPMemyd2I3QNnLU2dHUNdW_7Y3wrQ3YKVUEIwscrP";
const row = () => telegramMarketCoins([], "ton").find((c) => c.symbol === "VOLYA")!;

describe("VOLYA v2.1 Market pin", () => {
  it("exact official contract and pool, sendable registry with send cap (PR2)", () => {
    const e = stonfiJetton("volya")!; assert.deepEqual([e.id,e.master,e.pool,e.decimals,e.venue,e.stonfiRouter.version], ["volya",MASTER,POOL,9,"stonfi","2.1-noprovision"]);
    assert.equal(marketJetton("volya")?.master, MASTER);
    assert.equal(pinnedJetton("volya")?.status, "sendable");
    assert.ok(pinnedJetton("volya")!.sendCapUnits! > 0n);
    assert.match(pinnedJetton("volya")!.sources.join(" "), /router v2\.1 noprovision.*not safe or audited/);
  });

  it("resolves only through exact STON.fi id", () => {
    assert.equal(dedustJetton("volya"), null); assert.ok(stonfiJetton("volya"));
    assert.equal(TRADABLE_JETTONS.filter((e) => e.master === MASTER || e.pool === POOL).length, 1);
    for (const direction of ["TON_TO_JETTON", "JETTON_TO_TON"]) {
      assert.ok(parseStonfiQuoteRequest({ jettonId: "volya", direction, amountUnits: "1000000000" }).ok);
      assert.equal(parseDedustQuoteRequest({ jettonId: "volya", direction, amountUnits: "1000000000" }).ok, false);
    }
    for (const jettonId of ["VOLYA", MASTER, POOL]) assert.equal(parseStonfiQuoteRequest({ jettonId, direction: "TON_TO_JETTON", amountUnits: "1" }).ok, false);
    assert.equal(tradableJettonIdForCoin(row()), "volya");
    assert.equal(marketJettonIdForCoin(row()), "volya");
  });

  it("exact pool prices; copycat, wrong pool and native spoof stay blank", () => {
    const priced = { ...row(), priceUsd: 0.0000140136, change24hPct: 999, poolAddress: POOL, liquidityUsd: 3816, volume24hUsd: 1310 };
    assert.equal(telegramMarketCoins([priced], "ton").at(-1)?.priceUsd, 0.0000140136);
    assert.equal(tonMarketBannerCoin([priced], { stale: false, unavailable: false }, ""), null, "thin v2.1 never headlines Top gainer");
    const wrongPool = { ...priced, poolAddress: TRADABLE_JETTONS[0]!.pool };
    assert.equal(telegramMarketCoins([wrongPool], "ton").at(-1)?.priceUsd, null);
    const copycat = { ...priced, address: "EQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAc3j" };
    const rows = telegramMarketCoins([copycat], "ton");
    assert.equal(rows.at(-1)?.priceUsd, null);
    assert.ok(!rows.some((c) => c.address === copycat.address));
    assert.equal(marketJettonIdForCoin({ network: "ton", address: MASTER, native: true }), null);
  });

  it("balance is proven exact, true zero, or an honest dash", () => {
    assert.equal(tonMarketBalanceText(row(), { holdings: { volya: "1234567890123" } }), "1234.567890123 VOLYA");
    assert.equal(tonMarketBalanceText(row(), { holdings: { volya: "0" } }), "0 VOLYA");
    assert.equal(tonMarketBalanceText(row(), null), "— VOLYA");
    assert.equal(tonMarketBalanceText(row(), { holdings: { volya: "junk" } }), "— VOLYA");
  });

  it("candles use only the local id and exact pinned pool; sparse stays sparse", async () => {
    clearTonSparkCache();
    const urls: string[] = [];
    const deps = { now: () => 1_900_000_000_000,
      get: async (url: string) => { urls.push(url); return { status: 200, body: { data: { attributes: { ohlcv_list: [[1000, 1, 2, 1, 2, 1]] } } } }; },
      candleStore: { get: async () => null, set: async () => {} } };
    assert.equal((await loadPinnedCoinCandles("volya", "15m", deps))?.candles.length, 1);
    assert.equal(urls.length, 1);
    assert.ok(urls[0]!.includes(encodeURIComponent(POOL)));
    assert.equal(await loadPinnedCoinCandles(POOL, "15m", deps), null);
    assert.equal(await loadPinnedCoinCandles(MASTER, "15m", deps), null);
    assert.equal(urls.length, 1, "client addresses never reach upstream");
  });

  it("coin screen: chart, Jetton Check, v2.1 warning, Buy/Sell door", () => {
    assert.match(jettonSheetCopy(row()), /older STON\.fi v2\.1 pool.*liquidity provision disabled.*no SolPortal fill yet.*25 GRAM estimated receive.*not a safe or audited token/);
    const ui = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    assert.match(ui, /marketId \? <TonCoinChart coinId=\{marketId\}/);
    assert.match(ui, /coin\.address\?\.length === 48[\s\S]*?Jetton Check/);
    assert.match(ui, /\{tradeId \? \(\s*<div className="sticky bottom-0[\s\S]*?ton-coin-sell[\s\S]*?ton-coin-buy/);
    assert.match(ui, /\{tradeId \? \(\s*<button[\s\S]*?ton-coin-copy-link/);
    assert.match(ui, /direction && tradeId \?/);
  });
});
