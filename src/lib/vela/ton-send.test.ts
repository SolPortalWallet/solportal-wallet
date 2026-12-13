// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  TON_SEND_CAP_NANO, assertTonSendCap, checkTonComment, checkTonRecipient, parseTonAmount, tonBalanceCheck,
  tonBounceFlag, tonConfirmation, tonMatchingTx, tonValidUntil, tonWindowComplete,
} from "./ton-send.ts";
import { signTonTransferWithKey } from "./mainnet-multichain.ts";
import { broadcastOutcome, isUnsignedTonBody, parseLandedTxs, parseTonState } from "./ton-send.server.ts";

const DEST = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY"; // public abandon-phrase vector
describe("TON send policy", () => {
  it("parses nanotons exactly and refuses junk", () => {
    assert.equal(parseTonAmount("75"), TON_SEND_CAP_NANO);
    assert.equal(parseTonAmount("0.000000001"), 1n);
    assert.equal(parseTonAmount(".5"), 500_000_000n);
    for (const bad of ["0", "-1", "1e3", "1.0000000001", "", "abc", "1,5"]) assert.equal(parseTonAmount(bad), null, bad);
  });
  it("cap is 75 GRAM of transfer amount, boundary exact", () => {
    assert.doesNotThrow(() => assertTonSendCap(TON_SEND_CAP_NANO));
    assert.throws(() => assertTonSendCap(TON_SEND_CAP_NANO + 1n), /75 GRAM/);
    assert.throws(() => assertTonSendCap(0n));
  });
  it("recipient errors name the recipient, never your own wallet (the cross-chain check's wording)", () => {
    assert.deepEqual(checkTonRecipient(""), { ok: false, error: "Enter the recipient's TON address." });
    assert.deepEqual(checkTonRecipient("   "), { ok: false, error: "Enter the recipient's TON address." });
    // Last character changed: the checksum no longer matches.
    assert.deepEqual(checkTonRecipient(`${DEST.slice(0, -1)}A`), {
      ok: false, error: "That TON address has a typo (checksum failed). Copy the recipient's address again.",
    });
    // DEST with the testnet tag bit set and a fresh checksum.
    assert.deepEqual(checkTonRecipient("0QAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-akS"), {
      ok: false, error: "That's a TON testnet address. Use the recipient's mainnet TON address.",
    });
    assert.deepEqual(checkTonRecipient(`0:${"a".repeat(64)}`), {
      ok: false, error: "Use the recipient's full TON address (EQ… or UQ…), not the raw form.",
    });
    // Owner-neutral errors pass through, and a good address keeps its bounce tag.
    assert.deepEqual(checkTonRecipient("nope"), { ok: false, error: "That isn't a valid TON address." });
    assert.deepEqual(checkTonRecipient(DEST), { ok: true, address: DEST, bounceable: false });
    for (const bad of ["", "nope", `${DEST.slice(0, -1)}A`, `0:${"a".repeat(64)}`]) {
      const r = checkTonRecipient(bad);
      assert.ok(!r.ok && !r.error.includes("your"), bad);
    }
  });
  it("comment limits count UTF-8 bytes and refuse controls", () => {
    assert.deepEqual(checkTonComment("  memo  "), { ok: true, comment: "memo" });
    assert.equal(checkTonComment("é".repeat(129)).ok, false); // 258 bytes
    assert.equal(checkTonComment("a\u0001b").ok, false);
    assert.deepEqual(checkTonComment(""), { ok: true, comment: null });
  });
  it("official bounce table", () => {
    assert.equal(tonBounceFlag(true, "uninitialized"), true);
    assert.equal(tonBounceFlag(true, "active"), true);
    assert.equal(tonBounceFlag(false, "uninitialized"), false);
    assert.equal(tonBounceFlag(false, "active"), true);
    assert.equal(tonBounceFlag(false, "frozen"), true);
  });
  it("balance needs amount plus fee reserve", () => {
    assert.equal(tonBalanceCheck(100n, 100n).ok, false);
    assert.equal(tonBalanceCheck(1_000_000_000n, 1_050_000_000n).ok, true);
  });
  it("confirmation needs the landed out message, not just a seqno bump", () => {
    const bodyHash = "c".repeat(64);
    const txs = [{ lt: "11", hash: "a".repeat(64), inBodyHash: bodyHash, outs: [{ destination: DEST, valueNano: "1500000000" }] }];
    assert.ok(tonMatchingTx(txs, "10", DEST, 1_500_000_000n, bodyHash));
    assert.equal(tonMatchingTx(txs, "11", DEST, 1_500_000_000n, bodyHash), null); // baseline
    assert.equal(tonMatchingTx(txs, "10", DEST, 1_500_000_000n, "e".repeat(64)), null, "another message, same destination and value");
    assert.equal(tonMatchingTx([{ ...txs[0]!, inBodyHash: null }], "10", DEST, 1_500_000_000n, bodyHash), null, "no body hash, no confirmation");
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: 2, matched: false, validUntil: 100, nowSeconds: 200, windowComplete: true }), "failed");
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: 2, matched: false, validUntil: 100, nowSeconds: 200, windowComplete: false }), "unknown", "truncated window is never failed");
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: 2, matched: false, validUntil: 100, nowSeconds: 200 }), "unknown", "completeness must be proven");
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: 1, matched: false, validUntil: 100, nowSeconds: 200 }), "expired");
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: 2, matched: true, validUntil: 100, nowSeconds: 90 }), "confirmed");
  });
  it("a failed seqno read is unknown past expiry, never expired", () => {
    // Null seqno: still polling through the extra minute past valid_until + 30, then unknown.
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: null, matched: false, validUntil: 100, nowSeconds: 131 }), "pending");
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: null, matched: false, validUntil: 100, nowSeconds: 190 }), "pending");
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: null, matched: false, validUntil: 100, nowSeconds: 191 }), "unknown");
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: null, matched: false, validUntil: 100, nowSeconds: 200 }), "unknown");
    // Only a successful read showing the seqno never moved is expired.
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: 1, matched: false, validUntil: 100, nowSeconds: 200 }), "expired");
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: 2, matched: false, validUntil: 100, nowSeconds: 200, windowComplete: true }), "failed");
    // A landed matching transaction confirms even when the seqno read failed.
    assert.equal(tonConfirmation({ signedSeqno: 1, currentSeqno: null, matched: true, validUntil: 100, nowSeconds: 200 }), "confirmed");
  });
  it("ambiguous broadcasts are unknown, only explicit refusal is rejected", async () => {
    assert.equal(broadcastOutcome(null), "unknown");
    assert.equal(broadcastOutcome({ status: 429, json: { ok: false } }), "unknown");
    assert.equal(broadcastOutcome({ status: 500, json: null }), "unknown");
    assert.equal(broadcastOutcome({ status: 400, json: { ok: false } }), "rejected");
    assert.equal(broadcastOutcome({ status: 200, json: { ok: true } }), "accepted");
    assert.equal(parseTonState("nonexist"), "uninitialized");
    assert.deepEqual(await parseLandedTxs({ ok: true, result: [{ transaction_id: { lt: "5", hash: Buffer.alloc(32).toString("base64") }, out_msgs: [{ destination: DEST, value: "7" }] }] }),
      [{ lt: "5", hash: "0".repeat(64), inBodyHash: null, outs: [{ destination: DEST, valueNano: "7" }], inMsg: { source: null, valueNano: null, opcode: null, queryId: null } }]);
    const bodyHash = Buffer.alloc(32, 3);
    assert.equal((await parseLandedTxs({ ok: true, result: [{ transaction_id: { lt: "5", hash: Buffer.alloc(32).toString("base64") }, in_msg: { body_hash: bodyHash.toString("base64") }, out_msgs: [] }] }))[0]!.inBodyHash, bodyHash.toString("hex"));
  });
  it("incoming source/value/opcode/query id parsed boundedly; junk bodies read as nulls", async () => {
    const ton = await import("@ton/core");
    // DeDust payout#474f86cf query_id payload:none — 97 bits, the live shape.
    const payout = ton.beginCell().storeUint(0x474f86cf, 32).storeUint(460_066_310_982_657n, 64).storeBit(0).endCell().toBoc().toString("base64");
    const row = (in_msg: unknown) => ({ ok: true, result: [{ transaction_id: { lt: "5", hash: Buffer.alloc(32).toString("base64") }, in_msg, out_msgs: [] }] });
    const vault = "EQDa4VOnTYlLvDJ0gZjNYm5PXfSmmtL6Vs6A_CZEtXCNICq_";
    assert.deepEqual((await parseLandedTxs(row({ source: vault, value: "19404118216", msg_data: { body: payout } })))[0]!.inMsg,
      { source: vault, valueNano: "19404118216", opcode: 0x474f86cf, queryId: "460066310982657" });
    for (const body of ["", "not base64!", Buffer.alloc(9_000).toString("base64"), ton.beginCell().storeUint(1, 8).endCell().toBoc().toString("base64")])
      assert.deepEqual((await parseLandedTxs(row({ source: vault, value: "1", msg_data: { body } })))[0]!.inMsg,
        { source: vault, valueNano: "1", opcode: null, queryId: null });
    // External message: empty source is null, never a contract.
    assert.equal((await parseLandedTxs(row({ source: "", value: "0", msg_data: { body: payout } })))[0]!.inMsg?.source, null);
  });
  it("window completeness needs the baseline; RPC time is sanity-checked", () => {
    const tx = (lt: string) => ({ lt, hash: "a".repeat(64), inBodyHash: null, outs: [] });
    assert.equal(tonWindowComplete([tx("11"), tx("10")], "10", true), true);
    assert.equal(tonWindowComplete([tx("11")], "10", true), false, "never reached the baseline");
    assert.equal(tonWindowComplete([tx("11"), tx("10")], "10", false), false, "failed read");
    assert.equal(tonWindowComplete([], "0", true), false, "empty proves nothing");
    assert.equal(tonWindowComplete([tx("11")], "0", true), true, "first send, short history");
    assert.equal(tonWindowComplete([tx("11")], null, true), false);
    assert.equal(tonValidUntil(1_030, 1_000), 1_150);
    assert.equal(tonValidUntil(null, 1_000), 1_120);
    assert.throws(() => tonValidUntil(1_000 + 86_400, 1_000), /clock disagree/);
    assert.throws(() => tonValidUntil(1_000 - 61, 1_000), /clock disagree/);
  });
});

describe("v4R2 signed message vectors", () => {
  // Byte-for-byte @ton/ton 16.3.0 WalletContractV4.createTransfer output (key = 32 bytes of
  // 0x01, walletId 698983191, mode 3, 1.5 GRAM, comment "hi ✓", valid_until 1800000000).
  const key = new Uint8Array(32).fill(1);
  const base = { destination: DEST, amountNano: 1_500_000_000n, bounce: false, comment: "hi ✓", validUntil: 1_800_000_000 };
  // The signer bounds expiry to device time; pin the clock to the vector's moment.
  const realNow = Date.now;
  before(() => { Date.now = () => (1_800_000_000 - 120) * 1000; });
  after(() => { Date.now = realNow; });
  it("active wallet, seqno 7, no StateInit", async () => {
    const s = await signTonTransferWithKey(key, { ...base, seqno: 7, deploy: false });
    assert.equal(s.from, "UQDvr_S6wiD4iy6Y6x2c_8yjv-O2bs4xp9bFiQ0w39evpYZV");
    assert.equal(s.initCode, null);
    assert.equal(s.boc, "te6cckEBAgEAtAAB4YgB31/pdYRB8RZdMdY7Of+ZR3/HbN2cY0+tixIaYb+vX0oDTjtgn9iJN4JTEKD/yVsUo+jC3rUSKh6Oyt5xmg9szsZslWRaYIwVXcq51ipvLTHfTy1YPuLZyv+4cyCLylbAOU1NGLtaTpAAAAAAOAAcAQB8QgAZrMtdTmczEvX+64DOdqhJPg0EWMI1FE0q9+G+AOu+/KLLQXgAAAAAAAAAAAAAAAAAAAAAAABoaSDinJNtNiQT");
  });
  it("first send deploys with StateInit, seqno 0", async () => {
    const s = await signTonTransferWithKey(key, { ...base, seqno: 0, deploy: true });
    assert.ok(s.initCode && s.initData);
    assert.equal(s.boc, "te6cckECFwEAA7YAA+OIAd9f6XWEQfEWXTHWOzn/mUd/x2zdnGNPrYsSGmG/r19KEY+6BfgHbvRqrkb6FUHEgYcPBP3qdW7Ogu27Gnw3o3Ydrj4q9nv5T0FN8MvWGcbXn9Z+T0EBxIeBU+8QM9lia0HFNTRi7Wk6QAAAAAAAAHABFRYBFP8A9KQT9LzyyAsCAgEgAxACAUgEBwLm0AHQ0wMhcbCSXwTgItdJwSCSXwTgAtMfIYIQcGx1Z70ighBkc3RyvbCSXwXgA/pAMCD6RAHIygfL/8nQ7UTQgQFA1yH0BDBcgQEI9ApvoTGzkl8H4AXTP8glghBwbHVnupI4MOMNA4IQZHN0crqSXwbjDQUGAHgB+gD0BDD4J28iMFAKoSG+8uBQghBwbHVngx6xcIAYUATLBSbPFlj6Ahn0AMtpF8sfUmDLPyDJgED7AAYAilAEgQEI9Fkw7UTQgQFA1yDIAc8W9ADJ7VQBcrCOI4IQZHN0coMesXCAGFAFywVQA88WI/oCE8tqyx/LP8mAQPsAkl8D4gIBIAgPAgEgCQ4CAVgKCwA9sp37UTQgQFA1yH0BDACyMoHy//J0AGBAQj0Cm+hMYAIBIAwNABmtznaiaEAga5Drhf/AABmvHfaiaEAQa5DrhY/AABG4yX7UTQ1wsfgAWb0kK29qJoQICga5D6AhhHDUCAhHpJN9KZEM5pA+n/mDeBKAG3gQFImHFZ8xhAT48oMI1xgg0x/TH9MfAvgju/Jk7UTQ0x/TH9P/9ATRUUO68qFRUbryogX5AVQQZPkQ8qP4ACSkyMsfUkDLH1Iwy/9SEPQAye1U+A8B0wchwACfbFGTINdKltMH1AL7AOgw4CHAAeMAIcAC4wABwAORMOMNA6TIyx8Syx/L/xESExQAbtIH+gDU1CL5AAXIygcVy//J0Hd0gBjIywXLAiLPFlAF+gIUy2sSzMzJc/sAyEAUgQEI9FHypwIAcIEBCNcY+gDTP8hUIEeBAQj0UfKnghBub3RlcHSAGMjLBcsCUAbPFlAE+gIUy2oSyx/LP8lz+wACAGyBAQjXGPoA0z8wUiSBAQj0WfKnghBkc3RycHSAGMjLBcsCUAXPFlAD+gITy2rLHxLLP8lz+wAACvQAye1UAFEAAAAAKamjF4qI4910CfGV/VLbLTy6XXLKZwm/HZQSG/N0iAG0D29cQAB8QgAZrMtdTmczEvX+64DOdqhJPg0EWMI1FE0q9+G+AOu+/KLLQXgAAAAAAAAAAAAAAAAAAAAAAABoaSDinJMyUVu8");
  });
  it("signer refuses over-cap, raw and testnet-shaped input", async () => {
    await assert.rejects(signTonTransferWithKey(key, { ...base, seqno: 1, deploy: false, amountNano: TON_SEND_CAP_NANO + 1n }), /75 GRAM/);
    await assert.rejects(signTonTransferWithKey(key, { ...base, seqno: 1, deploy: false, destination: "0:" + "a".repeat(64) }), /full TON/);
  });
  it("signer refuses far-future and past expiry, whatever the RPC said", async () => {
    const now = 1_800_000_000 - 120;
    await assert.rejects(signTonTransferWithKey(key, { ...base, seqno: 1, deploy: false, validUntil: now + 86_400 }), /Bad message expiry/);
    await assert.rejects(signTonTransferWithKey(key, { ...base, seqno: 1, deploy: false, validUntil: now - 600 }), /Bad message expiry/);
    assert.ok((await signTonTransferWithKey(key, { ...base, seqno: 1, deploy: false, validUntil: now + 300 })).boc);
  });
  it("the estimate body is unsigned and the server refuses a signed one", async () => {
    const s = await signTonTransferWithKey(key, { ...base, seqno: 7, deploy: false });
    const { Cell, loadMessage } = await import("@ton/core");
    const signedBody = loadMessage(Cell.fromBase64(s.boc).beginParse()).body;
    assert.equal(s.bodyHash, signedBody.hash().toString("hex"), "confirmation binds to the real body");
    const estimate = Cell.fromBase64(s.estimateBody);
    assert.ok(estimate.beginParse().loadBuffer(64).every((b) => b === 0), "zero signature");
    assert.deepEqual(estimate.refs.map((c) => c.hash().toString("hex")), signedBody.refs.map((c) => c.hash().toString("hex")), "same messages, so the estimate is for this send");
    assert.equal(await isUnsignedTonBody(s.estimateBody), true);
    assert.equal(await isUnsignedTonBody(signedBody.toBoc().toString("base64")), false, "a signed body never reaches the estimator");
    assert.equal(await isUnsignedTonBody("bm90IGEgY2VsbA=="), false);
  });
});
