// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { tradeQuickAmounts, tradableJettonIdForCoin } from "./market.ts";
import { TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";

const [USDT, NOT, DOGS] = TRADABLE_JETTONS as [(typeof TRADABLE_JETTONS)[number], (typeof TRADABLE_JETTONS)[number], (typeof TRADABLE_JETTONS)[number]];
const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const buy = (gramBalance?: string | null) => tradeQuickAmounts({ entry: DOGS, direction: "TON_TO_JETTON", gramBalance });
const sell = (entry: typeof DOGS, holdingUnits?: string) => tradeQuickAmounts({ entry, direction: "JETTON_TO_TON", holdingUnits });

describe("telegram coin screen quick amounts", () => {
  it("buy shares keep gas plus fee reserve back and stop at the 25 GRAM cap", () => {
    // 10.3 proven - 0.25 DeDust gas - 0.05 fee reserve = exactly 10 tradeable.
    assert.deepEqual(buy("10.3"), [
      { label: "25%", value: "2.5" }, { label: "50%", value: "5" },
      { label: "75%", value: "7.5" }, { label: "Max", value: "10" },
    ]);
    assert.equal(buy("1000").at(-1)?.value, "25", "a rich wallet's Max is the beta cap, never the balance");
    assert.equal(buy("25.3").at(-1)?.value, "25");
    for (const q of buy("999999")) assert.ok(Number(q.value) <= 25, q.value);
  });

  it("unknown GRAM balance gets fixed sizes under the cap; junk, zero and gas-only get none", () => {
    assert.deepEqual(buy(null), [
      { label: "1 GRAM", value: "1" }, { label: "5 GRAM", value: "5" }, { label: "10 GRAM", value: "10" },
    ]);
    assert.deepEqual(buy(undefined), buy(null));
    for (const junk of ["0", "0.3", "0.29", "-5", "1e3", "NaN", "", "  ", "1.1234567891", "9999999999999"]) {
      assert.deepEqual(buy(junk), [], junk);
    }
  });

  it("sell shares come only from a proven holding and stop at each fixed unit cap", () => {
    assert.equal(sell(USDT, "100000000").at(-1)?.value, "25");
    assert.equal(sell(NOT, "500000000000000").at(-1)?.value, "80000");
    assert.equal(sell(DOGS, "5000000000000000").at(-1)?.value, "900000");
    const FISH = TRADABLE_JETTONS.find((e) => e.id === "fish")!;
    assert.equal(sell(FISH, "99999999999999999999").at(-1)?.value, "8000000000", "FISH Max is the exact cap, BigInt");
    for (const e of TRADABLE_JETTONS.slice(3)) assert.ok(sell(e, (e.jettonCapUnits * 3n).toString()).length >= 1, e.id);
    assert.deepEqual(sell(DOGS, "400000000000").map((q) => q.value), ["100", "200", "300", "400"]);
    // Unknown is not zero and not a guess: no shortcuts, the amount is typed
    // and the explicit quote tap re-reads the pinned contract.
    for (const junk of [undefined, "0", "-1", "1.5", "abc", "9".repeat(41)]) assert.deepEqual(sell(DOGS, junk), [], String(junk));
    // A dust holding never draws duplicate or zero buttons.
    const dust = sell(DOGS, "3");
    assert.ok(dust.length >= 1 && new Set(dust.map((q) => q.value)).size === dust.length && dust.every((q) => Number(q.value) > 0));
  });
});

describe("telegram coin screen wiring", () => {
  it("only the pinned masters trade; a copycat DOGS/NOT/USDT is prices-only", () => {
    for (const e of TRADABLE_JETTONS) assert.equal(tradableJettonIdForCoin({ network: "ton", address: e.master }), e.id);
    const copycat = "EQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAc3j";
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: copycat }), null);
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: DOGS.master, native: true }), null);
    assert.equal(tradableJettonIdForCoin({ network: "sol", address: DOGS.master }), null);
    const market = src("../../components/vela/telegram-market.tsx");
    // The panel mounts behind that identity check alone, with the local id.
    assert.match(market, /<PinnedCoinTrade tradeId=\{tradeId\}/);
    assert.match(src("../../components/vela/ton-coin-trade.tsx"), /initialJettonId=\{tradeId\}/);
    // Key-handling code stays behind a dynamic import, out of startup.
    assert.match(market, /lazyWithReload\(\(\) => import\("@\/components\/vela\/ton-coin-trade"\)\)/);
    assert.doesNotMatch(market, /use-multichain|ton-trade-panel/);
    assert.doesNotMatch(market, /Trade on Home|requestTonTrade|market-trade-entry/);
  });

  it("chart first, Buy/Sell right there, verified Telegram and a ready wallet only", () => {
    const market = src("../../components/vela/telegram-market.tsx");
    assert.ok(market.includes("<TonCoinChart coinId={marketId}"), "pinned candle chart by local id");
    assert.match(market, /ton-coin-sticky-trade/);
    const gate = src("../../components/vela/ton-coin-trade.tsx");
    assert.match(gate, /telegramSigningAllowed\(r\.state\)/);
    assert.match(gate, /state === "locked"/);
    assert.match(market, /Jetton Check/);
    assert.match(market, /data-testid="ton-jetton-send-entry"/, "jetton Send preserved");
    // No extra automatic Toncenter read to open a coin: no balance or
    // contract fetch in the Market component at all.
    assert.doesNotMatch(market, /fetchPinnedJettonWallet|fetchUsdtWallet|fetchChainBalance|tonSendApi|dedust-quote/);
    const panel = src("../../components/vela/ton-trade-panel.tsx");
    assert.equal(panel.match(/useEffect/g)?.length, 2, "import + busy reporting only, never a quote effect");
    assert.match(panel, /onBusyChange\?\.\(busy !== null\)/);
    assert.match(panel, /onClick=\{\(\) => void prepare\(\)\}/);
    assert.match(panel, /Buy \$\{entry\.symbol\}/);
    assert.match(panel, /Sell \$\{entry\.symbol\}/);
    assert.match(panel, /Get quote/);
    // One fixed coin, no picker, and the same client/signer as before.
    assert.doesNotMatch(panel, /TRADABLE_JETTONS\.map|ton-trade-token/);
    assert.match(panel, /prepareDedustTrade/);
    assert.match(panel, /executeDedustTrade/);
    for (const line of ["Estimated receive", "Minimum receive", "Pool fee and price impact", "Gas and fee", "Beta cap", "Thin pool"]) {
      assert.ok(panel.includes(line), line);
    }
  });

  it("the big chart is the pinned pool's real candles or an honest unavailable", () => {
    const chart = src("../../components/vela/ton-coin-chart.tsx");
    assert.match(chart, /coin=\$\{encodeURIComponent\(coinId\)\}/, "local id only, never a client pool");
    assert.match(chart, /Chart unavailable for this coin right now\./);
    assert.match(chart, /Thin pool — only/);
    assert.doesNotMatch(chart, /1s|interpolat.*candles\.push/);
  });

  it("Home's gold button is USDT only; the rest trade in Market", () => {
    const home = src("../../components/vela/ton-home.tsx");
    assert.match(home, /Trade GRAM ↔ USDT\n/);
    assert.doesNotMatch(home, /Trade GRAM ↔ USDT ·/);
    assert.match(home, /onClick=\{\(\) => setTrading\("usdt"\)\}/);
    assert.doesNotMatch(home, /takeTonTradeRequest|TON_TRADE_EVENT/);
    // TON Connect, the network and security copy keep TON.
    assert.match(home, /TonConnectApps/);
    assert.match(home, /Copy TON address/);
  });
});
