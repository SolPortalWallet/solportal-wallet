// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  MAINNET_OTHER_CHAINS,
  MAINNET_PINNED,
  NO_PHRASE_NOTE,
  PORTAL_ETH_MINT,
  SOL_MINT,
  mainnetHomeBalanceDisplay,
  mainnetPortfolio,
  mergeEvidencedHolds,
  NO_EVIDENCED_HOLDS,
  otherChainRowVisible,
  NO_OTHER_CHAIN_AMOUNTS,
  otherChainHomeNote,
  parseChainAmount,
} from "./mainnet-portfolio.ts";
import { isXchainTarget } from "./xchain-targets.ts";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const ODD = "Odd1111111111111111111111111111111111111111";

test("before the balance is read: no total, no rows", () => {
  const p = mainnetPortfolio({ solLamports: null, sol: { priceUsd: 150, icon: null, change24hPct: 1 }, tokens: [], meta: {} });
  assert.equal(p.totalUsd, null);
  assert.deepEqual(p.rows, []);
  assert.deepEqual(p.chartHoldings, []);
});

test("SOL plus priced tokens sum to the USD total, SOL row first, tokens by value", () => {
  const p = mainnetPortfolio({
    solLamports: 2_000_000_000,
    sol: { priceUsd: 100, icon: "sol.png", change24hPct: -2 },
    tokens: [
      { account: "a1", mint: ODD, amountRaw: "5", uiAmount: 5, decimals: 0 },
      { account: "a2", mint: BONK, amountRaw: "1000", uiAmount: 1000, decimals: 5 },
      { account: "a3", mint: BONK, amountRaw: "0", uiAmount: 0, decimals: 5 },
    ],
    meta: { [BONK]: { symbol: "BONK", name: "Bonk", icon: "bonk.png", priceUsd: 0.01 } },
  });
  assert.equal(p.totalUsd, 210);
  assert.deepEqual(p.rows.map((r) => r.symbol), ["SOL", "BONK", "Odd1…"]);
  assert.equal(p.rows[0]!.mint, SOL_MINT);
  assert.equal(p.rows[0]!.change24hPct, -2);
  assert.equal(p.rows[2]!.usd, null);
  assert.deepEqual(p.chartHoldings, [
    { mint: SOL_MINT, amount: 2, price: 100 },
    { mint: BONK, amount: 1000, price: 0.01 },
  ]);
});

test("held SOL without a price: no total rather than a wrong one", () => {
  const p = mainnetPortfolio({ solLamports: 1_000_000_000, sol: { priceUsd: null, icon: null, change24hPct: null }, tokens: [], meta: {} });
  assert.equal(p.totalUsd, null);
  assert.equal(p.rows[0]!.usd, null);
});

test("empty wallet: a real $0 total, SOL row kept, nothing to chart", () => {
  const p = mainnetPortfolio({ solLamports: 0, sol: null, tokens: [], meta: {} });
  assert.equal(p.totalUsd, 0);
  assert.equal(p.rows.length, 1);
  assert.deepEqual(p.chartHoldings, []);
});

test("pinned main coins list at 0 after held tokens and never change the total", () => {
  const usdc = MAINNET_PINNED[0]!;
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [{ account: "acc1", mint: usdc.mint, amountRaw: "2000000", uiAmount: 2, decimals: 6 }],
    meta: { [usdc.mint]: { symbol: "USDC", name: "USD Coin", icon: null, priceUsd: 1 } },
    pinned: MAINNET_PINNED,
    pinnedQuotes: { [MAINNET_PINNED.find((pin) => pin.symbol === "BONK")!.mint]: { priceUsd: 0.5, icon: "x", change24hPct: 1 } },
  });
  assert.equal(p.totalUsd, 102);
  assert.equal(p.rows.filter((r) => r.mint === usdc.mint).length, 1, "held USDC not duplicated by its pin");
  const pins = p.rows.filter((r) => r.pinned);
  assert.equal(pins.length, MAINNET_PINNED.length - 1);
  assert.ok(pins.every((r) => r.amount === 0 && r.usd === 0));
  assert.equal(p.rows.findIndex((r) => r.pinned), 2, "pins come after SOL and held tokens");
  assert.equal(pins.find((r) => r.symbol === "BONK")?.priceUsd, 0.5);
  assert.equal(p.chartHoldings.length, 2);
});

test("no pinned rows until the balance has loaded", () => {
  const p = mainnetPortfolio({ solLamports: null, sol: null, tokens: [], meta: {}, pinned: MAINNET_PINNED });
  assert.equal(p.rows.length, 0);
});

test("WIF is no longer a pinned Home coin", () => {
  assert.equal(MAINNET_PINNED.some((p) => p.symbol === "WIF"), false);
});

test("ETH and BTC rows: held amounts count in the total and chart at the wrapped-mint price", () => {
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [],
    meta: {},
    pinned: MAINNET_PINNED,
    otherChains: [
      { chain: "eth", amount: 0.5, quote: { priceUsd: 3000, icon: null, change24hPct: 2 } },
      { chain: "btc", amount: 0, quote: { priceUsd: 90000, icon: null, change24hPct: -1 } },
    ],
  });
  assert.equal(p.totalUsd, 1600);
  const eth = p.rows.find((r) => r.chain === "eth")!;
  assert.equal(eth.symbol, "ETH");
  assert.equal(eth.name, "Ethereum");
  assert.equal(eth.mint, PORTAL_ETH_MINT);
  assert.equal(eth.icon, "/tokens/eth.webp");
  assert.equal(eth.xchain, "eth.eth");
  assert.equal(eth.usd, 1500);
  assert.equal(eth.change24hPct, 2);
  assert.equal(p.rows.find((r) => r.chain === "btc")?.amount, 0, "known-0 BTC row still lists (big four always, Joe 2026-12-22)");
  assert.deepEqual(p.rows.filter((r) => r.chain).map((r) => r.symbol), ["ETH", "BNB", "BTC", "GRAM"]);
  assert.deepEqual(p.chartHoldings, [
    { mint: SOL_MINT, amount: 1, price: 100 },
    { mint: PORTAL_ETH_MINT, amount: 0.5, price: 3000 },
  ]);
  assert.ok(p.rows.findIndex((r) => r.chain) < p.rows.findIndex((r) => r.pinned), "chain rows come before pins");
});

test("held-only rule: >0 (dust too) shows, known 0 hides, unknown shows only with evidenced hold", () => {
  assert.equal(otherChainRowVisible(0.5, false), true);
  assert.equal(otherChainRowVisible(0.000000000000000001, false), true, "1 wei of dust still shows");
  assert.equal(otherChainRowVisible(0, false), false);
  assert.equal(otherChainRowVisible(0, true), false, "a known 0 hides even after a hold (spent/sold)");
  assert.equal(otherChainRowVisible(null, false), false, "unknown, no evidence: no invented row");
  assert.equal(otherChainRowVisible(null, true), true, "unknown with evidenced hold: row stays, amount stays null");
  assert.equal(otherChainRowVisible(Number.NaN, false), false);
  assert.equal(otherChainRowVisible(-1, false), false);
  assert.equal(otherChainRowVisible(Number.POSITIVE_INFINITY, false), false);
});

test("unknown other-chain balance with no evidenced hold (private-key, locked, watch, first failed read): amount stays null, total unchanged", () => {
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [],
    meta: {},
    otherChains: [
      { chain: "eth", amount: null, quote: { priceUsd: 3000, icon: null, change24hPct: null } },
      { chain: "btc", amount: null, quote: null },
    ],
  });
  assert.equal(p.totalUsd, 100);
  assert.deepEqual(p.rows.filter((r) => r.chain).map((r) => r.symbol), ["ETH", "BNB", "BTC", "GRAM"], "big four always list");
  assert.ok(p.rows.filter((r) => r.chain).every((r) => r.amount === null && r.usd === null), "unknown stays null in state, never a known 0");
  assert.equal(p.chartHoldings.length, 1);
});

test("unknown balance with evidenced hold: row stays as amount null, never a known 0, total unchanged", () => {
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [],
    meta: {},
    otherChains: [
      { chain: "eth", amount: null, evidencedHold: true, quote: { priceUsd: 3000, icon: null, change24hPct: null } },
      { chain: "btc", amount: null, quote: null },
    ],
  });
  assert.equal(p.totalUsd, 100);
  const chainRows = p.rows.filter((r) => r.chain);
  assert.deepEqual(chainRows.map((r) => r.chain), ["eth", "bsc", "btc", "ton"], "big four always list");
  assert.equal(chainRows[0]!.amount, null, "unknown is null, not 0");
  assert.equal(chainRows[0]!.usd, null);
  assert.equal(p.chartHoldings.length, 1);
});

test("all known-0 cross-chain coins: big four list at zero, pinned Solana coins untouched", () => {
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [],
    meta: {},
    pinned: MAINNET_PINNED,
    otherChains: MAINNET_OTHER_CHAINS.map((c) => ({ chain: c.chain, amount: 0, quote: null })),
  });
  assert.deepEqual(p.rows.filter((r) => r.chain).map((r) => r.symbol), ["ETH", "BNB", "BTC", "GRAM"]);
  assert.ok(p.rows.filter((r) => r.chain).every((r) => r.amount === 0 && r.usd === 0));
  assert.equal(p.rows.filter((r) => r.pinned).length, MAINNET_PINNED.length, "Solana pins unchanged");
  assert.equal(p.totalUsd, 100);
});

test("held ETH without a price stays out of the total rather than guessed", () => {
  const p = mainnetPortfolio({
    solLamports: 0,
    sol: null,
    tokens: [],
    meta: {},
    otherChains: [{ chain: "eth", amount: 1, quote: { priceUsd: null, icon: null, change24hPct: null } }],
  });
  assert.equal(p.totalUsd, 0);
  assert.equal(p.rows.find((r) => r.chain === "eth")!.usd, null);
  assert.deepEqual(p.chartHoldings, []);
});

test("held Portal-wrapped ETH on Solana does not hide the native ETH row, and a pin matching it still shows", () => {
  const p = mainnetPortfolio({
    solLamports: 0,
    sol: null,
    tokens: [{ account: "w1", mint: PORTAL_ETH_MINT, amountRaw: "100000000", uiAmount: 1, decimals: 8 }],
    meta: { [PORTAL_ETH_MINT]: { symbol: "ETH", name: "Ether (Portal)", icon: null, priceUsd: 3000 } },
    otherChains: [{ chain: "eth", amount: 2, quote: { priceUsd: 3000, icon: null, change24hPct: null } }],
  });
  assert.equal(p.totalUsd, 9000);
  assert.equal(p.rows.filter((r) => r.mint === PORTAL_ETH_MINT).length, 2);
  assert.equal(new Set(p.rows.map((r) => r.key)).size, p.rows.length, "row keys unique");
});

test("no ETH/BTC rows until the SOL balance has loaded", () => {
  const p = mainnetPortfolio({ solLamports: null, sol: null, tokens: [], meta: {}, otherChains: [{ chain: "eth", amount: 1, quote: null }] });
  assert.equal(p.rows.length, 0);
});

test("parseChainAmount reads decimal strings only", () => {
  assert.equal(parseChainAmount("0.0123"), 0.0123);
  assert.equal(parseChainAmount("2"), 2);
  assert.equal(parseChainAmount(null), null);
  assert.equal(parseChainAmount("-1"), null);
  assert.equal(parseChainAmount("1e3"), null);
  assert.equal(parseChainAmount(""), null);
  assert.equal(parseChainAmount("0x10"), null);
  assert.equal(parseChainAmount("1,5"), null);
  assert.equal(parseChainAmount("NaN"), null);
});

test("other-chain coins open the Swap to other chains targets with bundled icons", () => {
  assert.deepEqual(
    MAINNET_OTHER_CHAINS.map((c) => [c.chain, c.symbol, c.xchain]),
    [
      ["eth", "ETH", "eth.eth"],
      ["bsc", "BNB", "bsc.bnb"],
      ["btc", "BTC", "btc.btc"],
      ["ton", "GRAM", "ton.gram"],
    ],
  );
  for (const c of MAINNET_OTHER_CHAINS) {
    assert.ok(isXchainTarget(c.xchain));
    assert.match(c.icon, /^\/tokens\/[a-z0-9-]+\.(webp|svg)$/);
    assert.ok(existsSync(new URL(`../../../public${c.icon}`, import.meta.url)), `${c.icon} bundled`);
  }
  assert.match(NO_PHRASE_NOTE, /imported from a private key/);
  assert.match(NO_PHRASE_NOTE, /Add companion addresses in Security/);
});

test("BNB and GRAM rows: all priced, chart sums to the total, no double-count", () => {
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [],
    meta: {},
    otherChains: [
      { chain: "eth", amount: 0.5, quote: { priceUsd: 3000, icon: null, change24hPct: 2 } },
      { chain: "bsc", amount: 2, quote: { priceUsd: 442, icon: null, change24hPct: 0.85 } },
      { chain: "btc", amount: 0, quote: { priceUsd: 90000, icon: null, change24hPct: null } },
      { chain: "ton", amount: 40, quote: { priceUsd: 0.75, icon: null, change24hPct: -1.83 } },
    ],
  });
  // 100 SOL + 1500 ETH + 884 BNB + 30 GRAM, each chain counted exactly once.
  assert.equal(p.totalUsd, 100 + 1500 + 884 + 30);
  const byChain = Object.fromEntries(p.rows.filter((r) => r.chain).map((r) => [r.chain, r]));
  assert.equal(byChain.base, undefined, "no Base row (Joe, 2026-12-22)");
  assert.equal(byChain.bsc!.amount, 2);
  assert.equal(byChain.bsc!.priceUsd, 442);
  assert.equal(byChain.bsc!.usd, 884);
  assert.equal(byChain.bsc!.change24hPct, 0.85);
  assert.equal(byChain.ton!.symbol, "GRAM");
  assert.equal(byChain.ton!.amount, 40);
  assert.equal(byChain.ton!.priceUsd, 0.75);
  assert.equal(byChain.ton!.usd, 30);
  assert.equal(byChain.ton!.change24hPct, -1.83);
  // Chart: ETH under the Portal mint; BNB/GRAM ride flat under native ids so the
  // line sums to the total without faking a gain or a price history.
  assert.deepEqual(p.chartHoldings, [
    { mint: SOL_MINT, amount: 1, price: 100 },
    { mint: PORTAL_ETH_MINT, amount: 0.5, price: 3000 },
    { mint: "native-bnb", amount: 2, price: 442 },
    { mint: "native-gram", amount: 40, price: 0.75 },
  ]);
});

test("BNB/GRAM without a fresh price dash and stay outside the total, never fake 0", () => {
  for (const quote of [null, undefined, { priceUsd: null, icon: null, change24hPct: null }, { priceUsd: 0, icon: null, change24hPct: 1 }, { priceUsd: -5, icon: null, change24hPct: 1 }]) {
    const p = mainnetPortfolio({
      solLamports: 1_000_000_000,
      sol: { priceUsd: 100, icon: null, change24hPct: null },
      tokens: [],
      meta: {},
      otherChains: [
        { chain: "bsc", amount: 2, quote },
        { chain: "ton", amount: 40, quote },
      ],
    });
    assert.equal(p.totalUsd, 100, `quote ${JSON.stringify(quote)} adds nothing`);
    const byChain = Object.fromEntries(p.rows.filter((r) => r.chain).map((r) => [r.chain, r]));
    assert.equal(byChain.bsc!.priceUsd, null);
    assert.equal(byChain.bsc!.usd, null, "dash, not $0");
    assert.equal(byChain.bsc!.change24hPct, null);
    assert.equal(byChain.ton!.usd, null);
    assert.deepEqual(p.chartHoldings, [{ mint: SOL_MINT, amount: 1, price: 100 }]);
  }
  // Unknown balance with a real price still dashes the USD value.
  const unknown = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [],
    meta: {},
    otherChains: [{ chain: "bsc", amount: null, evidencedHold: true, quote: { priceUsd: 442, icon: null, change24hPct: 1 } }],
  });
  const bnb = unknown.rows.find((r) => r.chain === "bsc")!;
  assert.equal(bnb.amount, null);
  assert.equal(bnb.usd, null);
  assert.equal(unknown.totalUsd, 100);
});

test("mergeEvidencedHolds: >0 evidences, known 0 clears, unknown keeps evidence only for the same wallet", () => {
  const held = { eth: true, bsc: false, btc: true, ton: false };
  const failed = { ...NO_OTHER_CHAIN_AMOUNTS };
  assert.deepEqual(mergeEvidencedHolds(held, true, failed), held, "failed re-read, same wallet: evidenced rows stay as —");
  assert.deepEqual(mergeEvidencedHolds(held, false, failed), NO_EVIDENCED_HOLDS, "wallet switch/lock: evidence cleared, nothing invented");
  assert.deepEqual(
    mergeEvidencedHolds(held, true, { eth: 0, bsc: 2, btc: null, ton: 0.000000001 }),
    { eth: false, bsc: true, btc: true, ton: true },
    "known 0 clears (spent), dust evidences, unknown keeps prior evidence",
  );
  assert.deepEqual(mergeEvidencedHolds(null, false, { ...failed, eth: 0 }), NO_EVIDENCED_HOLDS, "first read 0 evidences nothing");
});

test("otherChainHomeNote: always-listed states are honest and zero/not-held needs no line", () => {
  const all = { eth: 0, bsc: 0, btc: 0, ton: 0 };
  assert.match(otherChainHomeNote({ status: "locked", loading: false, amounts: NO_OTHER_CHAIN_AMOUNTS })!, /Unlock with your SolPortal password/);
  assert.equal(otherChainHomeNote({ status: "no-phrase", loading: false, amounts: NO_OTHER_CHAIN_AMOUNTS }), NO_PHRASE_NOTE);
  assert.equal(otherChainHomeNote({ status: null, loading: false, amounts: NO_OTHER_CHAIN_AMOUNTS }), null, "loading invents no wall of text");
  assert.equal(otherChainHomeNote({ status: "ok", loading: true, amounts: NO_OTHER_CHAIN_AMOUNTS }), null);
  assert.match(
    otherChainHomeNote({ status: "ok", loading: false, amounts: { ...all, eth: null, btc: null } })!,
    /Couldn't read your ETH, BTC balances just now\. Tap refresh/,
    "any settled failed read is named, even with no evidenced hold (fresh session, Joe 2026-12-31)",
  );
  assert.match(
    otherChainHomeNote({
      status: "ok",
      loading: false,
      amounts: { ...all, eth: null, btc: null },
      evidenced: { ...NO_EVIDENCED_HOLDS, eth: true, btc: true },
    })!,
    /Couldn't read your ETH, BTC balances just now\. Tap refresh/,
  );
  assert.match(
    otherChainHomeNote({ status: "ok", loading: false, amounts: { ...all, bsc: 1, ton: 2 }, quotedChains: [] })!,
    /BNB and GRAM prices couldn't load just now — shown by amount only and not counted in the USD total/,
  );
  assert.match(
    otherChainHomeNote({ status: "ok", loading: false, amounts: { ...all, bsc: 1, ton: 2 }, quotedChains: ["bsc"] })!,
    /GRAM price couldn't load/,
  );
  assert.equal(otherChainHomeNote({ status: "ok", loading: false, amounts: { ...all, bsc: 1, ton: 2 }, quotedChains: ["bsc", "ton"] }), null, "priced BNB/GRAM need no note");
  assert.equal(otherChainHomeNote({ status: "ok", loading: false, amounts: all, quotedChains: [] }), null, "all zero: rows list at zero, no note");
});

test("locked/unknown big-four rows name Locked / dash / Couldn't read on mainnet Home, never fake 0 (Joe 2026-12-31)", () => {
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [],
    meta: {},
    pinned: MAINNET_PINNED,
    otherChains: [
      { chain: "eth", amount: null, quote: { priceUsd: 3000, icon: null, change24hPct: 1 } },
      { chain: "bsc", amount: 0, quote: { priceUsd: 442, icon: null, change24hPct: null } },
      { chain: "btc", amount: 0.5, quote: { priceUsd: 90000, icon: null, change24hPct: null } },
      { chain: "ton", amount: 2, quote: null },
    ],
  });
  const byChain = Object.fromEntries(p.rows.filter((r) => r.chain).map((r) => [r.chain, r]));
  // Unknown: the row names why, USD dashes, amount/usd stay null and out of the total.
  assert.deepEqual(mainnetHomeBalanceDisplay(byChain.eth!, { status: "locked", loading: false }), { amountText: "Locked", usdText: "—" });
  assert.deepEqual(mainnetHomeBalanceDisplay(byChain.eth!, { status: null, loading: false }), { amountText: "—", usdText: "—" }, "deriving dashes");
  assert.deepEqual(mainnetHomeBalanceDisplay(byChain.eth!, { status: "ok", loading: true }), { amountText: "—", usdText: "—" }, "loading dashes, never Couldn't read early");
  assert.deepEqual(mainnetHomeBalanceDisplay(byChain.eth!, { status: "no-phrase", loading: false }), { amountText: "—", usdText: "—" }, "private-key wallet dashes, note explains");
  assert.deepEqual(mainnetHomeBalanceDisplay(byChain.eth!, { status: "ok", loading: false }), { amountText: "Couldn't read", usdText: "—" }, "settled failed read named");
  assert.equal(byChain.eth!.amount, null);
  assert.equal(byChain.eth!.usd, null);
  assert.equal(p.totalUsd, 100 + 0.5 * 90000, "unknown ETH and unpriced GRAM never total as known zero/value");
  assert.deepEqual(p.chartHoldings.map((h) => h.mint), [SOL_MINT, byChain.btc!.mint], "unknown/unpriced rows stay out of the chart");
  // Known zero and known nonzero render from their real amounts: no display override.
  assert.deepEqual(mainnetHomeBalanceDisplay(byChain.bsc!, { status: "locked", loading: false }), {}, "known real 0 stays 0 even locked-state");
  assert.deepEqual(mainnetHomeBalanceDisplay(byChain.btc!, { status: "ok", loading: false }), {});
  // Held amount with no price keeps its amount and a dashed value.
  assert.deepEqual(mainnetHomeBalanceDisplay(byChain.ton!, { status: "ok", loading: false }), {});
  assert.equal(byChain.ton!.usd, null);
  // Non-chain rows never get the placeholder, even if a future row is unknown.
  assert.deepEqual(mainnetHomeBalanceDisplay({ amount: null, usd: null }, { status: "locked", loading: false }), {});
  assert.deepEqual(mainnetHomeBalanceDisplay(p.rows.find((r) => r.pinned)!, { status: "locked", loading: false }), {});
  // Wiring: mainnet Home passes the display override; Practice Home never imports it.
  const mainnetHome = readFileSync(new URL("../../components/vela/mainnet-home.tsx", import.meta.url), "utf8");
  assert.match(mainnetHome, /mainnetHomeBalanceDisplay\(row, \{ status: otherChains\.status, loading: otherChains\.loading \}\)/);
  assert.match(mainnetHome, /usdText=\{display\.usdText\}/);
  const practiceHome = readFileSync(new URL("../../components/vela/home.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(practiceHome, /mainnetHomeBalanceDisplay/);
  assert.match(practiceHome, /usdText/, "shared AssetRow accepts the mainnet-only value override");
});

test("Practice and watch-only Home never read real other-chain balances; Practice rows come from local holdings only", () => {
  const practiceWatch = readFileSync(new URL("../../components/vela/home.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(practiceWatch, /useOtherChainBalances|fetchChainBalance|MAINNET_OTHER_CHAINS/);
  assert.match(practiceWatch, /practiceChainHomeRows\(practiceChainHoldings\)/, "Practice big-four rows read local credited holdings, never the chain");
  const mainnetHome = readFileSync(new URL("../../components/vela/mainnet-home.tsx", import.meta.url), "utf8");
  assert.match(mainnetHome, /useOtherChainBalances/);
  assert.match(mainnetHome, /evidencedHold: otherChains\.evidenced\[coin\.chain\]/);
  assert.match(mainnetHome, /home-other-chain-note/);
  const hook = readFileSync(new URL("./use-other-chain-balances.ts", import.meta.url), "utf8");
  assert.match(hook, /mergeEvidencedHolds/, "session evidence is merged in the hook");
  assert.match(hook, /state\.key\.startsWith\(`\$\{addrKey\}\|`\)/, "amounts/evidence are address-keyed: a switch clears them");
  // L1: lock/switch drops stored evidence (setState(null)), not just masks it in the return —
  // unlocking/switching back must re-earn evidence from a fresh known >0 read.
  assert.match(hook, /if \(state && \(!addrKey \|\| !state\.key\.startsWith\(`\$\{addrKey\}\|`\)\)\) setState\(null\)/, "lock/switch clears stored evidence");
  // L2: known rows publish before the bounded retry; the retry only republishes merged unknowns.
  assert.ok(hook.indexOf("publish(fresh, freshTokens, unknown.length === 0 && unknownTokens.length === 0)") < hook.indexOf("setTimeout(resolve, RETRY_DELAY_MS)"), "known rows are not delayed by the retry");
  assert.match(hook, /publish\(merged, \{ \.\.\.freshTokens, \.\.\.retryTokens \}, true\)/, "retry result republishes merged native + token amounts");
});
