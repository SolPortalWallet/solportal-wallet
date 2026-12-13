// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const more = readFileSync(new URL("../../components/vela/more-view.tsx", import.meta.url), "utf8");
const ui = readFileSync(new URL("../../components/vela/more-ui.tsx", import.meta.url), "utf8");
// MoreRoot only: sub-pages below it legitimately repeat routes and fetch their own data.
const root = more.slice(more.indexOf("function MoreRoot()"), more.indexOf("function TonToolCard"));
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const between = (from: string, to: string) => root.slice(root.indexOf(from), root.indexOf(to, root.indexOf(from)));

describe("Solana web More lists each destination once, by job", () => {
  it("has no quick-action grid repeating the rows below it", () => {
    assert.doesNotMatch(root, /allActions|grid-cols-4|label: "(Buy|Stake|X-ray|Activity|Watch|Sites|Support|Learn)"/);
  });

  it("preserves every web row exactly once", () => {
    for (const title of [
      "Wallet X-ray", "Token Check", "Survival Radar", "Wallet Wrapped 2026", "Incinerator for Phantom & Solflare",
      "Activity", "Collectibles", "Claim links", "Invite friends", "Watch a wallet", "Connected sites",
      "Stake", "Buy crypto", "Support chat", "SolPortal guide", "Flight manual", "About SolPortal",
      "Recovery & security", "Manage wallets", "Card style", "Practice mode (test SOL)", "Revenue", "Erase demo wallet",
    ]) assert.equal(count(root, `title="${title}"`), 1, title);
    // Profile card, socials and legal links stay.
    assert.match(root, /<ProfileCard/);
    assert.match(root, /SOCIAL_LINKS\.map/);
    assert.ok(root.includes('href="/terms.html"') && root.includes('href="/privacy.html"'));
    for (const label of ["SolPortal on X", "SolPortal Telegram channel", "Open SolPortal in Telegram"])
      assert.equal(count(more, `label: "${label}"`), 1, label);
  });

  it("keeps the same handler or route, once, for each moved destination", () => {
    for (const route of ["activity", "collectibles", "claim-links", "invite", "watch", "sites", "stake", "buy", "support", "blueprint", "security", "revenue"])
      assert.equal(count(root, `setMore("${route}")`), 1, route);
    for (const path of ["/xray", "/token-check", "/survival-radar", "/wrapped", "/burn"])
      assert.equal(count(root, `window.location.assign("${path}")`), 1, path);
    assert.equal(count(root, "setLearn(true)"), 1);
    assert.equal(count(root, "setAbout(true)"), 1);
    assert.equal(count(root, 'setSheet({ kind: "card-skin" })'), 1);
    assert.equal(count(root, "onClick={resetWallet}"), 1);
  });

  it("groups Tools, Wallet, Earn & Buy, Help, then Settings & security", () => {
    const order = ['title="Tools" emphasis', 'title="Wallet" emphasis', 'title="Earn & Buy" emphasis', 'title="Help"', 'title="Settings & security"'];
    const at = order.map((x) => root.indexOf(x));
    assert.ok(at.every((x) => x >= 0), order.join(", "));
    assert.deepEqual([...at].sort((a, b) => a - b), at);
    const tools = between('title="Tools"', 'title="Wallet"');
    for (const t of ["Wallet X-ray", "Token Check", "Survival Radar", "Wallet Wrapped 2026", "Incinerator for Phantom & Solflare"])
      assert.ok(tools.includes(`title="${t}"`), t);
    const wallet = between('title="Wallet"', 'title="Earn & Buy"');
    for (const t of ["Activity", "Collectibles", "Claim links", "Invite friends", "Watch a wallet", "Connected sites"])
      assert.ok(wallet.includes(`title="${t}"`), t);
    // Practice mode is a setting, not help.
    assert.ok(!between('title="Help"', 'title="Settings & security"').includes("Practice mode"));
    assert.ok(between('title="Settings & security"', 'title="Owner"').includes("Practice mode"));
  });

  it("keeps every visibility, network and wallet-state gate", () => {
    for (const gate of [
      "show.xray && !telegram", "show.tokenCheck && !telegram", "show.survivalRadar && !telegram",
      "show.externalIncinerator", "show.dappConnections", "show.invite && referralLinksEnabled()",
      "!telegram && (show.solanaStake || show.buy)", "mainnetVault && show.practiceMode",
      "onMainnet || telegram ? null", "wallet && !onMainnet && !telegram",
      "claimLinksMainnetEnabled()", 'buyNetwork === "mainnet" ? "Coming soon"',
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

  it("adds no fetch, tracking or storage to More root", () => {
    assert.doesNotMatch(root, /\bfetch\(|localStorage|sessionStorage|analytics|track\(/);
  });
});
