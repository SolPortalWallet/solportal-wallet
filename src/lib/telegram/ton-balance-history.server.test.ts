// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { FakeRateStore, MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { tonAddressIdentity } from "../vela/ton-parse.ts";
import { PINNED_JETTONS } from "../vela/ton-jetton-registry.ts";
import { buildPoints, clearBalancePriceCache, downsamplePoints, handleTonBalanceHistory, isProvenNewWallet, pacedToncenterFetch, parseFirstTonActivity, parseFirstUsdtActivity, parseTonBalanceTxs, parseUsdtMoves, rangeStart } from "./ton-balance-history.server.ts";

const TON = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const RAW = tonAddressIdentity(TON)!;
const OTHER = `0:${"11".repeat(32)}`;
const NOW = Date.UTC(2026, 11, 11, 16);
const START = NOW - 86_400_000;
const MID = Math.floor((START + NOW) / 2000);
const req = (q = `address=${TON}&range=1d`, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) =>
  new Request(`https://app.solportalwallet.com/api/ton-balance-history?${q}`, { headers });
const tx = (lt: string, before: string, after: string, now = MID) => ({
  account: RAW, lt, now, account_state_before: { balance: before }, account_state_after: { balance: after },
});

function fake(opts: { txs?: unknown[]; moves?: unknown[]; firstTxs?: unknown[]; firstMoves?: unknown[]; probeFails?: boolean } = {}) {
  const calls: string[] = [];
  const f = (async (url: string | URL) => {
    const u = String(url); calls.push(u);
    // The new-wallet probes are the limit=1 earliest-row calls; by default the
    // earliest row is the range's first, as it is for a wallet born in range.
    const probe = u.includes("&limit=1&");
    if (probe && opts.probeFails) return new Response("busy", { status: 429 });
    const json = u.includes("/transactions?") ? { transactions: probe ? (opts.firstTxs ?? (opts.txs ?? []).slice(0, 1)) : (opts.txs ?? []) }
      : u.includes("jetton/transfers") ? { jetton_transfers: probe ? (opts.firstMoves ?? (opts.moves ?? []).slice(0, 1)) : (opts.moves ?? []) }
      : u.includes("the-open-network") ? { prices: [[START, 2], [NOW, 3]] }
      : { prices: [[START, 1], [NOW, 1]] };
    return new Response(JSON.stringify(json), { status: 200 });
  }) as typeof fetch;
  return { calls, f };
}
const moveAt = (now: number, extra: Record<string, unknown> = {}) => ({
  jetton_master: tonAddressIdentity(PINNED_JETTONS[0]!.master), source: OTHER, destination: RAW,
  amount: "5000000", transaction_lt: "9", transaction_now: now,
  transaction_hash: Buffer.alloc(32, 3).toString("base64"), transaction_aborted: false, ...extra,
});
const DAY_SEC = 86_400;
const NOW_SEC = Math.floor(NOW / 1000);
const deps = (f: typeof fetch, ton = 0n, usdt = 0n) => ({
  fetch: f, now: NOW, env: {}, sleep: async () => {}, tonUnits: async () => ton, usdtUnits: async () => usdt,
});

describe("ton balance history", () => {
  beforeEach(() => { resetRateStoreCache(); setRateStore(new MemoryRateStore()); clearBalancePriceCache(); });

  it("zero wallet is flat $0 with no price calls", async () => {
    const { calls, f } = fake();
    const body = await (await handleTonBalanceHistory(req(), deps(f))).json() as { status: string; points: Array<{ v: number }> };
    assert.equal(body.status, "empty");
    assert.deepEqual(body.points.map((p) => p.v), [0, 0]);
    assert.equal(calls.some((u) => u.includes("coingecko")), false);
  });

  it("deposit jumps use before/after TON and pinned USDT, not current x old price", async () => {
    const move = {
      jetton_master: tonAddressIdentity(PINNED_JETTONS[0]!.master), source: OTHER, destination: RAW,
      amount: "5000000", transaction_lt: "9", transaction_now: MID + 60,
      transaction_hash: Buffer.alloc(32, 3).toString("base64"), transaction_aborted: false,
    };
    const { f } = fake({ txs: [tx("5", "0", "999000000")], moves: [move] });
    const body = await (await handleTonBalanceHistory(req(), deps(f, 999_000_000n, 5_000_000n))).json() as { status: string; points: Array<{ t: number; v: number }> };
    assert.equal(body.status, "ok");
    assert.equal(body.points[0]!.v, 0);
    assert.ok(Math.abs(body.points[body.points.length - 1]!.v - 7.997) < 1e-9);
    assert.ok(body.points.some((p) => p.t === MID * 1000 - 1 && p.v === 0));
  });

  it("continuity, too many, negative USDT, YTD", () => {
    assert.equal(parseTonBalanceTxs({ transactions: [tx("1", "0", "5"), tx("2", "4", "5")] }, TON), null);
    assert.equal(parseTonBalanceTxs({ transactions: Array(1000).fill(tx("1", "0", "0")) }, TON), "too_many");
    assert.equal(buildPoints({ start: START, now: NOW, tonCurrent: 0n, usdtCurrent: 0n, txs: [], moves: [{ t: MID * 1000, delta: 5n }], tonPrices: null, usdtPrices: [{ t: START, v: 1 }, { t: NOW, v: 1 }] }), null);
    assert.equal(rangeStart("ytd", NOW), Date.UTC(2026, 0, 1));
  });

  // Shapes captured live from Toncenter 2026-12-11 (sanitized: this file's
  // fixture address, invented hashes). Uninitialized account: v3 answers
  // empty arrays plus address_book/metadata; funded rows carry raw 0:<hex>
  // accounts, string lt/amount/balances, numeric times, extra fields.
  it("live Toncenter shapes: empty and funded rows parse", () => {
    assert.deepEqual(parseTonBalanceTxs({ transactions: [], address_book: {} }, TON), []);
    assert.deepEqual(parseUsdtMoves({ jetton_transfers: [], address_book: {}, metadata: {} }, TON), []);
    const state = (balance: string) => ({ hash: Buffer.alloc(32, 1).toString("base64"), balance, extra_currencies: {}, account_status: "active", frozen_hash: null, data_hash: null, code_hash: null });
    const txs = parseTonBalanceTxs({ transactions: [{
      account: RAW, hash: Buffer.alloc(32, 2).toString("base64"), lt: "122528399000017", now: MID,
      mc_block_seqno: 1, trace_id: "x", prev_trans_hash: null, prev_trans_lt: null, orig_status: "active",
      end_status: "active", total_fees: "41", total_fees_extra_currencies: {}, description: {}, block_ref: {},
      in_msg: {}, out_msgs: [], account_state_before: state("1000000000"), account_state_after: state("999999959"),
      emulated: false, finality: "final",
    }], address_book: {} }, TON);
    assert.deepEqual(txs, [{ lt: "122528399000017", t: MID * 1000, before: 1_000_000_000n, after: 999_999_959n }]);
    const moves = parseUsdtMoves({ jetton_transfers: [{
      query_id: "1", source: OTHER, destination: RAW, amount: "8000000", source_wallet: OTHER,
      jetton_master: tonAddressIdentity(PINNED_JETTONS[0]!.master),
      transaction_hash: Buffer.alloc(32, 3).toString("base64"), transaction_lt: "122527006000003",
      transaction_now: MID, transaction_aborted: false, response_destination: null, custom_payload: null,
      decoded_custom_payload: null, forward_ton_amount: "1", forward_payload: null,
      decoded_forward_payload: null, trace_id: "x",
    }], address_book: {}, metadata: {} }, TON);
    assert.deepEqual(moves, [{ t: MID * 1000, delta: 8_000_000n }]);
  });

  it("a 429 on any Toncenter call retries instead of unavailable (empty wallet)", async () => {
    // The shipped bug: balance/USDT reads were unretried and nothing was
    // paced, so one anonymous-tier 429 blanked the graph. Here the first
    // answer to every Toncenter URL is a 429; the wallet is still flat $0.
    const seen = new Set<string>();
    const sleeps: number[] = [];
    const f = (async (url: string | URL) => {
      const u = String(url);
      if (!seen.has(u)) { seen.add(u); return new Response("rate limited", { status: 429 }); }
      const json = u.includes("/transactions?") ? { transactions: [], address_book: {} }
        : { jetton_transfers: [], address_book: {}, metadata: {} };
      return new Response(JSON.stringify(json), { status: 200 });
    }) as typeof fetch;
    const body = await (await handleTonBalanceHistory(req(), { ...deps(f), sleep: async (ms) => { sleeps.push(ms); } })).json() as { status: string; points: Array<{ v: number }> };
    assert.equal(body.status, "empty");
    assert.deepEqual(body.points.map((p) => p.v), [0, 0]);
    assert.ok(sleeps.some((ms) => ms >= 1_200)); // retry backoff clears the 1 s window
  });

  it("paced fetch: spacing, bounded retries, non-Toncenter untouched", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const ok = (async () => { calls++; return new Response("{}", { status: 200 }); }) as typeof fetch;
    const f = pacedToncenterFetch({ fetch: ok, env: {}, sleep: async (ms) => { sleeps.push(ms); } });
    await f("https://toncenter.com/api/v3/transactions?a=1");
    await f("https://toncenter.com/api/v2/getAddressBalance?a=1");
    assert.equal(sleeps.length, 1); // second start spaced past 1.1 s
    assert.ok(sleeps[0]! > 900 && sleeps[0]! <= 1_100);
    await f("https://api.coingecko.com/api/v3/coins/x");
    assert.equal(sleeps.length, 1); // prices are not paced
    // A Toncenter that always 429s: at most 6 retries across the request.
    calls = 0;
    const busy = (async () => { calls++; return new Response("", { status: 429 }); }) as typeof fetch;
    const g = pacedToncenterFetch({ fetch: busy, env: {}, sleep: async () => {} });
    for (let i = 0; i < 6; i++) await g(`https://toncenter.com/api/v3/x?i=${i}`);
    assert.equal(calls, 12); // 6 base + 6 retries = the charged budget
    // With an API key there is no anonymous-tier spacing.
    const keyedSleeps: number[] = [];
    const k = pacedToncenterFetch({ fetch: ok, env: { TONCENTER_API_KEY: "test" }, sleep: async (ms) => { keyedSleeps.push(ms); } });
    await k("https://toncenter.com/api/v3/a"); await k("https://toncenter.com/api/v3/b");
    assert.deepEqual(keyedSleeps, []);
  });

  it("charges the shared per-IP Toncenter budget (#187)", async () => {
    const store = new FakeRateStore();
    setRateStore(store);
    const { f } = fake();
    const r = req(undefined, { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.7" });
    assert.equal((await (await handleTonBalanceHistory(r, deps(f))).json() as { status: string }).status, "empty");
    const ops = store.calls[0]!.ops!;
    // 1d charges its two new-wallet probes too: 8 base + 6 retries.
    assert.ok(ops.some((o) => o.key === "upstream:toncenter:ip:203.0.113.7" && o.n === 14));
    assert.ok(ops.some((o) => o.key === "upstream:day:toncenter:ip:203.0.113.7" && o.n === 14));
    assert.ok(ops.some((o) => o.key === "upstream:toncenter" && o.n === 14));
  });

  it("busy wallet: points capped at the client's 1,000, first/last and big jumps kept", () => {
    // 600 transactions is under the row cap but samples ~1,200 before/after
    // points, which the client parser used to reject outright.
    const txs = Array.from({ length: 600 }, (_, i) => ({
      lt: String(i + 1), t: START + (i + 1) * 60_000,
      before: BigInt(i) * 1_000_000_000n, after: BigInt(i + 1) * 1_000_000_000n,
    }));
    const points = buildPoints({
      start: START, now: NOW, tonCurrent: 600_000_000_000n, usdtCurrent: 0n, txs, moves: [],
      tonPrices: [{ t: START, v: 2 }, { t: NOW, v: 2 }], usdtPrices: null,
    })!;
    assert.equal(points.length, 1_000);
    assert.deepEqual(points[0], { t: START, v: 0 });
    assert.deepEqual(points[points.length - 1], { t: NOW, v: 1_200 });
    assert.ok(points.every((p, i) => i === 0 || p.t > points[i - 1]!.t));
    // A lone spike in a flat line keeps both sides of the jump, never averaged away.
    const flat = Array.from({ length: 2_000 }, (_, i) => ({ t: i, v: i === 1_234 ? 100 : 1 }));
    const kept = downsamplePoints(flat);
    assert.equal(kept.length, 1_000);
    assert.ok(kept.some((p) => p.t === 1_233) && kept.some((p) => p.t === 1_234 && p.v === 100) && kept.some((p) => p.t === 1_235));
    assert.equal(downsamplePoints(flat.slice(0, 10)).length, 10); // under the cap: untouched
  });

  it("budget: a hanging Toncenter or price call ends unavailable, not a function timeout", async () => {
    let calls = 0;
    const hang = (async (_url: string, init?: RequestInit) => {
      calls++;
      return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }) as typeof fetch;
    const f = pacedToncenterFetch({ fetch: hang, env: {}, sleep: async () => {} }, Date.now() + 60);
    await assert.rejects(() => f("https://toncenter.com/api/v3/transactions?a=1"));
    assert.equal(calls, 1); // attempt capped at the budget, no retry past it
    // Funded wallet, instant Toncenter, prices that crawl: unavailable inside the budget.
    const slow = (async (url: string | URL) => {
      const u = String(url);
      if (!u.includes("toncenter.com")) await new Promise((r) => setTimeout(r, 600));
      const json = u.includes("/transactions?") ? { transactions: u.includes("&limit=1&") ? [tx("5", "0", "1000000000", Math.floor(NOW / 1000) - 90 * 86_400)] : [] } : u.includes("jetton/transfers") ? { jetton_transfers: [] } : { prices: [[START, 2], [NOW, 3]] };
      return new Response(JSON.stringify(json), { status: 200 });
    }) as typeof fetch;
    const began = Date.now();
    const body = await (await handleTonBalanceHistory(req(), { ...deps(slow, 1_000_000_000n), budgetMs: 120 })).json() as { status: string };
    assert.equal(body.status, "unavailable");
    assert.ok(Date.now() - began < 500);
  });


  it("new wallet: empty and under a week proven, exactly a week and older not", async () => {
    type Body = { status: string; newWallet?: true; points: Array<{ v: number }> };
    const run = async (opts: Parameters<typeof fake>[0], ton = 0n, usdt = 0n, range = "1d") => {
      setRateStore(new MemoryRateStore()); // each wallet gets its own minute
      const { calls, f } = fake(opts);
      const body = await (await handleTonBalanceHistory(req(`address=${TON}&range=${range}`), deps(f, ton, usdt))).json() as Body;
      return { body, probes: calls.filter((u) => u.includes("&limit=1&")) };
    };
    // No history at all: both earliest-row probes empty, flat real $0.
    const empty = await run({});
    assert.equal(empty.body.status, "empty");
    assert.equal(empty.body.newWallet, true);
    assert.equal(empty.probes.length, 2);
    assert.ok(empty.probes.every((u) => u.includes("sort=asc") && !u.includes("start_utime")));
    // Funded 3 days ago, quiet today: still new, day series is the real one.
    const young = await run({ firstTxs: [tx("5", "0", "1000000000", NOW_SEC - 3 * DAY_SEC)], firstMoves: [] }, 1_000_000_000n);
    assert.equal(young.body.status, "ok");
    assert.equal(young.body.newWallet, true);
    // First activity exactly 7 days ago is older, and TON alone settles it:
    // no USDT probe is spent.
    const week = await run({ firstTxs: [tx("5", "0", "1000000000", NOW_SEC - 7 * DAY_SEC)] }, 1_000_000_000n);
    assert.equal(week.body.newWallet, undefined);
    assert.equal(week.probes.length, 1);
    // Imported old wallet: local age is never consulted, first tx decides.
    const imported = await run({ firstTxs: [tx("5", "0", "1000000000", NOW_SEC - 400 * DAY_SEC)] }, 1_000_000_000n);
    assert.equal(imported.body.newWallet, undefined);
    // Zero now with old history is older, not an empty new wallet.
    const spent = await run({ firstTxs: [tx("5", "0", "1000000000", NOW_SEC - 90 * DAY_SEC)] });
    assert.equal(spent.body.status, "empty");
    assert.equal(spent.body.newWallet, undefined);
    // USDT-only old activity counts even with no TON transaction.
    const usdtOld = await run({ firstTxs: [], firstMoves: [moveAt(NOW_SEC - 30 * DAY_SEC)] }, 0n, 5_000_000n);
    assert.equal(usdtOld.body.newWallet, undefined);
    // USDT-only recent activity is new.
    const usdtYoung = await run({ firstTxs: [], firstMoves: [moveAt(NOW_SEC - 2 * DAY_SEC)] }, 0n, 5_000_000n);
    assert.equal(usdtYoung.body.newWallet, true);
    // Other ranges never probe and never carry the flag.
    const month = await run({}, 0n, 0n, "1m");
    assert.equal(month.body.newWallet, undefined);
    assert.equal(month.probes.length, 0);
  });

  it("unproven age fails toward older and never blanks the day", async () => {
    type Body = { status: string; newWallet?: true };
    // Probes rate-limited past their retries: the day still answers.
    const busy = fake({ probeFails: true });
    const body = await (await handleTonBalanceHistory(req(), deps(busy.f))).json() as Body;
    assert.equal(body.status, "empty");
    assert.equal(body.newWallet, undefined);
    // Malformed or someone else's earliest row proves nothing.
    assert.equal(parseFirstTonActivity({ transactions: [{ ...tx("5", "0", "1"), account: OTHER }] }, TON), "unknown");
    assert.equal(parseFirstTonActivity({ transactions: "no" }, TON), "unknown");
    assert.equal(parseFirstTonActivity({ transactions: [tx("5", "0", "1"), tx("6", "1", "1")] }, TON), "unknown");
    assert.equal(parseFirstTonActivity({ transactions: [] }, TON), null);
    assert.equal(parseFirstUsdtActivity({ jetton_transfers: [moveAt(NOW_SEC, { destination: OTHER })] }, TON), "unknown");
    assert.equal(parseFirstUsdtActivity({ jetton_transfers: [moveAt(NOW_SEC, { jetton_master: OTHER })] }, TON), "unknown");
    assert.equal(parseFirstUsdtActivity({ jetton_transfers: [] }, TON), null);
    // An aborted earliest USDT transfer still counts: older is the safe side.
    assert.equal(parseFirstUsdtActivity({ jetton_transfers: [moveAt(NOW_SEC - 30 * DAY_SEC, { transaction_aborted: true })] }, TON), (NOW_SEC - 30 * DAY_SEC) * 1000);
    assert.equal(isProvenNewWallet(null, null, NOW), true);
    assert.equal(isProvenNewWallet(NOW - 7 * 86_400_000 + 1, null, NOW), true);
    assert.equal(isProvenNewWallet(NOW - 7 * 86_400_000, null, NOW), false);
    assert.equal(isProvenNewWallet("unknown", null, NOW), false);
    assert.equal(isProvenNewWallet(null, "unknown", NOW), false);
  });

  it("charges 12 on a non-day range, which makes no probes", async () => {
    const store = new FakeRateStore();
    setRateStore(store);
    const { f } = fake();
    const r = req(`address=${TON}&range=1w`, { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.7" });
    assert.equal((await (await handleTonBalanceHistory(r, deps(f))).json() as { status: string }).status, "empty");
    assert.ok(store.calls[0]!.ops!.some((o) => o.key === "upstream:toncenter" && o.n === 12));
  });

  it("brand-new wallet: two probe calls, no day rows, balance or contract reads", async () => {
    // Phone, 2026-12-11: empty 1D sat on "Loading chart…" over a minute.
    // No TON transaction and no USDT transfer ever already proves both
    // balances zero, so the TON balance and USDT contract reads are skipped.
    const { calls, f } = fake();
    let balances = 0;
    const body = await (await handleTonBalanceHistory(req(), {
      ...deps(f),
      tonUnits: async () => { balances++; return 0n; },
      usdtUnits: async () => { balances++; return 0n; },
    })).json() as { status: string; newWallet?: true; points: Array<{ v: number }> };
    assert.equal(body.status, "empty");
    assert.equal(body.newWallet, true);
    assert.deepEqual(body.points.map((p) => p.v), [0, 0]);
    assert.equal(balances, 0);
    assert.equal(calls.length, 2); // probes first (phone 2026-12-12): no limit=1000 day rows at all
    assert.ok(calls.every((u) => u.includes("&limit=1&")));
    // Unproven probes never skip the reads: a rate-limited probe still gets
    // the full balance check before any $0 is claimed.
    setRateStore(new MemoryRateStore());
    const busy = fake({ probeFails: true });
    const again = await (await handleTonBalanceHistory(req(), {
      ...deps(busy.f),
      tonUnits: async () => { balances++; return 0n; },
      usdtUnits: async () => { balances++; return 0n; },
    })).json() as { status: string; newWallet?: true };
    assert.equal(again.status, "empty");
    assert.equal(again.newWallet, undefined);
    assert.equal(balances, 2);
  });

  it("guard and validation", async () => {
    const { f } = fake();
    assert.equal((await handleTonBalanceHistory(req(undefined, { "sec-fetch-site": "cross-site" }), deps(f))).status, 403);
    assert.equal((await handleTonBalanceHistory(req(`address=${TON}&range=9y`), deps(f))).status, 400);
  });
});
