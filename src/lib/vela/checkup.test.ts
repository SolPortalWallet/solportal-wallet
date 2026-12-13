// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CHECKUP_TOKEN_CHARS,
  checkupMessage,
  checkupStartUrl,
  checkupTokenFromStart,
  isAllClear,
  xrayUrlFor,
  type CheckupSnapshot,
} from "./checkup.ts";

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
  at: 1,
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
      grade: "B",
      score: 80,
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
    assert.match(m.text, /Grade A\+ → B \(Mostly Safe, Kinda Messy\), score 80\/100/);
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
