// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { TON_HOME_BANNERS, tonBannersForState } from "./banners.ts";
import { telegramVisibility } from "./mode.ts";

describe("telegram TON banners", () => {
  it("three TON-first slides with real in-app destinations and existing engraved art", () => {
    assert.deepEqual(
      TON_HOME_BANNERS.map((b) => [b.title, b.body, b.destination]),
      [
        ["Your GRAM wallet, inside Telegram", "Send, receive and history.", "ton-receive"],
        ["Turn SOL into GRAM", "In the app. No bridge site.", "sol-to-ton"],
        ["GRAM Market", "Live GRAM prices, one tap.", "ton-market"],
      ],
    );
    for (const b of TON_HOME_BANNERS) {
      assert.ok(b.image.startsWith("/") && !b.image.startsWith("//"), b.image);
      assert.ok(existsSync(new URL(`../../../public${b.image}`, import.meta.url)), b.image);
    }
  });

  it("only a ready wallet sees them; locked, loading, private-key and no wallet get none", () => {
    assert.equal(tonBannersForState("ready").length, 3);
    for (const s of ["locked", "loading", "no-phrase", "no-wallet"] as const) {
      assert.deepEqual(tonBannersForState(s), [], s);
    }
  });

  it("no Solana promo, rewards, safety or TON Connect claims, and no link out", () => {
    const copy = TON_HOME_BANNERS.flatMap((b) => [b.kicker, b.title, b.body, b.cta, b.image]).join(" ");
    for (const word of [
      "incinerat",
      "cleanup",
      "stake",
      "staking",
      "x-ray",
      "token check",
      "reward",
      "airdrop",
      "profit",
      "earn",
      "audited",
      "risk-free",
      "ton connect",
      "http",
    ]) {
      assert.ok(!copy.toLowerCase().includes(word), word);
    }
    // Joe, 2026-12-13: the three Home banners say GRAM, not TON, in every
    // visible field (eyebrow, headline, subcopy, button). TON Connect, the
    // network and security copy elsewhere keep TON; these slides do not.
    for (const b of TON_HOME_BANNERS) assert.doesNotMatch(`${b.kicker} ${b.title} ${b.body} ${b.cta}`, /\bTON\b/, b.id);
    // The one Solana mention turns SOL into GRAM.
    assert.equal(
      TON_HOME_BANNERS.filter((b) => /SOL/.test(`${b.kicker} ${b.title} ${b.body}`)).length,
      1,
    );
  });

  it("Telegram gets TON banners instead of the web promos; web is unchanged", () => {
    assert.equal(telegramVisibility(true).tonHomeBanners, true);
    assert.equal(telegramVisibility(true).homeBanners, false);
    assert.equal(telegramVisibility(false).tonHomeBanners, false);
    assert.equal(telegramVisibility(false).homeBanners, true);
  });
});
