// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Every TON Market row's balance (Joe, 2026-12-14): proven same-wallet
 *  amounts only, true zero shown, unknown a dash, copycats nothing. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  forgetProvenTonBalances, mergeTonMarketBalances, provenTonBalances, rememberProvenTonBalances,
  tonMarketBalancesNeedRead,
  solMarketBalance, solMarketBalanceForWallet, solMarketBalanceText, SOL_HOME_MINT,
  telegramMarketCoins, tonMarketBalanceText,
} from "./market.ts";
import { exactAmountDisplay } from "@/lib/vela/format";
import { MARKET_JETTONS } from "@/lib/vela/mainnet-core";

const rows = telegramMarketCoins([], "ton");
const bySymbol = (s: string) => rows.find((c) => c.symbol === s)!;

describe("TON Market row balances", () => {
  it("funded GRAM, USDT and jettons exact; every listed row has a balance", () => {
    const proven = { gramBalance: "0.33084157", holdings: { usdt: "0", not: "3000000000000", dogs: "1", fish: "0", utya: "0", durev: "0", mittens: "0", yoda: "0", major: "0", storm: "0", px: "0", volya: "0" } };
    assert.equal(tonMarketBalanceText(bySymbol("GRAM"), proven), "0.33084157 GRAM");
    assert.equal(tonMarketBalanceText(bySymbol("USDT"), proven), "0 USDT");
    assert.equal(tonMarketBalanceText(bySymbol("NOT"), proven), "3000 NOT");
    assert.equal(tonMarketBalanceText(bySymbol("DOGS"), proven), "0.000000001 DOGS");
    for (const coin of rows) assert.ok(tonMarketBalanceText(coin, proven), coin.symbol);
    assert.equal(rows.length, 1 + MARKET_JETTONS.length);
  });
  it("true zeros, tiny and large amounts keep exact digits, table decimals", () => {
    assert.equal(tonMarketBalanceText(bySymbol("GRAM"), { gramBalance: "0.000000000" }), "0 GRAM");
    assert.equal(tonMarketBalanceText(bySymbol("GRAM"), { gramBalance: "0.000000001" }), "0.000000001 GRAM");
    assert.equal(tonMarketBalanceText(bySymbol("USDT"), { holdings: { usdt: "12345678901" } }), "12345.678901 USDT");
    assert.equal(tonMarketBalanceText(bySymbol("FISH"), { holdings: { fish: "8000000000000000000" } }), "8000000000 FISH");
  });
  it("unknown, failed and locked are dashes; one missing coin never poisons others", () => {
    for (const coin of rows) assert.match(tonMarketBalanceText(coin, null)!, /^— /);
    const partial = { gramBalance: "1.5", holdings: { dogs: "7", not: "junk" } };
    assert.equal(tonMarketBalanceText(bySymbol("NOT"), partial), "— NOT");
    assert.equal(tonMarketBalanceText(bySymbol("DOGS"), partial), "0.000000007 DOGS");
    assert.equal(tonMarketBalanceText(bySymbol("FISH"), partial), "— FISH");
  });
  it("a copycat or native-flagged jetton earns no balance; Solana rows none", () => {
    const not = bySymbol("NOT");
    assert.equal(tonMarketBalanceText({ network: "ton", address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c" }, { holdings: { not: "5" } }), null);
    assert.equal(tonMarketBalanceText({ network: "ton", address: not.address, native: true }, { gramBalance: "9" }), null);
    assert.equal(tonMarketBalanceText({ network: "sol", address: null, native: true }, { gramBalance: "9" }), null);
  });
  it("same wallet only, lock clears, stale refresh never overwrites newer", () => {
    forgetProvenTonBalances();
    rememberProvenTonBalances({ wallet: "A", unlocked: true, gramBalance: "0.33084157", holdings: { fish: "0" }, seq: 2 });
    rememberProvenTonBalances({ wallet: "A", unlocked: true, gramBalance: "0", holdings: { fish: "9" }, seq: 1 });
    assert.deepEqual(provenTonBalances("A", true), { gramBalance: "0.33084157", holdings: { fish: "0" } });
    assert.equal(provenTonBalances("B", true), null);
    // Newer refresh replaces whole: loading parts are unknown, not last time's.
    rememberProvenTonBalances({ wallet: "A", unlocked: true, gramBalance: null, holdings: {}, seq: 3 });
    assert.deepEqual(provenTonBalances("A", true), { gramBalance: null, holdings: {} });
    rememberProvenTonBalances({ wallet: "A", unlocked: true, gramBalance: "0.32993591", holdings: { usdt: "0" }, seq: 3 });
    assert.equal(provenTonBalances("A", true)!.gramBalance, "0.32993591");
    assert.equal(provenTonBalances("A", false), null);
    assert.equal(provenTonBalances("A", true), null);
  });
  it("both surfaces draw the shared line; the hook owns the one read, no polling", () => {
    const ui = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    assert.equal(ui.match(/<TonRowSubline /g)!.length, 2); // Market tab (See all/search) + Home preview
    assert.match(ui, /tonMarketBalanceText\(coin, unlocked \? \{ gramBalance, holdings \} : null\)/);
    assert.match(ui, /ton-market-banner-balance/);
    assert.doesNotMatch(ui, /fetchChainBalance|fetchTonJettons|fetchUsdtWallet|setInterval/);
    assert.equal(ui.match(/useMarketTonBalances\(/g)!.length, 1, "one shared read for the Market mount");
    assert.match(ui, /enabled: network === "ton" && net\.ready/);
    assert.equal(ui.match(/onTradeDone=\{forgetMarketBalances\}/g)!.length, 2, "a settled trade clears module and local");
  });
  it("needRead: only a complete snapshot skips the read, proven zeros included", () => {
    const complete = {
      gramBalance: "0",
      holdings: Object.fromEntries(MARKET_JETTONS.map((e) => [e.id, "0"])),
    };
    assert.equal(tonMarketBalancesNeedRead(complete), false);
    assert.equal(tonMarketBalancesNeedRead({ ...complete, gramBalance: "0.33084157" }), false);
    for (const proven of [null, undefined, { gramBalance: null, holdings: {} }, { gramBalance: "1", holdings: {} }])
      assert.equal(tonMarketBalancesNeedRead(proven), true, JSON.stringify(proven));
    for (const entry of MARKET_JETTONS) {
      const holdings = { ...complete.holdings };
      delete holdings[entry.id];
      assert.equal(tonMarketBalancesNeedRead({ ...complete, holdings }), true, `missing ${entry.id}`);
      assert.equal(tonMarketBalancesNeedRead({ ...complete, holdings: { ...complete.holdings, [entry.id]: "junk" } }), true, `junk ${entry.id}`);
    }
    for (const gramBalance of [null, "", "junk", "-1", "1.0000000001", "1234567890123", "1e3"])
      assert.equal(tonMarketBalancesNeedRead({ ...complete, gramBalance }), true, String(gramBalance));
  });
  it("merge: fresh valid wins including 0, failures keep base, pins only, nothing made up", () => {
    const base = { gramBalance: "2.5", holdings: { usdt: "7", fish: "9", dogs: "3" } };
    // A coin spent since Home read it must not keep Home's old digits.
    assert.deepEqual(mergeTonMarketBalances(base, { gramBalance: "0", holdings: { fish: "0", usdt: "0" } }),
      { gramBalance: "0", holdings: { usdt: "0", dogs: "3", fish: "0" } });
    // Failed, missing and junk fresh parts keep the proven base part.
    assert.deepEqual(mergeTonMarketBalances(base, { gramBalance: null, holdings: { fish: "junk" } }),
      { gramBalance: "2.5", holdings: { usdt: "7", dogs: "3", fish: "9" } });
    assert.deepEqual(mergeTonMarketBalances(base, null), { gramBalance: "2.5", holdings: { usdt: "7", dogs: "3", fish: "9" } });
    // Neither side proved it: missing, never a manufactured zero.
    assert.deepEqual(mergeTonMarketBalances(null, null), { gramBalance: null, holdings: {} });
    assert.deepEqual(mergeTonMarketBalances(null, { gramBalance: "junk", holdings: { fish: "-1" } }), { gramBalance: null, holdings: {} });
    // Only MARKET_JETTONS ids survive; units normalise; junk base drops.
    assert.deepEqual(
      mergeTonMarketBalances({ gramBalance: "junk", holdings: { dogs: "junk" } },
        { holdings: { fish: "0007", bogus: "9", gram: "9" } as never }),
      { gramBalance: null, holdings: { fish: "7" } });
    assert.deepEqual(mergeTonMarketBalances(null, { gramBalance: "0.000000001", holdings: { volya: "0" } }),
      { gramBalance: "0.000000001", holdings: { volya: "0" } });
  });
  it("Solana list: one batched holdings read, exact mint summed, absent zero, failed dash", () => {
    const coin = { network: "sol" as const, address: "MintA", symbol: "AAA" };
    const holdings = { solLamports: 1500000000, tokensComplete: true, tokens: [
      { mint: "MintA", amountRaw: "1500000", decimals: 6 },
      { mint: "MintA", amountRaw: "1", decimals: 6 },
      { mint: "MintSpoof", amountRaw: "999", decimals: 6 },
    ] };
    assert.equal(solMarketBalanceText(coin, holdings), "1.500001 AAA");
    assert.equal(solMarketBalanceText({ ...coin, address: "MintB" }, holdings), "0 AAA");
    assert.equal(solMarketBalanceText({ network: "sol", address: null, symbol: "SOL", native: true }, holdings), "1.5 SOL");
    assert.equal(solMarketBalanceText(coin, null), "— AAA");
    assert.equal(solMarketBalanceText(coin, { solLamports: null, tokens: [] }), "— AAA");
    assert.equal(solMarketBalanceText(coin, { solLamports: 0, tokensComplete: true, tokens: [{ mint: "MintA", amountRaw: "1", decimals: 6 }, { mint: "MintA", amountRaw: "1", decimals: 9 }] }), "— AAA");
  });
});

describe("web Solana Market balances", () => {
  const coin = { network: "sol", address: "MintA", symbol: "AAA" };
  const complete = {
    solLamports: 1500000000,
    tokensComplete: true,
    tokens: [
      { mint: SOL_HOME_MINT, amountRaw: "2000000000", decimals: 9 },
      { mint: "MintA", amountRaw: "1500000", decimals: 6 },
      { mint: "MintA", amountRaw: "1", decimals: 6 },
      { mint: "MintSpoof", amountRaw: "999000", decimals: 6 },
    ],
  };

  it("exact wSOL mint is native lamports only, whatever the feed flags or labels it", () => {
    assert.equal(SOL_HOME_MINT, "So11111111111111111111111111111111111111112");
    // The real web SOL row: wSOL mint, native:false. wSOL token accounts
    // are never added (not 2, not 3.5) and the symbol is forced.
    assert.equal(solMarketBalanceText({ network: "sol", address: SOL_HOME_MINT, symbol: "SOL", native: false }, complete), "1.5 SOL");
    assert.equal(solMarketBalanceText({ network: "sol", address: SOL_HOME_MINT, symbol: "FAKE", native: false }, complete), "1.5 SOL");
    assert.equal(solMarketBalanceText({ network: "sol", address: null, symbol: "whatever", native: true }, complete), "1.5 SOL");
    // A native flag carrying another address is that exact token, and a
    // spoof calling itself SOL gets only its own mint's digits.
    assert.equal(solMarketBalanceText({ ...coin, native: true }, complete), "1.500001 AAA");
    assert.deepEqual(solMarketBalance({ network: "sol", address: "MintSpoof", symbol: "SOL" }, complete), { amountText: "0.999", symbol: "SOL" });
    assert.equal(solMarketBalanceText({ network: "sol", address: null, symbol: "SOL", native: true }, { ...complete, solLamports: 0 }), "0 SOL");
    for (const solLamports of [null, -1, 1.5, Number.NaN])
      assert.equal(solMarketBalanceText({ network: "sol", address: SOL_HOME_MINT, symbol: "SOL" }, { ...complete, solLamports }), "— SOL");
  });

  it("case-sensitive exact mint; non-Solana gets no line; no address is unknown", () => {
    assert.equal(solMarketBalanceText({ network: "sol", address: SOL_HOME_MINT.toLowerCase(), symbol: "SOL" }, complete), "0 SOL", "lowercased id is not SOL");
    assert.equal(solMarketBalanceText({ ...coin, address: "minta" }, complete), "0 AAA");
    for (const network of ["eth", "ton", "bsc", "btc", "base", "all"])
      assert.equal(solMarketBalance({ network, address: SOL_HOME_MINT, symbol: "SOL", native: true }, complete), null, network);
    assert.equal(solMarketBalanceText({ network: "sol", address: null, symbol: "AAA" }, complete), "— AAA");
  });

  it("incomplete tokens prove no sum and no zero, but native SOL still shows", () => {
    for (const tokensComplete of [false, undefined]) {
      const partial = { ...complete, tokensComplete };
      assert.equal(solMarketBalanceText(coin, partial), "— AAA");
      assert.equal(solMarketBalanceText({ ...coin, address: "MintAbsent" }, partial), "— AAA");
      assert.equal(solMarketBalanceText({ network: "sol", address: SOL_HOME_MINT, symbol: "SOL", native: false }, partial), "1.5 SOL");
    }
    assert.equal(solMarketBalanceText({ ...coin, address: "MintAbsent" }, complete), "0 AAA", "complete absent is a true zero");
  });

  it("multi-account sums, tiny and large exact; junk and decimals over 18 unknown", () => {
    const of = (tokens: typeof complete.tokens) => solMarketBalanceText(coin, { solLamports: 0, tokensComplete: true, tokens });
    assert.equal(of([{ mint: "MintA", amountRaw: "1", decimals: 9 }]), "0.000000001 AAA");
    assert.equal(of([{ mint: "MintA", amountRaw: "12345678901234567890", decimals: 6 }, { mint: "MintA", amountRaw: "10", decimals: 6 }]), "12345678901234.5679 AAA");
    assert.equal(of([{ mint: "MintA", amountRaw: "0", decimals: 6 }]), "0 AAA");
    for (const amountRaw of ["1.5", "-1", "", "1e6", " 1", "9".repeat(41)])
      assert.equal(of([{ mint: "MintA", amountRaw, decimals: 6 }]), "— AAA", amountRaw);
    for (const decimals of [19, 6.5, -1, Number.NaN])
      assert.equal(of([{ mint: "MintA", amountRaw: "1", decimals }]), "— AAA", String(decimals));
    assert.equal(of([{ mint: "MintA", amountRaw: "1", decimals: 18 }]), "0.000000000000000001 AAA");
  });

  it("resolver: only a ready mainnet non-watch wallet; locked/loading/error/other wallet dash", () => {
    const wallet = {
      ready: true, walletNetwork: "mainnet", address: "WalletA", watching: false, unlocked: true,
      holdings: { ...complete, address: "WalletA", loading: false, error: null },
    };
    assert.deepEqual(solMarketBalanceForWallet(coin, wallet), { amountText: "1.500001", symbol: "AAA" });
    for (const over of [{ ready: false }, { walletNetwork: "sandbox" }, { watching: true }, { address: null }])
      assert.equal(solMarketBalanceForWallet(coin, { ...wallet, ...over }), null, JSON.stringify(over));
    assert.equal(solMarketBalanceForWallet({ ...coin, network: "eth" }, wallet), null);
    const dash = { amountText: null, symbol: "AAA" };
    assert.deepEqual(solMarketBalanceForWallet(coin, { ...wallet, unlocked: false }), dash);
    assert.deepEqual(solMarketBalanceForWallet(coin, { ...wallet, holdings: null }), dash);
    assert.deepEqual(solMarketBalanceForWallet(coin, { ...wallet, holdings: { ...wallet.holdings, loading: true } }), dash);
    assert.deepEqual(solMarketBalanceForWallet(coin, { ...wallet, holdings: { ...wallet.holdings, error: "boom" } }), dash);
    assert.deepEqual(solMarketBalanceForWallet(coin, { ...wallet, holdings: { ...wallet.holdings, address: "WalletB" } }), dash, "never another wallet's digits");
    assert.deepEqual(solMarketBalanceForWallet(coin, { ...wallet, holdings: { ...wallet.holdings, address: null } }), dash);
  });

  it("detail digits: unknown no USD, true zero $0, junk unknown, missing keeps legacy", () => {
    assert.equal(exactAmountDisplay(undefined, 2), undefined);
    assert.deepEqual(exactAmountDisplay(null, 2), { text: null, usd: null });
    assert.deepEqual(exactAmountDisplay("0", null), { text: "0", usd: 0 });
    assert.deepEqual(exactAmountDisplay("0", 2), { text: "0", usd: 0 });
    assert.deepEqual(exactAmountDisplay("1.500001", 2), { text: "1.500001", usd: 3.000002 });
    assert.deepEqual(exactAmountDisplay("1.5", null), { text: "1.5", usd: null });
    for (const junk of ["-1", "1e6", "", "NaN", "1.2.3"])
      assert.deepEqual(exactAmountDisplay(junk, 2), { text: null, usd: null }, junk);
  });

  it("wiring: MarketView owns the one unlocked read; board and search only render it", () => {
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
    const view = read("../../components/vela/market-view.tsx");
    const board = read("../../components/vela/market-board.tsx");
    assert.equal(view.match(/useMainnetHoldings\(/g)!.length, 1, "one holdings read for the screen");
    assert.match(view, /net\.ready && net\.network === "mainnet" && net\.unlocked && !watching \? net\.mainnetAddress : null/);
    assert.doesNotMatch(view, /setInterval|getHoldings/);
    assert.doesNotMatch(board, /useMainnetHoldings|getHoldings|setInterval/, "no per-row or polling read in the board");
    assert.match(view, /balanceFor=\{\(coin\) => solBalance\(coin\)\}/);
    assert.match(view, /balanceFor=\{\(token\) => solBalance\(\{ network: "sol", address: token\.mint, symbol: token\.symbol \}\)\}/);
    assert.match(view, /amountText: balance \? balance\.amountText : undefined/, "search detail carries exact or unknown, never a hardcoded zero");
    // Tone from the structured balance (gold held only), tabular, wrapping;
    // unread is a dash and the right price column stays fixed.
    for (const ui of [view, board]) {
      assert.match(ui, /tabular-nums \[overflow-wrap:anywhere\] \$\{marketBalanceTone\(balance\)\}/);
      assert.match(ui, /balance\.amountText \?\? "—"/);
      assert.match(ui, /shrink-0 text-right|shrink-0 truncate text-right/);
    }
    assert.match(read("../../components/vela/sheets.tsx"), /amountText=\{sheet\.amountText\}/);
    assert.match(read("../../components/vela/asset-sheet.tsx"), /exactAmountDisplay\(amountText, price\)/);
    const hook = read("../vela/use-mainnet-holdings.ts");
    assert.match(hook, /snapshot\.address === address/, "snapshot bound to its address");
    assert.equal(hook.match(/seq\.current !== id/g)!.length, 2, "late success and late failure both dropped");
  });
});
