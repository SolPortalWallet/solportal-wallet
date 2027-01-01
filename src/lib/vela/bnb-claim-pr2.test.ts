// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** PR2 adversarial: fee pin, signer vectors, store, recall cross-chain, scrub. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { BNB_CLAIM_FEE_WALLET, ETH_CLAIM_FEE_WALLET, checkBnbClaimFund, parseBnb } from "@/lib/vela/eth-send";
import { encodeBnbClaimFragment } from "@/lib/vela/bnb-claim-link";
import { encodeEthClaimFragment } from "@/lib/vela/eth-claim-link";
import { bnbClaimEnvelopeAddress, signBnbClaimFundingWithKey, signBnbClaimSweepWithKey } from "@/lib/vela/mainnet-multichain";
import { addBnbClaimRecord, readBnbClaimState, validBnbClaimRecord, type BnbClaimRecord } from "@/lib/vela/bnb-claim-store";
import {
  decryptBnbRecallEntry, decryptEthRecallEntry, decryptRecallEntry, encryptBnbRecallEntry,
  recallKeyMessage, validRecallEntry,
} from "@/lib/vela/claim-recall-index";
import { scrubSecrets, CLAIM_FRAGMENT_GUARD_JS } from "@/lib/vela/claim-scrub";

const NOW = 1_800_000_000_000;
const PRICES = [{ solPerUnit: 4.6, atMs: NOW }, { solPerUnit: 4.65, atMs: NOW }] as const;
const senderKey = new Uint8Array(32); senderKey[31] = 1;
const envelopeKey = new Uint8Array(32); envelopeKey[31] = 2;
const envelope = bnbClaimEnvelopeAddress(envelopeKey);
const senderAddr = bnbClaimEnvelopeAddress(senderKey);
const FEE = 1_000_000_000n; // 1 gwei, priority == maxFee (BSC model)
const intent = (over: Record<string, unknown> = {}) => ({
  envelopeAddress: envelope, feeDestination: BNB_CLAIM_FEE_WALLET,
  amountWei: parseBnb("0.01")!, reviewExpiresAtMs: NOW + 60_000, ...over,
}) as Parameters<typeof checkBnbClaimFund>[0]["intent"];
const fund = (over: Record<string, unknown> = {}) => checkBnbClaimFund({
  intent: intent(), senderAddress: senderAddr,
  maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
  prices: PRICES, nowMs: NOW, ...over,
} as Parameters<typeof checkBnbClaimFund>[0]);
const signArgs = (over: Record<string, unknown> = {}) => ({
  intent: intent(), nonce: 5n, maxFeePerGas: FEE,
  maxPriorityFeePerGas: FEE, expectedFrom: senderAddr,
  prices: PRICES, nowMs: NOW, ...over,
}) as Parameters<typeof signBnbClaimFundingWithKey>[1];

describe("BNB claim fee pin (PR2)", () => {
  it("pin is the same address Joe confirmed for ETH; any other destination refuses", () => {
    assert.equal(BNB_CLAIM_FEE_WALLET, "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995");
    assert.equal(BNB_CLAIM_FEE_WALLET, ETH_CLAIM_FEE_WALLET);
    assert.equal(fund().ok, true);
    for (const feeDestination of [senderAddr, envelope, "0x000000000000000000000000000000000000dEaD"]) {
      assert.equal(fund({ intent: intent({ feeDestination }) }).ok, false, feeDestination);
    }
  });
  it("fee owner (sender == pin) can fund and SIGN; fee-to-self for anyone else refuses", () => {
    assert.equal(fund({ senderAddress: BNB_CLAIM_FEE_WALLET }).ok, true);
    assert.throws(() => signBnbClaimFundingWithKey(senderKey, signArgs({ intent: intent({ feeDestination: senderAddr }) })));
  });
  it("signer: fee leg nonce N to pin, envelope leg N+1, chain 56 bytes, fee 0.5%", () => {
    const signed = signBnbClaimFundingWithKey(senderKey, signArgs());
    assert.equal(signed.fee.to, BNB_CLAIM_FEE_WALLET);
    assert.equal(signed.envelope.to.toLowerCase(), envelope.toLowerCase());
    assert.notEqual(signed.fee.hash, signed.envelope.hash);
    assert.equal(signed.plan.feeWei, parseBnb("0.01")! / 200n);
    // Typed tx payload starts 0x02 + RLP list; chainId 56 (0x38) is the
    // first field after the list header in both legs.
    assert.ok(signed.fee.rawTx.startsWith("0x02"));
    assert.ok(signed.envelope.rawTx.startsWith("0x02"));
    assert.throws(() => signBnbClaimFundingWithKey(senderKey, signArgs({ expectedFrom: envelope })));
    // BSC fee model: priority must equal maxFee and clear the floor.
    assert.throws(() => signBnbClaimFundingWithKey(senderKey, signArgs({ maxPriorityFeePerGas: 100_000_000n })));
    assert.throws(() => signBnbClaimFundingWithKey(senderKey, signArgs({ maxFeePerGas: 10_000_000n, maxPriorityFeePerGas: 10_000_000n })));
  });
  it("caps: unit cap, value cap and total-debit lower-wins refuse", () => {
    assert.equal(fund({ intent: intent({ amountWei: parseBnb("0.21")! }) }).ok, false);
    assert.equal(fund({ intent: intent({ amountWei: parseBnb("0.0009")! }) }).ok, false);
    // 0.2 BNB at 4.65 SOL/BNB = 0.93 SOL value: over the 0.5 SOL cap.
    assert.equal(fund({ intent: intent({ amountWei: parseBnb("0.2")! }) }).ok, false);
    // Stale price refuses.
    assert.equal(fund({ prices: [{ solPerUnit: 4.6, atMs: NOW - 600_000 }, PRICES[1]] }).ok, false);
  });
  it("sweep signer refuses bad checksum and envelope destination; chunks at 0.2", () => {
    const sweep = (over: Record<string, unknown> = {}) => signBnbClaimSweepWithKey(envelopeKey, {
      destination: BNB_CLAIM_FEE_WALLET, balanceWei: parseBnb("0.45")!, nonce: 0n,
      maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
      nowMs: NOW, expiresAtMs: NOW + 60_000, ...over,
    } as Parameters<typeof signBnbClaimSweepWithKey>[1]);
    const ok = sweep();
    assert.equal(ok.valueWei, parseBnb("0.2"));
    assert.ok(ok.remainderWei > parseBnb("0.2")!);
    assert.throws(() => sweep({ destination: BNB_CLAIM_FEE_WALLET.replace("7b9E", "7B9e") }));
    assert.throws(() => sweep({ destination: envelope }));
    assert.throws(() => sweep({ expiresAtMs: NOW - 1 }));
    assert.throws(() => sweep({ maxPriorityFeePerGas: 100_000_000n }));
  });
});

function record(over: Partial<BnbClaimRecord> = {}): BnbClaimRecord {
  return {
    v: 1, id: envelope, chain: "bnb-chain", amountWei: parseBnb("0.01")!.toString(),
    senderAddress: senderAddr, createdAt: 1_700_000_000_000,
    expiresAt: 1_700_000_000_000 + 7 * 86_400_000, funding: "pending", takenBack: false,
    secret: { kind: "sealed", blob: { iv: "AAAA", ct: "BBBB" } }, ...over,
  } as BnbClaimRecord;
}
function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    dump: () => Object.fromEntries(map),
  };
}

describe("BNB claim store", () => {
  it("validates amounts, sender!=envelope, sealed-only secret", () => {
    assert.equal(validBnbClaimRecord(record()), true);
    assert.equal(validBnbClaimRecord(record({ amountWei: parseBnb("0.0005")!.toString() })), false);
    assert.equal(validBnbClaimRecord(record({ amountWei: parseBnb("0.21")!.toString() })), false);
    assert.equal(validBnbClaimRecord(record({ senderAddress: envelope })), false);
    assert.equal(validBnbClaimRecord({ ...record(), secret: { kind: "plain", blob: { iv: "AAAA", ct: "BBBB" } } }), false);
  });
  it("corrupt top level preserved verbatim; duplicate id updates in place", () => {
    const corrupt = fakeStorage({ "solportal.bnb-claim-links.v1": "{nope" });
    assert.equal(readBnbClaimState(corrupt).kind, "corrupt");
    assert.throws(() => addBnbClaimRecord(corrupt, record()));
    assert.equal(corrupt.dump()["solportal.bnb-claim-links.v1"], "{nope");
    const store = fakeStorage();
    addBnbClaimRecord(store, record());
    addBnbClaimRecord(store, record({ funding: "confirmed" }));
    const state = readBnbClaimState(store);
    assert.equal(state.kind === "corrupt" ? 0 : state.records.length, 1);
    assert.equal(state.kind === "corrupt" ? "" : state.records[0]!.funding, "confirmed");
  });
});

describe("BNB recall cross-chain", () => {
  it("round-trips BNB; Solana and ETH decrypt refuse the BNB entry", async () => {
    const kp = Keypair.generate();
    const sender = kp.publicKey.toBase58();
    const sign = (msg: string) => ed25519.sign(new TextEncoder().encode(msg), kp.secretKey.slice(0, 32));
    const fragment = encodeBnbClaimFragment(envelopeKey);
    const { secret: _s, ...rest } = record();
    const entry = await encryptBnbRecallEntry(sender, rest, fragment, sign(recallKeyMessage(sender)));
    assert.equal(entry.network, "bnb-chain");
    assert.ok(validRecallEntry(entry));
    assert.ok(!JSON.stringify(entry).includes(fragment));
    const back = await decryptBnbRecallEntry(sender, entry, sign(recallKeyMessage(sender)));
    assert.equal(back.fragment, fragment);
    assert.equal(back.id, envelope);
    await assert.rejects(() => decryptRecallEntry(sender, entry, sign(recallKeyMessage(sender))));
    await assert.rejects(() => decryptEthRecallEntry(sender, entry, sign(recallKeyMessage(sender))));
    // Relabeling breaks AAD + payload chain both ways.
    await assert.rejects(() => decryptBnbRecallEntry(sender, { ...entry, network: "ethereum" as never }, sign(recallKeyMessage(sender))));
    await assert.rejects(() => decryptBnbRecallEntry(sender, { ...entry, network: "mainnet" as never }, sign(recallKeyMessage(sender))));
    assert.equal(validRecallEntry({ ...entry, claimAddress: "not-an-address" }), false);
    // An ETH fragment can never be saved as a BNB recall entry.
    await assert.rejects(() => encryptBnbRecallEntry(sender, rest, encodeEthClaimFragment(envelopeKey), sign(recallKeyMessage(sender))));
  });
});

describe("BNB claim scrub", () => {
  it("b1m fragment scrubbed bare and in URL; head guard covers /claim-bnb", () => {
    const fragment = encodeBnbClaimFragment(envelopeKey);
    assert.ok(!scrubSecrets(`https://app.solportalwallet.com/claim-bnb#${fragment}`).includes(fragment));
    assert.ok(!scrubSecrets(`leaked ${fragment} here`).includes(fragment));
    assert.ok(CLAIM_FRAGMENT_GUARD_JS.includes("claim-bnb"));
  });
});
