// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, setRateStore } from "@/lib/rate-store";
import { spendUpstream } from "@/lib/upstream-budget.server";
import { clearNewsCache, loadNews } from "@/lib/vela/social.server";

const originalFetch = globalThis.fetch;
const RSS = `<rss><channel><item><title>Solana headline</title><link>https://cointelegraph.com/news/solana-headline</link><pubDate>Wed, 16 Dec 2026 12:00:00 GMT</pubDate><description>Solana news with enough words to keep a summary.</description></item></channel></rss>`;
const TRENDING = [
  {
    id: "So11111111111111111111111111111111111111112",
    symbol: "SOL",
    name: "Solana",
    decimals: 9,
    isVerified: true,
    usdPrice: 100,
    stats24h: { priceChange: 1.5 },
  },
];

/** Counting fetch: one real RSS feed, empty other feeds, one Jupiter trending row. */
function installFetch(gate?: Promise<void>) {
  const counts = { rss: 0, jupiter: 0 };
  globalThis.fetch = async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("api.jup.ag")) {
      counts.jupiter += 1;
      if (gate) await gate;
      return new Response(JSON.stringify(TRENDING), { headers: { "content-type": "application/json" } });
    }
    counts.rss += 1;
    if (gate) await gate;
    return new Response(url.includes("cointelegraph.com") ? RSS : "<rss></rss>");
  };
  return counts;
}

describe("social.server news quota", () => {
  beforeEach(() => {
    clearNewsCache();
    setRateStore(new MemoryRateStore());
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setRateStore(null);
    delete process.env.UPSTREAM_JUPITER_PER_MIN;
    clearNewsCache();
  });

  it("a parallel burst on a cold instance runs one rebuild, not one per caller", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const counts = installFetch(gate);
    const pending = Array.from({ length: 10 }, () => loadNews());
    // Let the one rebuild reach its (gated) upstream calls while all ten callers wait on it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    const snapshots = await Promise.all(pending);
    assert.equal(counts.jupiter, 1);
    assert.equal(counts.rss, 4); // the four feeds, once each
    for (const snapshot of snapshots) {
      assert.equal(snapshot, snapshots[0]);
      assert.equal(snapshot.headlines[0]?.title, "Solana headline");
      assert.equal(snapshot.trending[0]?.symbol, "SOL");
    }
    // And the finished rebuild is the cache: a later caller spends nothing more.
    await loadNews();
    assert.equal(counts.jupiter, 1);
    assert.equal(counts.rss, 4);
  });

  it("news Jupiter spends the shared Jupiter budget", async () => {
    process.env.UPSTREAM_JUPITER_PER_MIN = "1";
    const counts = installFetch();
    const snapshot = await loadNews();
    assert.equal(counts.jupiter, 1);
    assert.equal(snapshot.trending[0]?.symbol, "SOL");
    // The one shared unit is gone: a quote-shaped Jupiter spend in the same minute is denied.
    assert.equal(await spendUpstream("https://api.jup.ag/swap/v1/quote"), false);
  });

  it("a denied Jupiter budget degrades to RSS-only and never calls Jupiter", async () => {
    process.env.UPSTREAM_JUPITER_PER_MIN = "1";
    assert.equal(await spendUpstream("https://api.jup.ag/swap/v1/quote"), true); // someone else spent it
    const counts = installFetch();
    const snapshot = await loadNews();
    assert.equal(counts.jupiter, 0);
    assert.deepEqual(snapshot.trending, []);
    assert.equal(snapshot.headlines[0]?.title, "Solana headline"); // free RSS stays up
  });

  it("an upstream failure clears the in-flight slot, so the next rebuild really retries", async () => {
    globalThis.fetch = async () => {
      throw new Error("offline");
    };
    const failed = await loadNews();
    assert.deepEqual(failed.headlines, []);
    assert.deepEqual(failed.trending, []);
    clearNewsCache(); // cache only — if the flight were stuck, the next call would replay it
    const counts = installFetch();
    const retried = await loadNews();
    assert.equal(counts.jupiter, 1);
    assert.equal(retried.headlines[0]?.title, "Solana headline");
    assert.equal(retried.trending[0]?.symbol, "SOL");
  });
  it("a 429 on the trending leg retries like the price leg instead of serving empty hot coins", async () => {
    let jupiter = 0;
    globalThis.fetch = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("api.jup.ag")) {
        jupiter += 1;
        if (jupiter === 1) return new Response("rate limited", { status: 429 });
        return new Response(JSON.stringify(TRENDING), { headers: { "content-type": "application/json" } });
      }
      return new Response(url.includes("cointelegraph.com") ? RSS : "<rss></rss>");
    };
    const snapshot = await loadNews();
    assert.equal(jupiter, 2, "one bounded 429 retry");
    assert.equal(snapshot.trending[0]?.symbol, "SOL", "Market Heat gets real rows, not an empty leg");
    assert.equal(snapshot.trending[0]?.change24hPct, 1.5);
  });
});
