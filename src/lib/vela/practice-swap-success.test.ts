// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

// Joe, 2026-12-29: Practice buy had no approved checkmark screen, so he
// bought again because he was not sure it worked. Mainnet already shows a
// gold-check Success sheet; Practice only toasted "Signed in sandbox" for
// 2.4s and kept the amount filled in. Practice swap approve must now land
// on an approved sheet with exact amounts, labeled Practice with no real
// money moved and no fake transaction ID / Solscan link. The same intent
// approved twice (double tap) applies once. Done clears the Swap amount
// and lands Home like mainnet. Mainnet confirm/success stay untouched.

const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => (memory.has(key) ? memory.get(key)! : null),
    setItem: (key: string, value: string) => memory.set(key, String(value)),
    removeItem: (key: string) => memory.delete(key),
    clear: () => memory.clear(),
    key: (index: number) => [...memory.keys()][index] ?? null,
    get length() {
      return memory.size;
    },
  },
  configurable: true,
});

const { useVela } = await import("./store.ts");
type TxIntent = import("./provider.ts").TxIntent;

const PHRASE = "amber anchor apple arch armor atlas atom august basin beach birch blade".split(" ");

function swapIntent(): TxIntent {
  return {
    kind: "swap",
    origin: "https://solportal.wallet",
    site: "SolPortal Swap",
    verified: true,
    title: "Swap SOL for USDC",
    input: "SOL",
    output: "USDC",
    amountIn: 1,
    amountOut: 176.84,
    feeUsd: 1.52,
    networkFeeSol: 0.00005,
    effects: [
      { symbol: "SOL", delta: -1, usd: -178.42 },
      { symbol: "USDC", delta: 176.84, usd: 176.84 },
    ],
    authorities: [],
    warnings: [],
  };
}

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

afterEach(() => {
  useVela.getState().resetWallet();
  useVela.setState({ toast: null, lastSignature: null, browser: null, sheet: null });
  memory.clear();
});

describe("Practice swap approved screen", () => {
  it("approve lands on the Practice success sheet with exact amounts, not a toast", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    useVela.setState({ tab: "swap", sheet: { kind: "sign", intent: swapIntent() } });
    useVela.getState().approve(useVela.getState().sheet!.kind === "sign" ? (useVela.getState().sheet as { intent: TxIntent }).intent : swapIntent());
    const state = useVela.getState();
    assert.deepEqual(state.sheet, {
      kind: "practice-swap-success",
      input: "SOL",
      output: "USDC",
      amountIn: 1,
      amountOut: 176.84,
    });
    assert.equal(state.toast, null, "no generic Signed in sandbox toast over the approved sheet");
  });

  it("approving the same intent twice applies once (double tap)", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    const before = { ...useVela.getState().holdings };
    const swapsBefore = useVela.getState().activity.filter((item) => item.kind === "swap").length;
    const intent = swapIntent();
    useVela.getState().approve(intent);
    useVela.getState().approve(intent);
    const after = useVela.getState();
    assert.ok(Math.abs(after.holdings.SOL - (before.SOL - 1 - 0.00005)) < 1e-9, "debited once");
    assert.ok(Math.abs(after.holdings.USDC - (before.USDC + 176.84)) < 1e-9, "credited once");
    assert.equal(after.activity.filter((item) => item.kind === "swap").length, swapsBefore + 1);
  });

  it("a fresh intent after success still applies (guard is per intent, not a lockout)", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    const before = { ...useVela.getState().holdings };
    useVela.getState().approve(swapIntent());
    useVela.getState().approve(swapIntent());
    const after = useVela.getState();
    assert.ok(Math.abs(after.holdings.USDC - (before.USDC + 176.84 * 2)) < 1e-9);
  });

  it("Done clears the Swap amount signal and lands Home", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    useVela.setState({ tab: "swap" });
    const seqBefore = useVela.getState().swapAmountResetSeq;
    useVela.getState().approve(swapIntent());
    assert.equal(useVela.getState().swapAmountResetSeq, seqBefore + 1, "approve asks Swap to clear its amount");
    useVela.getState().finishPracticeSwapSuccess();
    const state = useVela.getState();
    assert.equal(state.tab, "home");
    assert.equal(state.sheet, null);
    assert.equal(state.swapPrefill, null);
  });

  it("other Practice intents keep their old feedback (swap-only scope)", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    useVela.getState().approve({
      kind: "send",
      origin: "https://solportal.wallet",
      site: "SolPortal Send",
      verified: true,
      title: "Send SOL",
      symbol: "SOL",
      amount: 0.1,
      to: "11111111111111111111111111111111",
      networkFeeSol: 0.00005,
      effects: [{ symbol: "SOL", delta: -0.1, usd: -17.84 }],
      authorities: [],
      warnings: [],
    });
    assert.equal(useVela.getState().sheet, null);
    assert.equal(useVela.getState().toast, "Signed in sandbox");
  });
});

describe("Practice success sheet wiring (source guards)", () => {
  it("sheet copy is Practice-labeled with no fake tx or Solscan", () => {
    const sheets = source("../../components/vela/sheets.tsx");
    assert.match(sheets, /practice-swap-success/);
    assert.match(sheets, /Practice — no real money moved/);
    assert.match(sheets, /Practice swap complete/);
    const start = sheets.indexOf("function PracticeSwapSuccessSheet");
    assert.ok(start >= 0, "PracticeSwapSuccessSheet exists");
    const body = sheets.slice(start);
    assert.doesNotMatch(body, /solscan/i);
    assert.doesNotMatch(body, /Transaction ID/);
    assert.match(body, /finishPracticeSwapSuccess/);
  });

  it("Swap clears its amount on the reset signal; mainnet success files untouched by this lane", () => {
    const swap = source("../../components/vela/swap-view.tsx");
    assert.match(swap, /swapAmountResetSeq/);
    assert.match(swap, /setAmount\(""\)/);
    assert.match(swap, /swapAmountResetSeq > 0 \? "" : "1"/);
    // Mainnet success keeps its real transaction ID + Solscan (unchanged behavior).
    const mainnet = source("../../components/vela/mainnet-success.tsx");
    assert.match(mainnet, /Transaction ID/);
    assert.match(mainnet, /solscan\.io\/tx/);
  });
});
