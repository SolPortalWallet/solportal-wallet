// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GRADE_TITLES,
  XRAY_STAT_LIST_CAP,
  busiestDayList,
  classifyAccounts,
  earliestTxRef,
  mintTxList,
  paidTxList,
  type TxSummary,
  computeStats,
  displayScore,
  gradeFor,
  gradeWallet,
  permanentDelegateCount,
  permanentDelegateFinding,
  xraySafetyPartial,
  xraySafetyUnchecked,
  parsePermanentDelegates,
  parseTransaction,
  parseXrayTokenAccounts,
  spamNameReason,
  spamReason,
  truncateAddress,
  type MintInfo,
} from "./xray.ts";

describe("gradeWallet", () => {
  it("starts at 100 with nothing wrong", () => {
    const r = gradeWallet({ delegates: 0, spam: 0, empty: 0 });
    assert.equal(r.score, 100);
    assert.equal(r.grade, "A+");
    assert.equal(r.title, "Spotless");
  });
  it("deducts 15 per delegate, capped at 45", () => {
    assert.equal(gradeWallet({ delegates: 1, spam: 0, empty: 0 }).score, 85);
    assert.equal(gradeWallet({ delegates: 3, spam: 0, empty: 0 }).score, 55);
    assert.equal(gradeWallet({ delegates: 10, spam: 0, empty: 0 }).score, 55);
    assert.equal(gradeWallet({ delegates: 10, spam: 0, empty: 0 }).deductions.delegates, 45);
  });
  it("deducts 2 per spam token, capped at 20", () => {
    assert.equal(gradeWallet({ delegates: 0, spam: 3, empty: 0 }).score, 94);
    assert.equal(gradeWallet({ delegates: 0, spam: 50, empty: 0 }).score, 80);
  });
  it("deducts 1 per empty account, capped at 10", () => {
    assert.equal(gradeWallet({ delegates: 0, spam: 0, empty: 5 }).score, 95);
    assert.equal(gradeWallet({ delegates: 0, spam: 0, empty: 99 }).score, 90);
  });
  it("floors at 25 when every cap is hit", () => {
    const r = gradeWallet({ delegates: 9, spam: 99, empty: 99 });
    assert.equal(r.score, 25);
    assert.equal(r.grade, "F");
    assert.equal(r.title, "Haunted Wallet");
  });
  it("is Spotless (A+) only when all 3 checks are clear", () => {
    // 1 empty account: score 99, but 1 of 3 checks needs a look, so it is an A, not Spotless.
    const oneEmpty = gradeWallet({ delegates: 0, spam: 0, empty: 1 });
    assert.equal(oneEmpty.score, 99);
    assert.equal(oneEmpty.grade, "A");
    assert.equal(oneEmpty.title, "Clean Machine");
    const twoSpam = gradeWallet({ delegates: 0, spam: 2, empty: 0 });
    assert.equal(twoSpam.score, 96);
    assert.equal(twoSpam.grade, "A");
    assert.notEqual(twoSpam.title, "Spotless");
    assert.equal(gradeWallet({ delegates: 0, spam: 0, empty: 5 }).grade, "A");
    assert.equal(gradeWallet({ delegates: 0, spam: 0, empty: 0 }).title, "Spotless");
  });
  it("displayScore never shows Spotless next to open checks (old cached reports)", () => {
    const stale = { score: 98, grade: "A+" as const, title: "Spotless", deductions: { delegates: 0, spam: 2, empty: 0 } };
    assert.equal(displayScore(stale, 1).grade, "A");
    assert.equal(displayScore(stale, 1).title, "Clean Machine");
    assert.equal(displayScore(stale, 1).score, 98);
    const clean = gradeWallet({ delegates: 0, spam: 0, empty: 0 });
    assert.equal(displayScore(clean, 0), clean);
  });
  it("a permanent delegate with otherwise zero counts is graded: never A+ or Spotless", () => {
    const r = gradeWallet({ delegates: 0, spam: 0, empty: 0, permanentDelegates: 1 });
    assert.equal(r.score, 100, "no invented deduction");
    assert.equal(r.grade, "A");
    assert.equal(r.title, "Issuer Control Found");
    assert.equal(
      permanentDelegateFinding(1),
      "Issuer control found — one token lets its issuer move or burn that balance. This does not give them your whole wallet.",
    );
    assert.match(permanentDelegateFinding(3) ?? "", /3 tokens let their issuers/);
    assert.equal(permanentDelegateFinding(0), null);
    assert.equal(
      permanentDelegateCount([
        { account: "a", mint: "m", symbol: null, delegate: "d" },
        { account: "b", mint: "m", symbol: null, delegate: "d" },
        { account: "c", mint: "n", symbol: null, delegate: "d" },
      ]),
      2,
      "duplicate accounts for one mint are one token",
    );
  });
  it("an unfinished safety check blocks A+; a complete clean wallet still earns it", () => {
    assert.equal(gradeWallet({ delegates: 0, spam: 0, empty: 0, partial: true }).grade, "A");
    assert.equal(gradeWallet({ delegates: 0, spam: 0, empty: 0, partial: true }).title, "Partly Checked");
    assert.equal(gradeWallet({ delegates: 0, spam: 0, empty: 0, permanentDelegates: 1, partial: true }).grade, "A");
    assert.equal(gradeWallet({ delegates: 0, spam: 0, empty: 0, permanentDelegates: 0, partial: false }).grade, "A+");
    assert.equal(displayScore(gradeWallet({ delegates: 0, spam: 0, empty: 0 }), 0, true).grade, "A");
    // Stake/history cuts are not safety checks on a valid current report.
    assert.equal(xraySafetyPartial({ partial: true, safetyUnchecked: { spam: false, issuerControl: false }, permanentDelegates: [] }), false);
    assert.equal(xraySafetyPartial({ partial: false, safetyUnchecked: { spam: false, issuerControl: false }, permanentDelegates: [] }), false);
  });
  it("absent or malformed safety facts are unknown, never a clean old report", () => {
    const current = { partial: false, safetyUnchecked: { spam: false, issuerControl: false }, permanentDelegates: [] };
    const bad: unknown[] = [
      { partial: false, permanentDelegates: [] }, // pre-fix: old partial false proved neither check
      { partial: false, safetyUnchecked: { spam: false, issuerControl: false } }, // issuer rows absent
      { ...current, partial: 0 }, { ...current, partial: "false" },
      { ...current, safetyUnchecked: null }, { ...current, safetyUnchecked: [] },
      { ...current, safetyUnchecked: { spam: 0, issuerControl: false } },
      { ...current, safetyUnchecked: { spam: false } },
      { ...current, safetyUnchecked: { spam: false, issuerControl: "no" } },
      { ...current, permanentDelegates: null }, { ...current, permanentDelegates: {} },
      { ...current, permanentDelegates: [null] },
      { ...current, permanentDelegates: [{ account: "a", mint: 1, symbol: null, delegate: "d" }] },
      { ...current, permanentDelegates: [{ account: "a", mint: "m", symbol: 1, delegate: "d" }] },
    ];
    for (const report of bad) {
      assert.equal(xraySafetyPartial(report as never), true, JSON.stringify(report));
      assert.equal(displayScore(gradeWallet({ delegates: 0, spam: 0, empty: 0 }), 0, xraySafetyPartial(report as never)).title, "Partly Checked");
    }
    // Only the issuer check is unknown when spam flags are valid but its rows were never recorded.
    assert.deepEqual(xraySafetyUnchecked({ partial: false, safetyUnchecked: { spam: false, issuerControl: false } }), { spam: false, issuerControl: true });
    assert.equal(permanentDelegateCount([null] as never), 0);
    for (const counts of [
      { delegates: 0, spam: 0, empty: 0, permanentDelegates: "0", partial: false },
      { delegates: 0, spam: 0, empty: 0, permanentDelegates: 0, partial: 0 },
      { delegates: 0.5, spam: 0, empty: 0, permanentDelegates: 0, partial: false },
    ]) assert.equal(gradeWallet(counts as never).title, "Partly Checked", JSON.stringify(counts));
  });
  it("bad counts invent no deduction, but never read clean", () => {
    const r = gradeWallet({ delegates: -2, spam: Number.NaN, empty: 0 });
    assert.equal(r.score, 100);
    assert.equal(r.grade, "A");
    assert.equal(r.title, "Partly Checked");
  });
  it("maps grade boundaries exactly", () => {
    assert.equal(gradeFor(95), "A+");
    assert.equal(gradeFor(94), "A");
    assert.equal(gradeFor(90), "A");
    assert.equal(gradeFor(89), "B");
    assert.equal(gradeFor(80), "B");
    assert.equal(gradeFor(79), "C");
    assert.equal(gradeFor(70), "C");
    assert.equal(gradeFor(69), "D");
    assert.equal(gradeFor(60), "D");
    assert.equal(gradeFor(59), "F");
    assert.equal(GRADE_TITLES.B, "Mostly Safe, Kinda Messy");
  });
});

function rpcAccounts(rows: Array<{ pubkey: string; mint: string; amount: string; delegate?: string; delegated?: string; lamports?: number }>) {
  return {
    result: {
      context: { slot: 1 },
      value: rows.map((row) => ({
        pubkey: row.pubkey,
        account: {
          lamports: row.lamports ?? 2_039_280,
          data: {
            parsed: {
              info: {
                mint: row.mint,
                state: "initialized",
                tokenAmount: { amount: row.amount, decimals: 6, uiAmount: Number(row.amount) / 1e6 },
                ...(row.delegate ? { delegate: row.delegate, delegatedAmount: { amount: row.delegated ?? "0", decimals: 6, uiAmount: Number(row.delegated ?? "0") / 1e6 } } : {}),
              },
            },
          },
        },
      })),
    },
  };
}

describe("parse + classify", () => {
  const accounts = parseXrayTokenAccounts(
    rpcAccounts([
      { pubkey: "acc1", mint: "mintGood", amount: "5000000", delegate: "evil", delegated: "1000000" },
      { pubkey: "acc2", mint: "mintGood2", amount: "5000000", delegate: "zero", delegated: "0" },
      { pubkey: "acc3", mint: "mintEmpty", amount: "0" },
      { pubkey: "acc4", mint: "mintSpam", amount: "1000000" },
      { pubkey: "acc5", mint: "mintUnknown", amount: "1000000" },
    ]),
    "token",
  )!;
  const mints = new Map<string, MintInfo>([
    ["mintGood", { symbol: "GOOD", name: "Good", hasMetadata: true, priced: true, known: false }],
    ["mintGood2", { symbol: "OK", name: "Okay", hasMetadata: true, priced: false, known: false }],
    ["mintEmpty", { symbol: "E", name: "Empty", hasMetadata: true, priced: true, known: false }],
    ["mintSpam", { symbol: "FREE", name: "Claim at solgift.xyz", hasMetadata: true, priced: false, known: false }],
  ]);
  it("parses delegate fields", () => {
    assert.equal(accounts.length, 5);
    assert.equal(accounts[0]!.delegate, "evil");
    assert.equal(accounts[0]!.delegatedAmount, 1);
  });
  it("only counts delegates with an amount", () => {
    const { delegates, spam, empty } = classifyAccounts(accounts, mints);
    assert.deepEqual(delegates.map((d) => d.account), ["acc1"]);
    assert.deepEqual(empty.map((e) => e.account), ["acc3"]);
    assert.ok(Math.abs(empty[0]!.rentSol - 0.00203928) < 1e-12);
    assert.deepEqual(spam.map((s) => s.account).sort(), ["acc4", "acc5"]);
    assert.ok(spam.every((s) => Math.abs((s.rentSol ?? 0) - 0.00203928) < 1e-12));
    const unknown = classifyAccounts(accounts.map((a) => a.pubkey === "acc4" ? { ...a, lamports: 0 } : a), mints);
    assert.equal(unknown.spam.find((s) => s.account === "acc4")!.rentSol, undefined);
  });
});

describe("malformed successful RPC shapes", () => {
  it("token accounts: missing, non-array or malformed rows are unread, not dropped or zero", () => {
    const valid = () => structuredClone(rpcAccounts([{ pubkey: "a", mint: "m", amount: "5000000", delegate: "d", delegated: "1000000" }])) as any;
    assert.equal(parseXrayTokenAccounts(valid(), "token")?.[0]?.delegatedAmount, 1);
    assert.deepEqual(parseXrayTokenAccounts({ result: { value: [] } }, "token"), []);
    const bad: unknown[] = [null, {}, { result: [] }, { result: { value: {} } }, { result: { value: [null] } }];
    const mutations = [
      (r: any) => { delete r.result.value[0].account.data.parsed.info.tokenAmount; },
      (r: any) => { r.result.value[0].account.data.parsed.info.tokenAmount.amount = 5; },
      (r: any) => { r.result.value[0].account.data.parsed.info.tokenAmount.amount = "5.0"; },
      (r: any) => { r.result.value[0].account.data.parsed.info.tokenAmount.uiAmount = 0; },
      (r: any) => { r.result.value[0].account.data.parsed.info.delegate = 7; },
      (r: any) => { delete r.result.value[0].account.data.parsed.info.delegatedAmount; },
      (r: any) => { delete r.result.value[0].account.data.parsed.info.delegate; },
      (r: any) => { r.result.value[0].account.lamports = "2039280"; },
      (r: any) => { r.result.value.push(structuredClone(r.result.value[0])); },
      (r: any) => { r.result.value.push({ pubkey: "hidden", account: {} }); },
    ];
    for (const mutate of mutations) { const r = valid(); mutate(r); bad.push(r); }
    for (const rpc of bad) assert.equal(parseXrayTokenAccounts(rpc, "token"), null, JSON.stringify(rpc));
  });
  it("permanent delegates: coverage and extension shape must be exact", () => {
    const mint = (extensions: unknown) => ({ result: { value: [{ data: { parsed: { type: "mint", info: { extensions } } } }] } });
    assert.equal(parsePermanentDelegates(mint([{ extension: "permanentDelegate", state: { delegate: "issuer" } }]), ["m"])?.get("m"), "issuer");
    assert.equal(parsePermanentDelegates(mint([]), ["m"])?.size, 0);
    assert.equal(parsePermanentDelegates(mint([{ extension: "permanentDelegate", state: { delegate: null } }]), ["m"])?.size, 0);
    const bad = [
      {}, { result: { value: {} } }, { result: { value: [] } }, { result: { value: [null] } },
      { result: { value: [{ data: { parsed: { info: {} } } }] } },
      mint({}), mint([null]), mint([{ extension: 1 }]), mint([{ extension: "unparseableExtension" }]),
      mint([{ extension: "permanentDelegate" }]),
      mint([{ extension: "permanentDelegate", state: {} }]),
      mint([{ extension: "permanentDelegate", state: { delegate: 0 } }]),
      mint([{ extension: "permanentDelegate", state: { delegate: "x" } }, { extension: "permanentDelegate", state: { delegate: null } }]),
    ];
    for (const rpc of bad) assert.equal(parsePermanentDelegates(rpc, ["m"]), null, JSON.stringify(rpc));
  });
});

describe("spam heuristics", () => {
  it("flags lures", () => {
    assert.ok(spamNameReason("Visit https://x.y to redeem"));
    assert.ok(spamNameReason("AIRDROP pass"));
    assert.ok(spamNameReason("$500 claim"));
    assert.ok(spamNameReason("jup-rewards.app"));
  });
  it("leaves normal names alone", () => {
    assert.equal(spamNameReason("Bonk"), null);
    assert.equal(spamNameReason("Jupiter"), null);
    assert.equal(spamNameReason("dogwifhat"), null);
  });
  it("is conservative about metadata", () => {
    assert.equal(spamReason({ symbol: "NFT", name: "Mad Lad #1", hasMetadata: true, priced: false, known: false }), null);
    assert.equal(spamReason({ symbol: "X", name: "claim now", hasMetadata: true, priced: true, known: true }), null);
    assert.equal(spamReason({ symbol: null, name: null, hasMetadata: false, priced: false, known: false }), "no metadata or price");
  });
});

describe("stats", () => {
  it("parses a transaction's fee and token moves", () => {
    const tx = parseTransaction(
      {
        result: {
          meta: {
            fee: 5000,
            preTokenBalances: [{ owner: "me", mint: "m1", uiTokenAmount: { uiAmount: 1, amount: "1", decimals: 0 } }],
            postTokenBalances: [
              { owner: "me", mint: "m1", uiTokenAmount: { uiAmount: 3, amount: "3", decimals: 0 } },
              { owner: "other", mint: "m2", uiTokenAmount: { uiAmount: 3, amount: "3", decimals: 0 } },
            ],
          },
          transaction: { message: { accountKeys: [{ pubkey: "me", signer: true }] } },
        },
      },
      "me",
    );
    assert.deepEqual(tx, { feeLamports: 5000, feePayer: "me", mintsTouched: ["m1"] });
  });
  it("sums only fees this wallet paid, finds busiest day and most-traded", () => {
    const day = (iso: string) => Date.parse(iso) / 1000;
    const stats = computeStats({
      address: "me",
      signatureLimit: 1000,
      signatures: [
        { signature: "a", blockTime: day("2026-11-02T10:00:00Z") },
        { signature: "b", blockTime: day("2026-11-02T12:00:00Z") },
        { signature: "c", blockTime: day("2025-01-05T12:00:00Z") },
      ],
      txs: [
        { feeLamports: 5000, feePayer: "me", mintsTouched: ["m1"] },
        { feeLamports: 7000, feePayer: "someone", mintsTouched: ["m1", "m2"] },
        null,
      ],
      symbols: new Map([["m1", "BONK"]]),
    });
    assert.equal(stats.feesSol, 0.000005);
    assert.equal(stats.paidTxs, 1);
    assert.equal(stats.feeTxs, 2);
    assert.deepEqual(stats.busiestDay, { date: "2026-11-02", count: 2 });
    assert.deepEqual(stats.mostTraded, { mint: "m1", symbol: "BONK", count: 2 });
    assert.equal(stats.oldestTxAt, Date.parse("2025-01-05T12:00:00Z"));
    assert.equal(stats.oldestIsFirst, true);
  });
});

describe("stat lists", () => {
  const T0 = Date.UTC(2026, 10, 2) / 1000; // 2026-11-02 00:00 UTC
  const tx = (sig: string, over: Partial<TxSummary> = {}): TxSummary => ({
    feeLamports: 5000,
    feePayer: "me",
    mintsTouched: [],
    signature: sig,
    blockTime: T0,
    ...over,
  });

  it("parseTransaction carries the signature and block time when present", () => {
    const parsed = parseTransaction(
      {
        result: {
          blockTime: T0,
          meta: { fee: 5000 },
          transaction: { signatures: ["sigA", "sigB"], message: { accountKeys: ["me"] } },
        },
      },
      "me",
    );
    assert.equal(parsed?.signature, "sigA");
    assert.equal(parsed?.blockTime, T0);
  });

  it("busiest-day list keeps only that UTC day, newest first, and caps", () => {
    const sigs = [
      { signature: "late-prev-day", blockTime: T0 - 1 }, // 2026-11-01 23:59:59 UTC
      { signature: "early", blockTime: T0 },
      { signature: "late", blockTime: T0 + 86_399 }, // 23:59:59 same UTC day
      { signature: "next-day", blockTime: T0 + 86_400 },
      { signature: "no-time", blockTime: null },
    ];
    assert.deepEqual(
      busiestDayList(sigs, "2026-11-02").map((r) => r.signature),
      ["late", "early"],
    );
    const many = Array.from({ length: 40 }, (_, i) => ({ signature: `s${i}`, blockTime: T0 + i }));
    const capped = busiestDayList(many, "2026-11-02");
    assert.equal(capped.length, XRAY_STAT_LIST_CAP);
    assert.equal(capped[0]!.signature, "s39");
    assert.equal(busiestDayList([], "2026-11-02").length, 0);
  });

  it("paid list keeps only txs this wallet paid for, highest fee first, newest on ties, and caps", () => {
    const txs = [
      tx("small", { feeLamports: 5000, blockTime: T0 + 1 }),
      tx("big", { feeLamports: 900_000 }),
      tx("other-payer", { feeLamports: 9_999_999, feePayer: "someone" }),
      tx("small-newer", { feeLamports: 5000, blockTime: T0 + 2 }),
      tx("no-sig", { signature: undefined, feeLamports: 8_000_000 }),
      null,
    ];
    const list = paidTxList("me", txs);
    assert.deepEqual(
      list.map((r) => r.signature),
      ["big", "small-newer", "small"],
    );
    assert.equal(list[0]!.feeLamports, 900_000);
    const many = Array.from({ length: 30 }, (_, i) => tx(`p${i}`, { feeLamports: 5000 + i }));
    const capped = paidTxList("me", many);
    assert.equal(capped.length, XRAY_STAT_LIST_CAP);
    assert.equal(capped[0]!.signature, "p29");
    assert.deepEqual(paidTxList("me", []), []);
  });

  it("most-traded list keeps only txs touching that mint, newest first, and caps", () => {
    const txs = [
      tx("a", { mintsTouched: ["m1"], blockTime: T0 }),
      tx("b", { mintsTouched: ["m2"], blockTime: T0 + 5 }),
      tx("c", { mintsTouched: ["m2", "m1"], blockTime: T0 + 9, feePayer: "someone" }),
      null,
    ];
    assert.deepEqual(
      mintTxList("m1", txs).map((r) => r.signature),
      ["c", "a"],
    );
    const many = Array.from({ length: 26 }, (_, i) => tx(`t${i}`, { mintsTouched: ["m1"], blockTime: T0 + i }));
    assert.equal(mintTxList("m1", many).length, XRAY_STAT_LIST_CAP);
    assert.deepEqual(mintTxList("m1", []), []);
  });

  it("earliest tx is the oldest signature with a time", () => {
    assert.deepEqual(
      earliestTxRef([
        { signature: "new", blockTime: T0 + 10 },
        { signature: "none", blockTime: null },
        { signature: "old", blockTime: T0 },
      ]),
      { signature: "old", blockTime: T0 },
    );
    assert.equal(earliestTxRef([]), null);
  });

  it("computeStats fills the capped lists and leaves them empty without data", () => {
    const signatures = Array.from({ length: 30 }, (_, i) => ({ signature: `s${i}`, blockTime: T0 + i }));
    const txs = signatures.map((s, i) =>
      tx(s.signature, { blockTime: s.blockTime, mintsTouched: ["m1"], feePayer: i % 2 ? "me" : "x" }),
    );
    const stats = computeStats({ address: "me", signatures, signatureLimit: 1000, txs });
    assert.equal(stats.busiestDay?.count, 30);
    assert.equal(stats.busiestDayTxs?.length, XRAY_STAT_LIST_CAP);
    assert.equal(stats.paidTxs, 15);
    assert.equal(stats.paidTxList?.length, 15);
    assert.equal(stats.mostTradedTxs?.length, XRAY_STAT_LIST_CAP);
    assert.equal(stats.earliestTx?.signature, "s0");
    const none = computeStats({ address: "me", signatures: [], signatureLimit: 1000, txs: [] });
    assert.deepEqual(none.busiestDayTxs, []);
    assert.deepEqual(none.paidTxList, []);
    assert.deepEqual(none.mostTradedTxs, []);
    assert.equal(none.earliestTx, null);
  });
});

describe("truncateAddress", () => {
  it("keeps first 4 + last 4", () => {
    assert.equal(truncateAddress("vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg"), "vine…KPTg");
  });
});

describe("can't-close empty accounts", () => {
  it("withheld fees / non-owner close authority are flagged and excluded from reclaimable rent", () => {
    const rpc = rpcAccounts([
      { pubkey: "ok", mint: "m1", amount: "0" },
      { pubkey: "fee", mint: "m2", amount: "0" },
      { pubkey: "auth", mint: "m3", amount: "0" },
    ]) as any;
    const infos = rpc.result.value.map((v: any) => v.account.data.parsed.info);
    infos[0].owner = "me";
    infos[1].owner = "me";
    infos[1].extensions = [{ extension: "transferFeeAmount", state: { withheldAmount: "3" } }];
    infos[2].owner = "me";
    infos[2].closeAuthority = "other";
    const accounts = parseXrayTokenAccounts(rpc, "token-2022")!;
    const { empty } = classifyAccounts(accounts, new Map());
    assert.deepEqual(empty.map((e) => e.closeBlocked), [null, "withheld-fees", "close-authority"]);
    assert.ok(Math.abs(empty.reduce((s, e) => s + e.rentSol, 0) - 0.00203928) < 1e-12);
  });
});
