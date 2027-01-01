// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** PR2 adversarial: signer byte recheck, sweep, store, recall, scrub, relay, skin. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  btcSighashPreimage, bytesToHex, parseBtcClaimFundingRawTx, parseBtcClaimSweepRawTx,
  parseBtcRawTx, p2wpkhScript, p2wpkhScriptCode, serializeBtcTx, type BtcTxPlan, type BtcUtxo,
} from "@/lib/vela/btc-send";
import { encodeBtcClaimFragment } from "@/lib/vela/btc-claim-link";
import {
  btcClaimEnvelopeAddress, deriveMultichainAddresses, signBtcClaimFundingFromPhrase,
  signBtcClaimSweepWithKey, signBtcTransferFromPhrase,
} from "@/lib/vela/mainnet-multichain";
import {
  addBtcClaimRecord, addBtcClaimRecordsBatch, readBtcClaimState, validBtcClaimRecord,
  type BtcClaimRecord,
} from "@/lib/vela/btc-claim-store";
import {
  decryptBnbRecallEntry, decryptBtcRecallEntry, decryptEthRecallEntry, decryptRecallEntry,
  encryptBtcRecallEntry, recallKeyMessage, validRecallEntry,
} from "@/lib/vela/claim-recall-index";
import { scrubSecrets, CLAIM_FRAGMENT_GUARD_JS } from "@/lib/vela/claim-scrub";
import { handleBtcSend } from "@/lib/vela/btc-send.server";
import { BTC_CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/btc-claim-envelope-asset";
import { BTC_CLAIM_OG_ENVELOPE_DATA_URL } from "@/lib/vela/btc-claim-og-asset";

const PHRASE = `${"abandon ".repeat(11)}about`;
const NOW = 1_800_000_000_000;
const PRICES = [{ solPerUnit: 800, atMs: NOW }, { solPerUnit: 800, atMs: NOW }] as const;
const addresses = deriveMultichainAddresses(PHRASE);
const envelopeKey = new Uint8Array(32); envelopeKey[31] = 2;
const envelope = btcClaimEnvelopeAddress(envelopeKey);
const DEST = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";

// Two own inputs (external + change) so both owner keys must sign.
const inputs: BtcUtxo[] = [
  { txid: "11".repeat(32), vout: 0, valueSats: 6_000n, confirmed: true, owner: "external" },
  { txid: "22".repeat(32), vout: 1, valueSats: 6_000n, confirmed: true, owner: "change" },
];
// amount 5,000 + reserve ceil(10*130*1.5)=1,950 -> envelope 6,950;
// 2-in/2-out vsize 209 at 10 sat/vB -> fee 2,090, change 2,960.
const fundArgs = (over: Record<string, unknown> = {}) => ({
  intent: { envelopeAddress: envelope, amountSats: 5_000n, reviewExpiresAtMs: NOW + 60_000 },
  inputs, feeSats: 2_090n, changeSats: 2_960n, feeRateSatVb: 10,
  expectedFrom: addresses.btc, expectedChange: addresses.btcChange,
  prices: PRICES, nowMs: NOW, ...over,
}) as Parameters<typeof signBtcClaimFundingFromPhrase>[1];

describe("BTC claim funding signer (PR2)", () => {
  it("signs one fee-free funding tx; envelope=amount+reserve, change to own change, both owner keys", () => {
    const signed = signBtcClaimFundingFromPhrase(PHRASE, fundArgs());
    assert.equal(signed.envelopeAddress, envelope);
    assert.equal(signed.plan.reserveSats, 1_950n);
    assert.equal(signed.plan.envelopeValueSats, 6_950n);
    assert.ok(parseBtcClaimFundingRawTx(signed.rawTx));
    const parsed = parseBtcRawTx(Uint8Array.from(Buffer.from(signed.rawTx, "hex")))!;
    assert.equal(parsed.outputs.length, 2, "no fee output");
    assert.equal(parsed.outputs[0]!.valueSats, 6_950n);
    assert.equal(bytesToHex(parsed.outputs[0]!.script), bytesToHex(p2wpkhScript(envelope)!));
    assert.equal(parsed.outputs[1]!.valueSats, 2_960n);
    assert.equal(bytesToHex(parsed.outputs[1]!.script), bytesToHex(p2wpkhScript(addresses.btcChange)!));
    // Inputs - outputs == exact miner fee (byte recheck, PR1 Low).
    assert.equal(12_000n - parsed.outputs.reduce((n, o) => n + o.valueSats, 0n), 2_090n);
    // Each witness verifies against its OWNER scriptCode/pubkey.
    const plan: BtcTxPlan = { inputs, outputs: signed.plan.outputs };
    parsed.witnesses.forEach(([sig, pub], i) => {
      const owner = inputs[i]!.owner === "change" ? addresses.btcChange : addresses.btc;
      const digest = sha256(sha256(btcSighashPreimage(plan, i, p2wpkhScriptCode(p2wpkhScript(owner)!))));
      assert.equal(secp256k1.verify(sig.subarray(0, -1), digest, pub, { prehash: false, format: "der" }), true, `input ${i}`);
    });
    assert.notEqual(bytesToHex(parsed.witnesses[0]![1]), bytesToHex(parsed.witnesses[1]![1]));
    // Deterministic: rebroadcast-identical recovery signs the same bytes.
    assert.equal(signBtcClaimFundingFromPhrase(PHRASE, fundArgs()).rawTx, signed.rawTx);
  });
  it("refuses mutated fee/change/owner/inputs, caps, stale price, self-envelope", () => {
    assert.throws(() => signBtcClaimFundingFromPhrase(PHRASE, fundArgs({ feeSats: 2_091n })), /changed since review/);
    assert.throws(() => signBtcClaimFundingFromPhrase(PHRASE, fundArgs({ changeSats: 2_959n })), /changed since review/);
    // Owner labels are bound by the two-operator UTXO read (address ->
    // coins) in mainnet; the signer binds each witness to its labeled
    // owner key, so a mislabeled input signs an invalid-on-chain tx
    // and can never move funds to a wrong destination.
    assert.throws(() => signBtcClaimFundingFromPhrase(PHRASE, fundArgs({
      inputs: [{ ...inputs[0]!, confirmed: false }, inputs[1]!],
    })));
    assert.throws(() => signBtcClaimFundingFromPhrase(PHRASE, fundArgs({
      inputs: [inputs[0]!, inputs[0]!],
    })));
    assert.throws(() => signBtcClaimFundingFromPhrase(PHRASE, fundArgs({
      intent: { envelopeAddress: addresses.btc, amountSats: 5_000n, reviewExpiresAtMs: NOW + 60_000 },
    })), /must all differ/);
    assert.throws(() => signBtcClaimFundingFromPhrase(PHRASE, fundArgs({
      intent: { envelopeAddress: envelope, amountSats: 4_999n, reviewExpiresAtMs: NOW + 60_000 },
    })), /Minimum/);
    assert.throws(() => signBtcClaimFundingFromPhrase(PHRASE, fundArgs({
      prices: [{ solPerUnit: 800, atMs: NOW - 121_000 }, PRICES[1]],
    })), /stale/i);
    // Value cap: 0.002 BTC envelope at 800 SOL/BTC is way over 0.5 SOL.
    assert.throws(() => signBtcClaimFundingFromPhrase(PHRASE, fundArgs({
      intent: { envelopeAddress: envelope, amountSats: 200_000n, reviewExpiresAtMs: NOW + 60_000 },
      inputs: [{ txid: "33".repeat(32), vout: 0, valueSats: 500_000n, confirmed: true, owner: "external" }],
    })));
    assert.throws(() => signBtcClaimFundingFromPhrase(PHRASE, fundArgs({ expectedFrom: addresses.btcChange })), /isn't the Bitcoin sender/);
  });
  it("plain BTC send now signs change inputs with the change key (regression)", () => {
    const signed = signBtcTransferFromPhrase(PHRASE, {
      destination: DEST, amountSats: 5_000n,
      inputs: [{ txid: "44".repeat(32), vout: 0, valueSats: 50_000n, confirmed: true, owner: "change" }],
      feeSats: 1_410n, changeSats: 43_590n, feeRateSatVb: 10,
      expectedFrom: addresses.btc, expectedChange: addresses.btcChange,
      prices: PRICES, nowMs: NOW, expiresAtMs: NOW + 60_000,
    });
    const parsed = parseBtcRawTx(Uint8Array.from(Buffer.from(signed.rawTx, "hex")))!;
    const plan: BtcTxPlan = {
      inputs: [{ txid: "44".repeat(32), vout: 0, valueSats: 50_000n, confirmed: true, owner: "change" }],
      outputs: [
        { valueSats: 5_000n, script: p2wpkhScript(DEST)! },
        { valueSats: 43_590n, script: p2wpkhScript(addresses.btcChange)! },
      ],
    };
    const digest = sha256(sha256(btcSighashPreimage(plan, 0, p2wpkhScriptCode(p2wpkhScript(addresses.btcChange)!))));
    const [sig, pub] = parsed.witnesses[0]!;
    assert.equal(secp256k1.verify(sig.subarray(0, -1), digest, pub, { prehash: false, format: "der" }), true);
  });
});

describe("BTC claim sweep signer (PR2)", () => {
  const utxos: BtcUtxo[] = [{ txid: "55".repeat(32), vout: 0, valueSats: 6_950n, confirmed: true }];
  const sweep = (over: Record<string, unknown> = {}) => signBtcClaimSweepWithKey(envelopeKey, {
    destination: DEST, utxos, feeRateSatVb: 10,
    nowMs: NOW, expiresAtMs: NOW + 60_000, ...over,
  } as Parameters<typeof signBtcClaimSweepWithKey>[1]);
  it("sweeps confirmed envelope minus exact miner fee, single output", () => {
    const signed = sweep();
    assert.equal(signed.from, envelope);
    assert.equal(signed.plan.feeSats, 1_100n); // 110 vB at 10 sat/vB
    assert.equal(signed.plan.outputSats, 5_850n);
    assert.ok(parseBtcClaimSweepRawTx(signed.rawTx));
    const parsed = parseBtcRawTx(Uint8Array.from(Buffer.from(signed.rawTx, "hex")))!;
    assert.equal(parsed.outputs.length, 1);
    assert.equal(6_950n - parsed.outputs[0]!.valueSats, signed.plan.feeSats);
  });
  it("refuses unconfirmed (sealing), self, testnet, wrong-network, expired", () => {
    assert.throws(() => sweep({ utxos: [{ ...utxos[0]!, confirmed: false }] }), /Sealing/);
    assert.throws(() => sweep({ destination: envelope }), /own/);
    assert.throws(() => sweep({ destination: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kg3g4ty" }), /testnet/);
    assert.throws(() => sweep({ destination: "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995" }), /isn't a valid Bitcoin/);
    assert.throws(() => sweep({ expiresAtMs: NOW - 1 }), /expired/);
    assert.throws(() => sweep({ feeRateSatVb: 151 }), /ceiling/);
  });
});

describe("BTC claim store + recall + scrub (PR2)", () => {
  const secret = { kind: "device", blob: { iv: "aXY=", ct: "Y3Q=" } } as const;
  const record = (over: Record<string, unknown> = {}): BtcClaimRecord => ({
    v: 1, id: envelope, chain: "bitcoin", amountSats: "5000",
    senderAddress: addresses.btc, createdAt: NOW, expiresAt: NOW + 7 * 86_400_000,
    funding: "broadcast", takenBack: false, secret, ...over,
  } as BtcClaimRecord);
  it("store validates bounds/chain/secret and batch-skips duplicates", () => {
    assert.equal(validBtcClaimRecord(record()), true);
    assert.equal(validBtcClaimRecord(record({ amountSats: "4999" })), false);
    assert.equal(validBtcClaimRecord(record({ amountSats: "200001" })), false);
    assert.equal(validBtcClaimRecord(record({ chain: "bnb-chain" })), false);
    assert.equal(validBtcClaimRecord(record({ senderAddress: envelope })), false);
    assert.equal(validBtcClaimRecord(record({ funding: "confirmed", fundingRaw: "zz" })), false);
    const kv = new Map<string, string>();
    const store = { getItem: (k: string) => kv.get(k) ?? null, setItem: (k: string, v: string) => void kv.set(k, v) };
    addBtcClaimRecord(store, record());
    assert.equal(addBtcClaimRecordsBatch(store, [record()]), 0);
    assert.equal(readBtcClaimState(store).kind, "ok");
  });
  it("recall entry is bitcoin-tagged; other chains' decryptors refuse it", async () => {
    const kp = Keypair.generate();
    const sender = kp.publicKey.toBase58();
    const sig = ed25519.sign(new TextEncoder().encode(recallKeyMessage(sender)), kp.secretKey.slice(0, 32));
    const { secret: _s, ...rest } = record();
    const entry = await encryptBtcRecallEntry(sender, rest, encodeBtcClaimFragment(envelopeKey), sig);
    assert.equal(entry.network, "bitcoin");
    assert.equal(validRecallEntry(entry), true);
    const payload = await decryptBtcRecallEntry(sender, entry, sig);
    assert.equal(payload.id, envelope);
    await assert.rejects(() => decryptEthRecallEntry(sender, entry, sig));
    await assert.rejects(() => decryptBnbRecallEntry(sender, entry, sig));
    await assert.rejects(() => decryptRecallEntry(sender, entry, sig));
    assert.equal(validRecallEntry({ ...entry, claimAddress: "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995" }), false);
  });
  it("scrub covers x1m payloads and the /claim-btc head guard", () => {
    const fragment = encodeBtcClaimFragment(envelopeKey);
    assert.ok(!scrubSecrets(`see https://app.solportalwallet.com/claim-btc#${fragment} ok`).includes(fragment));
    assert.ok(!scrubSecrets(`bare ${fragment} here`).includes(fragment));
    assert.match(CLAIM_FRAGMENT_GUARD_JS, /claim-btc/);
  });
});

describe("BTC claim relay wiring (PR2)", () => {
  const req = (body: unknown) => new Request("https://app.solportalwallet.com/api/btc-send", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });
  it("funding and sweep shapes broadcast; OP_RETURN / third output refuse", async () => {
    const signedFund = signBtcClaimFundingFromPhrase(PHRASE, fundArgs());
    const signedSweep = signBtcClaimSweepWithKey(envelopeKey, {
      destination: DEST,
      utxos: [{ txid: "55".repeat(32), vout: 0, valueSats: 6_950n, confirmed: true }],
      feeRateSatVb: 10, nowMs: NOW, expiresAtMs: NOW + 60_000,
    });
    let calls = 0;
    const fetchMock = (async () => { calls++; return new Response("66".repeat(32)); }) as typeof fetch;
    for (const rawTx of [signedFund.rawTx, signedSweep.rawTx]) {
      const res = await handleBtcSend(req({ source: "primary", action: "broadcast", rawTx }), { fetch: fetchMock, now: NOW + calls });
      assert.equal(res.status, 200);
    }
    const sig = new Uint8Array(71).fill(0x30); sig[70] = 0x01;
    const pub = new Uint8Array(33).fill(0x02);
    const opReturn = bytesToHex(serializeBtcTx({
      inputs: [{ txid: "77".repeat(32), vout: 0, valueSats: 50_000n, confirmed: true }],
      outputs: [
        { valueSats: 5_000n, script: p2wpkhScript(DEST)! },
        { valueSats: 546n, script: new Uint8Array([0x6a, 0x02, 0xaa, 0xbb]) },
      ],
    }, [[sig, pub]]));
    const res = await handleBtcSend(req({ source: "primary", action: "broadcast", rawTx: opReturn }), { fetch: fetchMock, now: NOW + 99 });
    assert.equal(res.status, 400);
  });
});

describe("BTC claim skin guards (PR2)", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  it("envelope art is the patched BTC variant, hash-pinned, JPEG twin for OG", () => {
    const webp = Buffer.from(BTC_CLAIM_ENVELOPE_DATA_URL.split(",")[1]!, "base64");
    const jpeg = Buffer.from(BTC_CLAIM_OG_ENVELOPE_DATA_URL.split(",")[1]!, "base64");
    assert.equal(createHash("sha256").update(webp).digest("hex"),
      "4ebd625094a99a2fcac33efc3cc4190d3a61d475763337a7b2f5260f49065cff");
    assert.equal(createHash("sha256").update(jpeg).digest("hex"),
      "c29618bb27296102d2bf998d0f1a72eae4ffbbfd8dc23f4bea959c6a0c772754");
    assert.ok(BTC_CLAIM_ENVELOPE_DATA_URL.startsWith("data:image/webp;base64,"));
    assert.ok(BTC_CLAIM_OG_ENVELOPE_DATA_URL.startsWith("data:image/jpeg;base64,"));
  });
  it("sender/receiver copy: fee-free, sealing, race, mempool explorer pin", () => {
    const sender = read("../../components/vela/btc-claim-sender.tsx");
    const receiver = read("../../components/vela/btc-claim-receiver-view.tsx");
    assert.match(sender, /No SolPortal fee/);
    assert.match(sender, /data-testid="btc-claim-envelope-photo"/);
    assert.match(sender, /BTC_CLAIM_CONFIRMATION_COPY/);
    assert.match(sender, /BTC_CLAIM_RACE_COPY/);
    assert.doesNotMatch(sender, /0\.5% fee kept|fee wallet|FEE_WALLET/);
    assert.match(receiver, /Sealing — waiting for Bitcoin confirmation/);
    assert.match(receiver, /mempool\.space\/tx\//);
    assert.doesNotMatch(receiver, /bscscan|etherscan|solscan/);
    assert.match(receiver, /noindex|Claim BTC/);
  });
  it("take-back confirm binds the reviewed envelope state (review Medium)", () => {
    const sender = read("../../components/vela/btc-claim-sender.tsx");
    // Review stores the exact state it displayed...
    assert.match(sender, /setBackReview\(\{ record: r, state,/);
    // ...and confirm passes that reviewed state, never a fresh read,
    // so sweepBtcEnvelope's changed-set / higher-fee refusal can fire.
    assert.match(sender, /reviewed: review\.state/);
    assert.doesNotMatch(sender, /reviewed: state/);
    const takeBack = sender.slice(sender.indexOf("async function takeBack"), sender.indexOf("async function startDirectPay"));
    assert.doesNotMatch(takeBack, /readBtcEnvelope/);
    assert.match(takeBack, /review\.record\.id !== r\.id/);
  });
});
