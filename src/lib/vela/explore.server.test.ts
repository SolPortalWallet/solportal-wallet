// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, setRateStore } from "@/lib/rate-store";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const SOL = "So11111111111111111111111111111111111111112";

describe("explore.server", () => {
  beforeEach(async () => {
    const explore = await import("./explore.server.ts");
    explore.clearExploreCaches();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setRateStore(null);
  });

  it("falls back to the curated list when remote APIs fail", async () => {
    globalThis.fetch = async () => {
      throw new Error("offline");
    };
    const { loadExploreSnapshot, clearExploreCaches } = await import("./explore.server.ts");
    clearExploreCaches();
    const snapshot = await loadExploreSnapshot();
    assert.equal(snapshot.live, false);
    assert.ok(snapshot.dapps.some((row) => row.id === "jupiter"));
    assert.equal(snapshot.pairs.length, 0);
    assert.ok(snapshot.fallbacks.includes("defillama-protocols"));
    assert.ok(snapshot.fallbacks.includes("jupiter-perps"));
  });

  it("merges DefiLlama, GeckoTerminal, and Jupiter perps, then caches", async () => {
    let fetches = 0;
    globalThis.fetch = async (input: string | URL | Request) => {
      fetches += 1;
      const url = String(input);
      if (url.includes("lite/protocols2")) {
        return jsonResponse({
          protocols: [
            {
              name: "Orca DEX",
              chains: ["Solana"],
              chainTvls: { Solana: { tvl: 248_000_000, tvlPrevDay: 246_000_000 } },
              logo: "https://icons.llamao.fi/icons/protocols/orca-dex",
            },
            {
              name: "Jupiter Perpetual Exchange",
              chains: ["Solana"],
              chainTvls: { Solana: { tvl: 575_000_000, tvlPrevDay: 570_000_000 } },
            },
          ],
        });
      }
      if (url.includes("overview/dexs/solana")) {
        return jsonResponse({
          protocols: [{ slug: "orca-dex", displayName: "Orca DEX", total24h: 270_000_000, change_1d: 12, logo: "https://example.com/o.png" }],
        });
      }
      if (url.includes("trending_pools")) {
        return jsonResponse({
          data: [
            {
              attributes: {
                address: "trend-pair",
                name: "BONK / SOL",
                base_token_price_usd: "0.00002",
                reserve_in_usd: "500000",
                volume_usd: { h24: "8000000" },
                price_change_percentage: { h24: "12.5" },
              },
              relationships: {
                base_token: { data: { id: "solana_bonk", type: "token" } },
                quote_token: { data: { id: "solana_sol", type: "token" } },
                dex: { data: { id: "raydium", type: "dex" } },
              },
            },
          ],
          included: [
            { id: "solana_bonk", type: "token", attributes: { address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", name: "Bonk", decimals: 5, image_url: "https://example.com/bonk.png" } },
            { id: "solana_sol", type: "token", attributes: { address: SOL, symbol: "SOL", name: "Solana", decimals: 9 } },
            { id: "raydium", type: "dex", attributes: { name: "Raydium" } },
          ],
        });
      }
      if (url.includes("/pools?")) {
        return jsonResponse({ data: [], included: [] });
      }
      if (url.includes("market-stats") && url.includes(SOL)) {
        return jsonResponse({ price: "71.5", priceChange24H: "0.4", volume: "282000000" });
      }
      if (url.includes("market-stats")) return jsonResponse({ code: "invalid_argument" }, 400);
      if (url.includes("pool-info") && url.includes(SOL)) {
        return jsonResponse({ longBorrowRatePercent: "0.0015", shortBorrowRatePercent: "0.0007" });
      }
      if (url.includes("pool-info")) return jsonResponse({ code: "invalid_argument" }, 400);
      if (url.includes("jlp-info")) {
        return jsonResponse({ custodies: [{ symbol: "SOL", guaranteedUsd: "1000000000000", globalShortSizes: "500000000000" }] });
      }
      if (url.includes("drift")) throw new Error("tls");
      return jsonResponse({}, 404);
    };

    const { loadExploreSnapshot, clearExploreCaches } = await import("./explore.server.ts");
    clearExploreCaches();
    const first = await loadExploreSnapshot();
    assert.equal(first.live, true);
    assert.ok(first.sources.includes("defillama-dexs"));
    assert.ok(first.sources.includes("geckoterminal"));
    assert.ok(first.sources.includes("jupiter-perps"));
    assert.ok(first.fallbacks.includes("drift"));
    const orca = first.dapps.find((row) => row.id === "orca");
    assert.equal(orca?.volume24hUsd, 270_000_000);
    assert.equal(first.pairs[0]?.baseSymbol, "BONK");
    assert.equal(first.perpMarkets[0]?.symbol, "SOL-PERP");
    assert.equal(first.perpVenues[0]?.id, "jupiter-perps");
    const afterFirst = fetches;
    const second = await loadExploreSnapshot();
    assert.equal(second.updatedAt, first.updatedAt);
    assert.equal(fetches, afterFirst);
  });

  it("a parallel burst on a cold instance runs one fan-out, not one per caller", async () => {
    setRateStore(new MemoryRateStore());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const counts = new Map<string, number>();
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      counts.set(url, (counts.get(url) ?? 0) + 1);
      await gate;
      return jsonResponse({});
    };
    const { loadExploreSnapshot, clearExploreCaches } = await import("./explore.server.ts");
    clearExploreCaches();
    const pending = Array.from({ length: 10 }, () => loadExploreSnapshot());
    // Let the one rebuild reach its (gated) upstream calls while all ten callers wait on it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    const snapshots = await Promise.all(pending);
    for (const snapshot of snapshots) assert.equal(snapshot, snapshots[0]);
    // Every upstream URL in the fan-out was called exactly once, paid ones included.
    assert.ok(counts.size > 5);
    for (const [url, count] of counts) assert.equal(count, 1, url);
    // And the finished rebuild is the cache: a later caller spends nothing more.
    const after = new Map(counts);
    await loadExploreSnapshot();
    assert.deepEqual(counts, after);
  });

  it("an upstream failure clears the in-flight slot, so the next rebuild really retries", async () => {
    setRateStore(new MemoryRateStore());
    globalThis.fetch = async () => {
      throw new Error("offline");
    };
    const { loadExploreSnapshot, clearExploreCaches } = await import("./explore.server.ts");
    clearExploreCaches();
    const failed = await loadExploreSnapshot();
    assert.equal(failed.live, false);
    clearExploreCaches(); // cache only — if the flight were stuck, the next call would replay it
    let fetches = 0;
    globalThis.fetch = async () => {
      fetches += 1;
      return jsonResponse({});
    };
    const retried = await loadExploreSnapshot();
    assert.ok(fetches > 5);
    assert.equal(retried.live, true);
  });
});
