// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { TOAST_MS, toastInstance } from "./toast.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const BLOCKED = "This coin's mint or decimals couldn't be proven, so Swap is blocked.";

describe("toast lifecycle", () => {
  it("every shown message is a new instance, even the same words twice", () => {
    const first = toastInstance(0, BLOCKED);
    assert.deepEqual(first, { toast: BLOCKED, toastSeq: 1 });
    // Re-tapping another unproven coin re-shows the identical string; it
    // must restart expiry, not inherit the first tap's timer.
    const second = toastInstance(first.toastSeq, BLOCKED);
    assert.deepEqual(second, { toast: BLOCKED, toastSeq: 2 });
    assert.deepEqual(toastInstance(second.toastSeq, null), { toast: null, toastSeq: 2 }, "clearing keeps the sequence");
    assert.equal(TOAST_MS, 2400, "readable expiry, unchanged from the shell's old timer");
  });

  it("viewing opens on exact mint; swap refusal stays fail-closed (Joe, 2026-12-22)", () => {
    const board = read("../../components/vela/market-board.tsx");
    const open = board.slice(board.indexOf("function open(coin: MarketCoin)"), board.indexOf("const watching ="));
    const blockedAt = open.indexOf(BLOCKED);
    assert.ok(blockedAt >= 0, "exact blocked message kept for the no-sheet door");
    assert.match(open.slice(blockedAt, blockedAt + 200), /return;/, "blocked branch returns");
    // The sheet/chart door opens first on a proven exact mint; the swap
    // refusal still precedes every trade door, and decimals proof gates
    // Buy/Sell inside the sheet (marketDoorTradeToken), never the tap.
    assert.ok(open.indexOf("onOpenSolanaCoin(coin)") < blockedAt, "viewing door before swap block");
    assert.ok(blockedAt < open.indexOf("openSwap({"), "refusal before straight-to-Swap");
    assert.match(open, /validCoinDecimals\(coin\.decimals\)/);
    assert.match(open, /!validSolanaMint\(coin\.address\)/);
    const view = read("../../components/vela/market-view.tsx");
    assert.match(view, /marketDoorTradeToken/, "trade gated on proven decimals");
    assert.match(view, /decimals: trade\?\.decimals \?\? null/, "detail page told swap is blocked (Option 2)");
  });

  it("a proven coin clears the stale card before it opens, in Practice and mainnet alike", () => {
    const board = read("../../components/vela/market-board.tsx");
    const open = board.slice(board.indexOf("function open(coin: MarketCoin)"), board.indexOf("const watching ="));
    // One shared board serves Practice and mainnet; every successful door
    // clears first so the list/sheet never wears the blocked card.
    for (const door of ["onOpenSolanaCoin(coin)", "openSwap({", "openPracticeXchain(dest)", "openXchain(dest)"]) {
      const before = open.slice(0, open.indexOf(door));
      assert.ok(before.includes("setToast(null)"), `clear before ${door}`);
    }
    assert.match(board, /practice\?: boolean/, "Practice shares this board");
  });

  it("Market transitions clear the card instead of overlaying the next list", () => {
    const board = read("../../components/vela/market-board.tsx");
    for (const fn of ["function chooseTab", "function chooseNetwork", "function chooseQuery", "function chooseRange", "function chooseSort"]) {
      const body = board.slice(board.indexOf(fn), board.indexOf("\n  }", board.indexOf(fn)));
      assert.match(body, /setToast\(null\)/, `${fn} clears`);
    }
    assert.match(board, /onChange=\{\(event\) => chooseQuery\(event\.target\.value\)\}/, "search edit clears");
    assert.match(board, /onClick=\{\(\) => chooseQuery\(""\)\}/, "search clear clears");
    const view = read("../../components/vela/market-view.tsx");
    assert.match(view, /if \(token\) \{ setToast\(null\); setDoor\(token\); \}/, "sheet open clears");
    assert.match(view, /onClose=\{\(\) => \{ setToast\(null\); setDoor\(null\); \}\}/, "sheet close clears and stays on Market (Joe, 2027-01-02)");
    assert.match(view, /onBuy=\{\(trade\) => \{\s*setToast\(null\);/, "Buy clears");
    assert.match(view, /onSell=\{\(trade\) => \{\s*setToast\(null\);/, "Sell clears");
  });

  it("the shell expires per instance, dismisses by tap, and clears on bottom-nav leave", () => {
    const app = read("../../components/vela/app.tsx");
    assert.match(app, /toastInstance|TOAST_MS/, "shell uses the shared expiry");
    assert.match(app, /window\.setTimeout\(\(\) => setToast\(null\), TOAST_MS\)/);
    assert.match(app, /\}, \[setToast, toast, toastSeq\]\);/, "timer keyed on the instance");
    assert.match(app, /aria-label="Dismiss message"/, "dismissible");
    assert.match(app, /onClick=\{\(\) => setToast\(null\)\}/, "dismiss clears");
    assert.match(app, /if \(!telegram\) setToast\(null\);/, "leaving by bottom nav clears, Telegram untouched");
    const store = read("./store.ts");
    assert.match(store, /toastSeq: number;/, "sequence is ephemeral state");
    assert.match(store, /setToast: \(toast\) => set\(\(state\) => toastInstance\(state\.toastSeq, toast\)\)/);
    assert.doesNotMatch(store.slice(store.indexOf("partialize:")), /toast/, "toast never persists");
  });
});
