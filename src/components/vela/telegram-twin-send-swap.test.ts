// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

describe("telegram twin slice 2 (Send/Swap/coin detail, presentation only)", () => {
  it("Send twin-5: TELEGRAM pill, oval amount, cap from existing constant, Cancel reuses back, Review handler unchanged", () => {
    const send = read("./ton-send-screen.tsx");
    assert.match(send, /telegram-twin-send-amount/);
    assert.match(send, />TELEGRAM</);
    assert.match(send, /Beta cap: \{SEND_ASSET_CAP_LABEL\[asset\]\} \{symbol\}/);
    assert.match(send, /onClick=\{back\}>Cancel</);
    assert.match(send, /runPrepare\(s, from, balances, REAL_DEPS, dispatch\)/);
    assert.match(send, /runSend\(s, from, REAL_DEPS, dispatch, onDone\)/);
    assert.doesNotMatch(send, /Bronze.*Activated|25 GRAM Market cap/);
  });

  it("Swap twin-4: Option 2 yellow, GRAM first, dash route, sell cap wording, quote/trade handlers unchanged", () => {
    const swap = read("./ton-trade-panel.tsx");
    assert.match(swap, /telegram-twin-swap/);
    assert.match(swap, /#ffd21f/);
    assert.match(swap, /GRAM first · buy hard cap \{DEDUST_TRADE_CAP_TON\} GRAM/);
    assert.match(swap, />You pay</);
    assert.match(swap, />You receive</);
    assert.match(swap, /Estimate, not guaranteed/);
    assert.match(swap, /\{DEDUST_TRADE_CAP_TON\} GRAM est\. \+ unit cap/);
    assert.match(swap, /prepareDedustTrade\(\{ from, jettonId: entry\.id, direction, amountIn, slippageBps \}\)/);
    assert.match(swap, /executeDedustTrade\(\{ \.\.\.review/);
    assert.match(swap, /tradeCapError\(entry, direction, exact\)/);
    assert.doesNotMatch(swap, /25 GRAM Market cap|trade-tested|Bronze.*Activated/);
  });

  it("Coin detail twin-3: Solomon arch + Jetton Check card over existing chart/doors, no invented PnL", () => {
    const market = read("./telegram-market.tsx");
    assert.match(market, /telegram-twin-coin-arch/);
    assert.match(market, /ecosystem-solomon\.svg/);
    assert.match(market, /<TonCoinChart coinId=\{marketId\} \/>/);
    assert.match(market, /<TonCoinChart coinId="gram" \/>/);
    assert.match(market, /data-testid="ton-coin-sell" onClick=\{\(\) => setDirection\("JETTON_TO_TON"\)\}/);
    assert.match(market, /data-testid="ton-coin-buy" onClick=\{\(\) => setDirection\("TON_TO_JETTON"\)\}/);
    assert.match(market, /Signals only — not a safety verdict/);
    assert.doesNotMatch(market, /Unrealized PnL|25 GRAM Market cap/);
  });
});
