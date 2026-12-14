// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Every TON Market row's balance (Joe, 2026-12-14): proven same-wallet
 *  amounts only, true zero shown, unknown a dash, copycats nothing. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  forgetProvenTonBalances, provenTonBalances, rememberProvenTonBalances,
  solMarketBalanceText, telegramMarketCoins, tonMarketBalanceText,
} from "./market.ts";
import { TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";

const rows = telegramMarketCoins([], "ton");
const bySymbol = (s: string) => rows.find((c) => c.symbol === s)!;

describe("TON Market row balances", () => {
  it("funded GRAM, USDT and jettons exact; every listed row has a balance", () => {
    const proven = { gramBalance: "0.33084157", holdings: { usdt: "0", not: "3000000000000", dogs: "1", fish: "0", utya: "0", durev: "0", mittens: "0", yoda: "0", major: "0", storm: "0", px: "0" } };
    assert.equal(tonMarketBalanceText(bySymbol("GRAM"), proven), "0.33084157 GRAM");
    assert.equal(tonMarketBalanceText(bySymbol("USDT"), proven), "0 USDT");
    assert.equal(tonMarketBalanceText(bySymbol("NOT"), proven), "3000 NOT");
    assert.equal(tonMarketBalanceText(bySymbol("DOGS"), proven), "0.000000001 DOGS");
    for (const coin of rows) assert.ok(tonMarketBalanceText(coin, proven), coin.symbol);
    assert.equal(rows.length, 1 + TRADABLE_JETTONS.length);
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
  it("both surfaces draw the shared line; no new balance read or polling", () => {
    const ui = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    assert.equal(ui.match(/<TonRowSubline /g)!.length, 2); // Market tab (See all/search) + Home preview
    assert.match(ui, /tonMarketBalanceText\(coin, unlocked \? \{ gramBalance, holdings \} : null\)/);
    assert.match(ui, /ton-market-banner-balance/);
    assert.doesNotMatch(ui, /fetchChainBalance|fetchTonJettons|fetchUsdtWallet|setInterval/);
  });
  it("Solana list: one batched holdings read, exact mint summed, absent zero, failed dash", () => {
    const coin = { network: "sol" as const, address: "MintA", symbol: "AAA" };
    const holdings = { solLamports: 1500000000, tokens: [
      { mint: "MintA", amountRaw: "1500000", decimals: 6 },
      { mint: "MintA", amountRaw: "1", decimals: 6 },
      { mint: "MintSpoof", amountRaw: "999", decimals: 6 },
    ] };
    assert.equal(solMarketBalanceText(coin, holdings), "1.500001 AAA");
    assert.equal(solMarketBalanceText({ ...coin, address: "MintB" }, holdings), "0 AAA");
    assert.equal(solMarketBalanceText({ network: "sol", address: null, symbol: "SOL", native: true }, holdings), "1.5 SOL");
    assert.equal(solMarketBalanceText(coin, null), "— AAA");
    assert.equal(solMarketBalanceText(coin, { solLamports: null, tokens: [] }), "— AAA");
    assert.equal(solMarketBalanceText(coin, { solLamports: 0, tokens: [{ mint: "MintA", amountRaw: "1", decimals: 6 }, { mint: "MintA", amountRaw: "1", decimals: 9 }] }), "— AAA");
  });
});
