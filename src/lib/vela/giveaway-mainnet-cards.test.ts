// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet More cards (Joe 2026-12-22 "Add mainnet cards"): mainnet
 * Solana Tools grid matches the 6-card Practice grid — Giveaway Links
 * and Staking included, Incinerator wide below, no empty hole.
 * Wrong-room guards both directions; Telegram stays shut.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { isPlaygroundOnlyRoute, moreRouteView } from "./network.ts";
import { moreRouteAllowed } from "../telegram/mode.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const moreView = read("../../components/vela/more-view.tsx");

describe("mainnet More cards", () => {
  it("grid order: X-ray, Token Check, Solomon Pass, Claim, Giveaway, Staking, Incinerator wide", () => {
    const grid = moreView.slice(moreView.indexOf('aria-label="Solana tools"'));
    const titles = ["Wallet X-ray", "Token Check", "Solomon Pass", "Claim Links", "Giveaway Links", "Staking", "Incinerator for Phantom & Solflare"];
    const positions = titles.map((title) => grid.indexOf(`title="${title}"`));
    assert.ok(positions.every((pos) => pos >= 0), "every card present");
    const sorted = [...positions].sort((a, b) => a - b);
    assert.deepEqual(positions, sorted, "cards in Joe's grid order");
    assert.match(moreView, /<SolanaToolCard wide art="incinerator\.webp"/);
  });

  it("mainnet Giveaway card: mainnet-gated, honest copy, existing art/route, Practice card exact", () => {
    assert.match(
      moreView,
      /ready && onMainnet \? <SolanaToolCard art="giveaway\.svg" icon=\{Gift\} title="Giveaway Links" subtitle="Seal a SOL prize when live, fee 0" onClick=\{\(\) => setMore\("giveaway-links"\)\} \/> : null\}/,
    );
    assert.match(
      moreView,
      /ready && !onMainnet \? <SolanaToolCard art="giveaway\.svg" icon=\{Gift\} title="Giveaway Links" subtitle="Practice: seal a practice prize, fee 0" onClick=\{\(\) => setMore\("giveaway-links"\)\} \/> : null\}/,
    );
    // Two doors (Practice + mainnet), one route, page chosen by network.
    assert.equal(moreView.split('setMore("giveaway-links")').length - 1, 2);
  });

  it("mainnet Staking card: vault-gated, honest mainnet copy, existing destination, Practice exact", () => {
    assert.match(
      moreView,
      /ready && onMainnet && show\.solanaStake && mainnetVault \? <SolanaToolCard art="stake-emblem\.svg" icon=\{Layers\} title="Staking" subtitle="Stake SOL: JitoSOL, mSOL, JupSOL" onClick=\{\(\) => setMore\("stake"\)\} \/> : null\}/,
    );
    assert.match(
      moreView,
      /ready && !onMainnet && show\.solanaStake && wallet \? <SolanaToolCard art="stake-emblem\.svg" icon=\{Layers\} title="Staking" subtitle="Practice: simulated SOL staking" onClick=\{\(\) => setMore\("stake"\)\} \/> : null\}/,
    );
    assert.doesNotMatch(moreView, /title="Staking" subtitle="[^"]*(yield|APY|earn \d)/i, "no yield promise");
  });

  it("wrong-room impossible: giveaway page follows resolved network, Telegram shut", () => {
    assert.equal(moreRouteView("giveaway-links", { network: "mainnet", hasPlayground: true, vaultExists: true }), "mainnet");
    assert.equal(moreRouteView("giveaway-links", { network: "mainnet", hasPlayground: false, vaultExists: false }), "mainnet");
    assert.equal(moreRouteView("giveaway-links", { network: "sandbox", hasPlayground: true, vaultExists: true }), "open");
    // Sandbox + vault + no Playground wallet: create prompt, never mainnet sender.
    assert.equal(moreRouteView("giveaway-links", { network: "sandbox", hasPlayground: false, vaultExists: true }), "create-playground");
    assert.equal(isPlaygroundOnlyRoute("giveaway-links", "mainnet"), false);
    assert.equal(isPlaygroundOnlyRoute("giveaway-links", "sandbox"), true);
    assert.equal(moreRouteAllowed("giveaway-links", true), false, "Telegram untouched");
    // Stake dual route unchanged.
    assert.equal(moreRouteView("stake", { network: "mainnet", hasPlayground: false, vaultExists: true }), "mainnet");
    assert.equal(moreRouteView("stake", { network: "sandbox", hasPlayground: true, vaultExists: true }), "open");
  });

  it("mainnet sender page is status-gated and honest while flag-off", () => {
    const sender = read("../../components/vela/giveaway-mainnet-sender.tsx");
    assert.match(sender, /\/api\/giveaway\/status/);
    assert.match(sender, /Mainnet giveaways are not live yet/);
    assert.match(sender, /Nothing can be sealed or signed here yet/);
    assert.match(sender, /SolPortal fee: 0|fee 0/);
    assert.doesNotMatch(sender, /non-custodial|audited|safe|risk-free/i);
    assert.doesNotMatch(sender, /counsel|New Jersey/i);
  });

  it("entry page honest mainnet copy, no phrase ask, follow ask-only", () => {
    const entry = read("../../components/vela/giveaway-mainnet-entry.tsx");
    assert.match(entry, /Winner gets the full prize and pays \$0/);
    assert.match(entry, /Never enter a recovery phrase/);
    assert.match(entry, /GIVEAWAY_FOLLOW_ASK/);
    assert.doesNotMatch(entry, /Practice only|no real prize/);
    assert.doesNotMatch(entry, /counsel|New Jersey/i);
  });
});

describe("giveaway entry CSP", () => {
  it("Turnstile CSP widens only for the exact giveaway entry path while enabled", () => {
  const server = readFileSync(new URL("../../server.ts", import.meta.url), "utf8");
  assert.match(server, /\/\^\\\/giveaway\\\/\[A-Za-z0-9_-\]\{32\}\$\//);
  assert.match(server, /giveawayMainnetEnabled\(process\.env/);
  assert.match(server, /DROP_TEST_TURNSTILE_SITE_KEY/);
});
});

describe("fix round guards", () => {
  it("mainnet card subtitle does not imply sealable while flag-off; emblem is giveaway.svg", () => {
    const more = readFileSync(new URL("../../components/vela/more-view.tsx", import.meta.url), "utf8");
    assert.match(more, /art="giveaway\.svg"[^>]*title="Giveaway Links" subtitle="Seal a SOL prize when live, fee 0"/);
    assert.doesNotMatch(more, /title="Giveaway Links" subtitle="Seal a SOL prize for your post/);
  });
  it("sender: no Turnstile in wallet document, default 0.001, pending seal persisted + resumed", () => {
    const sender = readFileSync(new URL("../../components/vela/giveaway-mainnet-sender.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(sender, /GiveawayTurnstile|giveaway-seal/);
    assert.match(sender, /useState\("0\.001"\)/);
    assert.match(sender, /sp-giveaway-pending-v1/);
    assert.match(sender, /loadPending\(\)/);
    assert.match(sender, /signature: storedSignature/);
  });
  it("sender entries-open: long poll, retryable errors surfaced, pending replaces form, sealed persists", () => {
    const sender = readFileSync(new URL("../../components/vela/giveaway-mainnet-sender.tsx", import.meta.url), "utf8");
    // Poll runs to intent expiry + rescue grace with backoff, not 8x2s.
    assert.match(sender, /pollFundUntilOpen/);
    assert.match(sender, /tx-not-confirmed.*rate-limited.*unavailable/s);
    assert.doesNotMatch(sender, /attempt < 8/);
    // Resume failure is shown in plain words with the error code, never silent.
    assert.match(sender, /setResumeError/);
    // Pending seal replaces the seal form (no double-seal trap) and shows the link.
    assert.match(sender, /pending \? \(/);
    assert.match(sender, /pending\.entryUrl/);
    // Sealed links survive reload: list storage (cap 2) with v1 migration,
    // sealing a second drop never clobbers the first stored link.
    assert.match(sender, /sp-giveaway-live-v2/);
    assert.match(sender, /sp-giveaway-live-v1/);
    assert.match(sender, /loadSealedList\(\)/);
    assert.match(sender, /upsertSealed/);
    assert.match(sender, /Seal another giveaway/);
    assert.match(sender, /Only two run at a time/);
    assert.doesNotMatch(sender, /Only one runs at a time/);
  });
  it("entry: claim/reissue visible to opened/revealed returners without token", () => {
    const entry = readFileSync(new URL("../../components/vela/giveaway-mainnet-entry.tsx", import.meta.url), "utf8");
    assert.match(entry, /snapshot\.state === "opened" \|\| snapshot\.state === "revealed"/);
    assert.doesNotMatch(entry, /snapshot\.state === "opened" && hasClaimToken/);
  });
});
