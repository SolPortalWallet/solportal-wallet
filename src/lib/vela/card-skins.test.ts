// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GLOBAL_SKIN_KEY, balanceCardAmountClass, cardSkinAfterArtError, cardSkinById, resolveCardSkin } from "./card-skins.ts";

describe("balance-card skin: the pick every balance card shares", () => {
  it("a wallet's own pick wins, then the last global pick, then the default", () => {
    const map = { account1: "moon", [GLOBAL_SKIN_KEY]: "portal-dragon" };
    assert.equal(resolveCardSkin(map, "account1").id, "moon");
    assert.equal(resolveCardSkin(map, "account2").id, "portal-dragon");
    assert.equal(resolveCardSkin(map, null).id, "portal-dragon");
    assert.equal(resolveCardSkin({}, null).id, "skull-king");
    assert.equal(resolveCardSkin(undefined, "account1").id, "skull-king");
  });

  it("an unknown or missing saved id is the default, and Classic carries no picture", () => {
    assert.equal(resolveCardSkin({ [GLOBAL_SKIN_KEY]: "no-such-skin" }, null).id, "skull-king");
    assert.equal(cardSkinById(null).id, "skull-king");
    assert.equal(cardSkinById("classic").src, null);
  });

  it("artwork that failed to load drops to the plain Classic card, not to another skin", () => {
    const moon = cardSkinById("moon");
    const drawn = cardSkinAfterArtError(moon, "/skins/moon.webp");
    assert.equal(drawn.id, "classic");
    assert.equal(drawn.src, null);
    assert.equal(drawn.tone, "dark");
  });

  it("no failure, or a failure for some other picture, leaves the picked skin alone", () => {
    const moon = cardSkinById("moon");
    assert.equal(cardSkinAfterArtError(moon, null), moon);
    // Picking a new style after the old one failed starts fresh.
    assert.equal(cardSkinAfterArtError(moon, "/skins/skull-king.webp"), moon);
    const classic = cardSkinById("classic");
    assert.equal(cardSkinAfterArtError(classic, "/skins/moon.webp"), classic);
  });

  it("a long coin balance steps down in size instead of losing digits", () => {
    assert.equal(balanceCardAmountClass("0 GRAM"), "");
    assert.equal(balanceCardAmountClass("$1,234.56"), "");
    assert.equal(balanceCardAmountClass("0.001482 GRAM"), "text-[28px]");
    assert.equal(balanceCardAmountClass("0.001482482 GRAM"), "text-[22px]");
    assert.equal(balanceCardAmountClass("123456.001482482 GRAM"), "text-[18px]");
  });
});
