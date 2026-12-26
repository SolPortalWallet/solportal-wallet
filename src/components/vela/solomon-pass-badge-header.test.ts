// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Solomon Pass PR1 (Joe 2026-12-25): badge lives top-right in the mainnet
// Home header beside SOLPORTAL, mainnet only. The in-card pill is gone from
// both twins and Practice carries no sample badge at all — a badge a wallet
// has not earned must never render as ownership, sample or otherwise.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const mainnetHome = read("./mainnet-home.tsx");
const practiceHome = read("./home.tsx");
const passView = read("./solomon-pass-view.tsx");

describe("Solomon Pass badge in the mainnet Home header only", () => {
  it("renders the badge in the header row, before the wallet card", () => {
    const header = mainnetHome.indexOf("engravedSerifTitle}>SolPortal</span>");
    const badge = mainnetHome.indexOf("<SolomonPassBadge");
    const card = mainnetHome.indexOf("<BalanceCard");
    assert.ok(header >= 0 && badge > header && badge < card, "badge is top-right beside SOLPORTAL, above the card");
    assert.match(mainnetHome, /<SolomonPassBadge bronzeStatus=\{bronzeStatus\} \/>/);
    // No pill shares this header: showNetworkPill is Practice-only, so the
    // full badge text is the only right-side element beside the title.
    assert.doesNotMatch(mainnetHome, /NetworkPill/);
  });

  it("removes the in-card pill from both twins, card network badge stays", () => {
    assert.match(mainnetHome, /badge=\{<CardNetworkBadge network="mainnet" \/>\}/);
    assert.match(practiceHome, /badge=\{<CardNetworkBadge network="demo" \/>\}/);
    assert.equal(mainnetHome.match(/<SolomonPassBadge/g)?.length, 1, "exactly one badge, in the header");
  });

  it("Practice has no Solomon Pass badge or sample anywhere on Home", () => {
    assert.doesNotMatch(practiceHome, /SolomonPassBadge/);
    assert.doesNotMatch(practiceHome, /SAMPLE|TIER 2 GOLD/);
  });

  it("badge is honest read-only state: no fake tier, no sample mode left to reuse", () => {
    assert.doesNotMatch(passView, /sample/i);
    assert.doesNotMatch(passView, /BRONZE BADGE|TIER 2 GOLD|COMING SOON/);
    assert.match(passView, /"SOLOMON PASS"/);
    // Home words say BRONZE STATUS only after activation (Joe 2026-12-25):
    // the label is prop-driven from a real badge-record read, default off.
    assert.match(passView, /bronzeStatus = false/);
    assert.match(passView, /bronzeStatus \? "BRONZE STATUS" : "SOLOMON PASS"/);
    assert.match(passView, /"Bronze Status active — open Solomon Pass" : "Solomon Pass — open Solomon Pass"/);
    assert.match(passView, /window\.location\.assign\("\/solomon-pass"\)/);
    assert.match(passView, /\bmin-h-11\b/, "tap target stays at least 44px");
    assert.match(passView, /data-testid="solomon-pass-badge"/);
  });
});
