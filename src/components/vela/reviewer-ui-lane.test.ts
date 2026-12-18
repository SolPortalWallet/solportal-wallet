// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
// Source guards only (no component harness): render + Joe's phone are the real proof.
describe("reviewer UI lane", () => {
  it("coin sheet: validated exact-mint anchor above actions, zero Token Check fetch", () => {
    const s = read("./asset-sheet.tsx");
    assert.match(s, /exploreTokenCheckHref\(token\.mint\)/);
    assert.match(s, /\{tokenCheckHref \? \(/);
    assert.ok(s.indexOf("Check this coin") < s.indexOf("grid-cols-4"));
    assert.doesNotMatch(s, /\/api\/token-check/);
  });
  it("/burn: one read-only X-ray link, disconnected, above wallet list/NoWalletHelp", () => {
    const s = read("./external-incinerator-view.tsx");
    assert.equal(s.match(/href="\/xray"/g)?.length, 1);
    assert.match(s, /Check rent first, read-only/);
    assert.match(s, /Paste a public address in Wallet X-ray\. No wallet connect\./);
    assert.ok(s.indexOf("Connect your wallet") < s.indexOf('href="/xray"'));
    assert.ok(s.indexOf('href="/xray"') < s.indexOf("wallets && wallets.length"));
    assert.ok(s.indexOf('href="/xray"') < s.indexOf("<NoWalletHelp />"));
  });
  it("dragon: default off, height-bounded, only the two Incinerator done calls", () => {
    const success = read("./mainnet-success.tsx");
    assert.match(success, /dragonFire = false/);
    assert.match(success, /\{dragonFire \? \(/);
    assert.match(success, /min\(240px,64vw,26dvh\)/);
    // Amount is never conditional on the art.
    assert.ok(success.indexOf("{amount}") > success.indexOf("DragonVideo"));
    for (const f of ["./external-incinerator-view.tsx", "./mainnet-incinerator.tsx"]) {
      const s = read(f);
      assert.equal(s.match(/\n\s+dragonFire\n/g)?.length, 1, f);
      // Inside the done return, before it closes: never confirm/sending/failure.
      const done = s.slice(s.indexOf('if (run.kind === "done")'));
      assert.ok(done.indexOf("dragonFire") > -1 && done.indexOf("dragonFire") < done.indexOf("/>") , f);
    }
    for (const f of ["./mainnet-page.tsx", "./mainnet-swap-confirm.tsx"]) assert.doesNotMatch(read(f), /dragonFire/);
  });
  it("Token Check: 16px mint input and contained named grids, no zoom ban", () => {
    const view = read("./token-check-view.tsx");
    assert.match(view, /font-mono text-base placeholder:/);
    assert.doesNotMatch(view, /maximum-scale|user-scalable/);
    for (const f of ["./token-check-ui.tsx", "./token-check-visuals.tsx"])
      assert.equal(read(f).match(/grid-cols-\[minmax\(0,1fr\)\]/g)?.length, 2, f);
  });
  it("Market: status line with existing refresh only on retry", () => {
    const s = read("./market-view.tsx");
    const board = read("./market-board.tsx");
    assert.match(s, /marketBalanceStatus\(/);
    assert.match(s, /balanceStatus=\{balanceStatus\}/);
    assert.match(board, /balanceStatus\.retry \?/);
    assert.match(s, /holdings\.refresh\(\)/);
  });
});
