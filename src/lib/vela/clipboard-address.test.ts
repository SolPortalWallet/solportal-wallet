// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { checkedClipboardAddress, readClipboardAddress, CLIPBOARD_ADDRESS_MAX } from "./clipboard-address.ts";
import { dedustMinimumOut, DEDUST_SLIPPAGE_DEFAULT_BPS } from "./mainnet-core.ts";

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

describe("tap-only clipboard address", () => {
  it("trims one bounded token exactly", () => {
    assert.deepEqual(checkedClipboardAddress("  UQabc-123_ \n"), { ok: true, value: "UQabc-123_" });
    assert.equal(checkedClipboardAddress("x".repeat(CLIPBOARD_ADDRESS_MAX)).ok, true);
  });
  it("refuses empty, huge, phrase/multiline, controls and non-strings", () => {
    for (const bad of ["", " \n", "x".repeat(129), "x".repeat(10000), "one two", "a\nb", "a\tb", "a\u0000b", null, 7, {}])
      assert.equal(checkedClipboardAddress(bad).ok, false);
  });
  it("reader runs only when invoked; denied/unavailable get long-press fallback", async () => {
    let calls = 0;
    const reader = async () => { calls++; return "EQabc"; };
    assert.equal(calls, 0);
    assert.deepEqual(await readClipboardAddress(reader), { ok: true, value: "EQabc" });
    assert.equal(calls, 1);
    for (const r of [null, undefined, async () => { throw new Error("denied"); }]) {
      const out = await readClipboardAddress(r);
      assert.equal(out.ok, false);
      if (!out.ok) assert.match(out.message, /Long-press/);
    }
  });
  it("Paste fills only: no submit/quote/sign in handlers, never secret fields", () => {
    const files = ["jetton-check-view", "ton-xray-view", "ton-nfts-view", "telegram-market", "ton-send-screen", "ton-contacts", "mainnet-sol-to-gram", "watch-address"];
    for (const f of files) {
      const s = src(`components/vela/${f}.tsx`);
      assert.match(s, /PasteAddressButton/, f);
      for (const m of s.matchAll(/<PasteAddressButton[^>]*>/g))
        assert.doesNotMatch(m[0], /void run|prepare\(|submit\(|sign|fetch|requestSubmit/, `${f}: ${m[0]}`);
    }
    const actions = src("components/vela/address-actions.tsx");
    assert.match(actions, /onClick=\{\(event\) => \{[\s\S]*readClipboardAddress/);
    assert.doesNotMatch(actions, /useEffect\(\(\) => \{[^}]*readClipboardAddress|console\.|localStorage|fetch\(/);
  });
});

describe("Telegram market/trade polish", () => {
  it("engraved existing Market art, dark overlay, Gecko line kept, v4R2 only Receive details", () => {
    assert.equal(existsSync(new URL("../../../public/banners/market.webp", import.meta.url)), true);
    const market = src("components/vela/telegram-market.tsx");
    assert.match(market, /ton-market-header[\s\S]*\/banners\/market\.webp[\s\S]*linear-gradient\(90deg/);
    assert.match(market + src("lib/telegram/market.ts"), /Not financial advice/);
    assert.doesNotMatch(src("components/vela/ton-home.tsx"), /ton-own-address-note|Tonkeeper or Telegram Wallet may show/);
    const receive = src("components/vela/mainnet-receive.tsx");
    assert.match(receive, /Wallet v4R2/);
    assert.match(receive, /ton-receive-address-details[\s\S]*Tonkeeper or Telegram Wallet may show a different/);
  });
  it("Auto slippage is fixed 0.5%, exact minimum floors and never widens", () => {
    assert.equal(DEDUST_SLIPPAGE_DEFAULT_BPS, 50);
    assert.equal(dedustMinimumOut(1_000_001n, 50), 995_000n);
    assert.equal(dedustMinimumOut(1n, 50), null); // zero minimum fails closed
    assert.equal(dedustMinimumOut(0n, 50), null);
    assert.equal(dedustMinimumOut(1000n, 101), null);
    const trade = src("components/vela/ton-trade-panel.tsx");
    assert.match(trade, /Auto slippage · 0\.5% max/);
    assert.match(trade, /const slippageBps = DEDUST_SLIPPAGE_DEFAULT_BPS/);
    assert.doesNotMatch(trade, /setSlippageBps|slippageBps === 100/);
    assert.match(trade, /Minimum receive \(on-chain limit\)/);
  });
  it("flip clears amount/error/review and does not quote; contracts copy exact values", () => {
    const trade = src("components/vela/ton-trade-panel.tsx");
    assert.match(trade, /const switchTo = .*setAmount\(""\).*setError\(null\).*setReview\(null\)/);
    assert.match(trade, /ton-trade-flip[\s\S]{0,300}switchTo\(buying \? "JETTON_TO_TON" : "TON_TO_JETTON"\)/);
    assert.doesNotMatch(trade.match(/ton-trade-flip[\s\S]{0,300}/)?.[0] ?? "", /prepare|fetch/);
    assert.match(trade, /CopyAddressButton address=\{e\.master\}/);
    assert.match(src("components/vela/telegram-market.tsx"), /CopyAddressButton address=\{coin\.address\}/);
  });
});
