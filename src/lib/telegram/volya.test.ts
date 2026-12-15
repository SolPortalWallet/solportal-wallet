// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** VOLYA display-only pin (2026-12-15): exact graph/prices/balance/Jetton
 * Check, and adversarial proof it cannot reach a quote or trade door.
 * Its STON.fi router is v2.1; SolPortal's proved signing lane is v2.2. */
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { dedustJetton, DISPLAY_ONLY_JETTONS, marketJetton, stonfiJetton, tradableJetton, TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";
import { pinnedJetton } from "@/lib/vela/ton-jetton-registry";
import { parseDedustQuoteRequest } from "@/lib/vela/dedust-quote";
import { parseStonfiQuoteRequest } from "@/lib/vela/stonfi-quote";
import { jettonSheetCopy, marketJettonIdForCoin, telegramMarketCoins, tonMarketBalanceText, tonMarketBannerCoin, tradableJettonIdForCoin } from "./market.ts";
import { clearTonSparkCache, loadPinnedCoinCandles } from "./ton-sparklines.server.ts";

const MASTER = "EQDz7AtdWnyX2hi9FO3svybgVji2IYp-OQYeVlBPRpA1s2Dz";
const POOL = "EQA6iSEwPMemyd2I3QNnLU2dHUNdW_7Y3wrQ3YKVUEIwscrP";
const row = () => telegramMarketCoins([], "ton").find((c) => c.symbol === "VOLYA")!;

describe("VOLYA display-only Market pin", () => {
  it("exact official contract and pool, read-only registry, no send cap", () => {
    assert.deepEqual(DISPLAY_ONLY_JETTONS.map((e) => [e.id, e.master, e.pool, e.decimals, e.venue]), [["volya", MASTER, POOL, 9, "display-only"]]);
    assert.equal(marketJetton("volya")?.master, MASTER);
    assert.equal(pinnedJetton("volya")?.status, "read-only");
    assert.equal(pinnedJetton("volya")?.sendCapUnits, null);
    assert.match(pinnedJetton("volya")!.sources.join(" "), /router v2\.1.*display only.*not safe or audited/);
  });

  it("cannot resolve through any trading door or quote parser, either direction", () => {
    assert.equal(tradableJetton("volya"), null);
    assert.equal(dedustJetton("volya"), null);
    assert.equal(stonfiJetton("volya"), null);
    assert.ok(!TRADABLE_JETTONS.some((e) => e.master === MASTER || e.pool === POOL));
    for (const jettonId of ["volya", "VOLYA", MASTER, POOL])
      for (const direction of ["TON_TO_JETTON", "JETTON_TO_TON"]) {
        const input = { jettonId, direction, amountUnits: "1000000000" };
        assert.equal(parseStonfiQuoteRequest(input).ok, false, `${jettonId} ${direction}`);
        assert.equal(parseDedustQuoteRequest(input).ok, false, `${jettonId} ${direction}`);
      }
    assert.equal(tradableJettonIdForCoin(row()), null);
    assert.equal(marketJettonIdForCoin(row()), "volya");
  });

  it("exact pool prices; copycat, wrong pool and native spoof stay blank", () => {
    const priced = { ...row(), priceUsd: 0.0000140136, change24hPct: 999, poolAddress: POOL, liquidityUsd: 3816, volume24hUsd: 1310 };
    assert.equal(telegramMarketCoins([priced], "ton").at(-1)?.priceUsd, 0.0000140136);
    assert.equal(tonMarketBannerCoin([priced], { stale: false, unavailable: false }, ""), null, "display-only never headlines Top gainer");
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

  it("coin screen: chart and Jetton Check, exact blocker, no Buy/Sell or coin trade link", () => {
    assert.match(jettonSheetCopy(row()), /Buy\/Sell isn't live yet.*router v2\.1.*proved signing lane is v2\.2.*not a safe or audited token/);
    const ui = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    assert.match(ui, /marketId \? <TonCoinChart coinId=\{marketId\}/);
    assert.match(ui, /coin\.address\?\.length === 48[\s\S]*?Jetton Check/);
    assert.match(ui, /\{tradeId \? \(\s*<div className="sticky bottom-0[\s\S]*?ton-coin-sell[\s\S]*?ton-coin-buy/);
    assert.match(ui, /\{tradeId \? \(\s*<button[\s\S]*?ton-coin-copy-link/);
    assert.match(ui, /direction && tradeId \?/);
  });
});
