// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("big-native doors wiring (existing handlers only)", () => {
  it("mainnet Sell opens reverse preselected; Buy opens SOL -> coin (ETH/BNB/BTC/GRAM)", () => {
    const mainnet = read("../../components/vela/mainnet-home.tsx");
    assert.match(mainnet, /coinDetailTradeRoute\(detail\.coin\)/);
    assert.match(mainnet, /openXchain\(destinationForTarget\(route\.targetId\), null, route\.sellDirection\)/);
    assert.match(mainnet, /Exact big-native Buy with SOL/);
    assert.match(mainnet, /openXchain\(destinationForTarget\(route\.targetId\)\)/);
    assert.doesNotMatch(mainnet, /targetId !== "btc\.btc"/);
    const market = read("../../components/vela/market-view.tsx");
    assert.match(market, /coinDetailTradeRoute\(otherCoinDetail\(otherDoor\)\)/);
    assert.match(market, /dest\.id !== route\.targetId/);
    assert.match(market, /openXchain\(dest, null, route\.sellDirection\)/);
    assert.match(market, /openPracticeXchain\(dest, true\)/);
    assert.doesNotMatch(market, /dest\.id !== "btc\.btc"/);
  });
  it("Practice Sell opens simulated reverse; Buy opens simulated SOL -> coin", () => {
    const home = read("../../components/vela/home.tsx");
    assert.match(home, /coinDetailTradeRoute\(detail\.coin\)/);
    assert.match(home, /detail\.xchain\.id !== route\.targetId/);
    assert.match(home, /openPracticeXchain\(dest, true\)/);
    assert.match(home, /Exact big-native Buy with practice SOL/);
    assert.doesNotMatch(home, /targetId !== "btc\.btc"/);
    const panel = read("../../components/vela/practice-xchain.tsx");
    assert.match(panel, /initialReverse/);
    const store = read("./store.ts");
    assert.match(store, /practiceXchainReverse/);
  });
  it("big-native labels are honest and no fake Send", () => {
    const detail = read("../../components/vela/coin-detail.tsx");
    assert.match(detail, /Sell \$\{coin\.symbol\} for SOL by external deposit/);
    assert.match(detail, /Buy \$\{coin\.symbol\} with SOL/);
    assert.match(detail, /externalSell \? "external deposit" : "for SOL"/);
    assert.doesNotMatch(detail, /btc \? "not on web"/);
    const lib = read("./coin-detail.ts");
    assert.match(lib, /coming · tap why/);
    assert.match(lib, /delivery is not proven or guaranteed/);
  });
});

describe("Vault Lever really slides", () => {
  const detail = read("../../components/vela/coin-detail.tsx");
  it("pointer drag with capture, snap, tap halves, keyboard slider, reduced motion", () => {
    assert.match(detail, /data-testid="coin-detail-lever-track"/);
    assert.match(detail, /role="slider"/);
    assert.match(detail, /setPointerCapture/);
    assert.match(detail, /onPointerMove/);
    assert.match(detail, /leverSideAfterDrag/);
    assert.match(detail, /leverSideForTrackTap/);
    assert.match(detail, /ArrowRight/);
    assert.match(detail, /ArrowLeft/);
    assert.match(detail, /motion-safe:transition-\[left,transform\]/);
    assert.match(detail, /touch-none/);
  });
  it("stake row uses the real JitoSOL emblem, no hardcoded J", () => {
    assert.match(detail, /<TokenMark symbol="JitoSOL"/);
    assert.doesNotMatch(detail, />J<\/span>/);
  });
});
