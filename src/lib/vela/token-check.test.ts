// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildVerdict, estimatedPriceMovePct, type TokenCheckData, type TokenCheckPool } from "@/lib/vela/token-check";
import { coingeckoConfig, loadTokenCheck, parsePools, parseTime, parseTrades, resetTokenCheckCache, CoinGeckoError } from "@/lib/vela/token-check.server";
import { handleTokenCheckRequest, resetTokenCheckLimits } from "@/lib/vela/token-check-api.server";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const DAY = 86_400_000;

function pool(over: Partial<TokenCheckPool> = {}): TokenCheckPool {
  return {
    address: "Pool1111111111111111111111111111111111111111",
    name: "TOK / SOL",
    dex: "Raydium",
    liquidityUsd: 2_000_000,
    createdAt: NOW - 400 * DAY,
    volume24hUsd: 500_000,
    buys24h: 1000,
    sells24h: 900,
    priceChange24hPct: 2,
    ...over,
  };
}

function data(over: Partial<TokenCheckData> = {}): TokenCheckData {
  return {
    address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    name: "Token",
    symbol: "TOK",
    imageUrl: null,
    coingeckoCoinId: null,
    priceUsd: 1,
    fdvUsd: null,
    marketCapUsd: null,
    gtScore: 75,
    mintAuthority: "no",
    freezeAuthority: "no",
    isHoneypot: "no",
    holderCount: 50_000,
    top10Pct: 25,
    top10Source: "info",
    topHolders: null,
    pools: [pool()],
    trades: null,
    ...over,
  };
}

test("established token looks OK with positive reasons", () => {
  const v = buildVerdict(data(), NOW);
  assert.equal(v.level, "ok");
  assert.equal(v.label, "Looks OK");
  assert.ok(v.reasons.length >= 3 && v.reasons.length <= 6);
  assert.ok(v.reasons.every((r) => r.severity === "good" || r.severity === "info"));
});

test("fresh, thin, concentrated token with mint authority is high risk", () => {
  const v = buildVerdict(
    data({ mintAuthority: "yes", top10Pct: 78, gtScore: 8, pools: [pool({ liquidityUsd: 4_200, createdAt: NOW - 2 * DAY, buys24h: 40, sells24h: 90 })] }),
    NOW,
  );
  assert.equal(v.level, "high");
  const titles = v.reasons.map((r) => r.title).join(" | ");
  assert.match(titles, /Only \$4,200 of liquidity/);
  assert.match(titles, /Mint authority still on/);
  assert.match(titles, /Top 10 holders own 78%/);
  assert.match(titles, /Pool is 2 days old/);
  assert.ok(v.reasons.length <= 6);
  assert.equal(v.reasons[0].severity, "danger");
  // Liquidity reason explains the $500 example in plain words.
  assert.match(v.reasons.find((r) => r.key === "liquidity")!.detail, /\$500 buy could move the price/);
});

test("listed stablecoin with issuer controls is not flagged as danger", () => {
  const v = buildVerdict(data({ coingeckoCoinId: "usd-coin", mintAuthority: "yes", freezeAuthority: "yes" }), NOW);
  assert.equal(v.level, "ok");
  assert.ok(v.reasons.some((r) => r.key === "mint" && r.severity === "info"));
});

test("sell pressure and thin liquidity make it Be careful", () => {
  const v = buildVerdict(data({ pools: [pool({ liquidityUsd: 60_000, buys24h: 100, sells24h: 200 })] }), NOW);
  assert.equal(v.level, "careful");
  assert.ok(v.reasons.some((r) => r.title === "More sells than buys in the last 24h"));
});

test("no data at all is Couldn't check, no pools is high risk", () => {
  const empty = data({ pools: [], mintAuthority: null, freezeAuthority: null, holderCount: null, top10Pct: null, gtScore: null, isHoneypot: null });
  assert.equal(buildVerdict(empty, NOW).level, "unknown");
  assert.equal(buildVerdict(data({ pools: [] }), NOW).level, "high");
});

test("price move estimate grows as liquidity shrinks", () => {
  assert.ok(estimatedPriceMovePct(4_200) > 40);
  assert.ok(estimatedPriceMovePct(10_000_000) < 0.1);
});

test("parseTime handles ISO and the long CoinGecko form", () => {
  assert.equal(parseTime("2025-04-13T14:45:47Z"), Date.parse("2025-04-13T14:45:47Z"));
  assert.equal(parseTime("Thu 2026-05-28 12:04 AM EDT (UTC-04:00)"), Date.parse("2026-05-28T00:04:00-04:00"));
  assert.equal(parseTime("Wed 2026-05-27 11:18 PM EDT (UTC-04:00)"), Date.parse("2026-05-27T23:18:00-04:00"));
  assert.equal(parseTime("nope"), null);
});

const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

test("parsePools flips buys/sells when the token is the quote side", () => {
  const body = {
    data: [
      {
        attributes: {
          address: "P1",
          name: "SOL / TOK",
          reserve_in_usd: "1000",
          pool_created_at: "2026-12-01T00:00:00Z",
          volume_usd: { h24: "50" },
          transactions: { h24: { buys: 3, sells: 7 } },
          quote_token_price_usd: "0.5",
          base_token_price_usd: "200",
        },
        relationships: { base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } }, dex: { data: { id: "raydium" } } },
      },
    ],
    included: [{ id: "raydium", type: "dex", attributes: { name: "Raydium" } }],
  };
  const out = parsePools(body, MINT);
  assert.equal(out.pools[0].buys24h, 7);
  assert.equal(out.pools[0].sells24h, 3);
  assert.equal(out.pools[0].dex, "Raydium");
  assert.equal(out.priceUsd, 0.5);
});

test("parseTrades classifies by which side the mint is on", () => {
  const t = parseTrades(
    {
      data: [
        { attributes: { to_token_address: MINT, from_token_address: "x", volume_in_usd: "10", block_timestamp: "2026-12-03T10:00:00Z" } },
        { attributes: { to_token_address: "x", from_token_address: MINT, volume_in_usd: "30", block_timestamp: "2026-12-03T11:00:00Z" } },
        { attributes: { to_token_address: "x", from_token_address: MINT, volume_in_usd: "999", is_anomalous: true } },
      ],
    },
    MINT,
    "pool",
  )!;
  assert.deepEqual([t.buys, t.sells, t.buyUsd, t.sellUsd, t.count], [1, 1, 10, 30, 2]);
});

test("config picks pro or demo base and header", () => {
  const pro = coingeckoConfig((k) => ({ COINGECKO_API_KEY: "k", COINGECKO_API_PLAN: "pro" })[k]);
  assert.equal(pro.baseUrl, "https://pro-api.coingecko.com/api/v3");
  assert.equal(pro.headers["x-cg-pro-api-key"], "k");
  const demo = coingeckoConfig((k) => ({ COINGECKO_API_KEY: "k" })[k]);
  assert.equal(demo.baseUrl, "https://api.coingecko.com/api/v3");
  assert.equal(demo.headers["x-cg-demo-api-key"], "k");
  const keyless = coingeckoConfig(() => undefined);
  assert.equal(keyless.plan, "keyless");
  assert.equal(Object.keys(keyless.headers).length, 1);
});

test("loader degrades when plan-gated endpoints refuse, and demo skips paid endpoints", async () => {
  resetTokenCheckCache();
  const asked: string[] = [];
  const result = await loadTokenCheck(MINT, {
    now: () => NOW,
    config: { plan: "demo", baseUrl: "https://cg.test/api/v3", headers: {} },
    fetchJson: async (url) => {
      asked.push(url);
      if (url.endsWith("/info")) return { data: { attributes: { symbol: "TOK", mint_authority: "no", freeze_authority: "no", holders: { count: 10, distribution_percentage: { top_10: "90" } } } } };
      if (url.includes("/pools?")) return { data: [{ attributes: { address: "P1", name: "TOK / SOL", reserve_in_usd: "3000", pool_created_at: "2026-12-02T12:00:00Z", transactions: { h24: { buys: 1, sells: 1 } }, volume_usd: { h24: "100" } } }] };
      throw new CoinGeckoError(401, "nope");
    },
  });
  assert.ok(!asked.some((u) => u.includes("top_holders") || u.includes("/tokens/" + MINT + "/trades")));
  assert.ok(asked.some((u) => u.includes("/pools/P1/trades")));
  assert.equal(result.verdict.level, "high");
  assert.equal(result.sources.trades, false);
  assert.equal(result.attribution.text, "Data provided by CoinGecko");
});

test("API validates the address and returns 503 when CoinGecko is down", async () => {
  resetTokenCheckLimits();
  resetTokenCheckCache();
  const bad = await handleTokenCheckRequest(new Request("https://app.test/api/token-check?address=nope"));
  assert.equal(bad.status, 400);
  const down = await handleTokenCheckRequest(new Request(`https://app.test/api/token-check?address=${MINT}`), {
    config: { plan: "demo", baseUrl: "https://cg.test/api/v3", headers: {} },
    fetchJson: async () => {
      throw new CoinGeckoError(500, "down");
    },
  });
  assert.equal(down.status, 503);
});

test("deep listed tokens skip the sell-pressure warning", () => {
  const v = buildVerdict(data({ coingeckoCoinId: "usd-coin", pools: [pool({ liquidityUsd: 5e9, buys24h: 100, sells24h: 300 })] }), NOW);
  assert.equal(v.level, "ok");
});
