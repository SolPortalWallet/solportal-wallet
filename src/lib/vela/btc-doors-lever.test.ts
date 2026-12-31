// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("BTC doors wiring (existing handlers only)", () => {
  it("mainnet Sell opens BTC -> SOL reverse preselected; Buy opens SOL -> BTC", () => {
    const mainnet = read("../../components/vela/mainnet-home.tsx");
    assert.match(mainnet, /openXchain\(destinationForTarget\("btc\.btc"\), null, "other_to_sol"\)/);
    assert.match(mainnet, /Exact BTC Buy with SOL/);
    const market = read("../../components/vela/market-view.tsx");
    assert.match(market, /dest\.id !== "btc\.btc"/);
    assert.match(market, /openXchain\(dest, null, "other_to_sol"\)/);
  });
  it("Practice Sell opens simulated reverse; Buy opens simulated SOL -> BTC", () => {
    const home = read("../../components/vela/home.tsx");
    assert.match(home, /openPracticeXchain\(dest, true\)/);
    assert.match(home, /Exact BTC Buy with practice SOL/);
    const panel = read("../../components/vela/practice-xchain.tsx");
    assert.match(panel, /initialReverse/);
    const store = read("./store.ts");
    assert.match(store, /practiceXchainReverse/);
  });
  it("BTC labels are honest and no fake Send", () => {
    const detail = read("../../components/vela/coin-detail.tsx");
    assert.match(detail, /Sell BTC for SOL by external deposit/);
    assert.match(detail, /Buy BTC with SOL/);
    assert.doesNotMatch(detail, /btc \? "not on web"/);
    const lib = read("./coin-detail.ts");
    assert.match(lib, /coming · receive only/);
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
