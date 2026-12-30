// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links must have its own clear spot in Practice More (Joe
 * 2026-12-22: screenshots showed no card; the sender was mounted only on
 * the operator-only /drop-test-seed route, which 404s in production).
 * Practice card/page unchanged; mainnet card added 2026-12-22 (Joe
 * "Add mainnet cards") opens the status-gated mainnet sender, flag-off
 * by default. Telegram must never show or open either.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { giveawaySenderSummary, parseGiveawayPrizeSol } from "./giveaway-practice.ts";
import { isPlaygroundOnlyRoute, moreRouteView } from "./network.ts";
import { moreRouteAllowed } from "../telegram/mode.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const moreView = read("../../components/vela/more-view.tsx");
const seedPage = read("../../components/vela/drop-test-seed-page.tsx");

describe("giveaway links own spot in Practice More", () => {
  it("route is dual: mainnet opens mainnet sender, Practice opens Practice, Telegram refuses it", () => {
    assert.equal(isPlaygroundOnlyRoute("giveaway-links", "mainnet"), false);
    assert.equal(isPlaygroundOnlyRoute("giveaway-links", "sandbox"), true);
    assert.equal(
      moreRouteView("giveaway-links", { network: "mainnet", hasPlayground: true, vaultExists: true }),
      "mainnet",
    );
    assert.equal(
      moreRouteView("giveaway-links", { network: "mainnet", hasPlayground: false, vaultExists: true }),
      "mainnet",
    );
    // Sandbox + vault + no Playground wallet: never the mainnet sender
    // behind the Practice-labelled card.
    assert.equal(
      moreRouteView("giveaway-links", { network: "sandbox", hasPlayground: false, vaultExists: true }),
      "create-playground",
    );
    assert.equal(
      moreRouteView("giveaway-links", { network: "sandbox", hasPlayground: true, vaultExists: true }),
      "open",
    );
    assert.equal(moreRouteAllowed("giveaway-links", true), false, "Telegram untouched");
    assert.equal(moreRouteAllowed("giveaway-links", false), true);
  });

  it("More shows Giveaway Links cards in Practice and mainnet, separate from Claim Links", () => {
    assert.match(moreView, /title="Giveaway Links"/);
    assert.match(moreView, /setMore\("giveaway-links"\)/);
    // Card is gated on the resolved Practice network, never mainnet.
    assert.match(moreView, /ready && !onMainnet \? <SolanaToolCard[^>]*title="Giveaway Links"/s);
    // Claim Links keeps its own separate card and route.
    assert.match(moreView, /title="Claim Links".*?setMore\("claim-links"\)/s);
    assert.equal(moreView.split('setMore("giveaway-links")').length - 1, 2, "Practice + mainnet Giveaway doors");
    assert.equal(moreView.split('setMore("claim-links")').length - 1 >= 1, true);
  });

  it("its own Practice page reuses the sender, fee 0, honest no-sign copy, no sign/send path", () => {
    const page = read("../../components/vela/giveaway-practice-page.tsx");
    const sender = read("../../components/vela/giveaway-practice-sender.tsx");
    assert.match(page, /GiveawayPracticeSender/);
    assert.match(seedPage, /GiveawayPracticeSender/, "operator seed page reuses the same sender");
    assert.match(sender, /useState\("0\.010"\)/, "default 0.010 SOL");
    assert.match(sender, /parseGiveawayPrizeSol/);
    assert.match(sender, /giveawaySenderSummary/);
    assert.match(sender, /Seal giveaway link/, "Design 5 seal button (Joe 2026-12-30)");
    assert.match(page, /Practice only/);
    assert.match(page, /no real money/i);
    assert.match(page, /GIVEAWAY_FOLLOW_ASK/);
    assert.match(page, /GIVEAWAY_PRACTICE_RULES/);
    for (const src of [page, sender]) {
      assert.doesNotMatch(src, /fetch\(|signTransaction|sendTransaction|signMessage|localStorage|privateKey|mnemonic/i);
    }
  });

  it("invalid amounts refused and summary fee is exactly 0 with preset-50 rules", () => {
    for (const bad of ["", "0", "0.0009", "0.1001", "1", "-0.01", "abc", " 0.01 "]) {
      assert.equal(parseGiveawayPrizeSol(bad), null, bad);
    }
    assert.equal(parseGiveawayPrizeSol("0.010"), 10_000_000n);
    const summary = giveawaySenderSummary(10_000_000n).join("\n");
    assert.match(summary, /SolPortal fee: 0/);
    assert.match(summary, /Opens by entry 50 · one sealed spot/);
    assert.match(summary, /Entry 1 can win\. Odds rise as it fills\./);
    assert.doesNotMatch(summary, /fee[^\n]*%|fee: [1-9]/i);
  });
});
