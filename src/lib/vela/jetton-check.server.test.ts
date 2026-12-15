// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Jetton Check server pool scope: a usable GeckoTerminal token-pool list is
 * authoritative (empty included); only an unusable list plus an exact local
 * Market pin may fall back to the one pinned pool, re-validated. Every
 * upstream is mocked — no live GeckoTerminal, Toncenter or feed call. The
 * VOLYA master/pool identities and $3,816 / $1,310 figures are the pinned
 * snapshot; the Toncenter rows around them are fixtures.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Address } from "@ton/core";
import { fetchJettonCheck, type GeckoTerminalFailure } from "./jetton-check.server.ts";
import type { MarketCoin } from "./market-coins.ts";
import type { MarketCoinFeed } from "./market-feed.server.ts";

const VOLYA = "EQDz7AtdWnyX2hi9FO3svybgVji2IYp-OQYeVlBPRpA1s2Dz";
const VOLYA_POOL = "EQA6iSEwPMemyd2I3QNnLU2dHUNdW_7Y3wrQ3YKVUEIwscrP";
const NOW = Date.parse("2026-12-15T21:00:00Z");
const addr = (n: number) => new Address(0, Buffer.alloc(32, n)).toString();

type Gecko = () => Promise<Response> | Response;
function mockFetch(master: string, symbol: string, gecko: Gecko): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url.includes("/jetton/masters")) return Response.json({ jetton_masters: [{ address: master, total_supply: "1000000000000000", mintable: false, admin_address: null, jetton_content: { name: symbol, symbol, decimals: "9" } }] });
    if (url.includes("/jetton/wallets")) return Response.json({ jetton_wallets: Array.from({ length: 100 }, (_, i) => ({ jetton: master, owner: addr(i + 1), balance: "1000000000000" })) });
    if (url.includes("api.geckoterminal.com")) return gecko();
    throw new Error("unexpected fetch in mocked Jetton Check test");
  }) as typeof fetch;
}
/** A non-2xx answer that counts any body read: there must be none. */
const httpFailure = (status: number, reads = { n: 0 }) => ({
  ok: false, status,
  json: async () => { reads.n++; throw new Error("body read"); },
  text: async () => { reads.n++; return "body"; },
}) as unknown as Response;

// Symbol/name/verified are poisoned on purpose: the pool must be rebuilt
// from the local pin, with the feed supplying only the two figures.
const coin = (over: Partial<MarketCoin> = {}): MarketCoin => ({
  id: "ton:volya", network: "ton", address: VOLYA, symbol: "POISONED", name: "Poisoned", image: null,
  decimals: 9, verified: true, priceUsd: 1, change1hPct: null, change24hPct: null, volume1hUsd: null,
  volume24hUsd: 1310, marketCapUsd: null, txns1h: null, txns24h: null, xchainTarget: null,
  native: false, rank: 11, poolAddress: VOLYA_POOL, liquidityUsd: 3816, ...over,
});
const feed = (over: Partial<MarketCoinFeed> = {}): MarketCoinFeed => ({
  network: "ton", tab: "trending", coins: [coin()], networks: [], updatedAt: NOW - 60_000,
  stale: false, unavailable: false, sources: ["geckoterminal"], ...over,
});

async function runCheck(gecko: Gecko, opts: { master?: string; symbol?: string; feed?: MarketCoinFeed; injectNote?: boolean } = {}) {
  let feedCalls = 0;
  const notes: GeckoTerminalFailure[] = [];
  const master = opts.master ?? VOLYA;
  const result = await fetchJettonCheck(master, {
    fetch: mockFetch(master, opts.symbol ?? "VOLYA", gecko), now: NOW, env: {},
    pinnedFeed: async () => { feedCalls++; return opts.feed ?? feed(); },
    ...(opts.injectNote === false ? {} : { noteGeckoFailure: (f: GeckoTerminalFailure) => notes.push(f) }),
  });
  return { result: result!, feedCalls, notes };
}

describe("Jetton Check server pool scope", () => {
  it("429 / timeout / 404 on VOLYA: exact pinned pool only, risky, body never read", async () => {
    const cases: Array<[string, (reads: { n: number }) => Gecko, GeckoTerminalFailure]> = [
      ["429", (r) => () => httpFailure(429, r), "upstream-429"],
      ["timeout", () => () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); }, "upstream-timeout"],
      ["404", (r) => () => httpFailure(404, r), "upstream-404"],
    ];
    for (const [name, make, expected] of cases) {
      const reads = { n: 0 };
      const { result, feedCalls, notes } = await runCheck(make(reads));
      assert.equal(reads.n, 0, `${name}: non-2xx body is not read`);
      assert.deepEqual(notes, [expected], name);
      assert.equal(feedCalls, 1, name);
      assert.equal(result.verdict, "risky", name);
      assert.equal(result.poolScope, "pinned-pool-only", name);
      assert.equal(result.poolDataAt, NOW - 60_000, name);
      assert.equal(result.poolDataStale, false, name);
      assert.equal(result.excludedPools, 0, name);
      assert.deepEqual(result.pools, [{ address: VOLYA_POOL, name: "VOLYA / GRAM", dex: "STON.fi", liquidityUsd: 3816, volume24hUsd: 1310, createdAt: null }], name);
      assert.ok(result.unknowns.includes("Other DEX pools") && result.unknowns.includes("Pool age"), name);
      assert.ok(result.reasons.includes("Thin pool: liquidity retained after the reserve filter is under $10,000."), name);
      assert.ok(result.reasons.some((r) => r.includes("exact pinned pool") && r.includes("not safe or audited")), name);
    }
  });

  it("the failure enum stays bounded: 4xx, 5xx, other, network and parse", async () => {
    const cases: Array<[Gecko, GeckoTerminalFailure]> = [
      [() => httpFailure(403), "upstream-4xx"],
      [() => httpFailure(503), "upstream-5xx"],
      [() => httpFailure(302), "upstream-other"],
      [() => { throw new TypeError("fetch failed"); }, "upstream-network"],
      [() => new Response("not json", { status: 200 }), "upstream-parse"],
      [() => Response.json({ nope: true }), "upstream-parse"], // 200, but not a token-pool list
    ];
    for (const [gecko, expected] of cases) {
      const { result, notes } = await runCheck(gecko);
      assert.deepEqual(notes, [expected]);
      assert.equal(result.poolScope, "pinned-pool-only", expected);
    }
  });

  it("copycat master never reaches the pinned feed", async () => {
    const { result, feedCalls } = await runCheck(() => httpFailure(429), { master: addr(7), symbol: "VOLYA" });
    assert.equal(feedCalls, 0, "same symbol, wrong master: no feed call at all");
    assert.equal(result.pools, null);
    assert.equal(result.poolScope, null);
    assert.equal(result.poolDataAt, null);
    assert.ok(result.unknowns.includes("DEX pools"));
  });

  it("wrong pool in the feed is no pool data, not a substitute", async () => {
    const { result, feedCalls } = await runCheck(() => httpFailure(429), { feed: feed({ coins: [coin({ poolAddress: addr(20) })] }) });
    assert.equal(feedCalls, 1);
    assert.equal(result.pools, null);
    assert.equal(result.poolScope, null);
    assert.equal(result.poolDataStale, false);
  });

  it("a usable token-pool list never falls back: valid [] and all-excluded included", async () => {
    const empty = await runCheck(() => Response.json({ data: [] }));
    assert.equal(empty.feedCalls, 0);
    assert.deepEqual(empty.result.pools, []);
    assert.equal(empty.result.poolScope, "token-pools");
    assert.equal(empty.result.poolDataAt, NOW);
    assert.equal(empty.result.verdict, "high-risk");
    assert.deepEqual(empty.notes, []);
    const excluded = await runCheck(() => Response.json({ data: [{ attributes: { address: VOLYA_POOL, reserve_in_usd: "3816", volume_usd: { h24: "1310" } }, relationships: {} }] }));
    assert.equal(excluded.feedCalls, 0, "identity filter excluded it; the pin may not resurrect it");
    assert.deepEqual(excluded.result.pools, []);
    assert.equal(excluded.result.excludedPools, 1);
    assert.equal(excluded.result.poolScope, "token-pools");
  });

  it("stale last-good keeps its own time and says so", async () => {
    const at = NOW - 3 * 60 * 60_000;
    const { result } = await runCheck(() => httpFailure(429), { feed: feed({ stale: true, updatedAt: at }) });
    assert.equal(result.poolScope, "pinned-pool-only");
    assert.equal(result.poolDataAt, at);
    assert.equal(result.poolDataStale, true);
    assert.equal(result.verdict, "risky");
    assert.ok(result.reasons.some((r) => r.includes(`stale last-good data from ${new Date(at).toISOString()}`) && r.includes("not a live reading")));
  });

  it("feed re-validation: network, time, identity, bounds and reserve floors all fail closed", async () => {
    const bad: Array<[string, MarketCoinFeed]> = [
      ["feed network", feed({ network: "solana" })],
      ["feed time", feed({ updatedAt: Number.NaN })],
      ["feed time future", feed({ updatedAt: NOW + 6 * 60_000 })],
      ["feed time past last-good bound", feed({ updatedAt: NOW - 24 * 60 * 60_000 - 1, stale: true })],
      ["coin network", feed({ coins: [coin({ network: "solana" })] })],
      ["native coin", feed({ coins: [coin({ native: true })] })],
      ["wrong master", feed({ coins: [coin({ address: addr(7) })] })],
      ["no pool", feed({ coins: [coin({ poolAddress: null })] })],
      ["zero liquidity", feed({ coins: [coin({ liquidityUsd: 0 })] })],
      ["liquidity past bound", feed({ coins: [coin({ liquidityUsd: 1_000_000_001, volume24hUsd: 20_000_000 })] })],
      ["liquidity not finite", feed({ coins: [coin({ liquidityUsd: Number.NaN })] })],
      ["negative volume", feed({ coins: [coin({ volume24hUsd: -1 })] })],
      ["missing volume", feed({ coins: [coin({ volume24hUsd: null })] })],
      ["volume past bound", feed({ coins: [coin({ volume24hUsd: 3816 * 100 + 100_001 })] })],
      ["unsupported reserve", feed({ coins: [coin({ liquidityUsd: 500_000, volume24hUsd: 50 })] })],
    ];
    for (const [name, badFeed] of bad) {
      const { result } = await runCheck(() => httpFailure(429), { feed: badFeed });
      assert.equal(result.pools, null, name);
      assert.equal(result.poolScope, null, name);
    }
  });

  it("default failure log is one throttled fixed line, no address or body", async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
    try {
      await runCheck(() => httpFailure(503), { injectNote: false });
      await runCheck(() => httpFailure(503), { injectNote: false });
    } finally { console.warn = original; }
    assert.deepEqual(warnings, ["[solportal] jetton-check geckoterminal failure=upstream-5xx"]);
  });
});
