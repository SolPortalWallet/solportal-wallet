// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeYearStats, type XrayReport } from "@/lib/vela/xray";
import { buildWrapped, monthName, wrappedHeadline, fmtDust } from "@/lib/vela/wrapped";

const t = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const NOW = Date.parse("2026-12-04T12:00:00Z");

test("year stats count only this calendar year (UTC)", () => {
  const sigs = [
    { signature: "a", blockTime: t("2026-11-02T10:00:00Z") },
    { signature: "b", blockTime: t("2026-11-02T11:00:00Z") },
    { signature: "c", blockTime: t("2026-03-15T09:00:00Z") },
    { signature: "d", blockTime: t("2025-12-31T23:59:00Z") },
    { signature: "e", blockTime: null },
  ];
  const y = computeYearStats(sigs, 1000, NOW);
  assert.equal(y.year, 2026);
  assert.equal(y.txs, 3);
  assert.equal(y.activeDays, 2);
  assert.deepEqual(y.busiestMonth, { month: "2026-11", count: 2 });
  assert.equal(y.capped, false);
});

test("year stats flag a capped scan that never left this year", () => {
  const sigs = Array.from({ length: 5 }, (_, i) => ({ signature: String(i), blockTime: t(`2026-06-0${i + 1}T00:00:00Z`) }));
  assert.equal(computeYearStats(sigs, 5, NOW).capped, true);
  const withOld = [...sigs.slice(0, 4), { signature: "x", blockTime: t("2025-06-01T00:00:00Z") }];
  assert.equal(computeYearStats(withOld, 5, NOW).capped, false);
});

test("wrapped helpers", () => {
  assert.equal(monthName("2026-11"), "November");
  assert.equal(wrappedHeadline(0, 0, false), "A quiet year on-chain.");
  assert.equal(wrappedHeadline(1200, 250, true), "On-chain 250+ days. A true degen.");
  assert.equal(fmtDust(0), "0 SOL");
  assert.equal(fmtDust(0.0203928), "0.020 SOL");
});

const wrappedReport = (over: Partial<XrayReport> = {}): XrayReport => ({
  address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  generatedAt: NOW,
  kind: "wallet",
  score: { score: 100, grade: "A+", title: "Spotless", deductions: { delegates: 0, spam: 0, empty: 0 } },
  partial: false,
  safetyUnchecked: { spam: false, issuerControl: false },
  notes: [],
  tokenAccounts: 3,
  delegates: [],
  spam: [],
  empty: [],
  emptyRentSol: 0,
  permanentDelegates: [],
  stats: { scannedTxs: 0, feeTxs: 0, paidTxs: 0, feesSol: 0, oldestTxAt: null, oldestIsFirst: true, busiestDay: null, mostTraded: null },
  disclaimer: "",
  ...over,
});
const spamTile = (r: XrayReport) => buildWrapped(r, NOW).tiles.find((tile) => tile.key === "spam")!;
const spamRow = { account: "a", mint: "m", symbol: null, name: null, reason: "no metadata or price" };

test("wrapped spam tile never says none found when spam was unchecked", () => {
  const unchecked = wrappedReport({ partial: true, safetyUnchecked: { spam: true, issuerControl: false } });
  assert.deepEqual(spamTile(unchecked), { key: "spam", label: "Spam airdrops", value: "—", sub: "Spam partly checked" });
  // The grade beside it is gated too, even if the report arrived graded A+/"Spotless".
  const w = buildWrapped(unchecked, NOW);
  assert.equal(w.grade, "A");
  assert.equal(w.gradeTitle, "Partly Checked");
  // A partial count is not final, and a report cached before safetyUnchecked fails closed from partial.
  assert.equal(spamTile({ ...unchecked, spam: [spamRow] }).sub, "Found so far · partly checked");
  const { safetyUnchecked: _u, ...cached } = wrappedReport({ partial: true });
  assert.equal(spamTile(cached).value, "—");
  const { safetyUnchecked: _old, ...preFix } = wrappedReport(); // old partial:false proved neither check
  assert.equal(spamTile(preFix).value, "—");
  assert.equal(buildWrapped(preFix, NOW).gradeTitle, "Partly Checked");
  assert.equal(buildWrapped(preFix, NOW).partial, true);
});

test("wrapped spam tile keeps checked results exact", () => {
  assert.deepEqual(spamTile(wrappedReport()), { key: "spam", label: "Spam airdrops", value: "0", sub: "None found" });
  assert.equal(buildWrapped(wrappedReport(), NOW).gradeTitle, "Spotless", "complete clean stays clean");
  assert.equal(spamTile(wrappedReport({ spam: [spamRow] })).sub, "Bait tokens sent to you");
  // Only issuer control unchecked: spam really was checked, so its zero stands while the title does not.
  const issuerOnly = wrappedReport({ partial: true, safetyUnchecked: { spam: false, issuerControl: true } });
  assert.equal(spamTile(issuerOnly).sub, "None found");
  assert.equal(buildWrapped(issuerOnly, NOW).gradeTitle, "Partly Checked");
  const issuer = wrappedReport({ permanentDelegates: [{ account: "a", mint: "m", symbol: null, delegate: "d" }] });
  assert.equal(buildWrapped(issuer, NOW).grade, "A");
  assert.equal(buildWrapped(issuer, NOW).gradeTitle, "Issuer Control Found");
});

test("wrapped fails closed on malformed flags and re-grades from rows", () => {
  const malformed = wrappedReport({ safetyUnchecked: { spam: 0, issuerControl: false } as never });
  assert.equal(spamTile(malformed).value, "—");
  assert.equal(buildWrapped(malformed, NOW).gradeTitle, "Partly Checked");
  // A score object that does not follow from the rows is not quoted.
  const laundered = wrappedReport({ spam: [spamRow], empty: [{ account: "e", mint: "m", symbol: null, rentSol: 0.002 }] });
  const w = buildWrapped(laundered, NOW);
  assert.equal(w.grade, "A");
  assert.equal(w.score, 97);
});

test("wrapped report with no issuer rows recorded is partly checked, spam zero still exact", () => {
  const { permanentDelegates: _rows, ...noRows } = wrappedReport();
  assert.equal(buildWrapped(noRows, NOW).gradeTitle, "Partly Checked");
  assert.equal(spamTile(noRows).sub, "None found");
});
