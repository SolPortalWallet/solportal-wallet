// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync, statSync } from "node:fs";
import assert from "node:assert/strict";

const more = readFileSync(new URL("../../components/vela/more-view.tsx", import.meta.url), "utf8");
const assets = readFileSync(new URL("../../components/vela/telegram-assets.tsx", import.meta.url), "utf8");
// MoreRoot only: sub-pages below it legitimately fetch their own data.
const root = more.slice(more.indexOf("function MoreRoot()"), more.indexOf("function SolanaToolCard"));

describe("Telegram More is TON-first, with each destination once", () => {
  it("leads with the four real TON cards, before the secondary Solana entry", () => {
    const order = ["TON tools", 'title="TON X-ray"', 'title="Jetton Check"', 'title="TON Collectibles"', 'title="TON contacts"', 'title="Tools for Solana"'];
    const at = order.map((x) => root.indexOf(x));
    assert.ok(at.every((x) => x >= 0), order.join(", "));
    assert.deepEqual([...at].sort((a, b) => a - b), at);
    // Web now repeats the three read-only TON tools secondary in its own
    // section, so count the Telegram root slice, not the whole file root.
    const telegramRoot = root.slice(root.indexOf('aria-label="TON tools"'), root.indexOf('aria-label="Solana tools"'));
    for (const title of ["TON X-ray", "Jetton Check", "TON Collectibles", "TON contacts", "Tools for Solana"])
      assert.equal(telegramRoot.match(new RegExp(`title="${title}"`, "g"))?.length, 1, title);
    // The old quick-action duplicates are gone on both surfaces: TON cards in Telegram, rows on web.
    assert.doesNotMatch(root, /label: "Tools for Solana"|allActions|grid-cols-4/);
    assert.match(root, /\{telegram \? \([\s\S]*?aria-label="TON tools"[\s\S]*?\) : null\}/);
  });

  it("keeps Solana stake, X-ray, Token Check and Radar inside Tools for Solana, not the TON root", () => {
    assert.match(root, /show\.xray && !telegram/);
    assert.match(root, /show\.tokenCheck && !telegram/);
    // Web bottom is the WALLET & MORE drawer (2027-01-02): no Stake row, one GRAM tile.
    assert.match(root, /aria-label="Wallet and more"/);
    assert.doesNotMatch(root, /title="Stake"/);
    for (const title of ["Stake SOL", "Wallet X-ray", "Token Check", "Solomon Pass", "Mainnet Wallet", "SOL → GRAM"])
      assert.match(assets, new RegExp(`title="${title}"`), title);
  });

  it("preserves support, security, wallets, card style, about and legal links", () => {
    for (const needle of ['title="Support chat"', 'title="Recovery & security"', 'title="Manage wallets"', 'title="Card style"', 'title="About SolPortal"', "/terms.html", "/privacy.html"])
      assert.ok(root.includes(needle), needle);
  });

  it("labels the profile address honestly and handles private-key wallets", () => {
    assert.match(root, /addressLabel=\{telegram \? "Solana" : undefined\}/);
    assert.match(root, /mainnetVault\.kind === "mnemonic" \? "TON wallet in Telegram" : "Private-key wallet · no TON address"/);
    // Locked / no-phrase taps open the read-only page with no address.
    assert.match(root, /m\?\.kind === "ok" \? `\$\{path\}\?address=\$\{encodeURIComponent\(m\.addresses\.ton\)\}/);
  });

  it("adds no fetch, tracking or storage to More root", () => {
    assert.doesNotMatch(root, /\bfetch\(|localStorage|sessionStorage|analytics|track\(/);
    // Key-handling code is dynamic and tap-only, never a startup import.
    assert.doesNotMatch(more, /^import .*lib\/vela\/mainnet"/m);
  });

  it("uses the four approved full-card scenes, decoration only, with a soft fallback", () => {
    for (const art of ["ton-xray-card.svg", "jetton-check-card.svg", "ton-collectibles-card.svg", "ton-contacts-card.svg"]) {
      assert.ok(root.includes(`art="${art}"`), art);
      const file = new URL(`../../../public/more-art/${art}`, import.meta.url);
      const svg = readFileSync(file, "utf8");
      assert.match(svg, /^<svg[^>]*width="640" height="640"/);
      assert.match(svg, /data:image\/webp;base64,/);
      assert.ok(statSync(file).size < 120_000, `${art} stays phone-sized`);
      assert.doesNotMatch(svg, /<text|<script|href="http/);
    }
    const card = more.slice(more.indexOf("function TonToolCard"), more.indexOf("function ProfileCard"));
    assert.match(card, /aspect-\[5\/6\]/); // fixed box: no layout shift
    assert.match(card, /alt=""[\s\S]*?loading="lazy"/);
    assert.match(card, /image\.failed/); // plain icon, same tap, if art cannot load
    assert.doesNotMatch(card, /IconTile/); // no small generic tile left on these cards
  });
  it("wears the main wallet card paint on the Telegram profile card, smaller", () => {
    // Both profile states opt in on both surfaces (web joined 2026-12-14).
    assert.equal(root.match(/\bskinned\n/g)?.length, 2);
    const card = more.slice(more.indexOf("function ProfileCard"), more.indexOf("const PLAYGROUND_TITLES"));
    // Same pick and same soft fallback as the balance card, no new storage.
    assert.match(card, /resolveCardSkin\(state\.cardSkins, state\.activeAccountId\)/);
    assert.match(card, /cardSkinAfterArtError\(picked, failedSrc\)/);
    assert.match(card, /onError=\{\(\) => setFailedSrc\(skin\.src\)\}/);
    assert.match(card, /data-profile-card-art[\s\S]*?overflow-hidden[\s\S]*?\[contain:paint\]/);
    assert.match(card, /object-cover object-\[72%_18%\] opacity-80/);
    assert.match(card, /data-skin=\{skin\?\.id\}/);
    // Decoration only: art never takes taps, and copy/taps are the ones already there.
    assert.match(card, /pointer-events-none absolute inset-0 overflow-hidden/);
    assert.doesNotMatch(card, /\bfetch\(|localStorage|sessionStorage|analytics/);
  });
});
