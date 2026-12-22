// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  MAINNET_OTHER_CHAINS,
  MAINNET_PINNED,
  NO_PHRASE_NOTE,
  PORTAL_BTC_MINT,
  PORTAL_ETH_MINT,
  SOL_MINT,
  mainnetPortfolio,
  mergeOtherChainAmounts,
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
    pinnedQuotes: { [MAINNET_PINNED[2]!.mint]: { priceUsd: 0.5, icon: "x", change24hPct: 1 } },
  });
  assert.equal(p.totalUsd, 102);
  assert.equal(p.rows.filter((r) => r.mint === usdc.mint).length, 1, "held USDC not duplicated by its pin");
  const pins = p.rows.filter((r) => r.pinned);
  assert.equal(pins.length, MAINNET_PINNED.length - 1);
  assert.ok(pins.every((r) => r.amount === 0 && r.usd === 0));
  assert.equal(p.rows.findIndex((r) => r.pinned), 2, "pins come after SOL and held tokens");
  assert.equal(pins.find((r) => r.symbol === "JUP")?.priceUsd, 0.5);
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
  const btc = p.rows.find((r) => r.chain === "btc")!;
  assert.equal(eth.symbol, "ETH");
  assert.equal(eth.name, "Ethereum");
  assert.equal(eth.mint, PORTAL_ETH_MINT);
  assert.equal(eth.icon, "/tokens/eth.webp");
  assert.equal(eth.xchain, "eth.eth");
  assert.equal(eth.usd, 1500);
  assert.equal(eth.change24hPct, 2);
  assert.equal(btc.mint, PORTAL_BTC_MINT);
  assert.equal(btc.xchain, "btc.btc");
  assert.equal(btc.usd, 0);
  assert.equal(btc.icon, "/tokens/btc.webp");
  assert.deepEqual(p.chartHoldings, [
    { mint: SOL_MINT, amount: 1, price: 100 },
    { mint: PORTAL_ETH_MINT, amount: 0.5, price: 3000 },
  ]);
  assert.ok(p.rows.findIndex((r) => r.chain) < p.rows.findIndex((r) => r.pinned), "chain rows come before pins");
});

test("unknown other-chain balance (private-key wallet, locked, failed read): amount null (—), never fake 0, total unchanged", () => {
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
  for (const row of p.rows.filter((r) => r.chain)) {
    assert.equal(row.amount, null, `${row.symbol} unknown is null, not 0`);
    assert.equal(row.usd, null);
  }
  assert.equal(p.chartHoldings.length, 1);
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
      ["base", "ETH", "base.eth"],
      ["btc", "BTC", "btc.btc"],
      ["ton", "GRAM", "ton.gram"],
    ],
  );
  for (const c of MAINNET_OTHER_CHAINS) {
    assert.ok(isXchainTarget(c.xchain));
    assert.match(c.icon, /^\/tokens\/[a-z]+\.(webp|svg)$/);
    assert.ok(existsSync(new URL(`../../../public${c.icon}`, import.meta.url)), `${c.icon} bundled`);
  }
  assert.match(NO_PHRASE_NOTE, /recovery-phrase wallet/);
});

test("BNB, Base ETH and GRAM rows: all priced, Base merged with ETH in the chart, no double-count", () => {
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [],
    meta: {},
    otherChains: [
      { chain: "eth", amount: 0.5, quote: { priceUsd: 3000, icon: null, change24hPct: 2 } },
      { chain: "bsc", amount: 2, quote: { priceUsd: 442, icon: null, change24hPct: 0.85 } },
      { chain: "base", amount: 0.25, quote: { priceUsd: 3000, icon: null, change24hPct: 2 } },
      { chain: "btc", amount: 0, quote: { priceUsd: 90000, icon: null, change24hPct: null } },
      { chain: "ton", amount: 40, quote: { priceUsd: 0.75, icon: null, change24hPct: -1.83 } },
    ],
  });
  // 100 SOL + 1500 ETH + 884 BNB + 750 Base ETH + 30 GRAM, each chain counted exactly once.
  assert.equal(p.totalUsd, 100 + 1500 + 884 + 750 + 30);
  const byChain = Object.fromEntries(p.rows.filter((r) => r.chain).map((r) => [r.chain, r]));
  assert.equal(byChain.base!.name, "Ether on Base");
  assert.equal(byChain.base!.usd, 750);
  assert.equal(byChain.bsc!.amount, 2);
  assert.equal(byChain.bsc!.priceUsd, 442);
  assert.equal(byChain.bsc!.usd, 884);
  assert.equal(byChain.bsc!.change24hPct, 0.85);
  assert.equal(byChain.ton!.symbol, "GRAM");
  assert.equal(byChain.ton!.amount, 40);
  assert.equal(byChain.ton!.priceUsd, 0.75);
  assert.equal(byChain.ton!.usd, 30);
  assert.equal(byChain.ton!.change24hPct, -1.83);
  // Chart: ETH+Base merge under the Portal mint; BNB/GRAM ride flat under native ids so the
  // line sums to the total without faking a gain or a price history.
  assert.deepEqual(p.chartHoldings, [
    { mint: SOL_MINT, amount: 1, price: 100 },
    { mint: PORTAL_ETH_MINT, amount: 0.75, price: 3000 },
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
    otherChains: [{ chain: "bsc", amount: null, quote: { priceUsd: 442, icon: null, change24hPct: 1 } }],
  });
  const bnb = unknown.rows.find((r) => r.chain === "bsc")!;
  assert.equal(bnb.amount, null);
  assert.equal(bnb.usd, null);
  assert.equal(unknown.totalUsd, 100);
});

test("mergeOtherChainAmounts: failed re-read keeps last good only for the same addresses, wallet switch clears", () => {
  const prev = { eth: 0.5, bsc: 1, base: 0.25, btc: 0.1, ton: 40 };
  const failed = { ...NO_OTHER_CHAIN_AMOUNTS };
  assert.deepEqual(mergeOtherChainAmounts(prev, true, failed), prev, "same wallet: last good kept");
  assert.deepEqual(mergeOtherChainAmounts(prev, false, failed), NO_OTHER_CHAIN_AMOUNTS, "switched wallet: nothing carried over");
  assert.deepEqual(mergeOtherChainAmounts(null, false, { ...failed, eth: 0 }), { ...failed, eth: 0 }, "a real read 0 stays 0");
});

test("otherChainHomeNote: locked, private-key, loading, failed and amount-only states are honest", () => {
  const all = { eth: 0, bsc: 0, base: 0, btc: 0, ton: 0 };
  assert.match(otherChainHomeNote({ status: "locked", loading: false, amounts: NO_OTHER_CHAIN_AMOUNTS })!, /Unlock with your SolPortal password/);
  assert.equal(otherChainHomeNote({ status: "no-phrase", loading: false, amounts: NO_OTHER_CHAIN_AMOUNTS }), NO_PHRASE_NOTE);
  assert.match(otherChainHomeNote({ status: null, loading: false, amounts: NO_OTHER_CHAIN_AMOUNTS })!, /Loading/);
  assert.match(otherChainHomeNote({ status: "ok", loading: true, amounts: NO_OTHER_CHAIN_AMOUNTS })!, /Loading/);
  assert.match(otherChainHomeNote({ status: "ok", loading: false, amounts: { ...all, eth: null, base: null } })!, /Couldn't read your ETH, Base ETH balances.*not 0/);
  assert.match(
    otherChainHomeNote({ status: "ok", loading: false, amounts: { ...all, bsc: 1, ton: 2 }, quotedChains: [] })!,
    /BNB and GRAM prices couldn't load just now — shown by amount only and not counted in the USD total/,
  );
  assert.match(
    otherChainHomeNote({ status: "ok", loading: false, amounts: { ...all, bsc: 1, ton: 2 }, quotedChains: ["bsc"] })!,
    /GRAM price couldn't load/,
  );
  assert.equal(otherChainHomeNote({ status: "ok", loading: false, amounts: { ...all, bsc: 1, ton: 2 }, quotedChains: ["bsc", "ton"] }), null, "priced BNB/GRAM need no note");
  assert.equal(otherChainHomeNote({ status: "ok", loading: false, amounts: all, quotedChains: [] }), null, "nothing held, nothing to explain");
});

test("Practice and watch-only Home never read real other-chain balances", () => {
  const practiceWatch = readFileSync(new URL("../../components/vela/home.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(practiceWatch, /useOtherChainBalances|fetchChainBalance|MAINNET_OTHER_CHAINS/);
  const mainnetHome = readFileSync(new URL("../../components/vela/mainnet-home.tsx", import.meta.url), "utf8");
  assert.match(mainnetHome, /useOtherChainBalances/);
  assert.match(mainnetHome, /home-other-chain-note/);
});
