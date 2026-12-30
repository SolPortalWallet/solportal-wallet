// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Home + Incinerator v2 (Joe-approved stills 2026-12-22): visual only.
// Cards/banners/logic untouched; combined coin list; honest fee/warning copy.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const app = src("../../components/vela/app.tsx");
const home = src("../../components/vela/home.tsx");
const mainnetHome = src("../../components/vela/mainnet-home.tsx");
const practiceInc = src("../../components/vela/incinerator-card.tsx");
const mainnetInc = src("../../components/vela/mainnet-incinerator.tsx");
const mainnetUi = src("../../components/vela/mainnet-ui.tsx");
const ui = src("../../components/vela/ui.tsx");
const balanceCard = src("../../components/vela/balance-card.tsx");
const banners = src("../../components/vela/explore-banners.tsx");

describe("Home + Incinerator v2 visual", () => {
  it("slim gold demo pill replaces the teal wall, strip testid kept", () => {
    assert.ok(app.includes('data-testid="practice-strip"'));
    assert.ok(!app.includes("bg-[#0b2420]"), "teal wall gone");
    assert.ok(app.includes("rounded-full border border-[#e0b86a]/50"), "gold pill");
  });

  it("SANDBOX and one-click wording are gone from these surfaces", () => {
    assert.ok(!practiceInc.includes("One-click dead coins"));
    assert.ok(!practiceInc.toLowerCase().includes("sandbox"), "practice incinerator says Practice");
    assert.ok(mainnetUi.includes('n === "sandbox" ? "Practice"'), "pill label is Practice, value unchanged");
    assert.ok(mainnetUi.includes('onChange(n)'), "pill logic untouched");
  });

  it("Home: serif header, hero frame around the untouched BalanceCard, medallion actions", () => {
    assert.ok(ui.includes("engravedSerifTitle") && ui.includes("HairlineLabel"));
    assert.ok(home.includes("HeroFrame") && mainnetHome.includes("HeroFrame"));
    assert.ok(home.includes("<BalanceCard") && mainnetHome.includes("<BalanceCard"));
    // Card art + picker stay exactly: BalanceCard still resolves skins and opens the picker.
    assert.ok(balanceCard.includes("resolveCardSkin") && balanceCard.includes('setSheet({ kind: "card-skin" })'));
    assert.ok(home.includes("medallion") && mainnetHome.includes("medallion"));
    for (const label of ['label="Receive"', 'label="Send"', 'label="Swap"', 'label="Buy"']) {
      assert.ok(home.includes(label) && mainnetHome.includes(label), label);
    }
  });

  it("Home: ONE combined coin list, no separate other-chains section", () => {
    // Practice: chain rows render inside the same <ul> as Solana rows.
    const practiceUl = home.slice(home.indexOf('data-testid="demo-home-strip"'));
    assert.ok(practiceUl.indexOf("chainRows.map") > practiceUl.indexOf("<ul"));
    assert.ok(practiceUl.indexOf("chainRows.map") < practiceUl.indexOf("</ul>"));
    assert.ok(!home.includes("Other chains") && !mainnetHome.includes("Other chains"));
    assert.ok(home.includes("HairlineLabel") && mainnetHome.includes("HairlineLabel"));
  });

  it("banners stay exactly: carousel + Practice leading slide wiring untouched", () => {
    assert.ok(home.includes("leadingSlide") && home.includes("PracticeClaimBanner"));
    assert.ok(mainnetHome.includes("<HomeBanners mainnet />"));
    assert.ok(banners.includes("leadingSlide"));
  });

  it("Practice Incinerator: hero net, ledger, Swap/Burn/Close groups, honest warning + stamped button", () => {
    assert.ok(practiceInc.includes("You'd get back") || practiceInc.includes("You&rsquo;d get back"));
    assert.ok(practiceInc.includes("Swap to SOL") && practiceInc.includes("Burn + Close — Gone Forever") && practiceInc.includes("Empty Accounts"));
    for (const pill of ['pill: "SWAP"', 'pill: "BURN"', 'pill: "CLOSE"']) assert.ok(practiceInc.includes(pill), pill);
    assert.ok(practiceInc.includes("nothing broadcasts, fee not collected"));
    assert.ok(practiceInc.includes("Practice incinerate"));
    assert.ok(practiceInc.includes("engravedGoldButton"));
    assert.ok(practiceInc.includes("≈"), "net is always approximate");
    // Empty account is CLOSE, never burn: grouping keys on amount 0 first.
    assert.ok(practiceInc.includes("item.amount === 0"));
  });

  it("Mainnet Incinerator: hero net, no fake swap leg, burn/close groups, exact warning, Telegram gated", () => {
    assert.ok(mainnetInc.includes("You get back"));
    assert.ok(mainnetInc.includes("Burn + Close — Gone Forever") && mainnetInc.includes("Empty Accounts"));
    assert.ok(!mainnetInc.includes("Swap to SOL"), "mainnet has no swap leg to promise");
    assert.ok(mainnetInc.includes("Burned coins can't come back. Unpriced is not worthless.") || mainnetInc.includes("Burned coins can&rsquo;t come back. Unpriced is not worthless."));
    assert.ok(mainnetInc.includes("Review burn") && mainnetInc.includes("engravedGoldButton"));
    assert.ok(mainnetInc.includes("≈"), "net is always approximate");
    // Checkbox selection + confirm sheet logic untouched.
    assert.ok(mainnetInc.includes('role="checkbox"') && mainnetInc.includes("SwipeToConfirm"));
    // Telegram keeps its existing surface: new hero/groups are web-gated.
    assert.ok(mainnetInc.includes("!telegram"));
  });

  it("Home rows have NO graph column on mainnet or Practice (Joe 2026-12-22), chart doors stay", () => {
    assert.ok(!home.includes("Sparkline"), "no sparkline render or import on Home");
    assert.ok(!home.includes("sparkId") && !mainnetHome.includes("sparkId"), "no graph slot plumbing");
    // Option 2 (Joe, 2026-12-26): rows open each coin's own detail page;
    // Swap / cross-chain doors live inside it, still no graph column.
    assert.ok(home.includes("<CoinDetail") && home.includes("openPracticeXchain"));
    assert.ok(mainnetHome.includes("<CoinDetail") && mainnetHome.includes("openXchain"));
    // Explore rows dropped their graphs too (Joe 2026-12-30); the shared
    // sparkline data layer stays for Telegram Market and coin detail charts.
    assert.ok(!src("../../components/vela/explore-markets.tsx").includes("Sparkline"));
  });

  it("fee stays visible and exact on both Incinerators", () => {
    assert.ok(practiceInc.includes("feeBps / 100") && practiceInc.includes("fee on reclaimed SOL"));
    assert.ok(mainnetInc.includes("feeBps / 100") && mainnetInc.includes("of the reclaimed SOL goes to SolPortal"));
  });
});
