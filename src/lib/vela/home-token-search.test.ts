// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { filterHomeSearchResults, mergeHomeSearchResults, parseHomeTop30Coins, shouldSearchHomeTokens } from "@/lib/vela/home-token-search";
import type { PickerToken } from "@/lib/vela/token-picker";

const FH1 = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const FH2 = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const BONK = FH1;

function tok(partial: Partial<PickerToken>): PickerToken {
  return { mint: FH1, symbol: "FH", name: "Fh Coin", decimals: 6, icon: null, verified: true, priceUsd: 1, ...partial };
}

describe("home wider token search", () => {
  it("searches from 2 chars, never for a pasted mint or 1 char", () => {
    assert.equal(shouldSearchHomeTokens("fh"), true);
    assert.equal(shouldSearchHomeTokens(" f "), false);
    assert.equal(shouldSearchHomeTokens(""), false);
    assert.equal(shouldSearchHomeTokens(BONK), false);
  });

  it("verified only: unverified duplicate symbols never list on name/symbol search", () => {
    const out = filterHomeSearchResults(
      [tok({}), tok({ mint: FH2, verified: false, priceUsd: 999 })],
      [],
      "fh",
    );
    assert.deepEqual(out.map((t) => t.mint), [FH1]);
  });

  it("keeps verified duplicates, disambiguated by mint, deduped by mint", () => {
    const out = filterHomeSearchResults([tok({}), tok({ mint: FH2 }), tok({})], [], "fh");
    assert.deepEqual(out.map((t) => t.mint), [FH1, FH2]);
  });

  it("excludes mints already shown as held/default rows", () => {
    const out = filterHomeSearchResults([tok({}), tok({ mint: FH2 })], [FH1], "fh");
    assert.deepEqual(out.map((t) => t.mint), [FH2]);
  });

  it("drops malformed rows and non-matches; caps the list", () => {
    const junk = [
      tok({ mint: "not-a-mint" }),
      tok({ mint: FH2, symbol: "ZZZ", name: "Other" }),
      null,
      { mint: FH2 },
    ] as unknown as PickerToken[];
    assert.deepEqual(filterHomeSearchResults(junk, [], "fh"), []);
    const mints = [FH1, FH2, "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "So11111111111111111111111111111111111111112", "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1"];
    const many = mints.map((mint) => tok({ mint }));
    assert.ok(filterHomeSearchResults(many, [], "fh").length <= 8);
  });

  it("other-chain names do not widen: no Solana match means empty", () => {
    const out = filterHomeSearchResults([tok({ symbol: "ETH", name: "Ether" })], [], "bnb");
    assert.deepEqual(out, []);
  });

  it("wired into Practice and Mainnet Home, separated from held assets", () => {
    const home = readFileSync(new URL("../../components/vela/home.tsx", import.meta.url), "utf8");
    const mainnet = readFileSync(new URL("../../components/vela/mainnet-home.tsx", import.meta.url), "utf8");
    assert.match(home, /HomeTokenSearchResults/);
    assert.match(home, /More on Solana · verified/);
    assert.match(mainnet, /HomeTokenSearchResults/);
    // Never fake 0: the section waits until mainnet holdings are known.
    assert.match(mainnet, /!loading && solLamports !== null && !error/);
  });
});

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const COPYCAT = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr";

function feedCoin(partial: Record<string, unknown>): Record<string, unknown> {
  return {
    network: "sol",
    address: JUP,
    symbol: "JUP",
    name: "Jupiter",
    image: "https://example.com/jup.png",
    decimals: 6,
    verified: true,
    priceUsd: 0.5,
    change24hPct: 1.5,
    marketCapUsd: 1_000_000,
    volume24hUsd: 10_000,
    txns24h: 123,
    ...partial,
  };
}

describe("home search ECOSYSTEM top 30 (Joe, 2026-12-30)", () => {
  it("parses only the exact-mint verified Solana top-30 feed, deduped by mint and symbol, capped at 30", () => {
    const coins = parseHomeTop30Coins({
      network: "sol",
      tab: "top",
      coins: [
        feedCoin({}),
        feedCoin({}), // same mint again
        feedCoin({ address: COPYCAT }), // same symbol, copycat mint
        feedCoin({ address: USDT, symbol: "USDT", name: "Tether USD", verified: false }),
        feedCoin({ address: USDT, symbol: "USDT", name: "Tether USD", network: "eth" }),
        feedCoin({ address: "not-a-mint", symbol: "BAD", name: "Bad" }),
        feedCoin({ address: USDT, symbol: "USDT", name: "Tether USD", decimals: null }),
      ],
    });
    assert.deepEqual(coins.map((c) => c.mint), [JUP]);
    assert.equal(coins[0]?.ecosystemTop30, true);
    assert.equal(coins[0]?.change24hPct, 1.5);
    // A feed for another network is refused whole, never relabelled.
    assert.deepEqual(parseHomeTop30Coins({ network: "eth", tab: "top", coins: [feedCoin({})] }), []);
    assert.deepEqual(parseHomeTop30Coins({ network: "sol", tab: "trending", coins: [feedCoin({})] }), []);
    assert.deepEqual(parseHomeTop30Coins(null), []);
  });

  it("a top-30 coin lists even when token search misses it, and a same-symbol copycat never lists beside it", () => {
    const top30 = parseHomeTop30Coins({ network: "sol", tab: "top", coins: [feedCoin({})] });
    const out = mergeHomeSearchResults({
      top30,
      results: [tok({ mint: COPYCAT, symbol: "JUP", name: "Jupiter" })],
      knownMints: [],
      query: "jup",
    });
    assert.deepEqual(out.map((c) => c.mint), [JUP]);
  });

  it("held/default mints stay out of the section (held rows above are first) and their copycats stay out too", () => {
    const top30 = parseHomeTop30Coins({ network: "sol", tab: "top", coins: [feedCoin({})] });
    const out = mergeHomeSearchResults({
      top30,
      results: [tok({ mint: COPYCAT, symbol: "JUP", name: "Jupiter" })],
      knownMints: [JUP],
      query: "jup",
    });
    assert.deepEqual(out, []);
  });

  it("top-30 matches are guaranteed a slot ahead of other verified results; 1-char queries reach the top 30 only", () => {
    const top30 = parseHomeTop30Coins({ network: "sol", tab: "top", coins: [feedCoin({})] });
    const others = [FH1, FH2, USDT, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "So11111111111111111111111111111111111111112", "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So"]
      .map((mint) => tok({ mint, symbol: "JUPX", name: "Jupiter Extra" }));
    const out = mergeHomeSearchResults({ top30, results: others, knownMints: [], query: "jup" });
    assert.equal(out.length, 8);
    assert.ok(out.some((c) => c.mint === JUP), "exact top-30 mint is never capped out");
    const oneChar = mergeHomeSearchResults({ top30, results: others, knownMints: [], query: "j" });
    assert.deepEqual(oneChar.map((c) => c.mint), [JUP], "1 char: top-30 local match only, no wider search rows");
    assert.deepEqual(mergeHomeSearchResults({ top30, results: [], knownMints: [], query: JUP }), [], "pasted mint keeps the exact-lookup path");
  });

  it("wired: both Homes open the coin detail page, Practice excludes held only, mainnet excludes non-chain rows only", () => {
    const home = readFileSync(new URL("../../components/vela/home.tsx", import.meta.url), "utf8");
    const mainnet = readFileSync(new URL("../../components/vela/mainnet-home.tsx", import.meta.url), "utf8");
    assert.match(home, /board=top30/, "Home search reads the ECOSYSTEM top-30 feed");
    assert.match(home, /onOpenCoin/, "search tap opens coin detail, not only the asset sheet");
    assert.match(home, /knownMints=\{\[\.\.\.heldRows\.map/, "Practice: non-held catalog coins (JUP at 0) are searchable");
    assert.doesNotMatch(home, /knownMints=\{\[\.\.\.walletTokens\(\)/, "Practice: the whole catalog is not excluded");
    assert.match(mainnet, /onOpenCoin=/, "mainnet search tap opens coin detail");
    assert.match(mainnet, /filter\(\(row\) => !row\.chain\)/, "mainnet: Ethereum USDC/USDT price mints do not hide Solana USDC/USDT");
  });
});
