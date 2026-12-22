// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { marketCreditedDoorAllowed, marketDoorAfterGate, marketDoorBuyPlan, marketDoorSellPlan, marketDoorToken, marketDoorTradeToken } from "./market-coin-door.ts";
import { marketPriceText } from "./market-display.ts";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";
const coin = (over: Record<string, unknown> = {}) =>
  marketDoorToken({ network: "sol", address: BONK, symbol: "BONK", name: "Bonk", decimals: 5, priceUsd: 0.00000179, image: null, ...over } as Parameters<typeof marketDoorToken>[0]);
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("Market credited door", () => {
  it("opens only ready mainnet, not watching; locked is not a gate input", () => {
    assert.equal(marketCreditedDoorAllowed({ ready: true, network: "mainnet", watching: false }), true);
    assert.equal(marketCreditedDoorAllowed({ ready: false, network: "mainnet", watching: false }), false);
    assert.equal(marketCreditedDoorAllowed({ ready: true, network: "playground", watching: false }), false);
    assert.equal(marketCreditedDoorAllowed({ ready: true, network: "mainnet", watching: true }), false);
  });

  it("validates exact mint for viewing; decimals gate trade, never another chain or a repaired row", () => {
    assert.equal(coin()?.mint, BONK);
    assert.equal(coin({ network: "eth" }), null);
    assert.equal(coin({ address: ` ${BONK}` }), null, "padded mint is a bad row");
    assert.equal(coin({ address: "0OIl-not-base58" }), null);
    assert.equal(coin({ address: null }), null);
    // Viewing opens without proven decimals (Joe, 2026-12-22); junk reads
    // unproven, and marketDoorTradeToken is the trade gate (demo-three-fixes).
    assert.equal(coin({ decimals: null })?.decimals, null);
    assert.equal(coin({ decimals: 5.5 })?.decimals, null);
    assert.equal(coin({ decimals: 19 })?.decimals, null);
    assert.equal(coin({ symbol: "  " }), null);
    assert.equal(coin({ priceUsd: Number.NaN })?.priceUsd, null);
    assert.equal(coin({ priceUsd: -1 })?.priceUsd, null);
  });

  it("keeps a same-symbol copycat exact in both plans", () => {
    const copycat = marketDoorTradeToken(coin({ symbol: "SOL", name: "Solana" })!, null)!;
    const buy = marketDoorBuyPlan(copycat);
    assert.deepEqual([buy.input, buy.output, buy.buy, buy.token.mint], ["SOL", "SOL", true, BONK]);
    const sell = marketDoorSellPlan(copycat);
    assert.deepEqual([sell.input, sell.output, sell.sell, sell.token.mint], ["SOL", "SOL", true, BONK], "look-alike SOL still sells into real SOL");
  });

  it("plans Buy and Sell by exact mint, wSOL never a card on-ramp", () => {
    const bonk = marketDoorTradeToken(coin()!, null)!;
    assert.deepEqual([marketDoorBuyPlan(bonk).input, marketDoorSellPlan(bonk).output], ["SOL", "SOL"]);
    const usdc = marketDoorTradeToken(coin({ address: USDC, symbol: "USDC", decimals: 6 })!, null)!;
    assert.deepEqual([marketDoorBuyPlan(usdc).input, marketDoorSellPlan(usdc).output], ["SOL", "SOL"]);
    const sol = marketDoorTradeToken(coin({ address: SOL, symbol: "SOL", decimals: 9 })!, null)!;
    assert.equal(marketDoorBuyPlan(sol).input, "USDC");
    assert.equal(marketDoorSellPlan(sol).output, "USDC");
    for (const plan of [marketDoorBuyPlan(sol), marketDoorSellPlan(sol)]) assert.equal("card" in plan, false);
  });

  it("prints tiny rail prices whole, never an ellipsis or fake zero", () => {
    assert.equal(marketPriceText(142.37), "$142.37");
    assert.equal(marketPriceText(0.00438), "$0.00438");
    assert.equal(marketPriceText(0.000538), "$0.000538");
    assert.equal(marketPriceText(0.00000712), "$0.0₅712");
    assert.equal(marketPriceText(9.996e-6), "$0.0₄100", "rounding promotion recounts the zeros");
    assert.equal(marketPriceText(1e-9), "$0.0₈100");
    assert.equal(marketPriceText(5e-13), "$0.0₁₂500");
    assert.equal(marketPriceText(0), "$0.00");
    for (const v of [null, undefined, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(marketPriceText(v), "—");
  });

  it("wires one door, one holdings read, and no live ticks in the old series", () => {
    const board = read("../../components/vela/market-board.tsx");
    const view = read("../../components/vela/market-view.tsx");
    const swap = read("../../components/vela/swap-view.tsx");
    const store = read("./store.ts");
    const asset = read("../../components/vela/asset-sheet.tsx");
    // Board viewing door opens on exact mint before any swap block;
    // decimals gate Swap inside the sheet, never the tap itself.
    assert.ok(board.indexOf("onOpenSolanaCoin(coin)") < board.indexOf("so Swap is blocked"));
    assert.match(board, /xchainDestinationForCoin/, "other chains keep their door");
    assert.equal(view.match(/useMainnetHoldings\(/g)?.length, 1, "no second holdings read");
    assert.match(view, /key=\{door\.mint\}/, "sheet keyed by exact mint");
    assert.match(view, /onOpenCredited=\{credited \? setDoor : undefined\}/, "search shares the gate");
    assert.match(store, /sell: from\.sell/, "sell survives openSwap");
    const sell = swap.slice(swap.indexOf("if (prefill.sell)"), swap.indexOf("const first = resolve"));
    assert.match(sell, /coin\.mint !== meta\.mint/);
    assert.match(sell, /coin\.decimals !== meta\.decimals/);
    assert.match(sell, /receive\.mint !== pair\.receiveMint/);
    assert.match(sell, /setAmount\(""\)/);
    assert.match(asset, /const series = history\.points;/);
    assert.doesNotMatch(asset, /setLive|MAX_LIVE_POINTS|live ticks alone/);
    assert.match(asset, /Chart unavailable/);
    for (const src of [board, view]) assert.doesNotMatch(src, /amountText \?\? "—"\} \{balance\.symbol/, "balance line never repeats the ticker");
  });

  it("gate loss clears the door and a blank symbol gets words, never silence", () => {
    const door = coin()!;
    assert.equal(marketDoorAfterGate(door, true), door);
    assert.equal(marketDoorAfterGate(door, false), null, "hidden is not enough: state is gone");
    assert.equal(marketDoorAfterGate(null, true), null, "gate return reopens nothing without a tap");
    assert.equal(coin({ symbol: "" }), null);
    const view = read("../../components/vela/market-view.tsx");
    assert.match(view, /marketDoorAfterGate\(current, credited\)/);
    assert.match(view, /no symbol in the feed/);
    assert.match(view, /meta\[token\.mint\]\?\.icon \?\? token\.image/, "exact-mint art preferred");
  });

  it("blocked Buy and Sell clear the amount before the toast", () => {
    const swap = read("../../components/vela/swap-view.tsx");
    const buy = swap.slice(swap.indexOf("if (prefill.buy)"), swap.indexOf("if (prefill.sell)"));
    const sell = swap.slice(swap.indexOf("if (prefill.sell)"), swap.indexOf("const first = resolve"));
    for (const branch of [buy, sell]) {
      assert.ok(branch.indexOf('setAmount("")') < branch.indexOf("Swap is blocked"), "no default 1 under a blocked toast");
    }
    assert.match(swap, /meta\[outTok\.mint\]\?\.icon \?\? outTok\.image/, "sheet prefers exact-mint art");
  });
});
