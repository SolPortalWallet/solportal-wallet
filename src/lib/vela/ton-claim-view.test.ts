// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { planTonClaimFunding } from "./ton-claim-link.ts";
import { parseGramAmount } from "./ton-claim-sender.ts";
import { tgClaimAmountState, tgClaimDmRedirect, tgClaimReviewView, tgClaimSealedView, tgClaimSenderView } from "./ton-claim-view.ts";

const SENDER = "0QDB0QRydaKliXRALz8h1kKA3Ghu0RVfp--ExBpPq0HWyHWm";

test("amount states: none, .1 parses to ok, min and cap edges", () => {
  assert.equal(tgClaimAmountState(null), "none");
  assert.equal(tgClaimAmountState(parseGramAmount(".1")), "ok");
  assert.equal(tgClaimAmountState(parseGramAmount("0.09")), "too-small");
  assert.equal(tgClaimAmountState(parseGramAmount("24.95")), "ok");
  assert.equal(tgClaimAmountState(parseGramAmount("24.96")), "over-cap");
  assert.equal(tgClaimAmountState(parseGramAmount("25")), "over-cap");
});

test("sender math: they get full, fee+reserve on top, network never faked exact", () => {
  const v = tgClaimSenderView(parseGramAmount("5"), true);
  assert.equal(v.mathLine, "They get 5 · You send 5.075 testnet GRAM + network fee");
  assert.equal(v.ctaLabel, "Review 5 testnet GRAM");
  assert.equal(v.ctaEnabled, true);
  assert.equal(tgClaimSenderView(parseGramAmount("5"), false).ctaEnabled, false);
  assert.equal(tgClaimSenderView(null, true).ctaLabel, "Choose an amount");
});

test("review view sums visibly from the real plan", () => {
  const plan = planTonClaimFunding(new Uint8Array(32), "testnet", parseGramAmount("5")!, { from: SENDER });
  const v = tgClaimReviewView(plan);
  assert.equal(v.theyGet, "5 GRAM");
  assert.equal(v.fee, "+0.025");
  assert.equal(v.reserve, "+0.05");
  assert.equal(v.placed, "5.05");
  assert.equal(v.placedPct, 20);
  assert.equal(v.youSend, "5.075 testnet GRAM + network fee");
  // placed + fee = total, exactly the plan's debit before network fees
  assert.equal(plan.placedNano + plan.feeNano, plan.totalNano);
});

test("DM redirect is payload-free and refuses blank/invalid/reserved", () => {
  assert.equal(tgClaimDmRedirect("@some_user"), "https://t.me/some_user");
  assert.equal(tgClaimDmRedirect(null), null);
  assert.equal(tgClaimDmRedirect(""), null);
  assert.equal(tgClaimDmRedirect("@ab"), null);
  assert.equal(tgClaimDmRedirect("@telegram"), null);
  assert.equal(tgClaimDmRedirect("@solportalwallet"), null);
  assert.equal(tgClaimDmRedirect("@x?text=secret"), null);
  assert.equal(tgClaimDmRedirect("@user#claim"), null);
  assert.ok(!tgClaimDmRedirect("@some_user")!.includes("?"));
  assert.ok(!tgClaimDmRedirect("@some_user")!.includes("#"));
});

test("sealed: WAITING/copy only confirmed, send only after copy + handle", () => {
  const base = { amountNano: parseGramAmount("1")!, handle: "@some_user" };
  assert.equal(tgClaimSealedView({ ...base, confirmed: false, copied: true }).stamp, "PENDING");
  assert.equal(tgClaimSealedView({ ...base, confirmed: false, copied: true }).copyEnabled, false);
  assert.equal(tgClaimSealedView({ ...base, confirmed: true, copied: false }).sendEnabled, false);
  assert.equal(tgClaimSealedView({ ...base, confirmed: true, copied: true }).sendEnabled, true);
  assert.equal(tgClaimSealedView({ amountNano: base.amountNano, handle: null, confirmed: true, copied: true }).sendEnabled, false);
  assert.equal(tgClaimSealedView({ ...base, confirmed: true, copied: true }).headline, "1 testnet GRAM sealed.");
});

test("page binds Send lock to clipboard + record lifecycle (review M1)", () => {
  const page = readFileSync(new URL("../../components/vela/ton-claim-gram-page.tsx", import.meta.url), "utf8");
  // Any other in-app copy re-locks Send; terminal outcomes clear the card.
  assert.ok(page.includes("setCopied(false); // clipboard is about to hold a different DM"));
  assert.ok(page.includes("clearSealedIf(rec.id)"));
  assert.ok(page.includes("sealedRef.current?.id !== id"));
  assert.ok(page.includes("copyGenRef.current === gen"));
  assert.ok(page.includes('label === "Claimed" || label === "Not sent"'));
  assert.ok(!page.includes("shown at seal"));
});
