// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildVerdict, crediblePoolSelection, creditedPools, estimatedPriceMovePct, firstPoolAt, tokenCheckCoverage, totalLiquidity, type TokenCheckData, type TokenCheckPool } from "@/lib/vela/token-check";
import { coingeckoConfig, loadTokenCheck, parseInfo, parseMintCheck, parsePools, parseTime, parseTrades, resetTokenCheckCache, CoinGeckoError } from "@/lib/vela/token-check.server";
import { handleTokenCheckRequest, resetTokenCheckLimits } from "@/lib/vela/token-check-api.server";

import { base58Encode } from "@/lib/vela/crypto";
const A = (n: number) => base58Encode(new Uint8Array(32).fill(n));
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NOW = Date.parse("2026-12-03T12:00:00Z");
const DAY = 86_400_000;

function pool(over: Partial<TokenCheckPool> = {}): TokenCheckPool {
  return {
    address: A(1),
    name: "TOK / SOL",
    dex: "Raydium",
    liquidityUsd: 2_000_000,
    createdAt: NOW - 400 * DAY,
    volume24hUsd: 500_000,
    buys24h: 1000,
    sells24h: 900,
    priceChange24hPct: 2,
    poolKind: "simple", namesCheckedMint: true, counterpartyMint: SOL,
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
    isHoneypot: "no", mintCheck: { program: "spl-token", extensions: [], risks: [], unchecked: [] },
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

test("a CoinGecko coin id alone never downgrades controls; exact known mint does", () => {
  const v = buildVerdict(data({ coingeckoCoinId: "usd-coin", symbol: "USDC", mintAuthority: "yes", freezeAuthority: "yes" }), NOW);
  assert.equal(v.level, "high", "coin id + symbol are not identity");
  assert.ok(v.reasons.some((r) => r.key === "mint" && r.severity === "danger"));
  assert.ok(v.reasons.some((r) => r.key === "freeze" && r.severity === "danger"));
  const exact = buildVerdict(data({ address: USDC, coingeckoCoinId: null, mintAuthority: "yes", freezeAuthority: "yes" }), NOW);
  assert.ok(exact.reasons.some((r) => r.key === "mint" && r.severity === "info"));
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
          address: A(11),
          name: "SOL / TOK",
          reserve_in_usd: "1000",
          pool_created_at: "2026-12-01T00:00:00Z",
          volume_usd: { h24: "50" },
          transactions: { h24: { buys: 3, sells: 7 } },
          quote_token_price_usd: "0.5",
          base_token_price_usd: "200",
        },
        relationships: { base_token: { data: { id: `solana_${SOL}` } }, quote_token: { data: { id: `solana_${MINT}` } }, dex: { data: { id: "raydium" } } },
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

test("parsePools reads concentrated venue and both-token identity, never symbols", () => {
  const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const row = (address: string, other: string, dex: string) => ({
    attributes: { address, name: "X / USDC", reserve_in_usd: "236000000", pool_created_at: "2026-12-13T00:00:00Z", volume_usd: { h24: "3000000" }, transactions: { h24: { buys: 33, sells: 29 } } },
    relationships: { base_token: { data: { id: `solana_${other}` } }, quote_token: { data: { id: `solana_${usdc}` } }, dex: { data: { id: dex } } },
  });
  const out = parsePools({
    data: [row(A(12), "GT4DBVswLM6HsmjrUqTq6CkMJyVN2SNPjdDU1VgXyNBR", "raydium-clmm"), row(A(13), MINT, "orca"), row(A(14), MINT, "raydium")],
    included: [
      { id: "raydium-clmm", type: "dex", attributes: { name: "Raydium (CLMM)" } },
      { id: "orca", type: "dex", attributes: { name: "Orca" } },
      { id: "raydium", type: "dex", attributes: { name: "Raydium" } },
      { id: `solana_${usdc}`, type: "token", attributes: { address: usdc, symbol: "USDC", coingecko_coin_id: "usd-coin" } },
      { id: `solana_${MINT}`, type: "token", attributes: { address: MINT, symbol: "BONK", coingecko_coin_id: "bonk" } },
      { id: "solana_GT4DBVswLM6HsmjrUqTq6CkMJyVN2SNPjdDU1VgXyNBR", type: "token", attributes: { address: "GT4DBVswLM6HsmjrUqTq6CkMJyVN2SNPjdDU1VgXyNBR", symbol: "USDC", coingecko_coin_id: null } },
    ],
  }, usdc);
  assert.deepEqual(out.pools.map((x) => [x.poolKind, x.bothTokensCoinGeckoListed]), [["concentrated", false], ["concentrated", true], ["simple", true]]);
  for (const dex of ["meteora", "byreal", "pancakeswap-v3-solana", "defituna", "meteora-dlmm-pro", "saros-dlmm"])
    assert.equal(parsePools({ data: [row(A(15), MINT, dex)] }, usdc).pools[0].poolKind, "concentrated", dex);
  for (const dex of ["meteora-dbc", "manifest", "pump-fun", "brand-new-dex"])
    assert.equal(parsePools({ data: [row(A(15), MINT, dex)] }, usdc).pools[0].poolKind, "unknown", dex);
  assert.equal(out.pools[0].counterpartyMint, "GT4DBVswLM6HsmjrUqTq6CkMJyVN2SNPjdDU1VgXyNBR");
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

test("the CoinGecko key only ever goes to CoinGecko hosts over https (M-02)", () => {
  const withBase = (base: string, extra: Record<string, string> = {}) =>
    coingeckoConfig((k) => ({ COINGECKO_API_KEY: "k", COINGECKO_API_BASE_URL: base, ...extra })[k]);
  // Allowed hosts over https keep the key.
  assert.equal(withBase("https://api.coingecko.com/api/v3", { NODE_ENV: "production" }).headers["x-cg-demo-api-key"], "k");
  assert.equal(withBase("https://pro-api.coingecko.com/api/v3/", { NODE_ENV: "production" }).baseUrl, "https://pro-api.coingecko.com/api/v3");
  // Production: any other host, plain http, a lookalike, or credentials fail the request.
  for (const base of [
    "https://evil.example/api/v3",
    "http://api.coingecko.com/api/v3",
    "https://api.coingecko.com.evil.example/api/v3",
    "https://user:pass@api.coingecko.com/api/v3",
    "https://api.coingecko.com:8443/api/v3",
  ]) {
    assert.throws(() => withBase(base, { NODE_ENV: "production" }), /COINGECKO_API_BASE_URL/, base);
  }
  assert.throws(() => withBase("not a url", { NODE_ENV: "production" }), /COINGECKO_API_BASE_URL/);
  // Outside production a local mock may be called, but it is never sent the key.
  const mock = withBase("http://localhost:9999/api/v3", { NODE_ENV: "development", COINGECKO_API_PLAN: "pro" });
  assert.equal(mock.baseUrl, "http://localhost:9999/api/v3");
  assert.equal(mock.plan, "keyless");
  assert.deepEqual(Object.keys(mock.headers), ["accept"], "no key header for an arbitrary host");
});

test("loader degrades when plan-gated endpoints refuse, and demo skips paid endpoints", async () => {
  resetTokenCheckCache();
  const asked: string[] = [];
  const result = await loadTokenCheck(MINT, {
    now: () => NOW,
    config: { plan: "demo", baseUrl: "https://cg.test/api/v3", headers: {} },
    mintRpc: async () => mintAccount("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
    fetchJson: async (url) => {
      asked.push(url);
      if (url.endsWith("/info")) return { data: { attributes: { symbol: "TOK", mint_authority: "no", freeze_authority: "no", holders: { count: 10, distribution_percentage: { top_10: "90" } } } } };
      if (url.includes("/pools?")) return { data: [{ attributes: { address: A(16), name: "TOK / SOL", reserve_in_usd: "3000", pool_created_at: "2026-12-02T12:00:00Z", transactions: { h24: { buys: 1, sells: 1 } }, volume_usd: { h24: "100" } }, relationships: { base_token: { data: { id: `solana_${MINT}` } }, quote_token: { data: { id: `solana_${SOL}` } } } }] };
      throw new CoinGeckoError(401, "nope");
    },
  });
  assert.ok(!asked.some((u) => u.includes("top_holders") || u.includes("/tokens/" + MINT + "/trades")));
  assert.ok(asked.some((u) => u.includes(`/pools/${A(16)}/trades`)));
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
    mintRpc: async () => { throw new Error("rpc down"); },
    fetchJson: async () => {
      throw new CoinGeckoError(500, "down");
    },
  });
  assert.equal(down.status, 503);
});

test("deep listed tokens skip the sell-pressure warning", () => {
  const v = buildVerdict(data({ coingeckoCoinId: "usd-coin", pools: [pool({ liquidityUsd: 5e9, volume24hUsd: 100_000_000, buys24h: 100, sells24h: 300 })] }), NOW);
  assert.equal(v.level, "ok");
});

test("parsePools keeps the whole page, so an older pool past the busiest few sets the age", () => {
  // CoinGecko ranks top pools by volume + liquidity: USDC-like churn can put five pools from
  // the last week first, with the long-lived pool further down the same page.
  const item = (address: string, created: string, reserve: string) => ({
    attributes: {
      address,
      name: "USDC / SOL",
      reserve_in_usd: reserve,
      pool_created_at: created,
      volume_usd: { h24: "500000" },
      transactions: { h24: { buys: 1000, sells: 900 } },
    },
    relationships: { base_token: { data: { id: `solana_${USDC}` } }, quote_token: { data: { id: `solana_${SOL}` } } },
  });
  const body = {
    data: [
      ...Array.from({ length: 5 }, (_, i) => item(A(20 + i), "2026-11-27T12:00:00Z", "2000000")),
      item(A(30), "2023-12-03T12:00:00Z", "50000000"),
    ],
  };
  const out = parsePools(body, USDC);
  assert.equal(out.pools.length, 6);
  const v = buildVerdict(data({ address: USDC, coingeckoCoinId: "usd-coin", symbol: "USDC", mintAuthority: "yes", freezeAuthority: "yes", pools: out.pools }), NOW);
  assert.equal(v.level, "ok");
  const age = v.reasons.find((r) => r.key === "age")!;
  assert.equal(age.severity, "good");
  assert.match(age.title, /Main pool is 3 years old/);
});

test("deep listed token whose top pools are all recent is explained, not warned", () => {
  const v = buildVerdict(
    data({ address: USDC, coingeckoCoinId: "usd-coin", symbol: "USDC", mintAuthority: "yes", freezeAuthority: "yes", pools: [pool({ liquidityUsd: 5e8, volume24hUsd: 10_000_000, createdAt: NOW - 6 * DAY })] }),
    NOW,
  );
  assert.equal(v.level, "ok");
  const age = v.reasons.find((r) => r.key === "age")!;
  assert.equal(age.severity, "info");
  assert.match(age.detail, /ranked by trading activity, not age/);
  // Real issuer facts still show.
  assert.ok(v.reasons.some((r) => r.key === "mint" && r.severity === "info"));
  assert.ok(v.reasons.some((r) => r.key === "freeze" && r.severity === "info"));
});

test("genuinely new tokens still get the age warning", () => {
  // Deep but unlisted: liquidity alone doesn't buy an exemption.
  const unlisted = buildVerdict(data({ pools: [pool({ liquidityUsd: 5e6, createdAt: NOW - 6 * DAY }), pool({ createdAt: NOW - 2 * DAY })] }), NOW);
  assert.equal(unlisted.level, "careful");
  assert.ok(unlisted.reasons.some((r) => r.key === "age" && r.severity === "warn" && /6 days old/.test(r.title)));
  // Listed but not deep.
  const thin = buildVerdict(data({ coingeckoCoinId: "some-coin", pools: [pool({ liquidityUsd: 500_000, createdAt: NOW - 6 * DAY })] }), NOW);
  assert.equal(thin.level, "careful");
  assert.ok(thin.reasons.some((r) => r.key === "age" && r.severity === "warn"));
  // Brand-new stays danger.
  const fresh = buildVerdict(data({ pools: [pool({ createdAt: NOW - 1 * DAY })] }), NOW);
  assert.ok(fresh.reasons.some((r) => r.key === "age" && r.severity === "danger"));
});

test("missing pool age adds no age reason either way", () => {
  const v = buildVerdict(data({ pools: [pool({ createdAt: null })] }), NOW);
  assert.ok(!v.reasons.some((r) => r.key === "age"));
});

// ---------- audit 2026-12-12 M-A1: verdict honesty ----------

const SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
function mintAccount(owner: string, extensions?: unknown) {
  return { result: { value: { owner, data: { parsed: { type: "mint", info: { mintAuthority: null, freezeAuthority: null, ...(extensions === undefined ? {} : { extensions }) } } } } } };
}

test("duplicate pool rows never add depth, and null-reserve pools supply no age or activity", () => {
  const real = pool({ address: A(31), liquidityUsd: 90_000, volume24hUsd: 5_000, createdAt: NOW - 10 * DAY });
  const pools = [
    real,
    { ...real },
    { ...real, liquidityUsd: 5_000_000, volume24hUsd: 5_000_000 },
    pool({ address: A(32), liquidityUsd: null, volume24hUsd: 9_000_000, buys24h: 99_000, sells24h: 0, createdAt: NOW - 3_650 * DAY }),
    pool({ address: A(33), liquidityUsd: 0, volume24hUsd: 9_000_000, createdAt: NOW - 3_650 * DAY }),
    pool({ address: "", liquidityUsd: 5_000_000, volume24hUsd: 5_000_000 }),
  ];
  const selection = crediblePoolSelection(pools);
  assert.deepEqual(selection.credible.map((x) => x.address), [A(31)]);
  assert.equal(selection.duplicates, 2);
  assert.equal(totalLiquidity(pools), 90_000);
  assert.equal(firstPoolAt(pools), NOW - 10 * DAY, "an old empty pool cannot make a young token old");
  const v = buildVerdict(data({ pools }), NOW);
  assert.notEqual(v.level, "ok");
  assert.ok(v.reasons.some((r) => r.key === "age" && r.severity === "warn"));
});

test("missing 24h activity in every reserve band is excluded, not Looks OK", () => {
  for (const liquidityUsd of [50_000, 500_000, 5_000_000, 500_000_000]) {
    const pools = [pool({ liquidityUsd, volume24hUsd: null, buys24h: null, sells24h: null })];
    assert.equal(totalLiquidity(pools), null, String(liquidityUsd));
    assert.notEqual(buildVerdict(data({ pools }), NOW).level, "ok", String(liquidityUsd));
  }
  // Many sub-$100K activity-less rows cannot add up to deep liquidity either.
  const many = Array.from({ length: 20 }, (_, i) => pool({ address: A(40 + i), liquidityUsd: 99_000, volume24hUsd: null, buys24h: null, sells24h: null }));
  assert.equal(totalLiquidity(many), null);
});

test("excluded and duplicate pools cannot supply price, FDV or market cap", () => {
  const row = (address: string, reserve: string, volume: string, price: string, fdv: string) => ({
    attributes: {
      address, name: "TOK / SOL", reserve_in_usd: reserve, pool_created_at: "2024-12-03T12:00:00Z",
      volume_usd: { h24: volume }, transactions: { h24: { buys: 100, sells: 90 } },
      base_token_price_usd: price, fdv_usd: fdv, market_cap_usd: fdv,
    },
    relationships: { base_token: { data: { id: `solana_${MINT}` } }, quote_token: { data: { id: `solana_${SOL}` } } },
  });
  const out = parsePools({ data: [
    row(A(60), "5900000000", "100", "999", "999000000000"),
    row(A(61), "", "9000000", "888", "888000000000"),
    row(A(62), "200000", "20000", "1.25", "2000000"),
    row(A(62), "200000", "20000", "777", "777000000000"),
  ] }, MINT);
  assert.equal(out.priceUsd, 1.25);
  assert.equal(out.fdvUsd, 2_000_000);
  assert.equal(out.marketCapUsd, 2_000_000);
  const none = parsePools({ data: [row(A(60), "5900000000", "100", "999", "999000000000")] }, MINT);
  assert.deepEqual([none.priceUsd, none.fdvUsd, none.marketCapUsd], [null, null, null]);
});

test("CoinGecko honeypot boolean answers are read, not discarded (BONK 2026-12-16)", () => {
  const info = (v: unknown) => parseInfo({ data: { attributes: { is_honeypot: v } } }).isHoneypot;
  assert.equal(info(false), "no");
  assert.equal(info(true), "yes");
  assert.equal(info("unknown"), "unknown");
  assert.equal(info("no"), "no");
  assert.equal(info("yes"), "yes");
  for (const junk of [null, undefined, 0, 1, "false", "FALSE", {}, { value: "no" }, [], ["no"], ["yes"], ["unknown"], ""]) assert.equal(info(junk), null, String(junk));
  // BONK shape: a real boolean false can earn Looks OK; unknown still blocks it, no relaxation.
  assert.equal(buildVerdict(data({ isHoneypot: info(false) }), NOW).level, "ok");
  assert.equal(buildVerdict(data({ isHoneypot: info("unknown") }), NOW).level, "careful");
  assert.equal(buildVerdict(data({ isHoneypot: info(true) }), NOW).level, "high");
});

test("honeypot unknown and an unread mint each block unqualified Looks OK", () => {
  for (const over of [{ isHoneypot: "unknown" as const }, { isHoneypot: null }, { mintCheck: null }]) {
    const v = buildVerdict(data(over), NOW);
    assert.equal(v.level, "careful", JSON.stringify(over));
    assert.ok(v.reasons.some((r) => r.key === "coverage"));
  }
  assert.ok(tokenCheckCoverage(data({ isHoneypot: "unknown" })).missing.includes("honeypot check"));
  assert.ok(tokenCheckCoverage(data({ mintCheck: null })).missing.includes("mint program and Token-2022 extensions"));
});

test("mint check: ordinary SPL passes, Token-2022 controls score, unknown extensions gate", () => {
  assert.deepEqual(parseMintCheck(mintAccount(SPL)), { program: "spl-token", extensions: [], risks: [], unchecked: [], mintAuthority: "no", freezeAuthority: "no" });
  assert.equal(buildVerdict(data({ mintCheck: parseMintCheck(mintAccount(SPL)) }), NOW).level, "ok", "ordinary SPL (JUP/USDC shape) is not broken");
  assert.equal(parseMintCheck(mintAccount("11111111111111111111111111111111")), null);
  assert.equal(parseMintCheck({ result: { value: null } }), null);

  const clean = parseMintCheck(mintAccount(T22, [{ extension: "metadataPointer", state: {} }, { extension: "tokenMetadata", state: {} }]))!;
  assert.deepEqual([clean.program, clean.risks, clean.unchecked], ["token-2022", [], []]);
  assert.equal(buildVerdict(data({ mintCheck: clean }), NOW).level, "ok");

  const delegate = parseMintCheck(mintAccount(T22, [{ extension: "permanentDelegate", state: { delegate: "Del1111111111111111111111111111111111111111" } }]))!;
  const dv = buildVerdict(data({ mintCheck: delegate }), NOW);
  assert.equal(dv.level, "high");
  assert.ok(dv.reasons.some((r) => r.key === "permanent-delegate" && r.severity === "danger"));

  const hook = parseMintCheck(mintAccount(T22, [
    { extension: "transferHook", state: { authority: null, programId: "Hook111111111111111111111111111111111111111" } },
    { extension: "defaultAccountState", state: { accountState: "frozen" } },
    { extension: "transferFeeConfig", state: { transferFeeConfigAuthority: null, newerTransferFee: { transferFeeBasisPoints: 250 }, olderTransferFee: { transferFeeBasisPoints: 0 } } },
  ]))!;
  assert.deepEqual(hook.risks.map((r) => r.key), ["transfer-hook", "default-frozen", "transfer-fee"]);
  assert.equal(buildVerdict(data({ mintCheck: hook }), NOW).level, "high");

  const future = parseMintCheck(mintAccount(T22, [{ extension: "someFutureExtension", state: {} }]))!;
  assert.deepEqual(future.unchecked, ["someFutureExtension"]);
  assert.equal(buildVerdict(data({ mintCheck: future }), NOW).level, "careful", "unchecked is missing core data, never safe");
});

test("official USDC: exact mint only, missing honeypot field alone is not Be careful", () => {
  const usdc = (over: Partial<TokenCheckData> = {}) => data({
    address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", name: "USD Coin", symbol: "USDC",
    coingeckoCoinId: "usd-coin", mintAuthority: "yes", freezeAuthority: "yes", isHoneypot: "unknown", ...over,
  });
  for (const isHoneypot of ["unknown", null] as const) {
    const v = buildVerdict(usdc({ isHoneypot }), NOW);
    assert.equal(v.level, "ok", String(isHoneypot));
    assert.ok(!v.reasons.some((r) => r.key === "coverage"));
    assert.equal(v.reasons[0].key, "official-usdc", "compact swap panel names the exact mint first");
    assert.ok(v.reasons.some((r) => r.key === "official-usdc" && r.severity === "info" && /not a safety guarantee/.test(r.detail)));
    assert.ok(v.reasons.some((r) => r.key === "freeze" && /Circle could freeze/.test(r.detail)));
    // Coverage stays truthful: the field really is missing.
    assert.ok(tokenCheckCoverage(usdc({ isHoneypot })).missing.includes("honeypot check"));
  }
  // Fake USDC by symbol/name/CoinGecko id, and a case-changed mint, get nothing.
  for (const address of ["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "epjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]) {
    const v = buildVerdict(usdc({ address }), NOW);
    assert.equal(v.level, "high", address, "coin id does not downgrade mint/freeze danger");
    assert.ok(v.reasons.some((r) => r.key === "coverage" && /honeypot check/.test(r.title)));
    assert.ok(!v.reasons.some((r) => r.key === "official-usdc"));
  }
  // Not a whitelist: a honeypot yes, unread mint, other missing data and bad pools/holders still bite.
  assert.equal(buildVerdict(usdc({ isHoneypot: "yes" }), NOW).level, "high");
  assert.equal(buildVerdict(usdc({ mintCheck: null }), NOW).level, "careful");
  assert.equal(buildVerdict(usdc({ mintCheck: { program: "token-2022", extensions: [], risks: [], unchecked: [] } }), NOW).level, "careful");
  const noAge = buildVerdict(usdc({ pools: [pool({ createdAt: null })] }), NOW);
  assert.equal(noAge.level, "careful");
  assert.match(noAge.reasons.find((r) => r.key === "coverage")!.title, /pool age/);
  assert.doesNotMatch(noAge.reasons.find((r) => r.key === "coverage")!.title, /honeypot/);
  assert.equal(buildVerdict(usdc({ pools: [pool({ liquidityUsd: 5_000 })] }), NOW).level, "high");
  assert.equal(buildVerdict(usdc({ top10Pct: 80 }), NOW).level, "high");
  // No credited CoinGecko pool depth on the exact mint is info, not Be careful (2026-12-21
  // SOL -> USDC screenshot); coverage still lists the pool fields missing.
  const excludedPool = pool({ liquidityUsd: 5_900_000_000, volume24hUsd: 100, buys24h: 1, sells24h: 0 });
  const poolGap = buildVerdict(usdc({ isHoneypot: "no", pools: [excludedPool] }), NOW);
  assert.equal(poolGap.level, "ok");
  assert.ok(poolGap.reasons.some((r) => r.key === "liquidity" && r.severity === "info" && /Official Circle USDC mint/.test(r.title)));
  assert.ok(!poolGap.reasons.some((r) => r.severity === "warn" || r.severity === "danger"));
  assert.ok(tokenCheckCoverage(usdc({ pools: [excludedPool] })).missing.includes("pool liquidity"));
  // Spoof USDC with the same excluded pool still warns.
  const spoof = buildVerdict(usdc({ isHoneypot: "no", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", mintAuthority: "no", freezeAuthority: "no", pools: [excludedPool] }), NOW);
  assert.ok(spoof.reasons.some((r) => r.key === "liquidity" && r.severity === "warn" && /No credited pool depth/.test(r.title)));
  assert.notEqual(spoof.level, "ok");
  // Exact mint keeps issuer controls as info even if CoinGecko drops the coin id.
  assert.ok(!buildVerdict(usdc({ coingeckoCoinId: null }), NOW).reasons.some((r) => (r.key === "mint" || r.key === "freeze") && r.severity === "danger"));
});

// ---------- 2026-12-16 verdict honesty: credited depth + RPC controls ----------

test("audit fixture: $500K paper pool and many sub-$100K unknown rows never carry Looks OK", () => {
  for (const poolKind of ["simple", "unknown"] as const) {
    const paper = pool({ poolKind, name: "TOK / USDC", counterpartyMint: A(70), counterpartyCoinGeckoListed: false,
      liquidityUsd: 500_000, volume24hUsd: 1_001, buys24h: 20, sells24h: 18, createdAt: NOW - 30 * DAY });
    const v = buildVerdict(data({ pools: [paper] }), NOW);
    assert.notEqual(v.level, "ok", poolKind);
    assert.equal(creditedPools([paper]).length, 0, "a USDC symbol in the pool name is not identity");
    assert.ok(v.reasons.some((r) => r.key === "liquidity" && /not a known or listed coin, so we do not count it as credited depth/.test(r.detail)));
    assert.ok(tokenCheckCoverage(data({ pools: [paper] })).missing.includes("pool liquidity"));
  }
  const many = Array.from({ length: 20 }, (_, i) => pool({ address: A(100 + i), counterpartyMint: A(70), liquidityUsd: 99_000, volume24hUsd: 5_000 }));
  assert.equal(creditedPools(many).length, 0);
  assert.notEqual(buildVerdict(data({ pools: many }), NOW).level, "ok", "unknown rows cannot sum around the gate");
  // Unknown depth cannot dilute credited concentration or supply age/activity either.
  const mixed = [pool({ liquidityUsd: 150_000, volume24hUsd: 5_000 }), pool({ address: A(121), counterpartyMint: A(70), liquidityUsd: 400_000, volume24hUsd: 50_000 })];
  const mv = buildVerdict(data({ pools: mixed }), NOW);
  assert.notEqual(mv.level, "ok");
  assert.ok(mv.reasons.some((r) => r.key === "one-pool"));
  const young = [pool({ liquidityUsd: 600_000, volume24hUsd: 5_000, createdAt: NOW - 2 * DAY }), pool({ address: A(122), counterpartyMint: A(70), liquidityUsd: 50_000, volume24hUsd: 50_000, createdAt: NOW - 400 * DAY })];
  assert.ok(buildVerdict(data({ pools: young }), NOW).reasons.some((r) => r.key === "age" && r.severity === "danger"));
});

test("legitimate known and properly listed counterparties still pass", () => {
  assert.equal(buildVerdict(data(), NOW).level, "ok", "exact SOL counterparty");
  const listed = pool({ counterpartyMint: A(71), counterpartyCoinGeckoListed: true, liquidityUsd: 600_000, volume24hUsd: 5_000 });
  assert.equal(buildVerdict(data({ pools: [listed] }), NOW).level, "ok", "exact listed counterparty mint");
});

test("pool relationships must name the exact mint; invalid pool address and spoofed listing excluded", () => {
  const rel = (b?: string, q?: string) => ({ ...(b ? { base_token: { data: { id: `solana_${b}` } } } : {}), ...(q ? { quote_token: { data: { id: `solana_${q}` } } } : {}) });
  const row = (address: string, relationships: unknown) => ({ attributes: { address, name: "TOK / USDC", reserve_in_usd: "500000", pool_created_at: "2025-01-01T00:00:00Z", volume_usd: { h24: "5000" }, transactions: { h24: { buys: 50, sells: 40 } }, base_token_price_usd: "9" }, relationships });
  const cases: [string, unknown][] = [
    ["missing both", {}], ["missing base", rel(undefined, SOL)], ["missing quote", rel(MINT)],
    ["wrong mint", rel(A(72), SOL)], ["same both sides", rel(MINT, MINT)], ["suffix only", { base_token: { data: { id: `x_${MINT}` } }, quote_token: { data: { id: `solana_${SOL}` } } }],
  ];
  for (const [name, r] of cases) {
    const out = parsePools({ data: [row(A(73), r)] }, MINT);
    assert.equal(out.pools[0].namesCheckedMint, false, name);
    assert.equal(crediblePoolSelection(out.pools).credible.length, 0, name);
    assert.equal(out.priceUsd, null, name);
  }
  for (const bad of ["P1", "not-an-address", "0".repeat(44), ""]) {
    const out = parsePools({ data: [row(bad, rel(MINT, SOL))] }, MINT);
    assert.equal(crediblePoolSelection(out.pools).credible.length, 0, bad || "empty");
  }
  // Listed means the exact counterparty mint in a matching included row.
  const other = A(74);
  const good = parsePools({ data: [row(A(75), rel(MINT, other))], included: [{ id: `solana_${other}`, type: "token", attributes: { address: other, symbol: "WHATEVER", coingecko_coin_id: "some-coin" } }] }, MINT);
  assert.equal(creditedPools(good.pools).length, 1);
  for (const included of [
    [{ id: `solana_${other}`, type: "token", attributes: { address: A(76), symbol: "USDC", coingecko_coin_id: "usd-coin" } }],
    [{ id: `solana_${other}`, type: "token", attributes: { address: other, symbol: "USDC", coingecko_coin_id: null } }],
    [],
  ]) {
    const out = parsePools({ data: [row(A(75), rel(MINT, other))], included }, MINT);
    assert.equal(creditedPools(out.pools).length, 0, JSON.stringify(included));
  }
});

test("RPC mint/freeze wins over CoinGecko; unread or malformed controls block the top verdict", async () => {
  const withAuth = (mintAuthority: unknown, freezeAuthority: unknown) => ({ result: { value: { owner: SPL, data: { parsed: { type: "mint", info: { mintAuthority, freezeAuthority } } } } } });
  assert.deepEqual([parseMintCheck(withAuth(A(80), A(81)))!.mintAuthority, parseMintCheck(withAuth(A(80), A(81)))!.freezeAuthority], ["yes", "yes"]);
  for (const bad of [undefined, "yes", "no", 1, true, "not-an-address"]) {
    assert.equal(parseMintCheck(withAuth(bad, null))!.mintAuthority, null, String(bad));
  }
  const load = async (mintRpc: () => Promise<unknown>) => {
    resetTokenCheckCache();
    return loadTokenCheck(MINT, { now: () => NOW, config: { plan: "demo", baseUrl: "https://cg.test/api/v3", headers: {} }, mintRpc,
      fetchJson: async (url) => {
        if (url.endsWith("/info")) return { data: { attributes: { symbol: "TOK", coingecko_coin_id: "tok", mint_authority: "no", freeze_authority: "no", is_honeypot: "no", gt_score: 75, holders: { count: 50000, distribution_percentage: { top_10: "25" } } } } };
        if (url.includes("/pools?")) return { data: [{ attributes: { address: A(82), name: "TOK / SOL", reserve_in_usd: "2000000", pool_created_at: "2025-01-01T00:00:00Z", transactions: { h24: { buys: 1000, sells: 900 } }, volume_usd: { h24: "500000" } }, relationships: { base_token: { data: { id: `solana_${MINT}` } }, quote_token: { data: { id: `solana_${SOL}` } }, dex: { data: { id: "raydium" } } } }] };
        throw new CoinGeckoError(401, "no trades");
      } });
  };
  const chain = await load(async () => withAuth(A(80), A(81)));
  assert.deepEqual([chain.data.mintAuthority, chain.data.freezeAuthority, chain.verdict.level], ["yes", "yes", "high"], "CoinGecko said off; chain wins");
  const malformed = await load(async () => withAuth("no", null));
  assert.equal(malformed.data.mintAuthority, null);
  assert.notEqual(malformed.verdict.level, "ok");
  assert.ok(malformed.verdict.reasons.some((r) => r.key === "controls-unread" && /could not be read from Solana/.test(r.title)));
  const down = await load(async () => { throw new Error("rpc down"); });
  assert.deepEqual([down.data.mintAuthority, down.data.freezeAuthority], [null, null], "no CoinGecko stand-in");
  assert.notEqual(down.verdict.level, "ok");
});

// ---------- 2026-12-16 review blocker 4: paid trades are credited-pool only ----------

test("parseTrades refuses other-pool, wrong-mint and ambiguous rows; negative dollars never offset", () => {
  const row = (attributes: Record<string, unknown>) => ({ attributes });
  const t = parseTrades({ data: [
    row({ to_token_address: MINT, from_token_address: SOL, volume_in_usd: "10", pool_address: A(130) }),
    row({ to_token_address: SOL, from_token_address: MINT, volume_in_usd: "30" }),
    row({ to_token_address: MINT, from_token_address: SOL, volume_in_usd: "9999", pool_address: A(131) }),
    row({ to_token_address: SOL, from_token_address: A(132), volume_in_usd: "9999", kind: "buy" }),
    row({ to_token_address: MINT, from_token_address: MINT, volume_in_usd: "9999" }),
    row({ to_token_address: SOL, from_token_address: MINT, volume_in_usd: "-500" }),
  ] }, MINT, "pool", A(130))!;
  assert.deepEqual([t.count, t.buys, t.sells, t.buyUsd, t.sellUsd, t.poolAddress], [3, 1, 2, 10, 30, A(130)]);
  assert.equal(parseTrades({ data: [row({ to_token_address: SOL, from_token_address: A(132), volume_in_usd: "9", kind: "sell" })] }, MINT, "pool", A(130)), null);
});

test("paid loader never asks the token-wide trades feed: wash buys cannot suppress Heavy selling", async () => {
  resetTokenCheckCache();
  const asked: string[] = [];
  const credited = A(133);
  const paper = A(134);
  const poolRow = (address: string, other: string, reserve: string, volume: string) => ({
    attributes: { address, name: "TOK / USDC", reserve_in_usd: reserve, pool_created_at: "2025-01-01T00:00:00Z",
      volume_usd: { h24: volume }, transactions: { h24: { buys: 100, sells: 100 } } },
    relationships: { base_token: { data: { id: `solana_${MINT}` } }, quote_token: { data: { id: `solana_${other}` } }, dex: { data: { id: "raydium" } } },
  });
  const trade = (buy: boolean, usd: string, extra: Record<string, unknown> = {}) => ({ attributes: {
    to_token_address: buy ? MINT : SOL, from_token_address: buy ? SOL : MINT, volume_in_usd: usd,
    block_timestamp: "2026-12-03T11:00:00Z", ...extra } });
  const result = await loadTokenCheck(MINT, {
    now: () => NOW,
    config: { plan: "pro", baseUrl: "https://cg.test/api/v3", headers: {} },
    mintRpc: async () => mintAccount(SPL),
    fetchJson: async (url) => {
      asked.push(url);
      if (url.endsWith("/info")) return { data: { attributes: { symbol: "TOK", is_honeypot: "no", gt_score: 75, holders: { count: 50000, distribution_percentage: { top_10: "25" } } } } };
      if (url.includes("/pools?")) return { data: [poolRow(paper, A(135), "900000", "5000"), poolRow(credited, SOL, "600000", "50000")] };
      if (url.includes("top_holders")) return { data: { attributes: { holders: [] } } };
      // If this feed were ever asked, $500K of unknown-pool wash buys would bury the selling.
      if (url.includes(`/tokens/${MINT}/trades`)) return { data: Array.from({ length: 300 }, () => trade(true, "2000", { pool_address: paper })) };
      if (url.includes(`/pools/${credited}/trades`)) return { data: [
        ...Array.from({ length: 10 }, () => trade(true, "100")),
        ...Array.from({ length: 20 }, () => trade(false, "500")),
        trade(true, "500000", { pool_address: paper }),
      ] };
      throw new CoinGeckoError(404, "unexpected " + url);
    },
  });
  assert.ok(!asked.some((u) => u.includes(`/tokens/${MINT}/trades`)), "token-wide feed not asked, even on a paid plan");
  assert.ok(asked.some((u) => u.includes(`/pools/${credited}/trades`)), "exact top credited pool asked");
  assert.ok(!asked.some((u) => u.includes(`/pools/${paper}/trades`)), "bigger paper pool never asked");
  assert.deepEqual(
    [result.data.trades?.source, result.data.trades?.poolAddress, result.data.trades?.count, result.data.trades?.buyUsd, result.data.trades?.sellUsd],
    ["pool", credited, 30, 1_000, 10_000],
  );
  assert.equal(result.verdict.level, "careful");
  assert.ok(result.verdict.reasons.some((r) => r.key === "pressure" && r.title === "Heavy selling in recent trades"));
});
