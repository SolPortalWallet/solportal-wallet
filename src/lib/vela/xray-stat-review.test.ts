// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { XrayReport } from "./xray.ts";
import { HIGH_AVG_FEE_SOL, STAT_KINDS, STAT_LABELS, reviewStat } from "./xray-stat-review.ts";

const NOW = Date.UTC(2026, 11, 8);
const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function makeReport(
  over: Partial<XrayReport> = {},
  stats: Partial<XrayReport["stats"]> = {},
): XrayReport {
  return {
    address: "11111111111111111111111111111111",
    generatedAt: NOW,
    kind: "wallet",
    score: {
      score: 100,
      grade: "A+",
      title: "Spotless",
      deductions: { delegates: 0, spam: 0, empty: 0 },
    },
    partial: false,
    notes: [],
    tokenAccounts: 10,
    delegates: [],
    spam: [],
    empty: [],
    emptyRentSol: 0,
    disclaimer: "",
    ...over,
    stats: {
      scannedTxs: 400,
      feeTxs: 100,
      paidTxs: 80,
      feesSol: 80 * 0.00001,
      oldestTxAt: NOW - 800 * 86_400_000,
      oldestIsFirst: true,
      busiestDay: { date: "2026-03-14", count: 42 },
      mostTraded: { mint: MINT, symbol: "USDC", count: 12 },
      ...stats,
    },
  };
}

const empties = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    account: `e${i}`,
    mint: `m${i}`,
    symbol: null,
    rentSol: 0.00203928,
  }));
const spams = (n: number, mint = "spam") =>
  Array.from({ length: n }, (_, i) => ({
    account: `s${i}`,
    mint: n === 1 ? mint : `${mint}${i}`,
    symbol: null,
    name: null,
    reason: "bait",
  }));

describe("reviewStat: every kind", () => {
  it("returns a review with label, value, verdict, meaning and details for each of the 6 stats", () => {
    const report = makeReport();
    assert.equal(STAT_KINDS.length, 6);
    for (const kind of STAT_KINDS) {
      const r = reviewStat(kind, report, NOW);
      assert.equal(r.kind, kind);
      assert.equal(r.label, STAT_LABELS[kind]);
      assert.ok(r.value.length > 0);
      assert.ok(r.meaning.length > 0);
      assert.ok(r.details.length > 0);
      assert.notEqual(r.verdict, "Not enough data");
    }
  });

  it("copy avoids banned phrases", () => {
    const banned = /free sol|audited|guarantee|\bonly\b|\bfirst\b/i;
    const reports = [
      makeReport(),
      makeReport({ empty: empties(3), emptyRentSol: 0.006, spam: spams(2) }),
      makeReport({}, { oldestIsFirst: false }),
    ];
    for (const report of reports)
      for (const kind of STAT_KINDS) {
        const r = reviewStat(kind, report, NOW);
        const text = [
          r.meaning,
          r.caveat ?? "",
          ...r.details.map((d) => `${d.label} ${d.value}`),
        ].join(" ");
        assert.doesNotMatch(text, banned, `${kind}: ${text}`);
      }
  });
});

describe("reviewStat: fees", () => {
  it("typical average is Normal and shows avg per paid tx", () => {
    const r = reviewStat("fees", makeReport(), NOW);
    assert.equal(r.verdict, "Normal");
    assert.deepEqual(
      r.details.map((d) => d.label),
      ["Transactions read", "Paid by this wallet", "Avg fee per paid tx"],
    );
    assert.equal(r.details[2]!.value, "0.000010 SOL");
  });
  it("high average per paid tx is Worth a look", () => {
    const r = reviewStat(
      "fees",
      makeReport({}, { paidTxs: 10, feesSol: 10 * HIGH_AVG_FEE_SOL * 2 }),
      NOW,
    );
    assert.equal(r.verdict, "Worth a look");
    assert.match(r.meaning, /priority/);
  });
  it("exactly at the threshold stays Normal", () => {
    assert.equal(
      reviewStat("fees", makeReport({}, { paidTxs: 10, feesSol: 10 * HIGH_AVG_FEE_SOL }), NOW)
        .verdict,
      "Normal",
    );
  });
  it("no paid txs is Normal (others paid)", () => {
    const r = reviewStat("fees", makeReport({}, { paidTxs: 0, feesSol: 0 }), NOW);
    assert.equal(r.verdict, "Normal");
    assert.equal(r.details[2]!.value, "—");
  });
  it("zero txs read is Not enough data", () => {
    assert.equal(
      reviewStat("fees", makeReport({}, { feeTxs: 0, paidTxs: 0, feesSol: 0 }), NOW).verdict,
      "Not enough data",
    );
  });
  it("a cut scan keeps the verdict but adds a caveat", () => {
    const note =
      "Ran out of time reading recent transactions; fee and most-traded stats cover fewer of them.";
    const r = reviewStat("fees", makeReport({ partial: true, notes: [note] }), NOW);
    assert.equal(r.verdict, "Normal");
    assert.equal(r.caveat, note);
  });
});

describe("reviewStat: wallet age", () => {
  it("full history: Normal, earliest date in UTC", () => {
    const r = reviewStat("age", makeReport(), NOW);
    assert.equal(r.verdict, "Normal");
    assert.equal(r.value, "2.2 yrs");
    assert.match(r.details[0]!.value, /UTC$/);
    assert.equal(r.details[1]!.value, "Yes");
  });
  it("scan limit hit: value has + and says it's the oldest scanned", () => {
    const r = reviewStat("age", makeReport({}, { oldestIsFirst: false, scannedTxs: 1000 }), NOW);
    assert.equal(r.value, "2.2 yrs+");
    assert.equal(r.details[0]!.label, "Oldest scanned transaction");
    assert.match(r.meaning, /at least/);
  });
  it("missing history is Not enough data and says why", () => {
    const note = "Couldn't read transaction history in time; age and activity stats are missing.";
    const r = reviewStat(
      "age",
      makeReport(
        { partial: true, notes: [note] },
        { oldestTxAt: null, scannedTxs: 0, busiestDay: null },
      ),
      NOW,
    );
    assert.equal(r.verdict, "Not enough data");
    assert.equal(r.meaning, note);
  });
});

describe("reviewStat: token accounts", () => {
  it("no empty or spam is Good", () => {
    assert.equal(reviewStat("tokens", makeReport(), NOW).verdict, "Good");
  });
  it("a little junk is Normal", () => {
    const r = reviewStat(
      "tokens",
      makeReport({ tokenAccounts: 20, empty: empties(1), spam: spams(1) }),
      NOW,
    );
    assert.equal(r.verdict, "Normal");
    assert.equal(r.next, "burn");
  });
  it("5+ junk accounts is Worth a look", () => {
    assert.equal(
      reviewStat(
        "tokens",
        makeReport({ tokenAccounts: 100, empty: empties(3), spam: spams(2) }),
        NOW,
      ).verdict,
      "Worth a look",
    );
  });
  it("a high junk share is Worth a look", () => {
    assert.equal(
      reviewStat("tokens", makeReport({ tokenAccounts: 4, empty: empties(1) }), NOW).verdict,
      "Worth a look",
    );
  });
  it("details list total, empty and spam counts", () => {
    const r = reviewStat(
      "tokens",
      makeReport({ tokenAccounts: 9, empty: empties(2), spam: spams(3) }),
      NOW,
    );
    assert.deepEqual(
      r.details.map((d) => d.value),
      ["9", "2", "3"],
    );
  });
  it("incomplete report is Not enough data", () => {
    assert.equal(
      reviewStat("tokens", makeReport({ kind: "incomplete", score: null }), NOW).verdict,
      "Not enough data",
    );
  });
});

describe("reviewStat: most traded", () => {
  it("normal token is Normal with a Solscan token link", () => {
    const r = reviewStat("traded", makeReport(), NOW);
    assert.equal(r.verdict, "Normal");
    assert.equal(r.value, "USDC");
    assert.equal(r.details.find((d) => d.href)?.href, `https://solscan.io/token/${MINT}`);
    assert.equal(r.details[2]!.value, "12 of 100");
  });
  it("spam token is Worth a look and offers burn", () => {
    const r = reviewStat("traded", makeReport({ spam: spams(1, MINT) }), NOW);
    assert.equal(r.verdict, "Worth a look");
    assert.equal(r.next, "burn");
  });
  it("no token trades in read txs is Normal", () => {
    assert.equal(reviewStat("traded", makeReport({}, { mostTraded: null }), NOW).verdict, "Normal");
  });
  it("no txs read is Not enough data", () => {
    assert.equal(
      reviewStat("traded", makeReport({}, { mostTraded: null, feeTxs: 0 }), NOW).verdict,
      "Not enough data",
    );
  });
});

describe("reviewStat: busiest day", () => {
  it("shows the UTC date and count", () => {
    const r = reviewStat("busiest", makeReport(), NOW);
    assert.equal(r.verdict, "Normal");
    assert.equal(r.details[0]!.label, "Date (UTC)");
    assert.equal(r.details[1]!.value, "42");
    assert.match(r.meaning, /UTC/);
  });
  it("no activity is Not enough data", () => {
    assert.equal(
      reviewStat("busiest", makeReport({}, { busiestDay: null, scannedTxs: 0 }), NOW).verdict,
      "Not enough data",
    );
  });
});

describe("reviewStat: reclaimable rent", () => {
  it("rent > 0 is Worth a look and offers the close-accounts CTA", () => {
    const r = reviewStat("rent", makeReport({ empty: empties(2), emptyRentSol: 0.00407856 }), NOW);
    assert.equal(r.verdict, "Worth a look");
    assert.equal(r.next, "burn");
    assert.equal(r.details[0]!.value, "2");
    assert.equal(r.details[1]!.value, "0.0041 SOL");
  });
  it("no empty accounts is Good with no next step", () => {
    const r = reviewStat("rent", makeReport(), NOW);
    assert.equal(r.verdict, "Good");
    assert.equal(r.next, null);
  });
  it("incomplete report is Not enough data", () => {
    assert.equal(
      reviewStat("rent", makeReport({ kind: "incomplete", score: null }), NOW).verdict,
      "Not enough data",
    );
  });
});
