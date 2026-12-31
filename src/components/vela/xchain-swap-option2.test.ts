// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("cross-chain swap Option 2 revised (Joe-approved 2026-12-26, no extra BNB bubble)", () => {
  it("shared Option 2 pieces: real Solomon hero, brand line, yellow/black, 2x2 chain grid", () => {
    const ui = read("./xchain-panel-ui.tsx");
    assert.match(ui, /src="\/ecosystem-solomon\.svg"/, "real approved Solomon art, top-right");
    assert.doesNotMatch(ui, /portal-dragon/, "no generic dragon");
    assert.match(ui, /◆ SOLPORTAL/);
    assert.match(ui, /#ffd21f/, "approved yellow accent");
    assert.match(ui, /grid-cols-2/, "2x2 chain grid, Bitcoin fully visible, no horizontal clipping");
    assert.match(ui, /XCHAIN_CHAIN_IDS\.map/, "all four chains from the one list");
    assert.match(ui, /role="radiogroup" aria-label="Network to receive on"/);
    assert.match(ui, /aria-checked=\{on\}/);
    assert.match(ui, /onPick\(id\)/, "chain selection handler preserved");
  });

  it("Practice twin uses Option 2 and drops the standalone coin bubble", () => {
    const practice = read("./practice-xchain.tsx");
    assert.match(practice, /XchainOption2Header/);
    assert.match(practice, /XchainChainGrid/);
    assert.doesNotMatch(practice, /HScrollFade/, "horizontal pills that clipped Bitcoin are gone");
    assert.doesNotMatch(practice, /Coin to receive on/, "extra standalone BNB/coin bubble removed");
    assert.doesNotMatch(practice, /chipDests/, "redundant single-native chip row removed");
    // Selection + honesty preserved: chain pick, YOU RECEIVE row, cap, simulated wording.
    assert.match(practice, /onPick=\{pickChain\}/);
    assert.match(practice, /on \$\{net\.name\}/, "YOU RECEIVE coin row kept");
    assert.match(practice, /beta cap \$\{XCHAIN_MAX_SOL\} SOL/);
    assert.match(practice, /simulated estimate, not a live quote/);
    assert.match(practice, /PRACTICE_LABEL|Practice — no real coins move/);
  });

  it("mainnet web twin uses Option 2; Telegram (tonOnly) keeps its own panel", () => {
    const mainnet = read("./mainnet-sol-to-gram.tsx");
    assert.match(mainnet, /XchainOption2Header/);
    assert.match(mainnet, /XchainChainGrid/);
    assert.doesNotMatch(mainnet, /HScrollFade/, "horizontal pills that clipped Bitcoin are gone");
    assert.doesNotMatch(mainnet, /Coin to receive on/, "extra standalone BNB/coin bubble removed on web");
    assert.match(mainnet, /tonOnly \? \(/, "Telegram header branch kept separate");
    assert.match(mainnet, /sol-to-ton\.webp/, "Telegram art untouched");
    assert.match(mainnet, /on \{net\.name\}/, "YOU RECEIVE coin row kept");
    assert.match(mainnet, /Estimated, not guaranteed · live Instaswap quote/);
    assert.match(mainnet, /up to \$\{XCHAIN_MAX_SOL\} SOL per swap/);
  });
});

describe("center flip medallion + coin logos by coin (Joe, 2026-12-30)", () => {
  it("no top Flip button anywhere; the center medallion flips both twins", () => {
    for (const f of ["./practice-xchain.tsx", "./mainnet-sol-to-gram.tsx", "./mainnet-other-to-sol.tsx", "./mainnet-ton-to-sol.tsx"]) {
      const src = read(f);
      assert.doesNotMatch(src, /> Flip</, `${f}: top Flip button removed`);
      assert.match(src, /XchainFlipMedallion/, `${f}: center medallion flip`);
    }
    const ui = read("./xchain-panel-ui.tsx");
    assert.match(ui, /data-testid="xchain-flip-medallion"/);
    assert.match(ui, /ArrowUpDown/, "medallion shows the flip arrows");
  });

  it("logos follow the coin, not the panel position, in both directions", () => {
    const format = read("./xchain-panel-format.ts");
    assert.match(format, /export function xchainCoinIcon/);
    assert.match(format, /case "SOL": return XCHAIN_SOL_ICON/);
    assert.match(format, /case "ETH": return XCHAIN_CHAIN_ICON\.eth/);
    assert.match(format, /case "BTC": return XCHAIN_CHAIN_ICON\.btc/);
    assert.match(format, /case "GRAM":/);
    const practice = read("./practice-xchain.tsx");
    assert.match(practice, /src=\{xchainCoinIcon\(reverse && canReverse \? sym : "SOL"\)\}/, "Practice YOU PAY logo is the pay coin");
    assert.match(practice, /src=\{xchainCoinIcon\(reverse && canReverse \? "SOL" : sym\)\}/, "Practice YOU RECEIVE logo is the receive coin");
    const other = read("./mainnet-other-to-sol.tsx");
    assert.match(other, /symbol=\{sym\} src=\{xchainCoinIcon\(sym\)\}/, "mainnet reverse YOU PAY shows the real coin logo, not a letter");
    assert.match(other, /symbol="SOL" src=\{xchainCoinIcon\("SOL"\)\}/);
    const ton = read("./mainnet-ton-to-sol.tsx");
    assert.match(ton, /symbol="GRAM" src=\{xchainCoinIcon\("GRAM"\)\}/);
    const ui = read("./ui.tsx");
    assert.match(ui, /useEffect\(\(\) => setCandidateIndex\(0\), \[candidateKey\]\)/, "a past logo error never sticks to the flipped coin");
  });
});

describe("companion prompt on reverse swap (Joe, 2026-12-30)", () => {
  it("mainnet reverse prompts only imported-key wallets with no companion, paste stays usable", () => {
    const other = read("./mainnet-other-to-sol.tsx");
    assert.match(other, /walletKind === "no-phrase" && !ownRefund/, "seed and companion wallets never see the prompt");
    assert.match(other, /CompanionPrompt/, "shared prompt card");
    assert.match(other, /refund address/, "refund field kept");
    const prompt = read("./companion-prompt.tsx");
    assert.match(prompt, /data-testid="companion-prompt-reverse"/);
    assert.match(prompt, /imported with a private key/);
    assert.match(prompt, /Add companion addresses in Security/);
    assert.match(prompt, /paste your own/, "external refund address alternative named");
    assert.match(prompt, /min-h-11/, "tap target at least 44px");
    const panel = read("./mainnet-sol-to-gram.tsx");
    assert.match(panel, /walletKind=\{multi\?\.kind \?\? null\}/, "exact multichain kind passed to reverse panel");
    assert.match(panel, /onAddCompanion=\{onAddCompanion\}/);
    const page = read("./mainnet-page.tsx");
    assert.match(page, /onAddCompanion=\{/, "page wires the Security tap");
    assert.match(page, /setMore\("security"\)/, "tap lands on Security companion card");
  });

  it("Practice twin shows the same prompt shape, simulated only", () => {
    const practice = read("./practice-xchain.tsx");
    assert.match(practice, /CompanionPrompt/);
    assert.match(practice, /practice/, "practice variant flagged");
    const prompt = read("./companion-prompt.tsx");
    assert.match(prompt, /Practice preview/, "simulated wording, no real keys");
  });
});
