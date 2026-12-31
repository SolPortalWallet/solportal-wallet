// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** PR2 adversarial: fee pin, signer vectors, store, recall cross-chain, scrub. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { ETH_CLAIM_FEE_WALLET, checkEthClaimFund, parseEth } from "@/lib/vela/eth-send";
import { encodeEthClaimFragment } from "@/lib/vela/eth-claim-link";
import { ethClaimEnvelopeAddress, signEthClaimFundingWithKey, signEthClaimSweepWithKey } from "@/lib/vela/mainnet-multichain";
import { addEthClaimRecord, readEthClaimState, validEthClaimRecord, type EthClaimRecord } from "@/lib/vela/eth-claim-store";
import {
  decryptEthRecallEntry, decryptRecallEntry, encryptEthRecallEntry,
  recallKeyMessage, validRecallEntry,
} from "@/lib/vela/claim-recall-index";
import { scrubSecrets } from "@/lib/vela/claim-scrub";

const NOW = 1_800_000_000_000;
const PRICES = [{ solPerUnit: 20, atMs: NOW }, { solPerUnit: 20.2, atMs: NOW }] as const;
const senderKey = new Uint8Array(32); senderKey[31] = 1;
const envelopeKey = new Uint8Array(32); envelopeKey[31] = 2;
const envelope = ethClaimEnvelopeAddress(envelopeKey);
const senderAddr = ethClaimEnvelopeAddress(senderKey);
const intent = (over: Record<string, unknown> = {}) => ({
  envelopeAddress: envelope, feeDestination: ETH_CLAIM_FEE_WALLET,
  amountWei: parseEth("0.01")!, reviewExpiresAtMs: NOW + 60_000, ...over,
}) as Parameters<typeof checkEthClaimFund>[0]["intent"];
const fund = (over: Record<string, unknown> = {}) => checkEthClaimFund({
  intent: intent(), senderAddress: senderAddr,
  maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n,
  prices: PRICES, nowMs: NOW, ...over,
} as Parameters<typeof checkEthClaimFund>[0]);
const signArgs = (over: Record<string, unknown> = {}) => ({
  intent: intent(), nonce: 5n, maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 100_000_000n, expectedFrom: senderAddr,
  prices: PRICES, nowMs: NOW, ...over,
}) as Parameters<typeof signEthClaimFundingWithKey>[1];

describe("ETH claim fee pin (PR2)", () => {
  it("pin is Joe's checksummed ETH Receive address; any other destination refuses", () => {
    assert.equal(ETH_CLAIM_FEE_WALLET, "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995");
    assert.equal(fund().ok, true);
    for (const feeDestination of [senderAddr, envelope, "0x000000000000000000000000000000000000dEaD"]) {
      assert.equal(fund({ intent: intent({ feeDestination }) }).ok, false, feeDestination);
    }
  });
  it("fee owner (sender == pin) can fund; fee-to-self for anyone else refuses", () => {
    assert.equal(fund({ senderAddress: ETH_CLAIM_FEE_WALLET }).ok, true);
    assert.equal(fund({ intent: intent({ feeDestination: senderAddr }) }).ok, false);
  });
  it("signer: fee leg to pin, envelope leg to envelope, distinct hashes, fee 0.5%", () => {
    const signed = signEthClaimFundingWithKey(senderKey, signArgs());
    assert.equal(signed.fee.to, ETH_CLAIM_FEE_WALLET);
    assert.equal(signed.envelope.to.toLowerCase(), envelope.toLowerCase());
    assert.notEqual(signed.fee.hash, signed.envelope.hash);
    assert.equal(signed.plan.feeWei, parseEth("0.01")! / 200n);
    assert.throws(() => signEthClaimFundingWithKey(senderKey, signArgs({ intent: intent({ feeDestination: senderAddr }) })));
    assert.throws(() => signEthClaimFundingWithKey(senderKey, signArgs({ expectedFrom: envelope })));
  });
  it("sweep signer refuses bad checksum and envelope destination; chunks over cap", () => {
    const sweep = (over: Record<string, unknown> = {}) => signEthClaimSweepWithKey(envelopeKey, {
      destination: ETH_CLAIM_FEE_WALLET, balanceWei: parseEth("0.09")!, nonce: 0n,
      maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n,
      nowMs: NOW, expiresAtMs: NOW + 60_000, ...over,
    } as Parameters<typeof signEthClaimSweepWithKey>[1]);
    const ok = sweep();
    assert.equal(ok.valueWei, parseEth("0.04"));
    assert.ok(ok.remainderWei > parseEth("0.04")!);
    assert.throws(() => sweep({ destination: ETH_CLAIM_FEE_WALLET.replace("7b9E", "7B9e") }));
    assert.throws(() => sweep({ destination: envelope }));
    assert.throws(() => sweep({ expiresAtMs: NOW - 1 }));
  });
});

function record(over: Partial<EthClaimRecord> = {}): EthClaimRecord {
  return {
    v: 1, id: envelope, chain: "ethereum", amountWei: parseEth("0.01")!.toString(),
    senderAddress: senderAddr, createdAt: 1_700_000_000_000,
    expiresAt: 1_700_000_000_000 + 7 * 86_400_000, funding: "pending", takenBack: false,
    secret: { kind: "device", blob: { iv: "AAAA", ct: "BBBB" } }, ...over,
  };
}
function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    dump: () => Object.fromEntries(map),
  };
}

describe("ETH claim store", () => {
  it("validates amounts, sender!=envelope, sealed-only secret", () => {
    assert.equal(validEthClaimRecord(record()), true);
    assert.equal(validEthClaimRecord(record({ amountWei: parseEth("0.0005")!.toString() })), false);
    assert.equal(validEthClaimRecord(record({ amountWei: parseEth("0.05")!.toString() })), false);
    assert.equal(validEthClaimRecord(record({ senderAddress: envelope })), false);
    assert.equal(validEthClaimRecord({ ...record(), secret: { kind: "plain", blob: { iv: "AAAA", ct: "BBBB" } } }), false);
  });
  it("corrupt top level preserved verbatim; duplicate id refused", () => {
    const corrupt = fakeStorage({ "solportal.eth-claim-links.v1": "{nope" });
    assert.equal(readEthClaimState(corrupt).kind, "corrupt");
    assert.throws(() => addEthClaimRecord(corrupt, record()));
    assert.equal(corrupt.dump()["solportal.eth-claim-links.v1"], "{nope");
    const store = fakeStorage();
    addEthClaimRecord(store, record());
    addEthClaimRecord(store, record({ funding: "confirmed" }));
    const state = readEthClaimState(store);
    assert.equal(state.kind === "corrupt" ? 0 : state.records.length, 1);
    assert.equal(state.kind === "corrupt" ? "" : state.records[0]!.funding, "confirmed");
  });
});

describe("ETH recall cross-chain", () => {
  it("round-trips ETH; Solana decrypt refuses ETH entry and vice versa binding", async () => {
    const kp = Keypair.generate();
    const sender = kp.publicKey.toBase58();
    const sign = (msg: string) => ed25519.sign(new TextEncoder().encode(msg), kp.secretKey.slice(0, 32));
    const fragment = encodeEthClaimFragment(envelopeKey);
    const { secret: _s, ...rest } = record();
    const entry = await encryptEthRecallEntry(sender, rest, fragment, sign(recallKeyMessage(sender)));
    assert.equal(entry.network, "ethereum");
    assert.ok(validRecallEntry(entry));
    assert.ok(!JSON.stringify(entry).includes(fragment));
    const back = await decryptEthRecallEntry(sender, entry, sign(recallKeyMessage(sender)));
    assert.equal(back.fragment, fragment);
    assert.equal(back.id, envelope);
    await assert.rejects(() => decryptRecallEntry(sender, entry, sign(recallKeyMessage(sender))));
    // Relabeling the entry as Solana breaks AAD + payload chain.
    await assert.rejects(() => decryptEthRecallEntry(sender, { ...entry, network: "mainnet" as never }, sign(recallKeyMessage(sender))));
    assert.equal(validRecallEntry({ ...entry, claimAddress: "not-an-address" }), false);
  });
});

describe("ETH claim scrub", () => {
  it("e1m fragment scrubbed bare and in URL", () => {
    const fragment = encodeEthClaimFragment(envelopeKey);
    assert.ok(!scrubSecrets(`https://app.solportalwallet.com/claim-eth#${fragment}`).includes(fragment));
    assert.ok(!scrubSecrets(`leaked ${fragment} here`).includes(fragment));
  });
});
