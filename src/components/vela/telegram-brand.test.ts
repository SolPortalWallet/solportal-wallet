// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const styles = read("../../styles.css");
const app = read("./app.tsx");
const home = read("./ton-home.tsx");
const more = read("./more-view.tsx");
const onboarding = read("./onboarding.tsx");

describe("Telegram dispatch house slice 1 (presentation only)", () => {
  it("stage tokens are Telegram-scoped, gold on black, no purple/teal raw values", () => {
    assert.match(styles, /\.tg-dispatch \{/);
    assert.match(styles, /radial-gradient\(120% 62% at 50% -6%, #1a1409 0%, #0d0a06 46%, #000 100%\)/);
    assert.match(styles, /--tg-gold: #e0b86a/);
    assert.match(app, /telegram \? "tg-dispatch" : ""/);
    // Home desk + nav carry no blue/teal TON chips anymore.
    for (const src of [home, app]) {
      assert.ok(!/#5fb4f4|#5fd4c4|teal|purple|violet/i.test(src.replace(/no purple|no teal/gi, "")), "no off-brand raw color");
    }
  });

  it("nav keeps exact tabs/labels/routes, thread ends at the active tab", () => {
    assert.match(app, /\{ id: "home", label: "Home"/);
    assert.match(app, /\{ id: "market", label: "Market"/);
    assert.match(app, /\{ id: "more", label: "More"/);
    assert.match(app, /tg-dispatch-thread/);
    assert.match(app, /aria-current=\{active \? "page" : undefined\}/);
    assert.match(app, /min-h-11/);
    assert.match(app, /activeIndex >= 0 \? <span aria-hidden className="tg-dispatch-thread"/);
  });

  it("Home desk is envelope art only; balance truth and taps unchanged", () => {
    assert.match(home, /data-testid="tg-home-desk"/);
    assert.match(home, /<span aria-hidden className="block"><ClaimEnvelope state="open"/);
    // Unknown stays dash, loading stays ellipsis — never a fake 0.
    assert.match(home, /bal === undefined \? "…" : bal === null \? "— GRAM"/);
    assert.match(home, /data-testid="ton-balance"/);
    assert.match(home, /data-testid="ton-send-entry"/);
    assert.match(home, /label="TON · real GRAM · sends are final"/);
    // Locked state still draws no card/balance/address, unlock untouched.
    assert.match(home, /<MainnetUnlock variant="page" purpose="show your TON wallet" offerTelegramFaceIdSetup \/>/);
  });

  it("More drawer keeps every door and the testnet claim wording", () => {
    assert.match(more, /data-testid=\{telegram \? "tg-more-drawer" : undefined\}/);
    assert.match(more, /title="Claim GRAM" subtitle="Seal testnet GRAM in a link — DM it"/);
    assert.match(more, /title="Tools for Solana"/);
    assert.match(more, /not independently audited yet, so start small/);
    assert.match(onboarding, /data-testid="tg-first-screen"/);
    assert.match(onboarding, /Beta caps: 75 GRAM and 50 USDT per send/);
  });

  it("adds no audited/safe/mainnet-live claim copy", () => {
    const added = [home, more, onboarding].join("\n");
    assert.ok(!/(?<!not )independently audited/.test(added), "every audit mention is negated");
    assert.ok(!/GRAM claim.{0,40}mainnet.{0,20}live/i.test(added), "no GRAM claim mainnet-live claim");
  });
});
