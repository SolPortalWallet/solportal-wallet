// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const more = readFileSync(new URL("../../components/vela/more-view.tsx", import.meta.url), "utf8");
const ui = readFileSync(new URL("../../components/vela/more-ui.tsx", import.meta.url), "utf8");
// MoreRoot only: sub-pages below it legitimately repeat routes and fetch their own data.
const root = more.slice(more.indexOf("function MoreRoot()"), more.indexOf("function SolanaToolCard"));
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const between = (from: string, to: string) => root.slice(root.indexOf(from), root.indexOf(to, root.indexOf(from)));

describe("Solana web More lists each destination once, by job", () => {
  it("has no quick-action grid repeating the rows below it", () => {
    assert.doesNotMatch(root, /allActions|grid-cols-4|label: "(Buy|Stake|X-ray|Activity|Watch|Sites|Support|Learn)"/);
  });

  it("preserves every web row exactly once", () => {
    for (const title of [
      "Wallet X-ray", "Token Check", "Solomon Pass", "Claim Links", "Incinerator for Phantom & Solflare",
      "Activity", "Collectibles", "Invite friends", "Watch a wallet", "Connected sites",
      "Stake", "Support chat", "SolPortal guide", "About SolPortal",
      "Recovery & security", "Manage wallets", "Card style", "Practice mode", "Reset demo for recording", "Erase demo wallet",
    ]) assert.equal(count(root, `title="${title}"`), 1, title);
    // Buy row title is network-conditional: Coinbase on mainnet, Buy crypto in Practice.
    assert.equal(count(root, 'title={buyNetwork === "mainnet" ? "Buy SOL with Coinbase" : "Buy crypto"}'), 1, "Buy row");
    // Profile card, socials and legal links stay.
    assert.match(root, /<ProfileCard/);
    assert.match(root, /SOCIAL_LINKS\.map/);
    assert.ok(root.includes('href="/terms.html"') && root.includes('href="/privacy.html"'));
    for (const label of ["SolPortal on X", "SolPortal Telegram channel", "Open SolPortal in Telegram"])
      assert.equal(count(more, `label: "${label}"`), 1, label);
  });

  it("keeps the same handler or route, once, for each moved destination", () => {
    for (const route of ["activity", "collectibles", "claim-links", "invite", "watch", "sites", "buy", "support", "security"])
      assert.equal(count(root, `setMore("${route}")`), 1, route);
    // Joe 2026-12-22: Staking cards fill the Practice and mainnet grid
    // spots beside Giveaway Links, and the Earn & Buy Stake row stays —
    // three doors, one existing destination (see staking-card.test.ts and
    // giveaway-mainnet-cards.test.ts for the card gates).
    assert.equal(count(root, 'setMore("stake")'), 3, "Practice + mainnet staking cards + Earn & Buy row");
    assert.equal(count(root, 'setMore("giveaway-links")'), 2, "Practice + mainnet giveaway cards");
    for (const path of ["/solomon-pass", "/burn"])
      assert.equal(count(root, `window.location.assign("${path}")`), 1, path);
    // Practice sends X-ray/Token Check through the practice return hrefs.
    assert.ok(root.includes("PRACTICE_XRAY") && root.includes("PRACTICE_TOKEN_CHECK_USDC"));
    assert.ok(root.includes("PRACTICE_TOKEN_CHECK_RISKY"), "risky-mint shortcut");
    assert.ok(!root.includes('title="Revenue"'), "Revenue row removed from Practice");
    assert.equal(count(root, "setLearn(true)"), 1);
    assert.equal(count(root, "setAbout(true)"), 1);
    assert.equal(count(root, 'setSheet({ kind: "card-skin" })'), 1);
    // Destructive Practice rows go through the two-tap guard, once each.
    assert.equal(count(root, 'tapPracticeReset("erase")'), 1);
    assert.equal(count(root, 'tapPracticeReset("reset")'), 1);
  });

  it("groups Solana tool cards, Wallet, Earn & Buy, Tools for TON, Help, then Settings & security", () => {
    const order = ['aria-label="Solana tools"', 'title="Wallet" emphasis', 'title="Earn & Buy" emphasis', 'title="Tools for TON" emphasis', 'title="Help"', 'title="Settings & security"'];
    const at = order.map((x) => root.indexOf(x));
    assert.ok(at.every((x) => x >= 0), order.join(", "));
    assert.deepEqual([...at].sort((a, b) => a - b), at);
    const tools = between('aria-label="Solana tools"', 'title="Wallet"');
    for (const t of ["Wallet X-ray", "Token Check", "Solomon Pass", "Claim Links", "Incinerator for Phantom & Solflare"])
      assert.ok(tools.includes(`title="${t}"`), t);
    assert.ok(!root.includes("Wallet Wrapped"), "Wrapped card replaced by Claim Links");
    assert.ok(tools.includes("Send SOL by DM — no address needed"));
    assert.ok(tools.includes('art="claim-links-emblem.svg"'), "straight centered envelope emblem (Option 1, 2026-12-26)");
    const wallet = between('title="Wallet"', 'title="Earn & Buy"');
    for (const t of ["Activity", "Collectibles", "Invite friends", "Watch a wallet", "Connected sites"])
      assert.ok(wallet.includes(`title="${t}"`), t);
    // Practice mode is a setting, not help.
    assert.ok(!between('title="Help"', 'title="Settings & security"').includes("Practice mode"));
    assert.ok(root.slice(root.indexOf('title="Settings & security"')).includes("Practice mode"));
  });

  it("keeps every visibility, network and wallet-state gate", () => {
    for (const gate of [
      "show.xray && !telegram", "show.tokenCheck && !telegram", "show.solomonPass && !telegram",
      "show.externalIncinerator", "show.dappConnections", "show.invite && referralLinksEnabled()",
      "!telegram && (show.solanaStake || show.buy)", "mainnetVault && show.practiceMode",
      "wallet && !onMainnet && !telegram",
      'title={buyNetwork === "mainnet" ? "Buy SOL with Coinbase" : "Buy crypto"}',
      'buyNetwork === "mainnet" ? "Pick an amount, continue to Coinbase checkout" : "Practice — Coinbase card buy live only on mainnet"',
      "watching ? \"NFTs in the watched wallet\"", "wallet?.phrase",
    ]) assert.ok(root.includes(gate), gate);
    // No empty web group can render if a flag is ever turned off.
    assert.match(root, /\{!telegram && \(show\.xray \|\| show\.tokenCheck/);
    assert.match(root, /\{!telegram && \(show\.solanaExtras \|\| show\.dappConnections/);
  });

  it("leaves Telegram More unchanged: TON cards, one Solana entry, default rows", () => {
    assert.match(root, /\{telegram && show\.assetsEntry \? \([\s\S]*?title="Also in your wallet">[\s\S]*?title="Tools for Solana"/);
    assert.equal(count(root, "emphasis={!telegram}"), 2); // shared Help / Settings groups
    assert.doesNotMatch(root, /title="Also in your wallet" emphasis/);
    // Default (Telegram) rows keep their exact classes; only web emphasis wraps subtitles,
    // so "Mainnet connections end when you close a site" is no longer cut off on a phone.
    assert.match(ui, /emphasis = false/);
    assert.match(ui, /"truncate text-muted"/);
    assert.match(ui, /"leading-snug font-medium text-fg\/70"/);
    assert.match(ui, /createContext\(false\)/);
  });

  it("mirrors TON More: skinned profile and engraved Solana cards, emblems never stretched", () => {
    assert.equal(root.match(/\bskinned\n/g)?.length, 2);
    assert.match(root, /grid grid-cols-2 gap-3[\s\S]*?SolanaToolCard/);
    const card = more.slice(more.indexOf("function SolanaToolCard"), more.indexOf("function TonToolCard"));
    assert.match(card, /min-h-52/); // grows: 320px/enlarged text never clips
    assert.doesNotMatch(card, /aspect-\[5\/6\]/);
    assert.match(card, /size-\[4\.5rem\]/); // 128/192px emblems at emblem size
    assert.match(card, /image\.failed/);
    assert.match(card, /col-span-2/); // long Incinerator title gets the wide card
    for (const art of ["xray-dragon.svg", "tokencheck.webp", "incinerator.webp"])
      assert.ok(readFileSync(new URL(`../../../public/more-art/${art}`, import.meta.url)).length > 0, art);
  });

  it("puts only the existing read-only TON routes secondary on web", () => {
    const ton = between('title="Tools for TON"', 'title="Help"');
    for (const t of ["TON X-ray", "Jetton Check", "TON Collectibles"]) assert.ok(ton.includes(`title="${t}"`), t);
    assert.ok(ton.includes("Gift Check, read-only"));
    assert.match(root, /\{!telegram && \(show\.tonXray \|\| show\.jettonCheck \|\| show\.tonNfts\) \? \(/);
    // No contacts (Telegram-only route), Connect, signing or marketplace on web.
    assert.doesNotMatch(ton, /TON contacts|ton-connect|TON Connect|marketplace|\bsigning\b/i);
    // Bare routes on web: Practice/watch never hands over a real TON address.
    for (const path of ["/ton-xray", "/jetton-check", "/ton-nfts"])
      assert.ok(ton.includes(`window.location.assign("${path}")`), path);
    assert.doesNotMatch(ton, /openTonPage/);
    for (const route of ["ton-xray", "jetton-check", "ton-nfts"])
      assert.ok(readFileSync(new URL(`../../routes/${route}.tsx`, import.meta.url), "utf8").length > 0, route);
  });

  it("adds no fetch, tracking or storage to More root", () => {
    assert.doesNotMatch(root, /\bfetch\(|localStorage|sessionStorage|analytics|track\(/);
  });
});
