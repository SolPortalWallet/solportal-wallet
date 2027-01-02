// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { base58Encode } from "./crypto.ts";
import { ECOSYSTEM_TOP30_BOARD, ECOSYSTEM_TOP30_LIMIT, parseJupiterVerifiedTop30 } from "./ecosystem-top30.ts";
import { filterMarketCoins } from "./market-search.ts";
import { clearMarketCoinCache, loadMarketCoins } from "./market-feed.server.ts";
import { MemoryRateStore, setRateStore } from "@/lib/rate-store";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const A = (n: number) => base58Encode(new Uint8Array(32).fill(n));
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function row(partial: Record<string, unknown>): Record<string, unknown> {
  return {
    id: A(1),
    symbol: "AAA",
    name: "Alpha",
    decimals: 6,
    isVerified: true,
    usdPrice: 2,
    mcap: 1_000_000,
    liquidity: 500_000,
    icon: "https://example.com/a.png",
    stats1h: { priceChange: 1, buyVolume: 30, sellVolume: 10, numBuys: 3, numSells: 1 },
    stats24h: { priceChange: -2, buyVolume: 300, sellVolume: 100, numBuys: 30, numSells: 10 },
    ...partial,
  };
}

describe("ECOSYSTEM top 30 verified Solana board (Joe, 2026-12-26)", () => {
  it("caps at 30 plus Joe-pinned coins, ranks by market cap, one row per mint", () => {
    const body = Array.from({ length: 45 }, (_, i) =>
      row({ id: A(i + 1), symbol: `C${i}`, name: `Coin ${i}`, mcap: (i + 1) * 1_000_000 }),
    );
    // Same mint twice: the higher-mcap copy wins, still one row.
    body.push(row({ id: A(45), symbol: "C44", name: "Coin 44", mcap: 46_000_000 }));
    const coins = parseJupiterVerifiedTop30(body);
    // Top 30 plus the three Joe-pinned coins (2027-01-02), which dash
    // here because the fixture feed does not carry them.
    assert.equal(coins.length, ECOSYSTEM_TOP30_LIMIT + 3);
    assert.equal(new Set(coins.map((c) => c.address)).size, 33);
    assert.equal(coins[0]?.symbol, "C44");
    assert.equal(coins[0]?.marketCapUsd, 46_000_000);
    assert.deepEqual(coins.slice(30).map((c) => c.symbol), ["FARTCOIN", "TROLL", "ANSEM"]);
    assert.deepEqual(coins.map((c) => c.rank), Array.from({ length: 33 }, (_, i) => i));
    for (let i = 1; i < 30; i++) assert.ok((coins[i - 1]!.marketCapUsd ?? 0) > (coins[i]!.marketCapUsd ?? 0));
    assert.ok(coins.every((c) => c.network === "sol" && c.verified && c.address));
  });

  it("excludes duplicate-symbol impostors and unverified/sus rows (Joe screenshot shape)", () => {
    const coins = parseJupiterVerifiedTop30([
      row({ id: SOL, symbol: "SOL", name: "Solana", decimals: 9, mcap: 90_000_000_000, liquidity: 600_000_000 }),
      // Canonical FCR vs a copycat mint wearing FCR with an absurd move:
      // only the highest-mcap FCR may list, and only once.
      row({ id: A(10), symbol: "FCR", mcap: 5_000_000 }),
      row({ id: A(11), symbol: "fcr", mcap: 4_000_000, stats24h: { priceChange: 544_244 } }),
      row({ id: A(12), symbol: "JELLYT", mcap: 3_000_000 }),
      row({ id: A(13), symbol: "JELLYT", mcap: 2_000_000 }),
      // Unverified, tag-only, audit-sus and malformed rows never list,
      // however large the claimed market cap.
      row({ id: A(14), symbol: "UGR", isVerified: false, mcap: 999_000_000_000, stats24h: { priceChange: 544_244 } }),
      row({ id: A(15), symbol: "TAGONLY", isVerified: undefined, tags: ["verified"], mcap: 998_000_000_000 }),
      row({ id: A(16), symbol: "SUS", audit: { isSus: true }, mcap: 997_000_000_000 }),
      row({ id: "not-a-mint", symbol: "BADMINT", mcap: 996_000_000_000 }),
      row({ id: A(17), symbol: "NODEC", decimals: null, mcap: 995_000_000_000 }),
      row({ id: A(18), symbol: "NOMCAP", mcap: null }),
      row({ id: A(19), symbol: "ZEROMCAP", mcap: 0 }),
    ]);
    assert.deepEqual(coins.map((c) => c.symbol), ["SOL", "FCR", "JELLYT", "FARTCOIN", "TROLL", "ANSEM"]);
    assert.equal(coins[1]?.address, A(10), "canonical (highest-mcap) FCR mint wins");
    assert.equal(new Set(coins.map((c) => c.symbol.toLowerCase())).size, coins.length);
  });

  it("real numbers keyed by mint; missing legs dash, never sample numbers", () => {
    const [coin] = parseJupiterVerifiedTop30([row({})]);
    assert.equal(coin?.priceUsd, 2);
    assert.equal(coin?.volume1hUsd, 40);
    assert.equal(coin?.volume24hUsd, 400);
    assert.equal(coin?.txns24h, 40);
    assert.equal(coin?.change24hPct, -2);
    const [broken] = parseJupiterVerifiedTop30([
      row({ usdPrice: null, icon: "javascript:alert(1)", stats1h: null, stats24h: { priceChange: "x", buyVolume: 300, sellVolume: 100 } }),
    ]);
    assert.equal(broken?.priceUsd, null);
    assert.equal(broken?.image, null);
    assert.equal(broken?.change1hPct, null);
    assert.equal(broken?.change24hPct, null);
    assert.equal(broken?.txns24h, null);
    assert.deepEqual(parseJupiterVerifiedTop30(null), []);
    assert.deepEqual(parseJupiterVerifiedTop30({}), []);
  });

  it("bad xStock rows never list: absurd illiquid price out, legit xStock in unscaled (Joe 2026-12-30)", () => {
    const coins = parseJupiterVerifiedTop30([
      // Exact HPEx shape Jupiter returned 2026-12-30: $413,148, $105B mcap,
      // no liquidity, no 24h stats. Exact mint, verified, xstocks-tagged.
      row({ id: "Xszp97B7zgeyNUFkymHdxXp3Y5KTZ1rzd2bAL9TW34t", symbol: "HPEx", name: "Hewlett Packard Enterprise xStock", decimals: 8, usdPrice: 413148.64, mcap: 105_671_912_875, liquidity: null, stats1h: null, stats24h: null }),
      row({ id: "XsGHwSbPaUJu6r5dtJLHXkXenPgCQf4Sx2hb4e2sbCZ", symbol: "AAOIx", name: "Applied Optoelectronics xStock", decimals: 8, usdPrice: 334058.39, mcap: 103_387_933_091, liquidity: 5.32, stats24h: null }),
      row({ id: A(21), symbol: "THIN", mcap: 90_000_000_000, liquidity: 9_999 }),
      row({ id: A(22), symbol: "NOVOL", mcap: 80_000_000_000, stats24h: { priceChange: 1, buyVolume: 5 } }),
      row({ id: A(23), symbol: "FAKECAP", mcap: 70_000_000_000, liquidity: 38_440 }),
      // Legit xStock on the same feed: real liquidity + volume, price verbatim.
      row({ id: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", symbol: "NVDAx", name: "NVIDIA xStock", decimals: 8, usdPrice: 140.89, mcap: 110_435_008, liquidity: 2_740_662 }),
      row({ id: SOL, symbol: "SOL", name: "Solana", decimals: 9, mcap: 35_943_260_387, liquidity: 674_754_318 }),
    ]);
    assert.deepEqual(coins.map((c) => c.symbol), ["SOL", "NVDAx", "FARTCOIN", "TROLL", "ANSEM"], "bad rows out, next verified backfills; pinned dash");
    assert.equal(coins[1]?.priceUsd, 140.89, "no price rescaling");
    assert.ok(coins.slice(0, 2).every((c) => c.volume24hUsd !== null), "no volume-dash feed rows");
  });

  it("board search only filters loaded top-30 rows; a pasted impostor mint matches nothing", () => {
    const coins = parseJupiterVerifiedTop30([
      row({ id: SOL, symbol: "SOL", name: "Solana", decimals: 9, mcap: 90_000_000_000, liquidity: 600_000_000 }),
      row({ id: USDC, symbol: "USDC", name: "USD Coin", mcap: 50_000_000_000, liquidity: 300_000_000 }),
    ]);
    assert.deepEqual(filterMarketCoins(coins, "sol", "sol").map((c) => c.symbol), ["SOL"]);
    assert.deepEqual(filterMarketCoins(coins, A(99), "sol"), [], "impostor mint is not on the board to match");
    assert.deepEqual(filterMarketCoins(coins, USDC, "sol").map((c) => c.symbol), ["USDC"], "exact canonical mint still finds its row");
  });

  it("wiring: web live+Practice board opts in, Telegram and legacy feed do not", () => {
    const board = read("../../components/vela/market-board.tsx");
    assert.match(board, /board=top30/, "web board (both twins, one component) sends the opt-in");
    assert.match(board, /practice \? \(/, "Practice twin still labelled PRACTICE");
    const telegram = read("../telegram/market.ts");
    assert.doesNotMatch(telegram, /board=top30|board=\$\{/, "Telegram Solana list never opts in");
    assert.match(telegram, /\/api\/market-coins\?network=sol&tab=/, "Telegram URL shape unchanged");
    const route = read("../../routes/api/market-coins.ts");
    assert.match(route, /searchParams\.get\("board"\)/);
    const feed = read("./market-feed.server.ts");
    assert.match(feed, /board === ECOSYSTEM_TOP30_BOARD/);
    assert.match(feed, /tokens\/v2\/tag\?query=verified/);
    assert.equal(ECOSYSTEM_TOP30_BOARD, "top30");
  });
});

describe("ECOSYSTEM top 30 feed (server, mocked upstream)", () => {
  const originalFetch = globalThis.fetch;
  const verified = Array.from({ length: 35 }, (_, i) =>
    row({ id: A(i + 1), symbol: `V${i}`, name: `Verified ${i}`, mcap: (i + 1) * 1_000_000 }),
  );
  let jupiterCalls = 0;
  let geckoCalls = 0;

  beforeEach(() => {
    clearMarketCoinCache();
    setRateStore(new MemoryRateStore());
    jupiterCalls = 0;
    geckoCalls = 0;
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("api.jup.ag/tokens/v2/tag")) {
        jupiterCalls += 1;
        return new Response(JSON.stringify(verified), { headers: { "content-type": "application/json" } });
      }
      if (url.includes("geckoterminal")) geckoCalls += 1;
      if (url.includes("instaswap")) return new Response(JSON.stringify([]), { headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ data: [], included: [] }), { headers: { "content-type": "application/json" } });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setRateStore(null);
    clearMarketCoinCache();
  });

  it("sol + board=top30 serves top 30 plus pinned rows on every tab, one Jupiter call, no pool feed", async () => {
    for (const tab of ["trending", "top", "surge"]) {
      const feed = await loadMarketCoins("sol", tab, "top30");
      assert.equal(feed.coins.length, 33, tab);
      assert.ok(feed.coins.every((c) => c.verified && c.network === "sol"), tab);
      assert.deepEqual(feed.sources, ["jupiter"], tab);
      assert.equal(feed.unavailable, false, tab);
    }
    assert.equal(jupiterCalls, 1, "top-30 cache shared across tabs/twins");
    assert.equal(geckoCalls, 0, "unverified pool feed never consulted for the board");
  });

  it("junk board values and the legacy sol feed stay on the old path", async () => {
    const feed = await loadMarketCoins("sol", "trending", "everything");
    assert.equal(jupiterCalls, 0);
    assert.ok(geckoCalls > 0, "legacy pool path unchanged without the exact opt-in");
    assert.equal(feed.coins.length, 0);
  });

  it("Jupiter failure is unavailable-empty, never an unverified fallback", async () => {
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("api.jup.ag")) return new Response("no", { status: 503 });
      if (url.includes("geckoterminal")) geckoCalls += 1;
      return new Response(JSON.stringify([]), { headers: { "content-type": "application/json" } });
    };
    const feed = await loadMarketCoins("sol", "trending", "top30");
    assert.deepEqual(feed.coins, []);
    assert.equal(feed.unavailable, true);
    assert.equal(geckoCalls, 0);
  });
});
