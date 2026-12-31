// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  CARD_SKINS,
  DEFAULT_CARD_SKIN,
  DEFAULT_CARD_SKIN_SRC,
  GLOBAL_SKIN_KEY,
  balanceCardAmountClass,
  cardSkinAfterArtError,
  cardSkinById,
  resolveCardSkin,
} from "./card-skins.ts";

describe("balance-card skin: the pick every balance card shares", () => {
  it("the picker is exactly Joe's four Solomon cards, in his order", () => {
    assert.deepEqual(
      CARD_SKINS.map((skin) => [skin.id, skin.name, skin.src, skin.tone]),
      [
        ["cathedral-guard", "Cathedral Guard", "/skins/cathedral-guard.svg", "light"],
        ["mountain-flight", "Mountain Flight", "/skins/mountain-flight.svg", "dark"],
        ["temple-coin", "Temple Coin", "/skins/temple-coin.svg", "dark"],
        ["rooftop-moon", "Rooftop Moon", "/skins/rooftop-moon.svg", "dark"],
      ],
    );
    assert.equal(DEFAULT_CARD_SKIN, "cathedral-guard");
    assert.equal(DEFAULT_CARD_SKIN_SRC, "/skins/cathedral-guard.svg");
    // Art ships as static SVG wrappers embedding the optimized WebP (connector pushes are
    // UTF-8 only, same constraint as the inlined OG cards). Pin the decoded bytes so any
    // silent art swap fails here and needs Joe's fresh approval.
    const pinned: Record<string, string> = {
      "cathedral-guard": "e48012de4a8a96285222f4a2fc73632423dfda2382797794d857145e646e32a7",
      "mountain-flight": "8326f0e1710cc2ab391d20c2a4eca175af3dd4949b6528ec6303c98a6e18e57e",
      "temple-coin": "08db9aedebaf3629d2b18f4c30b74c99ac1808ca62f3bcb516f6e7923ade7717",
      "rooftop-moon": "cbd15314e0de5ce4d0d7339c383dc4810af272b6e25340ee79e4d53d7587703f",
    };
    for (const skin of CARD_SKINS) {
      const file = fileURLToPath(new URL(`../../../public${skin.src}`, import.meta.url));
      assert.ok(existsSync(file), `${skin.src} exists in public/`);
      const svg = readFileSync(file, "utf8");
      // Wrapper stays inert even if navigated to directly: no script, no external refs.
      assert.ok(!/<script|foreignObject|href="(?!data:image\/webp;base64,)/i.test(svg), `${skin.src} inert wrapper`);
      const match = svg.match(/data:image\/webp;base64,([A-Za-z0-9+/=]+)/);
      assert.ok(match, `${skin.src} embeds a WebP`);
      const bytes = Buffer.from(match[1]!, "base64");
      assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF", skin.id);
      assert.equal(bytes.subarray(8, 12).toString("ascii"), "WEBP", skin.id);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), pinned[skin.id], skin.id);
    }
    // The replaced card-only art is gone; portal-dragon.webp stays for onboarding/banners.
    for (const gone of ["skull-king.webp", "moon.webp"]) {
      assert.ok(!existsSync(fileURLToPath(new URL(`../../../public/skins/${gone}`, import.meta.url))), `${gone} removed`);
    }
  });

  it("the last explicit pick wins over a stale per-account entry, then legacy account, then default", () => {
    const map = { account1: "temple-coin", [GLOBAL_SKIN_KEY]: "mountain-flight" };
    assert.equal(resolveCardSkin(map, "account1").id, "mountain-flight");
    assert.equal(resolveCardSkin({ account1: "rooftop-moon" }, "account1").id, "rooftop-moon");
    assert.equal(resolveCardSkin(map, "account2").id, "mountain-flight");
    assert.equal(resolveCardSkin(map, null).id, "mountain-flight");
    assert.equal(resolveCardSkin({}, null).id, "cathedral-guard");
    assert.equal(resolveCardSkin(undefined, "account1").id, "cathedral-guard");
  });

  it("an unknown, missing, or replaced saved id is the new default", () => {
    assert.equal(resolveCardSkin({ [GLOBAL_SKIN_KEY]: "no-such-skin" }, null).id, "cathedral-guard");
    for (const old of ["skull-king", "portal-dragon", "moon", "classic"]) {
      assert.equal(cardSkinById(old).id, "cathedral-guard", old);
    }
    assert.equal(cardSkinById(null).id, "cathedral-guard");
  });

  it("artwork that failed to load drops to the plain Classic card, not to another skin", () => {
    const moon = cardSkinById("rooftop-moon");
    const drawn = cardSkinAfterArtError(moon, "/skins/rooftop-moon.svg");
    assert.equal(drawn.id, "classic");
    assert.equal(drawn.src, null);
    assert.equal(drawn.tone, "dark");
  });

  it("no failure, or a failure for some other picture, leaves the picked skin alone", () => {
    const moon = cardSkinById("rooftop-moon");
    assert.equal(cardSkinAfterArtError(moon, null), moon);
    // Picking a new style after the old one failed starts fresh.
    assert.equal(cardSkinAfterArtError(moon, "/skins/cathedral-guard.svg"), moon);
    const classic = cardSkinAfterArtError(moon, "/skins/rooftop-moon.svg");
    assert.equal(cardSkinAfterArtError(classic, "/skins/rooftop-moon.svg"), classic);
  });

  it("a long coin balance steps down in size instead of losing digits", () => {
    assert.equal(balanceCardAmountClass("0 GRAM"), "");
    assert.equal(balanceCardAmountClass("$1,234.56"), "");
    assert.equal(balanceCardAmountClass("0.001482 GRAM"), "text-[28px]");
    assert.equal(balanceCardAmountClass("0.001482482 GRAM"), "text-[22px]");
    assert.equal(balanceCardAmountClass("123456.001482482 GRAM"), "text-[18px]");
  });
});
