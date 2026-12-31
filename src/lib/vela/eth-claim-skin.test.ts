// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * ETH claim skin parity guard (2026-12-31): presentation only. Pins the
 * Solana-look hero/mail/ledger/presets/days/Seal/honesty/dispatch+restore
 * cards, the ETH envelope variant (never the SOL-stamp asset), and the
 * absence of dead request/code/door/advanced buttons. Signer/caps/fee/
 * fragment/recall/take-back logic is guarded by eth-claim-pr2.test.ts.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ETH_CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/eth-claim-envelope-asset";
import { ETH_CLAIM_OG_ENVELOPE_DATA_URL } from "@/lib/vela/eth-claim-og-asset";
import { CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/claim-envelope-asset";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const sender = read("../../components/vela/eth-claim-sender.tsx");

describe("ETH claim skin parity", () => {
  it("hero/mail/ledger/presets/custom/days/Seal/honesty match the Solana look", () => {
    for (const needle of [
      'data-testid="eth-claim-hero"',
      "SolPortal Dispatch · Ethereum",
      "DM it to one person. Anyone with the link can claim it.",
      'data-testid="eth-claim-envelope-photo"',
      "max-w-[248px]",
      '<LedgerRule left="Amount"',
      "From: SolPortal Ethereum address",
      'const ETH_PRESETS = ["0.001", "0.005", "0.01"]',
      "grid grid-cols-4",
      "Custom",
      '<LedgerRule left="Take-back reminder" />',
      "grid grid-cols-3",
      "`${d} day${d === 1",
      "It never returns by itself",
      "`Seal ${amount.trim()} ETH`",
      "0.04 ETH + 0.5 SOL value cap",
      "0.5% fee on top",
      "Private DM only.",
      "0.001 ETH minimum",
    ]) assert.ok(sender.includes(needle), `missing: ${needle}`);
  });

  it("dispatch + restore cards, real actions kept", () => {
    for (const needle of [
      "Your dispatches",
      'data-testid="eth-claim-dispatches-empty"',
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
      'data-testid="eth-claim-backup-code"',
      "Save your take-back code",
      "Show take-back code",
      'data-testid="eth-claim-delivery-doors"',
      "Other ways to get your encrypted copy back",
      "· coming",
    ]) assert.ok(sender.includes(needle), `parity surface missing: ${needle}`);
    for (const banned of [
      "Request links",
      "Advanced: backup",
      "Review ETH claim link",
      "No ETH dispatches yet",
      "Restore ETH take-back with my wallet",
    ]) assert.ok(!sender.includes(banned), `dead/stale surface present: ${banned}`);
  });

  it("ETH envelope is its own variant, never the SOL-stamp asset", () => {
    assert.ok(sender.includes("ETH_CLAIM_ENVELOPE_DATA_URL"));
    assert.ok(!/(?<!ETH_)CLAIM_ENVELOPE_DATA_URL/.test(sender));
    assert.notEqual(ETH_CLAIM_ENVELOPE_DATA_URL, CLAIM_ENVELOPE_DATA_URL);
    const bytes = Buffer.from(ETH_CLAIM_ENVELOPE_DATA_URL.split(",")[1], "base64");
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      "a6562929019577357e1499520a71e2abe398a471f396567cee8d81541b2cb0e7",
    );
    assert.ok(!sender.includes("top-[5%] right-[4%]"), "DOM ETH stamp is gone, stamp is baked in");
    const ogBytes = Buffer.from(ETH_CLAIM_OG_ENVELOPE_DATA_URL.split(",")[1], "base64");
    assert.equal(createHash("sha256").update(ogBytes).digest("hex"),
      "d5c7c740f768a6b890d48f667e55a8b18f03d2ea5bebd0b39599946da1749d33");
  });

  it("money logic call sites untouched by the skin", () => {
    for (const needle of [
      "prepareEthClaimFund",
      "signAndSendEthClaimFund",
      "sweepEthEnvelope",
      "resumeEthClaimFunding",
      "ETH_CLAIM_FEE_WALLET",
      "encodeEthClaimFragment",
      "encryptEthRecallEntry",
      "decryptEthRecallEntry",
      "addEthClaimRecord(localStorage, pending.record)",
    ]) assert.ok(sender.includes(needle), `logic call site gone: ${needle}`);
  });
});
