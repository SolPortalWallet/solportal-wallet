// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stakeEarnings } from "./stake-earnings.ts";

const YEAR = 365.25 * 24 * 3600;

describe("stakeEarnings counter honesty", () => {
  it("weights each position at its own APY", () => {
    const mixed = stakeEarnings({
      positions: [
        { solValue: 10, apyPct: 7.1 },
        { solValue: 10, apyPct: 5 },
      ],
      elapsedSeconds: YEAR,
    });
    assert.equal(mixed.stakedSol, 20);
    assert.ok(Math.abs((mixed.yearlySol ?? 0) - 1.21) < 1e-10);
    assert.ok(Math.abs((mixed.accruedSol ?? 0) - 1.21) < 1e-10);
    assert.equal(mixed.partial, false);
    assert.equal(mixed.estimatePartial, false);
  });

  it("unread positions flag a partial total, never silently zero", () => {
    const partial = stakeEarnings({
      positions: [
        { solValue: 4, apyPct: 7 },
        { solValue: null, apyPct: 7 },
      ],
      elapsedSeconds: 60,
    });
    assert.equal(partial.stakedSol, 4);
    assert.equal(partial.partial, true);
    const unread = stakeEarnings({ positions: [{ solValue: null, apyPct: 7 }], elapsedSeconds: 60 });
    assert.equal(unread.stakedSol, null);
    assert.equal(unread.accruedSol, null);
  });

  it("missing APY yields no estimate, not a measured zero", () => {
    const noApy = stakeEarnings({ positions: [{ solValue: 5, apyPct: null }], elapsedSeconds: YEAR });
    assert.equal(noApy.accruedSol, null);
    assert.equal(noApy.yearlySol, null);
    assert.equal(noApy.estimatePartial, true);
    const mixed = stakeEarnings({
      positions: [
        { solValue: 5, apyPct: 6 },
        { solValue: 5, apyPct: null },
      ],
      elapsedSeconds: YEAR,
    });
    assert.ok(Math.abs((mixed.accruedSol ?? 0) - 0.3) < 1e-10);
    assert.equal(mixed.estimatePartial, true);
  });

  it("rejects junk inputs instead of showing NaN money", () => {
    const junk = stakeEarnings({
      positions: [{ solValue: Number.NaN, apyPct: Number.POSITIVE_INFINITY }],
      elapsedSeconds: -5,
    });
    assert.equal(junk.stakedSol, null);
    assert.equal(junk.accruedSol, null);
    assert.deepEqual(stakeEarnings({ positions: [], elapsedSeconds: 60 }), {
      stakedSol: null,
      partial: false,
      accruedSol: null,
      yearlySol: null,
      estimatePartial: false,
    });
  });

  it("hero art is contained, motion respects reduced-motion, copy stays honest", () => {
    const hero = readFileSync(new URL("../../components/vela/stake-miner-hero.tsx", import.meta.url), "utf8");
    assert.match(hero, /overflow-hidden/);
    assert.match(hero, /solomon-miner\.svg/);
    assert.match(hero, /Estimate only/);
    assert.match(hero, /never guaranteed/);
    assert.match(hero, /APY unavailable/);
    assert.doesNotMatch(hero, /EARNINGS SO FAR|guaranteed earnings|risk-free|live APY/i);
    const css = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");
    assert.match(css, /@keyframes miner-swing/);
    assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.miner-swing/);
  });

  it("both stake screens mount the hero per-position and caps stay untouched", () => {
    const practice = readFileSync(new URL("../../components/vela/stake-view.tsx", import.meta.url), "utf8");
    const mainnet = readFileSync(new URL("../../components/vela/mainnet-more.tsx", import.meta.url), "utf8");
    assert.match(practice, /<StakeMinerHero[\s\S]*?positions=/);
    assert.match(mainnet, /positions=\{held\.map/);
    assert.match(mainnet, /capLamports: CAP_LAMPORTS/);
  });
});
