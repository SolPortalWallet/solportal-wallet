// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildPickerRows, mapJupiterSearch, matchScore, pickerRowToToken, POPULAR_TOKENS, otherChainPickerRows, shortMint, tonPickerRows, type PickerRow } from "./token-picker.ts";
import { base58Encode } from "./crypto.ts";
import { holdingKeyFor, setCustomTokens, tokenByMint, tokenLookup, walletTokens } from "./tokens.ts";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const FAKE = "hqYtLoxviwGENvogcJ5324YTbYqW5H9LHtmQu5Jbonk";

function row(partial: Partial<PickerRow> & { mint: string; symbol: string }): PickerRow {
  return { name: partial.symbol, decimals: 6, icon: null, verified: true, priceUsd: 1, key: partial.symbol, held: 0, heldUsd: 0, disabled: false, ...partial };
}

describe("mapJupiterSearch", () => {
  it("maps id/symbol/icon/decimals and verification", () => {
    const tokens = mapJupiterSearch([
      { id: BONK, name: "Bonk", symbol: "Bonk", icon: "https://x/bonk.webp", decimals: 5, isVerified: true, tags: ["verified"], usdPrice: 0.0000022 },
      { id: FAKE, name: "BONKAI", symbol: "BONKAI", icon: "http://insecure", decimals: 6, isVerified: null, tags: ["unknown", "token-2022"] },
      { id: BONK, symbol: "dupe", decimals: 5 },
      { id: "x", symbol: "", decimals: 6 },
      { id: "y", symbol: "Y" },
    ]);
    assert.equal(tokens.length, 2);
    assert.deepEqual(tokens[0], { mint: BONK, symbol: "Bonk", name: "Bonk", decimals: 5, icon: "https://x/bonk.webp", verified: true, priceUsd: 0.0000022, marketCapUsd: null, volume24hUsd: null, txns24h: null, token2022: false });
    assert.equal(tokens[1]!.verified, false);
    assert.equal(tokens[1]!.icon, null, "non-https icons are dropped");
    assert.equal(tokens[1]!.token2022, true);
    assert.deepEqual(mapJupiterSearch({ error: 1 }), []);
  });
  it("caps results", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: base58Encode(new Uint8Array(32).fill(i + 1)), symbol: `T${i}`, decimals: 6 }));
    assert.equal(mapJupiterSearch(many).length, 20);
  });
});

describe("picker ordering", () => {
  const held = [
    row({ mint: "SOLmint", symbol: "SOL", name: "Solana", held: 2, heldUsd: 300 }),
    row({ mint: "USDCmint", symbol: "USDC", name: "USD Coin", held: 1000, heldUsd: 1000 }),
    row({ mint: BONK, symbol: "BONK", name: "Bonk", held: 10, heldUsd: 0.1 }),
    row({ mint: "EMPTY", symbol: "SAMO", held: 0 }),
  ];
  const byMint = (mint: string) => held.find((item) => item.mint === mint) ?? null;

  it("lists held tokens by USD value with no query", () => {
    const { yours, results } = buildPickerRows({ side: "in", query: "", held, results: [], walletByMint: byMint });
    assert.deepEqual(yours.map((item) => item.symbol), ["USDC", "SOL", "BONK"]);
    assert.equal(results.length, 0);
  });

  it("puts exact matches first and dedupes search hits already held", () => {
    const hits = [
      { mint: BONK, symbol: "Bonk", name: "Bonk", decimals: 5, icon: "https://i", verified: true, priceUsd: 1 },
      { mint: FAKE, symbol: "BONKAI", name: "BONKAI", decimals: 6, icon: null, verified: false, priceUsd: null },
    ];
    const pay = buildPickerRows({ side: "in", query: "bonk", held, results: hits, walletByMint: byMint });
    assert.deepEqual(pay.yours.map((item) => item.symbol), ["BONK"]);
    assert.deepEqual(pay.results.map((item) => item.symbol), ["BONKAI"]);
    assert.equal(pay.results[0]!.disabled, true, "pay side cannot use tokens it does not hold");
    const receive = buildPickerRows({ side: "out", query: "bonk", held, results: hits, walletByMint: byMint });
    assert.equal(receive.results[0]!.disabled, false);
  });

  it("matches a pasted mint", () => {
    assert.equal(matchScore({ symbol: "BONK", name: "Bonk", mint: BONK }, BONK), 0);
    assert.equal(matchScore({ symbol: "$WIF", name: "dogwifhat", mint: "m" }, "wif"), 0);
    assert.equal(matchScore({ symbol: "SOL", name: "Solana", mint: "m" }, "usdc"), -1);
  });

  it("has the popular chips with xStocks", () => {
    const symbols = POPULAR_TOKENS.map((item) => item.symbol);
    for (const symbol of ["SOL", "USDC", "USDT", "JUP", "BONK", "WIF", "JTO"]) assert.ok(symbols.includes(symbol), symbol);
    assert.ok(symbols.some((symbol) => symbol.endsWith("x")));
    assert.equal(shortMint(BONK), "DezX…B263");
  });
});

describe("runtime tokens", () => {
  it("registers arbitrary mints without shadowing known symbols", () => {
    assert.equal(holdingKeyFor("USDC", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), "USDC");
    assert.equal(holdingKeyFor("USDC", FAKE), "USDC-hqYt");
    assert.equal(holdingKeyFor("JTO", "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL"), "JTO");
    const token = pickerRowToToken(row({ mint: FAKE, symbol: "USDC", key: null, verified: false, icon: "https://i" }), tokenLookup);
    assert.equal(token.symbol, "USDC-hqYt");
    assert.equal(token.verified, false);
    setCustomTokens([{ ...token, priceUsd: 0.5 }, { ...token, symbol: "SOL" }]);
    assert.equal(tokenLookup("USDC-hqYt")?.mint, FAKE);
    assert.equal(tokenLookup("SOL")?.mint, "So11111111111111111111111111111111111111112", "known symbols win");
    assert.equal(tokenByMint(FAKE)?.symbol, "USDC-hqYt");
    assert.ok(walletTokens().some((item) => item.symbol === "USDC-hqYt"));
    setCustomTokens([]);
    assert.equal(tokenLookup("USDC-hqYt"), null);
  });
});

describe("TON network section", () => {
  const solanaHits = [
    { mint: "GRAMSmint1111111111111111111111111111111111", symbol: "GRAMS", name: "Grams", decimals: 6, icon: null, verified: false, priceUsd: null },
    { mint: "TONYmint11111111111111111111111111111111111", symbol: "TONY", name: "Tony the Tiger", decimals: 6, icon: null, verified: false, priceUsd: null },
    { mint: "TONmint111111111111111111111111111111111111", symbol: "TON", name: "Toncoin (wormhole)", decimals: 9, icon: null, verified: false, priceUsd: null },
  ];

  it("shows GRAM on the receive side only", () => {
    assert.deepEqual(tonPickerRows("out", "ton").map((t) => t.id), ["ton.gram"], "one GRAM row");
    assert.deepEqual(tonPickerRows("out", "gram").map((t) => t.id), ["ton.gram"]);
    assert.deepEqual(tonPickerRows("out", "usdt").map((t) => t.id), []);
    assert.deepEqual(tonPickerRows("in", "ton"), [], "the pay side of the TON route is always SOL");
    assert.deepEqual(tonPickerRows("out", "tony"), []);
    assert.deepEqual(tonPickerRows("out", "grams"), []);
  });

  it("leaves Solana lookalikes in the normal results, unverified", () => {
    for (const q of ["ton", "gram", "tony", "grams"]) {
      const { results } = buildPickerRows({ side: "out", query: q, held: [], results: solanaHits, walletByMint: () => null });
      assert.equal(results.length, solanaHits.length, q);
      assert.ok(results.every((r) => r.verified === false && !r.disabled), q);
      assert.ok(results.every((r) => !r.mint.startsWith("ton.")), "TON coins never become Jupiter rows");
    }
  });
});

describe("Other networks section", () => {
  const ids = (q: string, side: "in" | "out" = "out") => otherChainPickerRows(side, q).map((t) => t.id);
  it("shows big natives plus pinned Ethereum/BNB registry coins on the receive side", () => {
    assert.deepEqual(ids("btc"), ["btc.btc"]);
    assert.deepEqual(ids("bitcoin"), ["btc.btc"]);
    assert.deepEqual(ids("ethereum"), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.deepEqual(ids("eth"), ["eth.eth", "eth.usdc", "eth.usdt"], "no Base row");
    assert.deepEqual(ids("base"), []);
    assert.equal(ids("bnb")[0], "bsc.bnb");
    assert.deepEqual(ids("usdt"), ["eth.usdt", "bsc.usdt"], "pinned Ethereum + BNB Chain USDT only");
    assert.deepEqual(ids("usdc"), ["eth.usdc", "bsc.usdc"], "pinned Ethereum + BNB Chain USDC only");
    assert.deepEqual(ids("eth", "in"), [], "the pay side is always SOL");
    assert.deepEqual(ids("ton"), [], "TON coins stay in their own section");
    assert.deepEqual(ids("bonk"), []);
  });
  it("usdt shows the TON section and the other networks side by side", () => {
    assert.deepEqual(tonPickerRows("out", "usdt").map((t) => t.id), []);
    assert.deepEqual(ids("usdt"), ["eth.usdt", "bsc.usdt"]);
  });
});

describe("TON-only picker", () => {
  const tonIds = (q: string, side: "in" | "out" = "out") => tonPickerRows(side, q, true).map((t) => t.id);
  const otherIds = (q: string, side: "in" | "out" = "out") => otherChainPickerRows(side, q, true).map((t) => t.id);

  it("finds native TON by the queries that match it, on the receive side only", () => {
    // Same matching as matchTonCoins: symbol, name or alias, exact or prefix, 2+ characters.
    for (const q of ["to", "ton", "TON", "$TON", "toncoin", "Toncoin"]) assert.deepEqual(tonIds(q), ["ton.ton"], q);
    assert.deepEqual(tonIds("ton", "in"), [], "the pay side of the TON route is always SOL");
    assert.deepEqual(otherIds("ton"), []);
  });

  it("usdt, eth and btc offer no cross-chain rows at all; gram finds the native coin", () => {
    // "gram" / "usdt" match only GRAM / USDT on TON and "eth" / "btc" only other networks,
    // so none of them may surface a row here, native TON included.
    for (const q of ["usdt", "tether", "eth", "ethereum", "btc", "bitcoin", "bnb", "usdc", "base"]) {
      assert.deepEqual(tonIds(q), [], `ton ${q}`);
      assert.deepEqual(otherIds(q), [], `other ${q}`);
      assert.deepEqual(tonIds(q, "in"), [], `ton pay side ${q}`);
      assert.deepEqual(otherIds(q, "in"), [], `other pay side ${q}`);
    }
  });

  it("leaves the web picker unchanged when TON-only is off", () => {
    assert.deepEqual(tonPickerRows("out", "gram", false).map((t) => t.id), ["ton.gram"]);
    assert.deepEqual(tonPickerRows("out", "usdt", false).map((t) => t.id), []);
    assert.deepEqual(otherChainPickerRows("out", "eth", false).map((t) => t.id), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.deepEqual(otherChainPickerRows("out", "btc", false).map((t) => t.id), ["btc.btc"]);
  });
});
