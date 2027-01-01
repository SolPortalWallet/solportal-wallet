// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BNB claim skin parity guard (2026-12-31): presentation only. Pins the
 * Solana-look hero/mail/ledger/presets/days/Seal/honesty/dispatch+restore
 * cards, the BNB envelope variant (never the SOL/ETH-stamp asset), and the
 * absence of dead request/code/door/advanced buttons. Signer/caps/fee/
 * fragment/recall/take-back logic is guarded by bnb-claim-pr2.test.ts.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BNB_CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/bnb-claim-envelope-asset";
import { BNB_CLAIM_OG_ENVELOPE_DATA_URL } from "@/lib/vela/bnb-claim-og-asset";
import { CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/claim-envelope-asset";
import { ETH_CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/eth-claim-envelope-asset";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const sender = read("../../components/vela/bnb-claim-sender.tsx");
const receiver = read("../../components/vela/bnb-claim-receiver-view.tsx");

describe("BNB claim skin parity", () => {
  it("hero/mail/ledger/presets/custom/days/Seal/honesty match the Solana look", () => {
    for (const needle of [
      'data-testid="bnb-claim-hero"',
      "SolPortal Dispatch · BNB Chain",
      "DM it to one person. Anyone with the link can claim it.",
      'data-testid="bnb-claim-envelope-photo"',
      "max-w-[248px]",
      '<LedgerRule left="Amount"',
      "From: SolPortal BNB Chain address",
      'const BNB_PRESETS = ["0.001", "0.005", "0.01"]',
      "grid grid-cols-4",
      "Custom",
      '<LedgerRule left="Take-back reminder" />',
      "grid grid-cols-3",
      "`${d} day${d === 1",
      "It never returns by itself",
      "`Seal ${amount.trim()} BNB`",
      "0.2 BNB + 0.5 SOL value cap",
      "0.5% fee on top",
      "Private DM only.",
      "0.001 BNB minimum",
      "Pays BNB on BNB Chain only. The address format matches Ethereum",
    ]) assert.ok(sender.includes(needle), `missing: ${needle}`);
  });

  it("dispatch + restore cards, real actions kept", () => {
    for (const needle of [
      "Your dispatches",
      'data-testid="bnb-claim-dispatches-empty"',
      '<ClaimEnvelope state="open"',
      "No dispatches yet",
      "Links you make show up here, on this device.",
      "Copy link",
      "Resume funding",
      "Take back",
      "Restore take-back",
      "Restore with my wallet",
      "Signing does not move money.",
      "Encrypted copy only — SolPortal cannot open it.",
    ]) assert.ok(sender.includes(needle), `missing: ${needle}`);
  });

  it("extra-proof parity surface is real; no dead advanced surface", () => {
    for (const needle of [
      'data-testid="bnb-claim-backup-code"',
      "Save your take-back code",
      "Show take-back code",
      'data-testid="bnb-claim-delivery-doors"',
      "Other ways to get your encrypted copy back",
      "· coming",
    ]) assert.ok(sender.includes(needle), `parity surface missing: ${needle}`);
    for (const banned of [
      "Request links",
      "Advanced: backup",
      "Review BNB claim link",
      "No BNB dispatches yet",
      "Restore BNB take-back with my wallet",
    ]) assert.ok(!sender.includes(banned), `dead/stale surface present: ${banned}`);
  });

  it("BNB envelope is its own variant, never the SOL/ETH-stamp asset", () => {
    assert.ok(sender.includes("BNB_CLAIM_ENVELOPE_DATA_URL"));
    assert.ok(!/(?<!BNB_)CLAIM_ENVELOPE_DATA_URL/.test(sender));
    assert.notEqual(BNB_CLAIM_ENVELOPE_DATA_URL, CLAIM_ENVELOPE_DATA_URL);
    assert.notEqual(BNB_CLAIM_ENVELOPE_DATA_URL, ETH_CLAIM_ENVELOPE_DATA_URL);
    const bytes = Buffer.from(BNB_CLAIM_ENVELOPE_DATA_URL.split(",")[1], "base64");
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      "b8f5b9d66d9d2046f2c3f2300e0f1d264d67d827889a0b94c0d294e55e460615",
    );
    assert.ok(!sender.includes("top-[5%] right-[4%]"), "DOM BNB stamp is gone, stamp is baked in");
    const ogBytes = Buffer.from(BNB_CLAIM_OG_ENVELOPE_DATA_URL.split(",")[1], "base64");
    assert.equal(createHash("sha256").update(ogBytes).digest("hex"),
      "f6a3b732a228092c2937b30ad8b5e69daf185bf720a3086a2911ce1d931f4549");
  });

  it("receiver explorer link pins bscscan.com, never the bnberscan lookalike", () => {
    // Security Reviewer Medium (PR #579): mirroring etherscan.io invented
    // bnberscan.io. The repo's pinned BNB explorer is bscscan.com
    // (mainnet-receive.tsx); a wallet must never send receivers to an
    // unverified explorer domain.
    assert.ok(receiver.includes("href={`https://bscscan.com/tx/${phase.hash}`}"));
    assert.ok(receiver.includes(">View on BscScan</a>"));
    assert.ok(!receiver.includes("bnberscan"), "unverified explorer domain present");
  });

  it("money logic call sites untouched by the skin", () => {
    for (const needle of [
      "prepareBnbClaimFund",
      "signAndSendBnbClaimFund",
      "sweepBnbEnvelope",
      "resumeBnbClaimFunding",
      "BNB_CLAIM_FEE_WALLET",
      "encodeBnbClaimFragment",
      "encryptBnbRecallEntry",
      "decryptBnbRecallEntry",
      "addBnbClaimRecord(localStorage, pending.record)",
    ]) assert.ok(sender.includes(needle), `logic call site gone: ${needle}`);
  });
});
