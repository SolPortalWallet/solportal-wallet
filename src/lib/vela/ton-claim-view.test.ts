// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { planTonClaimFunding } from "./ton-claim-link.ts";
import { parseGramAmount } from "./ton-claim-sender.ts";
import { tgClaimAmountState, tgClaimCopyLabel, tgClaimDispatchView, tgClaimDmRedirect, tgClaimReviewView, tgClaimSealedView, tgClaimSenderView } from "./ton-claim-view.ts";

const SENDER = "0QDB0QRydaKliXRALz8h1kKA3Ghu0RVfp--ExBpPq0HWyHWm";

test("amount states: none, .1 parses to ok, min and cap edges", () => {
  assert.equal(tgClaimAmountState(null), "none");
  assert.equal(tgClaimAmountState(parseGramAmount(".1")), "ok");
  assert.equal(tgClaimAmountState(parseGramAmount("0.09")), "too-small");
  assert.equal(tgClaimAmountState(parseGramAmount("9.95")), "ok");
  assert.equal(tgClaimAmountState(parseGramAmount("9.950000001")), "over-cap");
  assert.equal(tgClaimAmountState(parseGramAmount("24.96")), "over-cap");
  assert.equal(tgClaimAmountState(parseGramAmount("25")), "over-cap");
});

test("sender math: they get full, fee+reserve on top, network never faked exact", () => {
  const v = tgClaimSenderView(parseGramAmount("5"), true);
  assert.equal(v.mathLine, "They get 5 · You send 5.075 GRAM + network fee");
  assert.equal(v.ctaLabel, "Review 5 GRAM");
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
  assert.equal(v.placedPct, 50);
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
  assert.equal(tgClaimDmRedirect("@solportalwallet", "some_one"), null);
  assert.equal(tgClaimDmRedirect("@solportalwallet", "solportalwallet"), "https://t.me/solportalwallet");
  assert.equal(tgClaimDmRedirect("@support", "solportalwallet"), null);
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
  assert.equal(tgClaimSealedView({ ...base, confirmed: true, copied: true }).headline, "1 GRAM sealed.");
});

test("page binds Send lock to clipboard + record lifecycle (review M1)", () => {
  const page = readFileSync(new URL("../../components/vela/ton-claim-gram-page.tsx", import.meta.url), "utf8");
  // Any other in-app copy re-locks Send; terminal outcomes clear the card.
  assert.ok(page.includes('setCopyState("idle"); // clipboard is about to hold a different DM'));
  assert.ok(page.includes("clearSealedIf(rec.id)"));
  assert.ok(page.includes("sealedRef.current?.id !== id"));
  assert.ok(page.includes("copyGenRef.current === gen"));
  assert.ok(page.includes('label === "Claimed" || label === "Not sent"'));
  assert.ok(!page.includes("shown at seal"));
});

test("copy label: on-button feedback, repeatable, never faked before confirm", () => {
  assert.equal(tgClaimCopyLabel("idle", true), "1 · Copy DM");
  assert.equal(tgClaimCopyLabel("copied", true), "Copied ✓ — tap to copy again");
  assert.equal(tgClaimCopyLabel("failed", true), "Copy failed — tap again");
  // Unconfirmed funding never shows copied/failed, whatever state says.
  for (const st of ["idle", "copied", "failed"] as const)
    assert.equal(tgClaimCopyLabel(st, false), "1 · Copy DM");
  const base = { amountNano: parseGramAmount("1")!, handle: "@some_user", confirmed: true };
  assert.equal(tgClaimSealedView({ ...base, copied: true, copyState: "copied" }).copyLabel, "Copied ✓ — tap to copy again");
  assert.equal(tgClaimSealedView({ ...base, copied: false, copyState: "failed" }).copyLabel, "Copy failed — tap again");
  assert.equal(tgClaimSealedView({ ...base, copied: false, copyState: "failed" }).sendEnabled, false);
  // Copy stays enabled in every state once confirmed — tap again re-copies.
  for (const st of ["idle", "copied", "failed"] as const)
    assert.equal(tgClaimSealedView({ ...base, copied: st === "copied", copyState: st }).copyEnabled, true);
});

test("page: stale copy failure cannot re-lock Send or overwrite label", () => {
  const page = readFileSync(new URL("../../components/vela/ton-claim-gram-page.tsx", import.meta.url), "utf8");
  assert.ok(page.includes('else if (!ok && copyGenRef.current === gen) { setCopyState("failed")'));
  assert.ok(page.includes("{sealedView.copyLabel}"));
  // Every clipboard-ownership change resets the label to idle.
  assert.ok((page.match(/setCopyState\("idle"\)/g) ?? []).length >= 5);
  // Bearer link still never rendered as text.
  assert.ok(!page.includes("{sealed.url}"));
});

test("dispatch rows: terminal hides Copy/Take back, live row shows both with Copied feedback", () => {
  const live = { funding: "confirmed" as const, takenBack: false };
  assert.deepEqual(tgClaimDispatchView(live, "Waiting"), { label: "Waiting", terminal: false, showCopy: true, showTakeBack: true, copyLabel: "Copy DM again" });
  assert.equal(tgClaimDispatchView(live, "Waiting", "copied").copyLabel, "Copied \u2713 \u2014 tap to copy again");
  assert.equal(tgClaimDispatchView(live, "Waiting", "failed").copyLabel, "Copy failed \u2014 tap again");
  for (const st of ["Claimed", "Taken back", "Not sent"] as const) {
    const row = tgClaimDispatchView(live, st, "copied");
    assert.equal(row.terminal, true, st); assert.equal(row.showCopy, false, st); assert.equal(row.showTakeBack, false, st);
  }
  // Stored terminal facts win even before any refresh status arrives.
  assert.equal(tgClaimDispatchView({ funding: "confirmed", takenBack: true }, undefined).terminal, true);
  assert.equal(tgClaimDispatchView({ funding: "failed", takenBack: false }, undefined).label, "Not sent");
  // Stale refresh status never resurrects a stored terminal row.
  for (const stale of ["Waiting", "Check failed"] as const) {
    assert.equal(tgClaimDispatchView({ funding: "confirmed", takenBack: true }, stale).terminal, true, stale);
    assert.equal(tgClaimDispatchView({ funding: "confirmed", takenBack: true }, stale).showCopy, false, stale);
    assert.equal(tgClaimDispatchView({ funding: "failed", takenBack: false }, stale).terminal, true, stale);
  }
  assert.equal(tgClaimDispatchView({ funding: "pending", takenBack: false }, undefined).showCopy, false);
  // Check failed is not terminal: copy/take-back stay available.
  assert.equal(tgClaimDispatchView(live, "Check failed").showCopy, true);
  const page = readFileSync(new URL("../../components/vela/ton-claim-gram-page.tsx", import.meta.url), "utf8");
  assert.ok(page.includes("tgClaimDispatchView(rec, statuses[rec.id]).terminal"), "copyAgain refuses terminal");
  assert.ok(page.includes("autoRefreshedRef"), "auto-refresh on open");
  assert.ok(page.includes("void refreshStatuses(records)"), "auto-refresh flips claimed without tap");
  assert.ok(page.includes('setDispatchCopy({ [rec.id]: "copied" })'), "dispatch button shows Copied itself");
});
