// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkMintDecimals, mintAccountDecimals, provenCoinDecimals, validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";
import { base58Encode } from "@/lib/vela/crypto";
import { parseGeckoTerminalPools } from "@/lib/vela/explore-parse";
import { verifySwapMintDecimals } from "@/lib/vela/mainnet-swap-client";
import {
  MEME_FEED_MAX_STALE_MS,
  meetsMemeFloors,
  mergeFeed,
  parseMintCheck,
  staleMemeFeed,
  withMintChecks,
  type MemeCoin,
} from "@/lib/vela/memecoins";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/vela/pda";
import { TRENDING_MAX_STALE_MS, combineNewsSnapshot, parseJupiterTrending, publisherLink } from "@/lib/vela/social";
import { mapJupiterSearch } from "@/lib/vela/token-picker";

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const OTHER = "8DMBwTqebhHT8mm1dnw29LPWmg5ZtbDknSLgNGzw5Quz";

/** Raw mint account: decimals at 44, initialized at 45, Token-2022 type byte at 165. */
function mintData(decimals: number, length = 82, type = 1): Uint8Array {
  const data = new Uint8Array(length);
  data[44] = decimals;
  data[45] = 1;
  if (length > 165) data[165] = type;
  return data;
}
const splMint = (decimals: number) => ({ owner: TOKEN_PROGRAM_ID, data: mintData(decimals) });

function coin(partial: Partial<MemeCoin> & { mint: string }): MemeCoin {
  return {
    symbol: "X", name: "X", decimals: 6, image: null, createdAt: 1, marketCapUsd: null, marketCapKind: null,
    liquidityUsd: 5_000, volume24hUsd: 1_000, volume5mUsd: null, buys24h: null, sells24h: null, priceUsd: 1,
    dex: null, dexUrl: "", socials: { x: null, telegram: null, discord: null, website: null },
    safety: null, safetyState: "not-checked", sources: ["geckoterminal"], ...partial,
  };
}

describe("mint and decimals validation", () => {
  it("keeps the exact 32-byte mint and rejects padded, short and non-base58 strings", () => {
    assert.equal(validSolanaMint(USDC), USDC);
    assert.equal(validSolanaMint(` ${USDC}`), null);
    assert.equal(validSolanaMint(base58Encode(new Uint8Array(31).fill(7))), null);
    assert.equal(validSolanaMint(base58Encode(new Uint8Array(33).fill(7))), null);
    assert.equal(validSolanaMint("0OIl".repeat(10)), null);
    assert.equal(validSolanaMint(42), null);
  });

  it("accepts only integer decimals in range, never a default", () => {
    assert.equal(validCoinDecimals(0), 0);
    assert.equal(validCoinDecimals(9), 9);
    assert.equal(validCoinDecimals("6"), 6);
    for (const bad of [undefined, null, 6.5, -1, 19, NaN, Infinity, "6.0", " 6", true]) assert.equal(validCoinDecimals(bad), null, String(bad));
  });

  it("coin sheet decimals: pinned exact mint only, mismatch and unknown refused", () => {
    assert.equal(provenCoinDecimals({ mint: USDC, decimals: null }, { mint: USDC, decimals: 6 }), 6);
    assert.equal(provenCoinDecimals({ mint: USDC, decimals: 9 }, { mint: USDC, decimals: 6 }), null);
    assert.equal(provenCoinDecimals({ mint: OTHER, decimals: null }, { mint: USDC, decimals: 6 }), null);
    assert.equal(provenCoinDecimals({ mint: "nope", decimals: 6 }, null), null);
    assert.equal(provenCoinDecimals({ mint: OTHER, decimals: 5 }, null), 5);
  });
});

describe("Jupiter rows", () => {
  const row = (partial: Record<string, unknown>) => ({ id: USDC, symbol: "USDC", name: "USD Coin", decimals: 6, isVerified: true, usdPrice: 1, ...partial });

  it("trending rejects isSus, unverified, malformed mint and unproven decimals; good rows backfill", () => {
    const rows = parseJupiterTrending(
      [
        row({ id: BONK, symbol: "SUS", decimals: 5, audit: { isSus: true } }),
        row({ id: BONK, symbol: "SUS2", decimals: 5, audit: { isSus: "yes" } }),
        row({ id: BONK, symbol: "UNV", decimals: 5, isVerified: false }),
        row({ id: "not-a-mint", symbol: "BAD" }),
        row({ id: BONK, symbol: "NODEC", decimals: undefined }),
        row({ id: BONK, symbol: "FRAC", decimals: 5.5 }),
        row({}),
        row({ symbol: "DUPE" }),
        row({ id: BONK, symbol: "BONK", name: "Bonk", decimals: 5, audit: { isSus: false } }),
      ],
      2,
    );
    assert.deepEqual(rows.map((item) => [item.mint, item.decimals]), [[USDC, 6], [BONK, 5]]);
  });

  it("picker search rejects the same malformed rows", () => {
    assert.deepEqual(
      mapJupiterSearch([row({ audit: { isSus: true } }), row({ id: "x" }), row({ id: BONK, symbol: "BONK", decimals: 5 })]).map((item) => item.mint),
      [BONK],
    );
  });

  it("explore pools drop a missing-decimals or malformed base mint instead of guessing 9", () => {
    const pool = (address: string, decimals: unknown) => ({
      data: [{ attributes: { address: "pool1", base_token_price_usd: "1", volume_usd: { h24: "10" } }, relationships: { base_token: { data: { id: "t1" } } } }],
      included: [{ id: "t1", type: "token", attributes: { address, symbol: "X", ...(decimals === undefined ? {} : { decimals }) } }],
    });
    assert.equal(parseGeckoTerminalPools(pool(USDC, undefined)).length, 0);
    assert.equal(parseGeckoTerminalPools(pool("bad", 6)).length, 0);
    assert.equal(parseGeckoTerminalPools(pool(USDC, 6))[0]?.baseDecimals, 6);
  });
});

describe("RSS host binding and per-source timestamps", () => {
  it("only the publisher's own HTTPS hosts pass", () => {
    const hosts = ["cointelegraph.com", "www.cointelegraph.com"];
    assert.equal(publisherLink("https://cointelegraph.com/news/solana", hosts), "https://cointelegraph.com/news/solana");
    for (const bad of [
      "https://evil.example/news",
      "https://cointelegraph.com.evil.example/news",
      "https://sub.cointelegraph.com/news",
      "http://cointelegraph.com/news",
      "https://user@cointelegraph.com/news",
      "https://cointelegraph.com:8443/news",
      "javascript:alert(1)",
      "not a url",
    ]) assert.equal(publisherLink(bad, hosts), null, bad);
  });

  it("a failed source keeps its own old timestamp inside expiry, then disappears", () => {
    const t = 1_000_000_000;
    const headline = { title: "Solana", url: "https://cointelegraph.com/a", source: "Cointelegraph", publishedAt: t };
    const trending = parseJupiterTrending([{ id: USDC, symbol: "USDC", decimals: 6, isVerified: true }]);
    const first = combineNewsSnapshot({ now: t, headlines: [headline], trending, previous: null });
    const later = combineNewsSnapshot({ now: t + TRENDING_MAX_STALE_MS, headlines: [{ ...headline, title: "New" }], trending: [], previous: first });
    assert.equal(later.trending.length, 1, "boundary still shows");
    assert.equal(later.trendingUpdatedAt, t, "timestamp never reset by the failed refresh");
    assert.equal(later.trendingStale, true);
    assert.equal(later.headlinesUpdatedAt, t + TRENDING_MAX_STALE_MS);
    assert.equal(later.updatedAt, t, "oldest source on show");
    const expired = combineNewsSnapshot({ now: t + TRENDING_MAX_STALE_MS + 1, headlines: [], trending: [], previous: later });
    assert.equal(expired.trending.length, 0);
    assert.equal(expired.trendingUpdatedAt, null);
  });
});

describe("New/Memes floors, mint checks and stale expiry", () => {
  it("floors are $5,000 liquidity AND $1,000 24h volume; unknown is out", () => {
    assert.equal(meetsMemeFloors(coin({ mint: OTHER })), true, "exact boundary");
    assert.equal(meetsMemeFloors(coin({ mint: OTHER, liquidityUsd: 4_999.99 })), false);
    assert.equal(meetsMemeFloors(coin({ mint: OTHER, volume24hUsd: 999.99 })), false);
    assert.equal(meetsMemeFloors(coin({ mint: OTHER, liquidityUsd: null })), false);
    assert.equal(meetsMemeFloors(coin({ mint: OTHER, volume24hUsd: null })), false);
    const feed = mergeFeed(
      [coin({ mint: OTHER, createdAt: 3, liquidityUsd: null }), coin({ mint: BONK, createdAt: 2, volume24hUsd: 10 }), coin({ mint: USDC, createdAt: 1 })],
      [],
      new Map(),
      1,
    );
    assert.deepEqual(feed.map((item) => item.mint), [USDC], "filtered before the slice, so eligible coins backfill");
  });

  it("mint check proves decimals and safety; mismatch, non-mint and unknown decimals drop", () => {
    const check = parseMintCheck({
      owner: TOKEN_2022_PROGRAM_ID,
      data: { parsed: { type: "mint", info: { decimals: 5, mintAuthority: null, freezeAuthority: null, extensions: [] } } },
    });
    assert.equal(check?.decimals, 5);
    assert.equal(parseMintCheck({ owner: "11111111111111111111111111111111", data: { parsed: { type: "mint", info: { decimals: 5 } } } }), null);
    assert.equal(parseMintCheck({ owner: TOKEN_PROGRAM_ID, data: { parsed: { type: "account", info: { decimals: 5 } } } }), null);

    const coins = withMintChecks(
      [
        coin({ mint: BONK, decimals: null }),
        coin({ mint: OTHER, decimals: 6 }),
        coin({ mint: PYUSD, decimals: 6 }),
        coin({ mint: USDC, decimals: 6 }),
        coin({ mint: SOL, decimals: null }),
      ],
      new Map([[BONK, check], [OTHER, check], [PYUSD, null]]),
    );
    assert.deepEqual(coins.map((item) => [item.mint, item.decimals, item.safetyState]), [
      [BONK, 5, "checked"],
      [USDC, 6, "not-checked"],
    ]);
  });

  it("stale feed keeps its timestamp to the boundary, then nothing", () => {
    const feed = { coins: [coin({ mint: OTHER })], updatedAt: 1_000, sources: ["geckoterminal"], stale: false };
    assert.equal(staleMemeFeed(feed, 1_000 + MEME_FEED_MAX_STALE_MS)?.stale, true);
    assert.equal(staleMemeFeed(feed, 1_000 + MEME_FEED_MAX_STALE_MS)?.updatedAt, 1_000);
    assert.equal(staleMemeFeed(feed, 1_001 + MEME_FEED_MAX_STALE_MS), null);
  });
});

describe("Swap mint-account proof", () => {
  it("raw layout: SPL and extended Token-2022 mints pass; token accounts and programs do not", () => {
    assert.equal(mintAccountDecimals(splMint(6)), 6);
    assert.equal(mintAccountDecimals({ owner: TOKEN_2022_PROGRAM_ID, data: mintData(6, 300) }), 6);
    assert.equal(mintAccountDecimals({ owner: TOKEN_2022_PROGRAM_ID, data: mintData(6, 300, 2) }), null, "token account");
    assert.equal(mintAccountDecimals({ owner: TOKEN_PROGRAM_ID, data: mintData(6, 165) }), null, "SPL token account");
    assert.equal(mintAccountDecimals({ ...splMint(6), executable: true }), null);
    const uninitialized = mintData(6);
    uninitialized[45] = 0;
    assert.equal(mintAccountDecimals({ owner: TOKEN_PROGRAM_ID, data: uninitialized }), null);
    assert.equal(checkMintDecimals({ mint: USDC, symbol: "USDC", decimals: 9 }, splMint(6)).ok, false);
  });

  it("pinned SOL/USDC/USDT need no read, even with RPC down; held and Token-2022 still read", async () => {
    let reads = 0;
    await verifySwapMintDecimals(
      [{ mint: SOL, symbol: "SOL", decimals: 9 }, { mint: USDC, symbol: "USDC", decimals: 6 }, { mint: USDT, symbol: "USDT", decimals: 6 }],
      { getAccounts: async () => { reads++; throw new Error("rpc down"); } },
    );
    assert.equal(reads, 0);
    await verifySwapMintDecimals(
      [{ mint: BONK, symbol: "BONK", decimals: 5 }, { mint: PYUSD, symbol: "PYUSD", decimals: 6 }],
      { getAccounts: async () => [splMint(5), { owner: TOKEN_2022_PROGRAM_ID, data: mintData(6, 300) }] },
    );
  });

  it("mismatched, missing, unreadable and malformed sides all block", async () => {
    const pair = [{ mint: SOL, symbol: "SOL", decimals: 9 }, { mint: OTHER, symbol: "X", decimals: 6 }];
    await assert.rejects(verifySwapMintDecimals(pair, { getAccounts: async () => [splMint(9)] }), /mint on Solana says 9/);
    await assert.rejects(verifySwapMintDecimals(pair, { getAccounts: async () => [null] }), /unproven/);
    await assert.rejects(verifySwapMintDecimals(pair, { getAccounts: async () => [] }), /incomplete/);
    await assert.rejects(
      verifySwapMintDecimals(pair, { getAccounts: async () => { throw new Error("rpc down"); } }),
      /couldn't be reached/,
    );
    await assert.rejects(verifySwapMintDecimals([{ mint: "bad", symbol: "X", decimals: 6 }]), /couldn't be proven/);
    await assert.rejects(verifySwapMintDecimals([{ mint: SOL, symbol: "SOL", decimals: 6 }]), /wrong decimals/);
    await assert.rejects(verifySwapMintDecimals([{ mint: USDC, symbol: "USDC", decimals: 9 }]), /wrong decimals/);
    await assert.rejects(verifySwapMintDecimals([{ mint: USDT, symbol: "USDT", decimals: 9 }]), /wrong decimals/);
    await assert.rejects(verifySwapMintDecimals([{ mint: USDC, symbol: "USDC", decimals: 6.5 }]), /couldn't be proven/);
  });

  it("non-pinned read retries once on transient throw, never on 429", async () => {
    const pair = [{ mint: OTHER, symbol: "X", decimals: 6 }];
    let calls = 0;
    await verifySwapMintDecimals(pair, {
      sleep: async () => {},
      getAccounts: async () => { calls++; if (calls === 1) throw new Error("timeout"); return [splMint(6)]; },
    });
    assert.equal(calls, 2);
    calls = 0;
    await assert.rejects(
      verifySwapMintDecimals(pair, { sleep: async () => {}, getAccounts: async () => { calls++; throw new Error("429 Too Many Requests"); } }),
      /couldn't be reached/,
    );
    assert.equal(calls, 1, "429 is a hard stop, no retry storm");
    calls = 0;
    await assert.rejects(
      verifySwapMintDecimals(pair, { sleep: async () => {}, getAccounts: async () => { calls++; throw new Error("rpc down"); } }),
      /couldn't be reached/,
    );
    assert.equal(calls, 2, "exactly one retry, then blocks");
  });
});
