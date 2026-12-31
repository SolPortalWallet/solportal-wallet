// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  bronzeActivatedAddress,
  SOLOMON_PASS_BRONZE_ACTIVATED_FOOTER,
  SOLOMON_PASS_BRONZE_ACTIVATED_LABEL,
  SOLOMON_PASS_BRONZE_ACTIVATED_PERK,
  SOLOMON_PASS_FOOTER,
  SOLOMON_PASS_SEASON_MONTHS,
  SOLOMON_PASS_TIERS,
} from "./solomon-pass.ts";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const passView = read("../../components/vela/solomon-pass-view.tsx");
const styles = read("../../styles.css");

describe("Solomon Pass tiers", () => {
  it("is a 12-month season with the three locked tiers and prices", () => {
    assert.equal(SOLOMON_PASS_SEASON_MONTHS, 12);
    assert.deepEqual(SOLOMON_PASS_TIERS.map((t) => t.id), ["earned", "gold", "diamond"]);
    assert.match(SOLOMON_PASS_TIERS[0].price, /Free/);
    assert.match(SOLOMON_PASS_TIERS[1].price, /0\.25 SOL/);
    assert.match(SOLOMON_PASS_TIERS[2].price, /^1 SOL/);
  });

  it("ships bronze first with Gold and Diamond coming soon, each with its own art card", () => {
    assert.deepEqual(SOLOMON_PASS_TIERS.map((t) => t.comingSoon), [false, true, true]);
    assert.deepEqual(SOLOMON_PASS_TIERS.map((t) => t.art), [
      "/solomon-pass-tier-earned.svg",
      "/solomon-pass-tier-gold.svg",
      "/solomon-pass-tier-diamond.svg",
    ]);
    // Public wording is bronze badge, never soulbound badge (Joe 2026-12-25).
    assert.match(SOLOMON_PASS_TIERS[0].perks.join(" "), /Bronze Status activates after a mainnet reclaim or swap/);
    assert.match(SOLOMON_PASS_TIERS[0].perks.join(" "), /Bronze Status by your address — no NFT/);
    assert.doesNotMatch(SOLOMON_PASS_TIERS.flatMap((t) => t.perks).join(" "), /soulbound/i);
  });

  it("states caps exactly and never promises profit", () => {
    const all = SOLOMON_PASS_TIERS.flatMap((t) => t.perks).join(" ");
    assert.match(all, /1 free burn\/reclaim transaction every month \(up to 10 accounts, fee cap 0\.0005 SOL\)/);
    assert.match(all, /up to 5 SOL of swaps every month/);
    assert.match(all, /Unlimited fee-free reclaims/);
    assert.match(all, /up to 25 SOL a month of swaps and claim links/);
    assert.match(SOLOMON_PASS_FOOTER, /No profit promised/);
    // Joe 2026-12-25: Bronze is a badge record for the earning address,
    // no NFT mint; Gold + Diamond coming soon.
    assert.match(SOLOMON_PASS_FOOTER, /Bronze Status is enabled: after a mainnet reclaim or swap paying the normal fee, it activates for the earning address — no NFT\. Earn and free-burn phone proof are still being checked/);
    assert.match(SOLOMON_PASS_FOOTER, /1 free burn\/reclaim transaction every month, up to 10 accounts, fee waived up to 0\.0005 SOL/);
    assert.match(SOLOMON_PASS_FOOTER, /Gold \+ Diamond coming soon/);
    assert.doesNotMatch(passView, /Perks only in the wallet holding the NFT/);
    assert.doesNotMatch(all + SOLOMON_PASS_FOOTER, /guaranteed|profit share|airdrop/i);
  });

  // Joe 2026-12-25: "Add the descriptions still for gold and diamond but
  // just put coming soon after" — full perks first, Coming soon after them,
  // never instead of them.
  it("shows the full Gold and Diamond descriptions, with Coming soon after the perks", () => {
    assert.deepEqual(SOLOMON_PASS_TIERS[1].perks, [
      "0 fees on up to 5 SOL of swaps every month",
      "Fee caps on reclaims and claim links (5 SOL/month each)",
      "Gold badge by your address",
      "Events + Creator Kit",
    ]);
    assert.deepEqual(SOLOMON_PASS_TIERS[2].perks, [
      "Unlimited fee-free reclaims",
      "0 fees on up to 25 SOL a month of swaps and claim links",
      "Diamond badge by your address",
      "VIP events",
    ]);
    // The view renders every tier's perk list; comingSoon only adds the
    // Coming soon line after it, it never replaces the description.
    assert.doesNotMatch(passView, /tier\.comingSoon \? \(/);
    const perksRender = passView.indexOf("perks.map");
    const comingSoon = passView.indexOf("<span>Coming soon</span>");
    assert.ok(perksRender >= 0 && comingSoon > perksRender, "Coming soon renders after the perk list");
    assert.match(passView, /Bronze first\. Gold \+ Diamond coming soon\. No mint or sale yet\./);
  });

  it("highlights Bronze as Activated only from the real address-bound status read", () => {
    assert.equal(SOLOMON_PASS_BRONZE_ACTIVATED_LABEL, "Activated");
    assert.equal(SOLOMON_PASS_BRONZE_ACTIVATED_PERK, "Bronze Status activated for this wallet");
    assert.match(SOLOMON_PASS_BRONZE_ACTIVATED_FOOTER, /Bronze Status is activated for this wallet — no NFT/);
    assert.match(SOLOMON_PASS_BRONZE_ACTIVATED_FOOTER, /1 free burn\/reclaim transaction every month, up to 10 accounts, fee waived up to 0\.0005 SOL/);
    assert.match(SOLOMON_PASS_BRONZE_ACTIVATED_FOOTER, /Gold \+ Diamond coming soon/);
    // Active unlocked mainnet vault only; Practice/watch/locked/unknown cannot read.
    const gate = {
      ready: true,
      network: "mainnet" as const,
      unlocked: true,
      watchAddress: null,
      mainnetAddress: "Vault1111111111111111111111111111111111111",
    };
    assert.equal(bronzeActivatedAddress(gate), gate.mainnetAddress);
    assert.equal(bronzeActivatedAddress({ ...gate, ready: false }), null);
    assert.equal(bronzeActivatedAddress({ ...gate, network: "sandbox" }), null);
    assert.equal(bronzeActivatedAddress({ ...gate, unlocked: false }), null);
    assert.equal(bronzeActivatedAddress({ ...gate, watchAddress: "Watch111111111111111111111111111111111111" }), null);
    assert.equal(bronzeActivatedAddress({ ...gate, mainnetAddress: null }), null);
    assert.match(passView, /const watchAddress = useVela\(\(state\) => state\.watchAddress\);/);
    assert.match(passView, /const address = bronzeActivatedAddress\(\{/);
    assert.match(passView, /unlocked: net\.unlocked,/);
    assert.match(passView, /const bronzeActivated = Boolean\(address && bronzeState\?\.address === address && bronzeState\.activated\);/);
    assert.match(passView, /setBronzeState\(null\);\s+if \(!address\)/);
    assert.match(passView, /fetchBronzeStatus\(address\)/);
    assert.match(passView, /setBronzeState\(\{ address, activated: status\.badge && !status\.gatedOff \}\)/);
    assert.match(passView, /\.catch\(\(\) => \{\s+if \(live\) setBronzeState\(\{ address, activated: false \}\);/);
    assert.match(passView, /const activated = tier\.id === "earned" && bronzeActivated;/);
    assert.match(passView, /data-bronze-activated=\{activated \|\| undefined\}/);
    assert.match(passView, /border-\[#ffbe5c\]/);
    assert.match(passView, /SOLOMON_PASS_BRONZE_ACTIVATED_LABEL/);
    assert.doesNotMatch(passView, /localStorage.*bronze|setBronzeState\(\{[^}]*activated: true|setBronzeActivated/i);
    // Inactive/gated copy stays honest until the server read proves Bronze.
    assert.match(passView, /Bronze Status is enabled after a mainnet reclaim or swap\. No NFT\. Earn and free-burn phone proof are still being checked\./);
    assert.match(passView, /Bronze first\. Gold \+ Diamond coming soon\. No mint or sale yet\./);
  });

  it("keeps the staggered flash, off under Reduce Motion", () => {
    assert.match(passView, /banner-sheen/);
    assert.match(passView, /animationDelay: `\$\{index \* 1\.4\}s`/);
    assert.match(
      styles,
      /\.banner-sheen::before \{\s*animation: none;\s*display: none;\s*\}/,
      "banner-sheen flash is off under Reduce Motion",
    );
  });
});
