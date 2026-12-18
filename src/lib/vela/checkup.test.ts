// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CHECKUP_TOKEN_CHARS,
  checkupMessage,
  checkupStartUrl,
  checkupTokenFromStart,
  isAllClear,
  snapshotChanged,
  snapshotFromReport,
  xrayUrlFor,
  type CheckupSnapshot,
} from "./checkup.ts";
import type { XrayReport } from "./xray.ts";

const ADDR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const TOKEN = "A".repeat(CHECKUP_TOKEN_CHARS);
const snap = (over: Partial<CheckupSnapshot> = {}): CheckupSnapshot => ({
  kind: "wallet",
  grade: "A+",
  score: 100,
  delegates: 0,
  spam: 0,
  empty: 0,
  emptyRentSol: 0,
  permanentDelegates: 0,
  safetyUnchecked: { spam: false, issuerControl: false },
  at: 1,
  ...over,
});
/** A snapshot saved before issuer control / unchecked were recorded. */
const oldSnap = (over: Partial<CheckupSnapshot> = {}): CheckupSnapshot => {
  const { permanentDelegates: _pd, safetyUnchecked: _u, ...rest } = snap(over);
  return rest;
};
const report = (over: Partial<XrayReport> = {}): XrayReport => ({
  address: ADDR,
  generatedAt: 1,
  kind: "wallet",
  score: { score: 100, grade: "A+", title: "Spotless", deductions: { delegates: 0, spam: 0, empty: 0 } },
  partial: false,
  safetyUnchecked: { spam: false, issuerControl: false },
  notes: [],
  tokenAccounts: 0,
  delegates: [],
  spam: [],
  empty: [],
  emptyRentSol: 0,
  permanentDelegates: [],
  stats: { scannedTxs: 0, feeTxs: 0, paidTxs: 0, feesSol: 0, oldestTxAt: null, oldestIsFirst: true, busiestDay: null, mostTraded: null },
  disclaimer: "",
  ...over,
});
const BANNED = [
  /audited/i,
  /quantum-safe/i,
  /free sol/i,
  /guarantee/i,
  /\breturns?\b/i,
  /\blive\b/i,
];

describe("checkup start payload", () => {
  it("reads /start chk_<token> only", () => {
    assert.equal(checkupTokenFromStart(`/start chk_${TOKEN}`), TOKEN);
    assert.equal(checkupTokenFromStart(`/start@SolPortalWalletbot chk_${TOKEN}`), TOKEN);
    assert.equal(checkupTokenFromStart("/start partner_01"), null);
    assert.equal(checkupTokenFromStart("/start"), null);
    assert.equal(checkupTokenFromStart(`/help chk_${TOKEN}`), null);
    assert.equal(checkupTokenFromStart("/start chk_short"), null);
    assert.equal(checkupTokenFromStart(`/start chk_${TOKEN}!`), null);
  });
  it("builds bot and X-ray links with no tracking parameters", () => {
    assert.equal(checkupStartUrl(TOKEN), `https://t.me/SolPortalWalletbot?start=chk_${TOKEN}`);
    assert.equal(xrayUrlFor(ADDR), `https://app.solportalwallet.com/xray?address=${ADDR}`);
    assert.ok(`chk_${TOKEN}`.length <= 64, "start payload fits Telegram's 64-char limit");
  });
});

describe("checkup report text", () => {
  it("unchanged and all clear → one short line", () => {
    const m = checkupMessage(ADDR, snap(), snap({ at: 2 }));
    assert.equal(m.allClear, true);
    assert.equal(m.changed, false);
    assert.equal(m.text, "All clear this week for 7xKX…gAsU. Grade A+.");
    assert.ok(!m.text.includes("\n"));
  });

  it("changed → grade change, open checks, new spam/empty and rent", () => {
    const prev = snap({ grade: "A+", score: 100 });
    const next = snap({
      grade: "C", // 100 - 15 - 4 - 3, the grade these counts really give
      score: 78,
      delegates: 1,
      spam: 2,
      empty: 3,
      emptyRentSol: 0.00611784,
      spamRentSol: 0.002793755,
      at: 2,
    });
    const m = checkupMessage(ADDR, prev, next);
    assert.equal(m.changed, true);
    assert.equal(m.allClear, false);
    assert.match(m.text, /^Weekly Checkup · 7xKX…gAsU\n/);
    assert.match(m.text, /Grade A\+ → C \(Needs a Tidy\), score 78\/100/);
    assert.match(m.text, /Needs a look:/);
    assert.match(m.text, /1 token delegate: another address can move these tokens/);
    assert.match(m.text, /2 likely spam tokens \(2 new\)/);
    assert.match(m.text, /accounts hold 0\.0028 SOL of refundable rent/);
    assert.match(m.text, /3 empty token accounts \(3 new\), locking about 0\.0061 SOL in rent/);
    for (const re of BANNED) assert.doesNotMatch(m.text, re);
  });

  it("same grade but not clear still lists what needs a look", () => {
    const prev = snap({ grade: "A", score: 99, empty: 1, emptyRentSol: 0.002 });
    const m = checkupMessage(ADDR, prev, { ...prev, at: 2 });
    assert.equal(m.changed, false);
    assert.match(m.text, /same as last time/);
    assert.match(m.text, /1 empty token account,/);
    assert.doesNotMatch(m.text, /new\)/);
  });

  it("became clear → full message saying all 3 checks are clear", () => {
    const m = checkupMessage(ADDR, snap({ grade: "A", score: 98, spam: 1 }), snap({ at: 2 }));
    assert.equal(m.allClear, true);
    assert.match(m.text, /Grade A → A\+ \(Spotless\)/);
    assert.match(m.text, /All 3 checks are clear\./);
  });

  it("handles first report, inactive and unfinished scans", () => {
    assert.match(checkupMessage(ADDR, null, snap()).text, /Grade A\+ \(Spotless\), score 100\/100/);
    assert.match(
      checkupMessage(ADDR, null, snap({ kind: "inactive", grade: null, score: null })).text,
      /No activity/,
    );
    assert.match(
      checkupMessage(ADDR, snap(), snap({ kind: "incomplete", grade: null, score: null })).text,
      /couldn't finish/,
    );
    assert.equal(isAllClear(snap({ spam: 1 })), false);
  });
});

describe("checkup verdict honesty", () => {
  it("a permanent delegate is named, never All clear / Clean Machine / Spotless", () => {
    for (const s of [snap({ grade: "A", permanentDelegates: 1 }), snap({ permanentDelegates: 2 })]) {
      const m = checkupMessage(ADDR, null, s);
      assert.equal(m.allClear, false);
      assert.equal(isAllClear(s), false);
      assert.match(m.text, /Grade A \(Issuer Control Found\)/, "even a stored A+ is capped");
      assert.match(m.text, /Issuer control found — (one token lets its issuer|2 tokens let their issuers) move or burn/);
      assert.match(m.text, /does not give them your whole wallet/);
      assert.doesNotMatch(m.text, /All clear|checks are clear|Clean Machine|Spotless|A\+/);
    }
    // Unchanged issuer control still reports it; it never collapses to the one-line all-clear.
    const s = snap({ grade: "A", permanentDelegates: 1 });
    assert.equal(checkupMessage(ADDR, s, { ...s, at: 2 }).allClear, false);
  });

  it("an unfinished safety check is Partly Checked, with findings still named", () => {
    for (const safetyUnchecked of [
      { spam: true, issuerControl: false },
      { spam: false, issuerControl: true },
      { spam: true, issuerControl: true },
    ]) {
      const m = checkupMessage(ADDR, null, snap({ safetyUnchecked }));
      assert.equal(m.allClear, false);
      assert.match(m.text, /Grade A \(Partly Checked\)/);
      assert.match(m.text, /Partly checked — some token details could not be read, so this is not an all-clear\./);
      assert.doesNotMatch(m.text, /All clear|checks are clear|Clean Machine|Spotless|Needs a look/);
    }
    const both = checkupMessage(
      ADDR,
      null,
      snap({ grade: "A", score: 98, spam: 1, permanentDelegates: 1, safetyUnchecked: { spam: true, issuerControl: false } }),
    );
    assert.match(both.text, /Grade A \(Partly Checked\)/);
    assert.match(both.text, /Issuer control found/);
    assert.match(both.text, /1 likely spam token/);
    assert.match(both.text, /not an all-clear/);
  });

  it("an old snapshot is unknown, not clean, and proves nothing new", () => {
    const old = oldSnap();
    const m = checkupMessage(ADDR, null, old, { heading: "Latest checkup" });
    assert.equal(m.allClear, false);
    assert.equal(isAllClear(old), false);
    assert.match(m.text, /Grade A \(Partly Checked\)/);
    assert.match(m.text, /couldn't be fully verified, so this is not an all-clear\./);
    assert.doesNotMatch(m.text, /All clear|checks are clear|Clean Machine|Spotless|A\+/);
    // Half-recorded is still unknown, whichever half is missing.
    assert.equal(isAllClear({ ...old, permanentDelegates: 0 }), false);
    assert.equal(isAllClear({ ...old, safetyUnchecked: { spam: false, issuerControl: false } }), false);
    // Unknown → known is a change, and spam found after an unchecked scan is not claimed new.
    assert.equal(snapshotChanged(old, snap({ at: 2 })), true);
    assert.doesNotMatch(checkupMessage(ADDR, old, snap({ grade: "A", score: 96, spam: 2, at: 2 })).text, /\(2 new\)/);
    // The old grade is capped in a transition too, not quoted as a proven A+.
    assert.match(checkupMessage(ADDR, old, snap({ grade: "B", score: 85, delegates: 1, at: 2 })).text, /Grade A → B/);
  });

  it("a complete clean scan is still clean", () => {
    assert.equal(isAllClear(snap()), true);
    assert.match(checkupMessage(ADDR, null, snap()).text, /Grade A\+ \(Spotless\)[\s\S]*All 3 checks are clear\./);
    assert.equal(snapshotChanged(snap(), snap({ at: 2 })), false);
    assert.equal(snapshotChanged(snap(), snap({ permanentDelegates: 1, at: 2 })), true);
  });

  it("snapshotFromReport carries distinct issuer mints and unchecked flags, capped", () => {
    const row = (account: string, mint: string) => ({ account, mint, symbol: null, delegate: "d" });
    const s = snapshotFromReport(
      report({ permanentDelegates: [row("a", "m1"), row("b", "m1"), row("c", "m2")], safetyUnchecked: { spam: true, issuerControl: false } }),
      5,
    );
    assert.equal(s.permanentDelegates, 2, "duplicate accounts for one mint are one token");
    assert.deepEqual(s.safetyUnchecked, { spam: true, issuerControl: false });
    assert.equal(s.grade, "A", "a report graded A+ before the caps is not stored clean");
    assert.equal(isAllClear(s), false);
    // A report cached before safetyUnchecked fails closed from its overall partial flag.
    const { safetyUnchecked: _u, ...cached } = report({ partial: true });
    assert.deepEqual(snapshotFromReport(cached, 5).safetyUnchecked, { spam: true, issuerControl: true });
    assert.equal(isAllClear(snapshotFromReport(report(), 5)), true);
    const { permanentDelegates: _rows, ...noRows } = report();
    assert.equal(snapshotFromReport(noRows, 5).safetyUnchecked?.issuerControl, true);
    assert.equal(isAllClear(snapshotFromReport(noRows, 5)), false);
  });

  it("snapshotFromReport uses the strict reader: malformed rows or partial never re-grade clean", () => {
    // Clean flags beside broken issuer rows: the count reads 0, so only the strict reader stops A+/Spotless.
    for (const r of [
      report({ permanentDelegates: [null] as never }),
      report({ permanentDelegates: [{ account: "a", mint: 7, symbol: null, delegate: "d" }] as never }),
      report({ permanentDelegates: [{ account: "a", mint: "m1", symbol: null, delegate: "d" }, null] as never }),
    ]) {
      const s = snapshotFromReport(r, 5);
      assert.equal(s.safetyUnchecked?.issuerControl, true, JSON.stringify(r.permanentDelegates));
      assert.notEqual(s.grade, "A+");
      assert.equal(isAllClear(s), false);
      assert.doesNotMatch(checkupMessage(ADDR, null, s).text, /All clear|checks are clear|Spotless|Clean Machine|A\+/);
    }
    // A malformed overall partial is unknown even when both safety flags and the rows look clean.
    for (const partial of ["no", 0, null]) {
      const s = snapshotFromReport(report({ partial: partial as never }), 5);
      assert.deepEqual(s.safetyUnchecked, { spam: true, issuerControl: true }, String(partial));
      assert.notEqual(s.grade, "A+");
      assert.equal(isAllClear(s), false);
    }
    // The valid clean report still earns its all-clear.
    assert.equal(isAllClear(snapshotFromReport(report(), 5)), true);
  });
});

describe("checkup malformed snapshots", () => {
  it("inconsistent or malformed stored data is unverified, never an all-clear", () => {
    for (const s of [
      snap({ score: 40 }), // clean counts, impossible score
      snap({ grade: "F" }), // clean counts, impossible grade
      snap({ delegates: -1 }),
      snap({ spam: 0.5 }),
      snap({ empty: Number.NaN }),
      snap({ score: Number.NaN }),
    ]) {
      assert.equal(isAllClear(s), false, JSON.stringify(s));
      const m = checkupMessage(ADDR, null, s);
      assert.equal(m.allClear, false);
      assert.doesNotMatch(m.text, /All clear|checks are clear|Spotless|Clean Machine/);
      assert.match(m.text, /couldn't be fully verified, so this is not an all-clear\./);
    }
  });
});
