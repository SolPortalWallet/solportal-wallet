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
// The web bottom drawer vs the Telegram Help/Settings branch, split at the conditional.
const webBottom = between('aria-label="Wallet and more"', 'title="Help"');
const telegramBottom = root.slice(root.indexOf('title="Help"'));

describe("Solana web More: top tool cards, then one drawer (Joe-approved still 2027-01-02)", () => {
  it("has no quick-action grid repeating the rows below it", () => {
    assert.doesNotMatch(root, /allActions|grid-cols-4|label: "(Buy|Stake|X-ray|Activity|Watch|Sites|Support|Learn)"/);
  });

  it("preserves every destination: web tiles once, shared doors once per surface", () => {
    for (const title of [
      "Wallet X-ray", "Token Check", "Solomon Pass", "Claim Links", "Incinerator for outside wallets",
      "Activity", "Collectibles", "Invite friends", "Watch a wallet", "GRAM tools", "Buy SOL",
      "SolPortal guide", "Report a problem", "Connected sites",
      "Reset demo for recording", "Erase demo wallet",
    ]) assert.equal(count(root, `title="${title}"`), 1, title);
    // Support/About/Recovery/Manage/Card/Practice exist on web (drawer) and in
    // Telegram (its exact Help/Settings groups) — one door per surface.
    for (const title of ["Support chat", "About SolPortal", "Recovery & security", "Manage wallets", "Card style", "Practice mode"])
      assert.equal(count(root, `title="${title}"`), 2, title);
    // The duplicate Stake row and the highlighted TON trio are gone from web;
    // TON titles remain only as Telegram's own cards.
    assert.equal(count(root, 'title="Stake"'), 0, "duplicate Stake row removed");
    for (const title of ["TON X-ray", "Jetton Check", "TON Collectibles"])
      assert.equal(count(webBottom, `title="${title}"`), 0, `${title} off web More`);
    assert.match(root, /<ProfileCard/);
    assert.match(root, /SOCIAL_LINKS\.map/);
    assert.ok(root.includes('href="/terms.html"') && root.includes('href="/privacy.html"'));
    for (const label of ["SolPortal on X", "SolPortal Telegram channel", "Open SolPortal in Telegram"])
      assert.equal(count(more, `label: "${label}"`), 1, label);
  });

  it("keeps the same handler or route for each destination", () => {
    for (const route of ["activity", "collectibles", "claim-links", "invite", "watch", "sites", "buy"])
      assert.equal(count(root, `setMore("${route}")`), 1, route);
    assert.equal(count(root, 'setMore("support")'), 2, "web tile + Telegram row");
    assert.equal(count(root, 'setMore("security")'), 2, "web SECURITY row + Telegram row");
    // Staking card is the one stake door in every web state (Joe 2027-01-02:
    // ungated after the duplicate row's removal exposed an empty slot);
    // no duplicate row.
    assert.equal(count(root, 'setMore("stake")'), 1, "one always-present staking card");
    assert.equal(count(root, 'setMore("giveaway-links")'), 2, "Practice + mainnet giveaway cards");
    for (const path of ["/solomon-pass", "/burn"])
      assert.equal(count(root, `window.location.assign("${path}")`), 1, path);
    assert.ok(root.includes("PRACTICE_XRAY") && root.includes("PRACTICE_TOKEN_CHECK_USDC"));
    assert.ok(root.includes("PRACTICE_TOKEN_CHECK_RISKY"), "risky-mint shortcut");
    assert.ok(!root.includes('title="Revenue"'), "Revenue row removed from Practice");
    assert.equal(count(root, "setLearn(true)"), 1);
    assert.equal(count(root, "setAbout(true)"), 2, "web tile + Telegram row");
    assert.equal(count(root, 'setSheet({ kind: "card-skin" })'), 2, "web half-tile + Telegram row");
    assert.equal(count(root, 'setSheet({ kind: "wallets" })'), 3, "profile Switch + web Manage + Telegram ternary");
    assert.equal(count(root, 'tapPracticeReset("erase")'), 1);
    assert.equal(count(root, 'tapPracticeReset("reset")'), 1);
  });

  it("orders Solana tools, WALLET & MORE 3x3, SECURITY, then Card style / Practice mode", () => {
    const order = ['aria-label="Solana tools"', 'aria-label="Wallet and more"', 'aria-label="Security"', 'title="Card style"', 'title="Practice mode"'];
    const at = order.map((x) => root.indexOf(x));
    assert.ok(at.every((x) => x >= 0), order.join(", "));
    assert.deepEqual([...at].sort((a, b) => a - b), at);
    const tools = between('aria-label="Solana tools"', 'aria-label="Wallet and more"');
    for (const t of ["Wallet X-ray", "Token Check", "Solomon Pass", "Claim Links", "Giveaway Links", "Staking", "Incinerator for outside wallets"])
      assert.ok(tools.includes(`title="${t}"`), t);
    assert.ok(!root.includes("Wallet Wrapped"), "Wrapped card replaced by Claim Links");
    assert.ok(tools.includes("Send SOL by DM — no address needed"));
    assert.ok(tools.includes('art="claim-links-emblem.svg"'), "straight centered envelope emblem (Option 1, 2026-12-26)");
    // The nine drawer tiles, exact still order and sublabels.
    const tiles = [
      'title="Activity" subtitle={onMainnet ? "Solscan" : "Practice"}',
      'title="Collectibles" subtitle="NFTs"',
      'title="Watch a wallet" subtitle="Any address"',
      'title="GRAM tools" subtitle="in Telegram"',
      'title="Buy SOL" subtitle={onMainnet ? "with Coinbase" : "Practice buy"}',
      'title="Support chat" subtitle="Chat the team"',
      'title="SolPortal guide" subtitle="Learn safely"',
      'title="Report a problem" subtitle="Nothing is sent"',
      'title="About SolPortal" subtitle={APP_VERSION} subtitleGold',
    ];
    const tileAt = tiles.map((x) => webBottom.indexOf(x));
    assert.ok(tileAt.every((x) => x >= 0), tiles.join(", "));
    assert.deepEqual([...tileAt].sort((a, b) => a - b), tileAt);
    assert.match(webBottom, /grid grid-cols-3 gap-2\.5/);
    assert.ok(webBottom.includes("one drawer · no hunting"));
    // SECURITY separate and heavier, exact rows/values.
    const security = between('aria-label="Security"', 'title="Card style"');
    assert.ok(security.includes("separate, on purpose"));
    for (const t of ["Recovery & security", "Connected sites", "Manage wallets"])
      assert.ok(security.includes(`title="${t}"`), t);
    assert.ok(security.includes('subtitle={onMainnet ? "Ends when you close a site" : "Permissions granted in Explore"}'));
    assert.ok(security.includes('value={onMainnet ? "None" : connected.length || "None"}'));
    assert.ok(security.includes("value={accounts.length || undefined}"));
    assert.ok(security.includes('subtitle="Switch, add, rename, or remove"'));
  });

  it("GRAM tools is one quiet door to the existing Telegram bot; TON routes stay", () => {
    assert.match(more, /const TELEGRAM_BOT_URL = "https:\/\/t\.me\/SolPortalWalletbot";/);
    assert.ok(webBottom.includes("href={TELEGRAM_BOT_URL}"), "GRAM tile href");
    assert.equal(count(more, "url: TELEGRAM_BOT_URL"), 1, "social link shares the constant");
    for (const path of ["/ton-xray", "/jetton-check", "/ton-nfts"])
      assert.ok(!webBottom.includes(`window.location.assign("${path}")`), path);
    for (const route of ["ton-xray", "jetton-check", "ton-nfts"])
      assert.ok(readFileSync(new URL(`../../routes/${route}.tsx`, import.meta.url), "utf8").length > 0, route);
    assert.ok(root.includes("openTonPage"), "Telegram TON doors unchanged");
  });

  it("keeps every visibility, network and wallet-state gate that still applies", () => {
    for (const gate of [
      "show.xray && !telegram", "show.tokenCheck && !telegram", "show.solomonPass && !telegram",
      "show.externalIncinerator", "show.invite && referralLinksEnabled()",
      "mainnetVault && show.practiceMode",
      "wallet && !onMainnet && !telegram",
      "wallet?.phrase",
    ]) assert.ok(root.includes(gate), gate);
    assert.match(root, /\{!telegram && \(show\.xray \|\| show\.tokenCheck/);
    // Practice subtitles never borrow the mainnet still's claims.
    assert.ok(webBottom.includes('onMainnet ? "Solscan" : "Practice"'));
    assert.ok(webBottom.includes('onMainnet ? "with Coinbase" : "Practice buy"'));
    assert.ok(webBottom.includes('value={practice ? "On · simulated funds" : "Off"}'));
  });

  it("leaves Telegram More unchanged: TON cards, one Solana entry, default rows", () => {
    assert.match(root, /\{telegram && show\.assetsEntry \? \([\s\S]*?title="Also in your wallet">[\s\S]*?title="Tools for Solana"/);
    assert.equal(count(root, "emphasis={!telegram}"), 2); // Telegram Help / Settings groups
    assert.doesNotMatch(root, /title="Also in your wallet" emphasis/);
    for (const t of ["Support chat", "About SolPortal", "Recovery & security", "Manage wallets", "Card style", "Practice mode"])
      assert.ok(telegramBottom.includes(`title="${t}"`), t);
    assert.ok(!telegramBottom.includes('title="SolPortal guide"'), "guide stays web-only");
    assert.ok(telegramBottom.includes('subtitle="Help bot and contact the team"'));
    assert.ok(telegramBottom.includes('subtitle={telegram ? "Switch or add a wallet" : "Switch, add, rename, or remove"}'));
    assert.match(ui, /emphasis = false/);
    assert.match(ui, /"truncate text-muted"/);
    assert.match(ui, /"leading-snug font-medium text-fg\/70"/);
    assert.match(ui, /createContext\(false\)/);
  });

  it("mirrors TON More: skinned profile and engraved Solana cards, emblems never stretched", () => {
    assert.equal(root.match(/\bskinned\n/g)?.length, 2);
    assert.match(root, /grid grid-cols-2 gap-3[\s\S]*?SolanaToolCard/);
    const card = more.slice(more.indexOf("function SolanaToolCard"), more.indexOf("function TonToolCard"));
    assert.match(card, /min-h-52/);
    assert.doesNotMatch(card, /aspect-\[5\/6\]/);
    assert.match(card, /size-\[4\.5rem\]/);
    assert.match(card, /image\.failed/);
    assert.match(card, /col-span-2/);
    for (const art of ["xray-dragon.svg", "tokencheck.webp", "incinerator.webp"])
      assert.ok(readFileSync(new URL(`../../../public/more-art/${art}`, import.meta.url)).length > 0, art);
  });

  it("adds no fetch, tracking or storage to More root", () => {
    assert.doesNotMatch(root, /\bfetch\(|localStorage|sessionStorage|analytics|track\(/);
  });
});
