// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// TON Send wiring: Home's Send and the Market USDT coin sheet open the full-screen TonSendScreen
// on the right coin; the old ton-send-panel / ton-usdt-panel are gone and unreachable; closing
// returns to where it opened; locked / private-key wallets get no entry; an unknown balance opens
// the screen without a fake 0; a persisted unknown-send lock refuses prepare for GRAM and USDT.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Address } from "@ton/core";
import { TON_SEND_FROM_HOME, TON_SEND_FROM_MARKET_USDT, tonSendScreenInput, type TonSendOpen } from "./ton-send-entry.ts";
import { balanceToBaseUnits, sendChipOptions, sendMax, amountState, tonSendGate, recipientState, type SendBalances } from "./ton-send-rules.ts";
import { initialSendState, lockOpen, runPrepare, sendReducer, type SendAction, type SendDeps, type SendState } from "./ton-send-flow.ts";
import { createSendLocks } from "./ton-send-lock.ts";

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const home = () => src("../../components/vela/ton-home.tsx");
const market = () => src("../../components/vela/telegram-market.tsx");
const SRC_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

// Public abandon-phrase vector (also in ton-send.test.ts); not anyone's funds.
const WALLET = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const OTHER_UQ = Address.parse(`0:${"1".repeat(64)}`).toString({ bounceable: false, urlSafe: true });
const READY = { from: WALLET, walletState: "ready" as const, unlocked: true };

describe("TON Send entries open TonSendScreen on the right coin", () => {
  it("Home Send → GRAM (origin home); Market USDT Send → USDT (origin market)", () => {
    assert.deepEqual(TON_SEND_FROM_HOME, { asset: "GRAM", origin: "home" });
    assert.deepEqual(TON_SEND_FROM_MARKET_USDT, { asset: "USDT", origin: "market" });
    assert.equal(tonSendScreenInput(TON_SEND_FROM_HOME, { ...READY, gramBalance: "3", usdtWallet: null }).initialAsset, "GRAM");
    assert.equal(tonSendScreenInput(TON_SEND_FROM_MARKET_USDT, { ...READY, gramBalance: "3", usdtWallet: null }).initialAsset, "USDT");
    // The screen's own state starts on that coin.
    assert.equal(initialSendState(WALLET, tonSendScreenInput(TON_SEND_FROM_MARKET_USDT, { ...READY, gramBalance: null, usdtWallet: null }).initialAsset).asset, "USDT");
  });

  it("Home wires each entry to its constant and renders TonSendScreen (no Overlay, no old panel)", () => {
    const h = home();
    assert.match(h, /import \{ TonSendScreen \} from "@\/components\/vela\/ton-send-screen";/);
    assert.match(h, /<TonPrimaryButton onClick=\{\(\) => setSendOpen\(TON_SEND_FROM_HOME\)\} data-testid="ton-send-entry">/);
    assert.match(h, /onSendUsdt=\{usdtWallet === null \|\| \(usdtWallet && BigInt\(usdtWallet\.units\) > 0n\) \? \(\) => setSendOpen\(TON_SEND_FROM_MARKET_USDT\) : undefined\}/);
    assert.match(h, /<TonSendScreen\s+\{\.\.\.tonSendScreenInput\(sendOpen, \{ from: ton, walletState: state, unlocked: net\.unlocked, gramBalance: bal, usdtWallet \}\)\}\s+onDone=\{refreshHome\}\s+onClose=\{\(\) => \{ setSendOpen\(null\); cancelToHome\(\); \}\}/);
    assert.equal(h.match(/<TonSendScreen\b/g)?.length, 1);
    assert.doesNotMatch(h, /Overlay label="Send (GRAM|USDT)"/);
    assert.equal(h.match(/setSendOpen\(/g)?.length, 3, "two entries + one close");
  });

  it("the Market tab's USDT coin sheet is not given a Send entry (GRAM actions own their gated Send)", () => {
    const m = market();
    assert.equal(m.match(/onSendUsdt=\{onSendUsdt\}/g)?.length, 1, "only TonHomeMarket forwards onSendUsdt");
    assert.match(m, /<JettonSheet coin=\{readOnly\} onClose=\{\(\) => \{ setReadOnly\(null\); cancelToHome\(\); \}\} holdings=\{proven\?\.holdings\} gramBalance/);
  });
});

describe("old Send panels are gone and unreachable", () => {
  it("the files are deleted and nothing in src imports or names them", () => {
    assert.equal(existsSync(new URL("../../components/vela/ton-send-panel.tsx", import.meta.url)), false);
    assert.equal(existsSync(new URL("../../components/vela/ton-usdt-panel.tsx", import.meta.url)), false);
    const self = fileURLToPath(import.meta.url);
    const hits = walk(SRC_ROOT)
      .filter((f) => f !== self)
      .filter((f) => /TonSendPanel|TonUsdtPanel|vela\/ton-send-panel"|vela\/ton-usdt-panel"/.test(readFileSync(f, "utf8")));
    assert.deepEqual(hits, []);
  });

  it("no component keeps the old panels' forms, results or device-clock 'expired… try again' Send text", () => {
    const comps = walk(join(SRC_ROOT, "components"));
    const old = comps.filter((f) => /data-testid="(ton-send-form|ton-send-review|ton-send-result|usdt-send-form|usdt-send-review|usdt-send-result)"/.test(readFileSync(f, "utf8")));
    assert.deepEqual(old, []);
    // The same sentence remains only in the GRAM↔USDT trade panel (a DeDust trade, not Send; out of scope).
    const expired = comps.filter((f) => readFileSync(f, "utf8").includes("The signed message expired without landing. Check activity, then you can try again."));
    assert.deepEqual(expired.map((f) => f.slice(f.lastIndexOf("/") + 1)), ["ton-trade-panel.tsx"]);
    // The screen treats a client `expired` as not proof (lock kept).
    assert.match(src("./ton-send-flow.ts"), /status === "unknown" \|\| status === "expired"/);
  });
});

describe("cancel/back lands Home (Joe, 2026-12-22)", () => {
  it("Market: the coin sheet stays open beneath (Send USDT does not close it); Send draws above it", () => {
    const m = market();
    assert.match(m, /data-testid="ton-usdt-send-entry" onClick=\{sendUsdt\}/);
    assert.doesNotMatch(m, /onClose\(\); sendUsdt\(\);/);
    const h = home();
    // Same stacking level (fixed z-50), later in the DOM → above the sheet.
    assert.ok(h.indexOf("<TonSendScreen") > h.indexOf("<TonHomeMarket"), "Send renders after the Market section");
    assert.match(src("../../components/vela/ton-send-screen.tsx"), /fixed inset-y-0 left-1\/2 z-50/);
    assert.match(m, /fixed inset-0 z-50 flex items-end bg-black\/60/);
  });

  it("Home: closing clears the Send state and lands Home at the top", () => {
    const h = home();
    assert.match(h, /onClose=\{\(\) => \{ setSendOpen\(null\); cancelToHome\(\); \}\}/);
    // The screen's first step and its result's Close call onClose; Back steps within the flow.
    const screen = src("../../components/vela/ton-send-screen.tsx");
    assert.match(screen, /<Frame title="Send" onBack=\{onClose\} backLabel="Close" backDisabled=\{!leave\}/);
    assert.match(screen, /<Frame title=\{`Send \$\{asset\}`\} onBack=\{back\} backLabel="Back"/);
  });
});

describe("locked and private-key wallets get no Send entry", () => {
  it("Home entries live only in its ready branch; the locked / private-key Market gets no onSendUsdt", () => {
    const h = home();
    const readyStart = h.indexOf(") : (\n        <>\n          <BalanceCard");
    const readyEnd = h.indexOf('{state === "locked" || state === "no-phrase" ? (');
    assert.ok(readyStart > h.indexOf('state === "locked" ? ('), "ready branch follows locked");
    assert.ok(readyStart > 0 && readyEnd > readyStart);
    for (const needle of ['data-testid="ton-send-entry"', "setSendOpen(TON_SEND_FROM_MARKET_USDT)", "<TonSendScreen"]) {
      const i = h.indexOf(needle);
      assert.ok(i > readyStart && i < readyEnd, `${needle} only in the ready branch`);
    }
    assert.match(h, /<TonHomeMarket unlocked=\{state === "no-phrase" && net\.unlocked\} solAddress=\{net\.mainnetAddress\} \/>/);
  });

  it("the screen's own gate refuses every non-ready wallet", () => {
    assert.equal(tonSendGate("locked", true), "locked");
    assert.equal(tonSendGate("no-phrase", true), "no-phrase");
    assert.equal(tonSendGate("loading", true), "loading");
    assert.equal(tonSendGate("ready", false), "locked");
    assert.equal(tonSendGate("ready", true), "ready");
  });
});

describe("balance unknown opens the screen without a fake 0", () => {
  it("loading / unavailable balances become null, never '0'; known values pass through exactly", () => {
    for (const gramBalance of [undefined, null]) for (const usdtWallet of [undefined, null]) {
      const p = tonSendScreenInput(TON_SEND_FROM_HOME, { ...READY, gramBalance, usdtWallet });
      assert.equal(p.gramBalance, null);
      assert.equal(p.usdtUnits, null);
    }
    const p = tonSendScreenInput(TON_SEND_FROM_HOME, { ...READY, gramBalance: "12.5", usdtWallet: { units: "40000000" } });
    assert.equal(p.gramBalance, "12.5");
    assert.equal(p.usdtUnits, "40000000");
  });

  it("unknown → no Max, no chips, typing is not blocked (prepare re-reads fresh state)", () => {
    const p = tonSendScreenInput(TON_SEND_FROM_HOME, { ...READY, gramBalance: null, usdtWallet: null });
    const b: SendBalances = { gramNano: balanceToBaseUnits(p.gramBalance, 9), usdtUnits: balanceToBaseUnits(p.usdtUnits, 0) };
    assert.deepEqual(b, { gramNano: null, usdtUnits: null });
    for (const asset of ["GRAM", "USDT"] as const) {
      assert.equal(sendMax(asset, b), null);
      assert.deepEqual(sendChipOptions(asset, b), []);
      assert.equal(amountState(asset, "1", b).kind, "ok");
      assert.equal(amountState(asset, asset === "GRAM" ? "75.000000001" : "50.000001", b).kind, "over_cap");
    }
    // The screen shows "Balance unavailable here — checked fresh at review" for a null balance.
    assert.match(src("../../components/vela/ton-send-screen.tsx"), /balanceUnits === null\s+\? `Balance unavailable here — checked fresh at review`/);
  });
});

describe("a persisted unknown-send lock refuses GRAM and USDT prepare from the wired entries", () => {
  function setup(open: TonSendOpen) {
    const map = new Map<string, string>();
    const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
    const lock = createSendLocks(() => store);
    const calls = { ton: 0, usdt: 0 };
    const deps: SendDeps = {
      prepareTon: async () => { calls.ton++; throw new Error("must not prepare"); },
      prepareUsdt: async () => { calls.usdt++; throw new Error("must not prepare"); },
      executeTon: async () => { throw new Error("must not execute"); },
      executeUsdt: async () => { throw new Error("must not execute"); },
      inFlight: () => false,
      errText: async () => "error",
      lock,
      readState: async () => null,
      wait: async () => {},
      gate: { held: false },
    };
    const input = tonSendScreenInput(open, { ...READY, gramBalance: "100", usdtWallet: { units: "40000000" } });
    return { lock, calls, deps, input };
  }
  const BAL: SendBalances = { gramNano: 100_000_000_000n, usdtUnits: 40_000_000n };
  assert.ok(recipientState(OTHER_UQ, WALLET).ok);

  for (const open of [TON_SEND_FROM_HOME, TON_SEND_FROM_MARKET_USDT]) {
    it(`${open.asset} (${open.origin}): opens locked, and prepare is refused even if typed`, async () => {
      const { lock, calls, deps, input } = setup(open);
      // A lock from an earlier send of the OTHER coin still pauses this wallet.
      assert.equal(lock.set({ from: WALLET, asset: open.asset === "GRAM" ? "USDT" : "GRAM", seqno: 7, validUntil: 1_700_000_000 }), true);
      const opened = initialSendState(WALLET, input.initialAsset, lockOpen(lock.read(WALLET)));
      assert.equal(opened.unknown, true, "opens on the lock");
      await runPrepare(opened, WALLET, BAL, deps, () => {});
      // Even a state that didn't open locked (lock written by another tab after open) is refused by prepare's own read.
      let s: SendState = initialSendState(WALLET, input.initialAsset, false);
      const dispatch = (a: SendAction) => { s = sendReducer(s, a); };
      dispatch({ type: "to", value: OTHER_UQ });
      dispatch({ type: "go", step: "amount" });
      dispatch({ type: "amount", value: "1" });
      await runPrepare(s, WALLET, BAL, deps, dispatch);
      assert.deepEqual(calls, { ton: 0, usdt: 0 });
      assert.equal(s.unknown, true);
    });
  }
});
