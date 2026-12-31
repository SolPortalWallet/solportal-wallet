// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Design PR 1 guards: Telegram's engraved skin reaches Solana Home/Receive
// without moving TON Connect's shared button or any address/balance logic.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const ui = src("../../components/vela/ui.tsx");
const home = src("../../components/vela/mainnet-home.tsx");
const receive = src("../../components/vela/mainnet-receive.tsx");
const app = src("../../components/vela/app.tsx");
const styles = src("../../styles.css");

describe("Solana engraved gold Home and Receive", () => {
  it("shares opt-in tokens and leaves PrimaryButton exactly flat for TON Connect", () => {
    for (const token of ["engravedGoldButton", "engravedGoldCard", "engravedGhostButton", "engravedInsetTray", "engravedKicker"]) {
      assert.ok(ui.includes(`export const ${token}`), token);
    }
    assert.ok(ui.includes("rounded-control bg-accent px-4 text-base font-semibold text-on-accent"));
    assert.ok(ui.includes("focus-visible:outline-[#f1d08e]"));
    assert.ok(ui.includes("disabled:pointer-events-none"));
  });

  it("Home medallion actions keep every handler (v2 stills, Joe 2026-12-22)", () => {
    assert.equal(home.match(/<Quick\n?\s*medallion/g)?.length, 4);
    for (const label of ['label="Receive"', 'label="Send"', 'label="Swap"', 'label="Buy"']) {
      assert.ok(home.includes(label), label);
    }
    assert.ok(home.includes('openMainnetAction("send")'));
    assert.ok(home.includes('openMainnetAction("receive")'));
    assert.ok(home.includes('writePreference("mainnet");\n            openSwap();'));
    assert.ok(home.includes('setMore("buy")'));
    assert.ok(home.includes("size-10 shrink-0"), "refresh tap target is no longer 24px");
  });

  it("Receive has no Telegram-only skin gate, but QR, picker and honest balance stay", () => {
    assert.ok(!receive.includes("premiumTon"));
    // Design 2 Vault Treasury (Joe 2026-12-31): picker + QR detail.
    assert.ok(receive.includes('title="Receive"') && receive.includes("Receive {coin.symbol}"));
    assert.ok(receive.includes("<QrSvg value={address} />"));
    assert.ok(receive.includes("receiveBalancePill(") && receive.includes("pinnedToken"), "pill reads the exact coin, gas labeled separate (Joe 2026-12-31)");
    assert.ok(receive.includes("break-all select-all"), "full long address remains selectable");
    assert.ok(receive.includes("Only send SOL and Solana tokens to this address"));
  });

  it("tab circle is stamped and the atmosphere has no teal orb", () => {
    assert.ok(app.includes("size-11 place-items-center rounded-full ${engravedGoldButton}"));
    assert.ok(app.includes("app-atmosphere__orb--bronze"));
    assert.ok(!app.includes("orb--teal") && !styles.includes("rgb(20 241 149"));
  });
});
