// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const detail = read("./coin-detail.tsx");
const home = read("./home.tsx");
const mainnetHome = read("./mainnet-home.tsx");
const marketView = read("./market-view.tsx");
const marketBoard = read("./market-board.tsx");
const store = read("../../lib/vela/store.ts");
const claimPage = read("./claim-links-page.tsx");
const practiceClaim = read("./practice-claim.tsx");
const mainnetPage = read("./mainnet-page.tsx");

describe("Option 2 coin detail page (source guards)", () => {
  it("no top coin selector chips anywhere on the page", () => {
    assert.doesNotMatch(detail, /data-testid="[^"]*chip|CHIPS|selectorChips/);
    assert.match(detail, /No top selector chips/);
  });
  it("Solomon arch header uses the real ecosystem art", () => {
    assert.match(detail, /\/ecosystem-solomon\.svg/);
    assert.match(detail, /rounded-t-\[72px\]/);
  });
  it("stake row is Jito-labelled, SOL-only, no invented APY", () => {
    assert.match(detail, /Stake SOL with Jito/);
    assert.match(detail, /JitoSOL liquid staking/);
    assert.doesNotMatch(detail, /APY|apy/);
  });
  it("Vault Lever replaces the sticky envelope bar below the balance", () => {
    assert.match(detail, /coin-detail-vault-lever/);
    assert.doesNotMatch(detail, /coin-detail-envelope|onEnvelope|sticky bottom-0/);
    const balanceAt = detail.indexOf('data-testid="coin-detail-balance"');
    const leverAt = detail.indexOf("<VaultLever");
    const stakeAt = detail.indexOf('data-testid="coin-detail-stake"');
    assert.ok(balanceAt >= 0 && leverAt > balanceAt && stakeAt > leverAt);
  });
  it("lever chambers name both sides, press state, 44px+, reduced motion", () => {
    assert.match(detail, /MOVE \$\{coin\.symbol\}/);
    assert.match(detail, /"TRADE", "Sell · Swap · Buy"/);
    assert.match(detail, /aria-pressed=\{active\}/);
    assert.match(detail, /min-h-14/);
    assert.match(detail, /min-h-\[84px\]/);
    assert.match(detail, /motion-safe:transition-\[left,transform\]/);
    assert.match(detail, /coinDetailLeverInitialSide\(coin, window\.localStorage\.getItem\(leverKey\)\)/);
    assert.match(detail, /window\.localStorage\.setItem\(leverKey, next\)/);
  });
  it("MOVE doors are labeled words with direct actions, never icon-only", () => {
    for (const id of ["coin-detail-${door.id}", "door.label", "door.sublabel", "door.ariaLabel", "onMove(door.action)"]) {
      assert.ok(detail.includes(id), id);
    }
  });
  it("callers route MOVE doors directly and preselected", () => {
    // Practice Home: simulated sheets / practice claim, GRAM toast door.
    assert.match(home, /action\.kind === "send"\) setSheet\(\{ kind: "send" \}\)/);
    assert.match(home, /action\.kind === "receive"\) setSheet\(\{ kind: "receive", coinId: action\.coinId \}\)/);
    // Mainnet Home + Market: real Send sheet, network Receive, claim token.
    for (const src of [mainnetHome, marketView]) {
      assert.match(src, /openMainnetAction\("send"\)/);
      assert.match(src, /openMainnetAction\("receive", action\.chain, undefined, \{ id: action\.coinId, symbol: action\.symbol, icon: action\.icon \}\)/);
      assert.match(src, /openClaimLinks\(action\.token\)/);
    }
    assert.match(marketView, /openGramClaimEnvelope\(\{ practice, toast: setToast \}\)/);
  });
  it("preselects are session-only and consumed, never persisted", () => {
    assert.match(store, /mainnetReceiveChain: "sol" \| "eth" \| "bsc" \| "btc" \| "ton" \| null/);
    assert.match(store, /claimLinkToken: "SOL" \| "USDC" \| "BONK" \| "PUMP" \| "ETH" \| "BNB" \| "BTC" \| null/);
    assert.match(store, /openClaimLinks: \(token: "SOL" \| "USDC" \| "BONK" \| "PUMP" \| "ETH" \| "BNB" \| "BTC"\)/);
    const partialize = store.slice(store.indexOf("partialize:"));
    assert.doesNotMatch(partialize, /mainnetReceiveChain|mainnetReceiveCoin|claimLinkToken/);
    assert.match(claimPage, /useState<ClaimToken>\(\(\) => claimLinkToken === "USDC" \? "USDC" : claimLinkToken === "BONK" \? "BONK" : claimLinkToken === "PUMP" \? "PUMP" : "SOL"\)/);
    // Practice twin preselects the same exact token, simulated only.
    assert.match(practiceClaim, /useState<"SOL" \| "BONK" \| "PUMP">\(\(\) => claimLinkToken === "BONK" \? "BONK" : claimLinkToken === "PUMP" \? "PUMP" : "SOL"\)/);
    // Practice callers keep the preselect instead of dropping it at setMore.
    for (const src of [home, marketView]) {
      assert.doesNotMatch(src, /action\.kind === "send-by-link"\) setMore\("claim-links"\)/);
    }
    assert.match(claimPage, /claimLinksInitialChain\(initialChain === "ethereum" \? "eth" : initialChain === "bnb" \? "bnb" : initialChain === "btc" \? "btc" : undefined, claimLinkToken\)/);
    assert.match(claimPage, /clearClaimLinkToken\(\)/);
    assert.match(mainnetPage, /initial=\{homeReceiveChain\}/);
    assert.match(mainnetPage, /setHomeReceiveChain\(mainnetReceiveChain \?\? undefined\)/);
    // Telegram Solana-only list must not swallow a GRAM/companion door.
    assert.match(mainnetPage, /homeReceiveChain && homeReceiveChain !== "sol" \? undefined : solanaReceiveChains\(telegram\)/);
  });
  it("postmark circle sits in its own header band, never clipped by the stats plate", () => {
    const postmarkAt = detail.indexOf('data-testid="coin-detail-postmark"');
    const statsAt = detail.indexOf('data-testid="coin-detail-stats"');
    assert.ok(postmarkAt >= 0 && statsAt > postmarkAt);
    const band = detail.slice(Math.max(0, postmarkAt - 600), statsAt);
    assert.match(band, /min-h-\[72px\]/, "header band reserves the full circle height");
    assert.match(band, /absolute top-0 right-1/, "circle fully inside the band");
    assert.doesNotMatch(band, /-top-3/, "no overlap into the plate");
    assert.doesNotMatch(band, /bg-black\/55/, "no translucent fill for the plate edge to cut through");
  });
  it("PnL is unavailable, never a sample number from the still", () => {
    assert.match(detail, /Not tracked yet/);
    for (const sample of ["59.72", "35.63", "9.46M", "11.8K"]) assert.ok(!detail.includes(sample), sample);
  });
  it("Practice is labelled and small print bars mainnet doors", () => {
    assert.match(detail, /coin-detail-practice/);
    assert.match(home, /practice\n\s+coin=\{detail\.coin\}/);
  });
  it("all four twins open the detail page", () => {
    assert.match(mainnetHome, /<CoinDetail/); // Home live
    assert.match(home, /<CoinDetail/); // Home Practice
    assert.match(marketView, /eyebrow="ECOSYSTEM"/); // ECOSYSTEM live + Practice (practice prop)
    assert.match(marketView, /practice=\{practice\}/);
    assert.match(marketBoard, /onOpenOtherCoin/);
  });
  it("middle Swap for other chains routes the existing cross-chain panel", () => {
    assert.match(mainnetHome, /openXchain\(destinationForTarget/);
    assert.match(marketView, /openPracticeXchain\(dest\)/);
    assert.match(home, /detail\.xchain\.id !== coin\.targetId/);
  });
  it("async answers are identity-bound (race protection)", () => {
    assert.match(detail, /parseSolanaCoinChart\(body, mint, tf\)/);
    assert.match(detail, /parseJupiterCoinPrice\(body, mint\)/);
    assert.match(detail, /tokenCheck\.result\.address !== coin\.mint/);
    assert.match(detail, /chart\.key === key/);
  });
});
