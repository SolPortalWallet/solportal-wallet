// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("regular Solana Swap Option 2 Solomon Portal (Joe-approved 2026-12-26)", () => {
  const swap = read("./swap-view.tsx");

  it("web-only Option 2 gate: Telegram keeps its own swap screen", () => {
    assert.match(swap, /const option2 = !telegram;/, "Option 2 is web regular Swap only");
    assert.match(swap, /data-testid=\{option2 \? "regular-swap-option2" : undefined\}/);
    // Cross-chain Option 2 (#504) and its Telegram branch stay untouched markers.
    const xchain = read("./mainnet-sol-to-gram.tsx");
    assert.match(xchain, /XchainOption2Header/);
    assert.match(xchain, /tonOnly \? \(/, "Telegram cross-chain branch kept separate");
  });

  it("hero: real Solomon art top-right, brand line, yellow double frame on black", () => {
    assert.match(swap, /src="\/ecosystem-solomon\.svg"/, "existing approved Solomon art only");
    assert.doesNotMatch(swap, /portal-dragon/, "no generic dragon redraw");
    assert.match(swap, /◆ SOLPORTAL/);
    assert.match(swap, /#ffd21f/, "approved yellow");
    assert.match(swap, /regular-swap-frame/, "yellow double frame around the web swap screen");
    assert.match(swap, /xchainOption2CardCls/, "double-hairline cards reused from cross-chain Option 2");
    assert.match(swap, /xchainOption2MedallionCls/, "yellow medallion arrow reused");
    assert.match(swap, /xchainOption2PercentCls/, "25/50/75/100% yellow pills reused");
  });

  it("both twins: Jupiter + Mainnet/Practice pill, slippage pill, exact subtitles", () => {
    assert.match(swap, /Jupiter/);
    assert.match(swap, /onMainnet \? "Mainnet" : "Practice"/, "honest twin pill");
    assert.match(swap, /Slippage \{slippageLabel\(slippageBps\)\}/);
    assert.match(swap, /Real swaps on Solana mainnet · up to \$\{MAINNET_SWAP_CAP_SOL\} SOL per swap/, "2 SOL cap wording verbatim");
    assert.match(swap, /PRACTICE_SWAP_SUBTITLE/, "Practice subtitle verbatim from practice-pitch");
    const pitch = read("../../lib/vela/practice-pitch.ts");
    assert.match(pitch, /Practice swaps · practice funds · 0\.85% fee simulated, not collected/);
  });

  it("cards, Chart, Token Check and quote honesty wording stay exact", () => {
    assert.match(swap, /label="You pay"/);
    assert.match(swap, /label="You receive"/);
    assert.match(swap, /\[25, 50, 75, 100\]/);
    assert.match(swap, /data-testid="swap-coin-chart"/);
    assert.match(swap, /TokenCheckCard/);
    const check = read("../../lib/vela/token-check.ts");
    assert.match(check, /"Looks OK"/, "Token Check verdict stays Looks OK, never safe/guaranteed");
    assert.match(swap, /Live quote unavailable \(\{error\}\)\. Showing an estimate\./);
    assert.match(swap, /0\.85% on SOL \/ USDC \/ USDT pairs/, "platform fee wording verbatim");
    for (const row of ["Route", "Price impact", "Min after slippage", "Slippage", "Platform fee"]) {
      assert.match(swap, new RegExp(`k="${row}"`), `details row ${row} kept`);
    }
  });

  it("banner top edge is clean: no yellow trapezoid notch (Joe, 2027-01-02)", () => {
    assert.doesNotMatch(swap, /clip-path:polygon\(18%_0,82%_0,100%_100%,0_100%\)/, "yellow notch tab removed from banner top edge");
    // Banner itself stays: art, brand line, title, subtitle, border.
    assert.match(swap, /rounded-\[20px\] border-\[1\.5px\] border-\[#ffd21f\] bg-\[#0a0903\]/, "banner frame kept");
    assert.match(swap, />Swap<\/h1>/, "Swap title kept");
  });

  it("Platform fee row clears the bottom nav: scroll clearance on web twin", () => {
    assert.match(swap, /pb-32/, "bottom padding so the last detail row is fully visible above the nav");
  });
});
