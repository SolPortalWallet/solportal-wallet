// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Joe 2026-12-22: the Practice "Send SOL by DM" banner sat standalone above the
 * Home banners carousel. It now rides as the carousel's first slide in
 * Practice only — same copy, art, destination and lazy chunk; mainnet,
 * Explore and Telegram carousels render exactly as before.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const home = read("./home.tsx");
const banners = read("./explore-banners.tsx");
const practiceClaim = read("./practice-claim.tsx");
const mainnetHome = read("./mainnet-home.tsx");
const tonHome = read("./ton-home.tsx");

describe("Practice Send SOL banner grouped with the other banners", () => {
  it("Practice Home renders the banner only as the carousel's leading slide, never standalone", () => {
    assert.match(home, /<HomeBanners\s+practice\s+leadingSlide=\{/);
    // Exactly one render site, and it is inside that leadingSlide prop.
    assert.equal(home.match(/<PracticeClaimBanner \/>/g)?.length, 1);
    const propStart = home.indexOf("leadingSlide={");
    const renderAt = home.indexOf("<PracticeClaimBanner />");
    assert.ok(propStart !== -1 && renderAt > propStart, "banner render must sit inside leadingSlide");
    // No bare Practice carousel left without the grouped banner.
    assert.doesNotMatch(home, /<HomeBanners practice \/>/);
  });

  it("the Solomon art stays in its lazy chunk, out of the shared banner/startup graph", () => {
    assert.match(home, /lazyWithReload\(\(\) =>\s*import\("@\/components\/vela\/practice-claim"\)/);
    assert.doesNotMatch(banners, /claim-solomon-asset|CLAIM_LINKS_SOLOMON_DATA_URL|practice-claim/);
    assert.doesNotMatch(home, /claim-solomon-asset|CLAIM_LINKS_SOLOMON_DATA_URL/);
  });

  it("carousel counts the leading slide in dots, labels and auto-advance, opt-in only", () => {
    assert.match(banners, /leadingSlide\?: ReactNode/);
    assert.match(banners, /const total = banners\.length \+ \(leadingSlide \? 1 : 0\)/);
    assert.match(banners, /aria-label=\{`1 of \$\{total\}`\}/);
    assert.match(banners, /aria-label=\{`\$\{i \+ slideOffset \+ 1\} of \$\{total\}`\}/);
    // A leading slide alone still renders; no empty carousel shell, no vanished banner.
    assert.match(banners, /if \(hidden \|\| total === 0\) return null/);
    // Dismissal key unchanged, so Practice reset still restores the grouped banner.
    assert.match(banners, /storageKey="solportal-home-banners-dismissed"/);
  });

  it("mainnet, Explore and Telegram carousels get no leading slide and no Practice banner", () => {
    for (const src of [mainnetHome, tonHome]) {
      assert.doesNotMatch(src, /leadingSlide|PracticeClaimBanner/);
    }
    const explore = banners.slice(banners.indexOf("export function ExploreBanners"), banners.indexOf("export function TonHomeBanners"));
    assert.doesNotMatch(explore, /leadingSlide/);
    const ton = banners.slice(banners.indexOf("export function TonHomeBanners"), banners.indexOf("const AUTO_ADVANCE_MS"));
    assert.doesNotMatch(ton, /leadingSlide/);
    // Playground-empty Home (no Practice wallet yet) keeps the plain carousel.
    assert.match(home, /<HomeBanners \/>/);
  });

  it("banner copy, destination, honesty and tap target are preserved, standalone margin gone", () => {
    assert.match(practiceClaim, /data-testid="practice-claim-banner"/);
    assert.match(practiceClaim, /onClick=\{\(\) => setMore\("claim-links"\)\}/);
    assert.match(practiceClaim, /aria-label="Practice Claim Links\. Seal practice SOL in a link\. No real money\."/);
    assert.match(practiceClaim, /Practice · Claim Links/);
    assert.match(practiceClaim, /Send SOL by DM/);
    assert.match(practiceClaim, /Seal it in a link\. No address needed\. Practice funds only\./);
    // Same slide size as the other banners; no standalone top margin inside the carousel.
    assert.match(practiceClaim, /aspect-\[1000\/558\] min-h-\[11\.75rem\]/);
    const bannerFn = practiceClaim.slice(
      practiceClaim.indexOf("export function PracticeClaimBanner"),
      practiceClaim.indexOf("export function PracticeClaimPage"),
    );
    assert.doesNotMatch(bannerFn, /\bmt-6\b/);
  });
});
