// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Staking card fills the empty Practice More > Solana Tools spot right of
 * Giveaway Links (Joe 2026-12-22 screenshot: "Add staking to the empty
 * spot"). Mainnet card added 2026-12-22 (Joe "Add mainnet cards") beside
 * the mainnet Giveaway Links card, vault-gated, honest mainnet copy.
 * Layers icon and "stake" destination; emblem swapped to the engraved
 * coin-stack Option 1 art 2026-12-26 (more-emblems.test.ts).
 * the Earn & Buy Stake row stays. Practice staking is simulated, so the
 * copy must say so and promise no yield. Gated on a Practice wallet too:
 * sandbox + mainnet vault + no playground wallet would route the dual
 * "stake" destination to MainnetStakePage behind Practice copy
 * (Security Reviewer Low, PR #458), and watch-only shows live positions.
 */
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { describe, it } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const moreView = read("../../components/vela/more-view.tsx");

describe("staking card in the empty Practice More spot", () => {
  it("shows a Staking card right after Giveaway Links, Practice-gated, stake emblem/route", () => {
    assert.match(
      moreView,
      /ready && !onMainnet && show\.solanaStake && wallet \? <SolanaToolCard art="stake-emblem\.svg" icon=\{Layers\} title="Staking" subtitle="Practice: simulated SOL staking" onClick=\{\(\) => setMore\("stake"\)\} \/> : null\}/,
    );
    const giveawayAt = moreView.indexOf('title="Giveaway Links"');
    const stakingAt = moreView.indexOf('title="Staking"');
    const incineratorAt = moreView.indexOf('title="Incinerator for Phantom & Solflare"');
    assert.ok(giveawayAt >= 0 && stakingAt > giveawayAt, "Staking sits right of Giveaway Links");
    assert.ok(incineratorAt > stakingAt, "wide Incinerator card stays below the filled row");
  });

  it("keeps the Earn & Buy Stake row and the existing stake destination", () => {
    assert.match(moreView, /title="Stake"\n\s+subtitle=\{onMainnet \? "Liquid staking: JitoSOL, mSOL, JupSOL and more" : "Liquid or native SOL staking"\}/);
    assert.match(moreView, /if \(more === "stake"\) return <StakePage \/>;/);
    assert.match(moreView, /more === "stake" \? MainnetStakePage/);
  });

  it("wears the Option 1 stake emblem asset (2026-12-26), hash-pinned in more-emblems.test.ts", () => {
    const art = new URL("../../../public/more-art/stake-emblem.svg", import.meta.url);
    assert.ok(statSync(art).size > 0, "public/more-art/stake-emblem.svg exists");
  });

  it("Practice destination stays simulated with honest no-broadcast copy", () => {
    const stakeView = read("../../components/vela/stake-view.tsx");
    assert.match(stakeView, /simulated/i);
    assert.match(stakeView, /nothing broadcasts/i);
  });
});
