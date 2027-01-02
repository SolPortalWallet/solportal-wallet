// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Staking card fills the empty Practice More > Solana Tools spot right of
 * Giveaway Links (Joe 2026-12-22 screenshot: "Add staking to the empty
 * spot"). Mainnet card added 2026-12-22 (Joe "Add mainnet cards") beside
 * the mainnet Giveaway Links card, honest mainnet copy.
 * Layers icon and "stake" destination; emblem swapped to the engraved
 * coin-stack Option 1 art 2026-12-26 (more-emblems.test.ts).
 * The duplicate Earn & Buy Stake row was removed 2027-01-02 (Joe-approved
 * More bottom still): the Staking card is the one door. That exposed the
 * card's ready + wallet/mainnetVault gating (Joe 2027-01-02 Demo More
 * screenshot: "You got rid of staking on main screen too" — empty slot):
 * demo without a Playground wallet, watch-only, and not-yet-ready states
 * lost the door entirely. The card is now always present on web More; its
 * subtitle follows the actual tap destination (moreRouteView), never just
 * the network pick, so sandbox + Mainnet Wallet + no Playground wallet —
 * which routes to the real MainnetStakePage — never wears Practice copy
 * (the wrong-room Low from PR #458), and Practice copy still promises no
 * yield. Telegram More keeps its TON-first root untouched.
 */
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { describe, it } from "node:test";
import { moreRouteView } from "./network.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const moreView = read("../../components/vela/more-view.tsx");
const root = moreView.slice(moreView.indexOf("function MoreRoot()"), moreView.indexOf("function SolanaToolCard"));
const tools = root.slice(root.indexOf('aria-label="Solana tools"'), root.indexOf('aria-label="Wallet and more"'));
const telegramTools = root.slice(root.indexOf('aria-label="TON tools"'), root.indexOf('aria-label="Solana tools"'));

describe("staking card in the empty Practice More spot", () => {
  it("is always on web More: one card, not gated on ready/wallet/mainnetVault", () => {
    assert.match(
      tools,
      /\{show\.solanaStake \? <SolanaToolCard art="stake-emblem\.svg" icon=\{Layers\} title="Staking" subtitle=\{stakeIsMainnet \? "Stake SOL: JitoSOL, mSOL, JupSOL" : "Practice: simulated SOL staking"\} onClick=\{\(\) => setMore\("stake"\)\} \/> : null\}/,
    );
    assert.doesNotMatch(tools, /ready && [^\n]*title="Staking"/, "card never waits on the vault read");
    assert.doesNotMatch(tools, /(wallet|mainnetVault) \? <SolanaToolCard[^>]*title="Staking"/, "card never waits on a wallet");
    assert.equal(root.split('title="Staking"').length - 1, 1, "one Staking card, every web state");
    assert.equal(root.split('setMore("stake")').length - 1, 1, "one stake door");
    // The section itself must not hide the card when only staking is visible.
    assert.match(root, /\{!telegram && \(show\.xray \|\| show\.tokenCheck \|\| show\.solomonPass \|\| show\.solanaExtras \|\| show\.solanaStake \|\| show\.externalIncinerator\) \? \(/);
    const giveawayAt = tools.indexOf('title="Giveaway Links"');
    const stakingAt = tools.indexOf('title="Staking"');
    const incineratorAt = tools.indexOf('title="Incinerator for outside wallets"');
    assert.ok(giveawayAt >= 0 && stakingAt > giveawayAt, "Staking sits right of Giveaway Links");
    assert.ok(incineratorAt > stakingAt, "wide Incinerator card stays below the filled row");
  });

  it("subtitle follows the tap destination, so Practice copy never fronts real staking", () => {
    assert.match(
      root,
      /const stakeIsMainnet = moreRouteView\("stake", \{ network: buyNetwork, hasPlayground: Boolean\(wallet \|\| watchAddress\), vaultExists: Boolean\(mainnetVault\) \}\) === "mainnet";/,
    );
    // Demo with no Playground wallet: create prompt, Practice copy is honest.
    assert.equal(moreRouteView("stake", { network: "sandbox", hasPlayground: false, vaultExists: false }), "create-playground");
    // Sandbox pick + Mainnet Wallet + no Playground: real page, mainnet copy.
    assert.equal(moreRouteView("stake", { network: "sandbox", hasPlayground: false, vaultExists: true }), "mainnet");
    // Mainnet: real page. Practice with a Playground wallet: simulated page.
    assert.equal(moreRouteView("stake", { network: "mainnet", hasPlayground: false, vaultExists: true }), "mainnet");
    assert.equal(moreRouteView("stake", { network: "sandbox", hasPlayground: true, vaultExists: true }), "open");
    assert.equal(moreRouteView("stake", { network: "sandbox", hasPlayground: true, vaultExists: false }), "open");
  });

  it("has no duplicate Stake row; GRAM tile and the stake destinations stay", () => {
    assert.doesNotMatch(root, /title="Stake"/, "duplicate bottom Stake row stays gone");
    assert.ok(root.includes('title="GRAM tools" subtitle="in Telegram"'), "GRAM tools tile stays");
    assert.match(moreView, /if \(more === "stake"\) return <StakePage \/>;/);
    assert.match(moreView, /more === "stake" \? MainnetStakePage/);
  });

  it("leaves Telegram More unchanged: no Staking card in the TON tools grid", () => {
    assert.ok(telegramTools.includes('title="TON X-ray"'), "Telegram TON cards stay");
    assert.ok(!telegramTools.includes('title="Staking"'), "Staking card is web-only");
    assert.match(root, /\{telegram && show\.assetsEntry \? \([\s\S]*?title="Tools for Solana"/);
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
