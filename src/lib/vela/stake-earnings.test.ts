// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  advanceStakeCounter,
  parseStakeCounter,
  stakeCounterKey,
  stakeEarnings,
} from "./stake-earnings.ts";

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

  it("counter persists across leave and return, per wallet scope", () => {
    const t0 = 1_800_000_000_000;
    const pos = [{ id: "mintA", solValue: 10, apyPct: 7.3 }];
    const first = advanceStakeCounter({}, pos, t0);
    assert.equal(first.accruedSol, 0);
    assert.equal(first.startedAt, t0);
    // Leave for a day: serialize, parse back, advance — accrual kept counting.
    const stored = JSON.stringify(first.ledger);
    const back = advanceStakeCounter(parseStakeCounter(stored, t0 + 86_400_000), pos, t0 + 86_400_000);
    assert.ok(Math.abs((back.accruedSol ?? 0) - (10 * 0.073) / 365.25) < 1e-12);
    assert.equal(back.startedAt, t0);
    assert.notEqual(stakeCounterKey("walletA"), stakeCounterKey("walletB"));
  });

  it("counter resets on unstake and on a real position change, not on drift", () => {
    const t0 = 1_800_000_000_000;
    const day = 86_400_000;
    const seeded = advanceStakeCounter({}, [{ id: "m", solValue: 10, apyPct: 7 }], t0).ledger;
    const drift = advanceStakeCounter(seeded, [{ id: "m", solValue: 10.05, apyPct: 7 }], t0 + day);
    assert.ok((drift.accruedSol ?? 0) > 0);
    assert.equal(drift.startedAt, t0);
    const topped = advanceStakeCounter(seeded, [{ id: "m", solValue: 12, apyPct: 7 }], t0 + day);
    assert.equal(topped.accruedSol, 0);
    assert.equal(topped.startedAt, t0 + day);
    const gone = advanceStakeCounter(seeded, [], t0 + day);
    assert.deepEqual(gone.ledger, {});
    assert.equal(gone.accruedSol, null);
  });

  it("unread or APY-less visits pause accrual; junk storage and clock skew never invent money", () => {
    const t0 = 1_800_000_000_000;
    const day = 86_400_000;
    const seeded = advanceStakeCounter({}, [{ id: "m", solValue: 10, apyPct: 7 }], t0).ledger;
    const unread = advanceStakeCounter(seeded, [{ id: "m", solValue: null, apyPct: 7 }], t0 + day);
    assert.equal(unread.accruedSol, null);
    const resumed = advanceStakeCounter(unread.ledger, [{ id: "m", solValue: 10, apyPct: 7 }], t0 + 2 * day);
    assert.ok(Math.abs((resumed.accruedSol ?? 0) - (10 * 0.07) / 365.25) < 1e-12);
    assert.deepEqual(parseStakeCounter("not json"), {});
    assert.deepEqual(parseStakeCounter('{"m":{"startedAt":"x"}}'), {});
    const skew = advanceStakeCounter(seeded, [{ id: "m", solValue: 10, apyPct: 7 }], t0 - day);
    assert.equal(skew.accruedSol, 0);
  });

  it("long-away LST appreciation is earnings, not a resize; partial and future records stay honest", () => {
    const t0 = 1_800_000_000_000;
    const seeded = advanceStakeCounter({}, [{ id: "m", solValue: 10, apyPct: 7 }], t0).ledger;
    const halfYear = 182.625 * 86_400_000;
    const grown = advanceStakeCounter(seeded, [{ id: "m", solValue: 10.35, apyPct: 7 }], t0 + halfYear);
    assert.equal(grown.startedAt, t0);
    assert.ok((grown.accruedSol ?? 0) > 0.3);
    const unread = advanceStakeCounter(
      grown.ledger,
      [
        { id: "m", solValue: null, apyPct: 7 },
        { id: "n", solValue: 5, apyPct: 7 },
      ],
      t0 + halfYear + 86_400_000,
    );
    assert.equal(unread.partial, true);
    assert.deepEqual(
      parseStakeCounter(
        JSON.stringify({ m: { startedAt: t0 + 86_400_000, accruedSol: 1, lastSeenAt: t0, lastSolValue: 10 } }),
        t0,
      ),
      {},
    );
    assert.deepEqual(
      parseStakeCounter(
        JSON.stringify({ m: { startedAt: t0, accruedSol: 99, lastSeenAt: t0, lastSolValue: 10 } }),
        t0,
      ),
      {},
    );
  });

  it("counter never advances before holdings are proven loaded", () => {
    const hero = readFileSync(new URL("../../components/vela/stake-miner-hero.tsx", import.meta.url), "utf8");
    assert.match(hero, /if \(!counterReady\)/);
    const mainnet = readFileSync(new URL("../../components/vela/mainnet-more.tsx", import.meta.url), "utf8");
    assert.match(mainnet, /counterReady=\{holdings\.address === address && holdings\.tokensComplete/);
  });

  it("hero art is the golden dragon Solomon, contained and static, copy stays honest", () => {
    const hero = readFileSync(new URL("../../components/vela/stake-miner-hero.tsx", import.meta.url), "utf8");
    assert.match(hero, /overflow-hidden/);
    assert.match(hero, /solomon-miner-v2\.svg/);
    assert.doesNotMatch(hero, /solomon-miner\.svg/);
    assert.match(hero, /golden dragon Solomon/);
    assert.match(hero, /saved on this device/);
    const svg = readFileSync(new URL("../../../public/more-art/solomon-miner-v2.svg", import.meta.url), "utf8");
    const inner = /data:image\/webp;base64,([A-Za-z0-9+/=]+)/.exec(svg);
    assert.ok(inner, "wrapper embeds webp bytes");
    assert.equal(
      createHash("sha256").update(Buffer.from(inner[1], "base64")).digest("hex"),
      "0e3254413044d9953abed565bf1bbc38fcaa2d00732cae796e3fff022453f551",
    );
    assert.doesNotMatch(svg, /<script|<foreignObject|<animate|\son\w+=|href="http/);
    assert.match(hero, /Estimate only/);
    assert.match(hero, /never guaranteed/);
    assert.match(hero, /APY unavailable/);
    assert.doesNotMatch(hero, /EARNINGS SO FAR|guaranteed earnings|risk-free|live APY/i);
    const css = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");
    // Joe 2026-12-31: no sway/pulse motion on the staking character. The
    // static scale keeps the exact framing the animation rested at.
    assert.doesNotMatch(hero, /miner-swing|miner-spark/);
    assert.doesNotMatch(css, /miner-swing|miner-spark/);
    assert.match(hero, /scale-\[1\.04\]/);
  });

  it("both stake screens mount the hero per-position and caps stay untouched", () => {
    const practice = readFileSync(new URL("../../components/vela/stake-view.tsx", import.meta.url), "utf8");
    const mainnet = readFileSync(new URL("../../components/vela/mainnet-more.tsx", import.meta.url), "utf8");
    assert.match(practice, /<StakeMinerHero[\s\S]*?positions=/);
    assert.match(mainnet, /positions=\{held\.map/);
    assert.match(mainnet, /capLamports: CAP_LAMPORTS/);
  });
});
