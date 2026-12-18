// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  TON_CLAIM_CAP_NANO,
  TON_CLAIM_FEE_RESERVE_NANO,
  buildTonClaimSweep,
  buildTonClaimUrl,
  checkTonClaimRecipient,
  decodeTonClaimFragment,
  encodeTonClaimFragment,
  planTonClaimFunding,
  tonClaimAddress,
  tonClaimNetworkAllowed,
} from "./ton-claim-link.ts";
import { TON_V4_SUBWALLET, V4R2_CODE_BOC, tonFriendlyAddress, tonV4R2AccountId } from "./ton-v4r2.ts";
import { tonFriendlyAddress as signerFriendly, tonV4R2AccountId as signerAccountId } from "./mainnet-multichain.ts";

/** Throwaway fixed seeds. Never hold real funds. */
const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const RECIP_SEED = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);
const NOW = 1_800_000_000;

describe("TON claim link fragment", () => {
  it("round-trips a testnet seed and pins the exact fragment", () => {
    const frag = encodeTonClaimFragment({ network: "testnet", seed: SEED });
    assert.equal(frag, "t1tAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA");
    const back = decodeTonClaimFragment(`#${frag}`);
    assert.equal(back?.network, "testnet");
    assert.deepEqual(back?.seed, SEED);
    assert.equal(buildTonClaimUrl(frag), `https://app.solportalwallet.com/claim-ton#${frag}`);
  });

  it("refuses to encode mainnet unless explicitly enabled, and decodes mainnet for the gate to refuse", () => {
    assert.throws(() => encodeTonClaimFragment({ network: "mainnet", seed: SEED }), /testnet-only/);
    const frag = encodeTonClaimFragment({ network: "mainnet", seed: SEED }, true);
    assert.ok(frag.startsWith("t1m"));
    assert.equal(decodeTonClaimFragment(frag)?.network, "mainnet");
    assert.equal(tonClaimNetworkAllowed("mainnet"), false);
    assert.equal(tonClaimNetworkAllowed("testnet"), true);
  });

  it("rejects malformed and non-canonical fragments", () => {
    const good = encodeTonClaimFragment({ network: "testnet", seed: SEED });
    for (const bad of [
      null,
      undefined,
      "",
      "t1t",
      good.slice(0, -1),
      `${good}A`,
      good.replace("t1t", "t1x"),
      good.replace("t1t", "c1t"),
      ` ${good} extra`,
      // Last char carries 2 spare bits: B instead of A decodes to the same seed, non-canonical.
      `${good.slice(0, -1)}B`,
      good.replace("A", "+"),
      good.replace("A", "="),
    ])
      assert.equal(decodeTonClaimFragment(bad as string), null, String(bad));
  });
});

describe("TON claim account and funding plan", () => {
  it("derives the pinned v4R2 address; testnet differs only by the flag", () => {
    assert.equal(tonClaimAddress(SEED, "testnet"), "0QDnHytfNeXNUvfdRx41nlsVqT_DuI_WvFzMrNnVr7n8hYZB");
    assert.equal(tonClaimAddress(SEED, "mainnet"), "UQDnHytfNeXNUvfdRx41nlsVqT_DuI_WvFzMrNnVr7n8hT3L");
  });

  it("shared ton-v4r2 identity matches the keystore signer's re-exports and @ton/core StateInit", async () => {
    const pub = ed25519.getPublicKey(SEED);
    assert.deepEqual(tonV4R2AccountId(pub), signerAccountId(pub));
    assert.equal(tonFriendlyAddress(tonV4R2AccountId(pub)), signerFriendly(signerAccountId(pub)));
    const ton = await import("@ton/core");
    const code = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
    assert.equal(code.hash().toString("hex"), "feb5ff6820e2ff0d9483e7e0d62c817d846789fb4ae580c878866d959dabd5c0");
    const data = ton
      .beginCell()
      .storeUint(0, 32)
      .storeUint(TON_V4_SUBWALLET, 32)
      .storeBuffer(Buffer.from(pub))
      .storeBit(0)
      .endCell();
    const init = ton.beginCell().store(ton.storeStateInit({ code, data })).endCell();
    assert.deepEqual(Uint8Array.from(init.hash()), tonV4R2AccountId(pub));
    assert.equal(ton.Address.parse(tonClaimAddress(SEED, "testnet")).toString({ testOnly: true, bounceable: false }), tonClaimAddress(SEED, "testnet"));
  });

  it("plans funding at the cap boundary with the reserve on top, bounce=false", () => {
    const plan = planTonClaimFunding(SEED, "testnet", TON_CLAIM_CAP_NANO);
    assert.equal(plan.destination, tonClaimAddress(SEED, "testnet"));
    assert.equal(plan.bounce, false);
    assert.equal(plan.feeReserveNano, TON_CLAIM_FEE_RESERVE_NANO);
    assert.equal(plan.totalNano, TON_CLAIM_CAP_NANO + TON_CLAIM_FEE_RESERVE_NANO);
    assert.equal(planTonClaimFunding(SEED, "testnet", 1n).totalNano, 1n + TON_CLAIM_FEE_RESERVE_NANO);
  });

  it("refuses over-cap, zero, negative and mainnet funding", () => {
    assert.throws(() => planTonClaimFunding(SEED, "testnet", TON_CLAIM_CAP_NANO + 1n), /25 GRAM per link/);
    assert.throws(() => planTonClaimFunding(SEED, "testnet", 0n), /above zero/);
    assert.throws(() => planTonClaimFunding(SEED, "testnet", -1n), /above zero/);
    assert.throws(() => planTonClaimFunding(SEED, "mainnet", 1_000_000_000n), /testnet-only/);
  });
});

describe("TON claim recipient", () => {
  const recipTestnet = tonClaimAddress(RECIP_SEED, "testnet");
  const recipMainnet = tonClaimAddress(RECIP_SEED, "mainnet");

  it("accepts the matching network and normalizes bounceable to non-bounceable", async () => {
    const ton = await import("@ton/core");
    const bounceable = ton.Address.parse(recipTestnet).toString({ testOnly: true, bounceable: true });
    const check = checkTonClaimRecipient(bounceable, "testnet");
    assert.ok(check.ok);
    assert.equal(check.recipient.address, recipTestnet);
  });

  it("refuses network mix-ups both ways", () => {
    const a = checkTonClaimRecipient(recipMainnet, "testnet");
    assert.ok(!a.ok && /mainnet TON address/.test(a.error));
    const b = checkTonClaimRecipient(recipTestnet, "mainnet");
    assert.ok(!b.ok && /testnet address/.test(b.error));
  });

  it("refuses raw form, typos, junk and masterchain", async () => {
    const ton = await import("@ton/core");
    const raw = ton.Address.parse(recipTestnet).toRawString();
    for (const bad of [raw, "", "hello", recipTestnet.slice(0, 47), null, 42]) {
      const check = checkTonClaimRecipient(bad, "testnet");
      assert.ok(!check.ok, String(bad));
    }
    const typo = recipTestnet.slice(0, 10) + (recipTestnet[10] === "A" ? "B" : "A") + recipTestnet.slice(11);
    const check = checkTonClaimRecipient(typo, "testnet");
    assert.ok(!check.ok && /checksum/.test(check.error));
    const master = new ton.Address(-1, Buffer.from(checkTonClaimRecipient(recipTestnet, "testnet").ok ? ton.Address.parse(recipTestnet).hash : Buffer.alloc(32)));
    const mc = checkTonClaimRecipient(master.toString({ testOnly: true, bounceable: false }), "testnet");
    assert.ok(!mc.ok && /workchain 0/.test(mc.error));
  });
});

describe("TON claim sweep builder", () => {
  const recip = tonClaimAddress(RECIP_SEED, "testnet");
  const base = { seed: SEED, network: "testnet" as const, recipient: recip, seqno: 0, validUntil: NOW + 120, deploy: true, nowSeconds: NOW };

  it("pins the exact signed BoC for fixed vectors", async () => {
    const s = await buildTonClaimSweep(base);
    assert.equal(s.from, "0QDnHytfNeXNUvfdRx41nlsVqT_DuI_WvFzMrNnVr7n8hYZB");
    assert.equal(s.to, recip);
    assert.equal(s.bodyHash, "f0cdcb838f0544e5414c8c5bf36a4ff01c994158c3205258dfd33bd98d934a90");
    assert.ok(s.boc.startsWith("te6cckECFwEAA6gAA+OIAc4+Vr5ry5ql77qOPGs8titSf4dxH614uZlZs6tfc/kKEZKdSd3lqBRl1MZxBHx6AsB1ikpCExYQODNN7u36JKcupuxGBgjqTJiPrSShNFq/mcrSwp56bHOa50znOb+yBIDFNTRi7Wk6TwAAAAAAFBABFRYBFP8A9KQT9LzyyAsCAgEgAxACAUgEBwLm0AHQ0wMhcbCSXwTgItdJwSCSXwTgAtMfIYIQcGx1Z70ighBkc3RyvbCSXwXgA/pAMCD6RAHIygfL/8nQ7UTQgQFA1yH0BDBcgQEI9ApvoTGzkl8H4AXTP8glghBwbHVnupI4MOMNA4IQZHN0crqSXwbjDQUGAHgB+gD0BDD4J28iMFAKoSG+8uBQghBwbHVngx6xcIAYUATLBSbPFlj6Ahn0AMtpF8sfUmDLPyDJgED7AAYAilAEgQEI9Fkw7UTQgQFA1yDIAc8W9ADJ7VQBcrCOI4IQZHN0coMesXCAGFAFywVQA88WI/oCE8tqyx/LP8mAQPsAkl8D4gIBIAgPAgEgCQ4CAVgKCwA9sp37UTQgQFA1yH0BDACyMoHy//J0AGBAQj0Cm+hMYAIBIAwNABmtznaiaEAga5Drhf/AABmvHfaiaEAQa5DrhY/AABG4yX7UTQ1wsfgAWb0kK29qJoQICga5D6AhhHDUCAhHpJN9KZEM5pA+n/mDeBKAG3gQFImHFZ8xhAT48oMI1xgg0x/TH9MfAvgju/Jk7UTQ0x/TH9P/9ATRUUO68qFRUbryogX5AVQQZPkQ8qP4ACSkyMsfUkDLH1Iwy/9SEPQAye1U+A8B0wchwACfbFGTINdKltMH1AL7AOgw4CHAAeMAIcAC4wABwAORMOMNA6TIyx8Syx/L/xESExQAbtIH+gDU1CL5AAXIygcVy//J0Hd0gBjIywXLAiLPFlAF+gIUy2sSzMzJc/sAyEAUgQEI9FHypwIAcIEBCNcY+gDTP8hUIEeBAQj0UfKnghBub3RlcHSAGMjLBcsCUAbPFlAE+gIUy2oSyx/LP8lz+wACAGyBAQjXGPoA0z8wUiSBAQj0WfKnghBkc3RycHSAGMjLBcsCUAXPFlAD+gITy2rLHxLLP8lz+wAACvQAye1UAFEAAAAAKamjF3m1Vi6P5lT5QHixEuipi6eQH4U65pW+1+DjkQutBJZkQABgQgAyWFxrB5z7Jrc96N8NL3iAQ9h+yGSEVfpsKvFD38GO04AAAAAAAAAAAAAAAAAAUdq+ZQ=="));
  });

  it("decodes as deploy+sweep: external, StateInit, mode 160, bounce=false, valid signature", async () => {
    const ton = await import("@ton/core");
    const s = await buildTonClaimSweep(base);
    const msg = ton.loadMessage(ton.Cell.fromBoc(Buffer.from(s.boc, "base64"))[0]!.beginParse());
    assert.equal(msg.info.type, "external-in");
    assert.ok(msg.init?.code && msg.init?.data, "deploy carries StateInit");
    assert.equal(msg.init!.code!.hash().toString("hex"), "feb5ff6820e2ff0d9483e7e0d62c817d846789fb4ae580c878866d959dabd5c0");
    const body = msg.body.beginParse();
    const signature = body.loadBuffer(64);
    const signing = body.clone();
    assert.equal(body.loadUint(32), TON_V4_SUBWALLET);
    assert.equal(body.loadUint(32), NOW + 120);
    assert.equal(body.loadUint(32), 0); // seqno
    assert.equal(body.loadUint(8), 0); // opcode
    assert.equal(body.loadUint(8), 160); // 128 carry-all + 32 destroy
    const internal = ton.loadMessageRelaxed(body.loadRef().beginParse());
    assert.equal(internal.info.type, "internal");
    if (internal.info.type === "internal") {
      assert.equal(internal.info.bounce, false);
      assert.equal(internal.info.value.coins, 0n);
      assert.equal(internal.info.dest.toString({ testOnly: true, bounceable: false }), recip);
    }
    // Signature verifies over the signing cell rebuilt from the parsed fields.
    const rebuilt = ton
      .beginCell()
      .storeUint(TON_V4_SUBWALLET, 32)
      .storeUint(NOW + 120, 32)
      .storeUint(0, 32)
      .storeUint(0, 8)
      .storeUint(160, 8)
      .storeRef(ton.beginCell().store(ton.storeMessageRelaxed(internal)))
      .endCell();
    assert.ok(ed25519.verify(Uint8Array.from(signature), rebuilt.hash(), ed25519.getPublicKey(SEED)));
    assert.equal(signing.remainingBits > 0, true);
    // Estimate body is the same body with a zero signature.
    const estimate = ton.Cell.fromBoc(Buffer.from(s.estimateBody, "base64"))[0]!;
    assert.ok(estimate.beginParse().loadBuffer(64).every((b) => b === 0));
  });

  it("omits StateInit when not deploying and carries the read seqno", async () => {
    const ton = await import("@ton/core");
    const s = await buildTonClaimSweep({ ...base, deploy: false, seqno: 3 });
    const msg = ton.loadMessage(ton.Cell.fromBoc(Buffer.from(s.boc, "base64"))[0]!.beginParse());
    assert.equal(msg.init, null);
    const body = msg.body.beginParse();
    body.loadBuffer(64);
    body.loadUint(32);
    body.loadUint(32);
    assert.equal(body.loadUint(32), 3);
  });

  it("refuses mainnet, bad seqno, deploying with nonzero seqno, stale/far expiry, self-claim, network mismatch", async () => {
    await assert.rejects(buildTonClaimSweep({ ...base, network: "mainnet", recipient: tonClaimAddress(RECIP_SEED, "mainnet") }), /testnet-only/);
    await assert.rejects(buildTonClaimSweep({ ...base, seqno: -1 }), /seqno/);
    await assert.rejects(buildTonClaimSweep({ ...base, seqno: 1 }), /seqno 0/);
    await assert.rejects(buildTonClaimSweep({ ...base, validUntil: NOW - 30 }), /expiry/);
    await assert.rejects(buildTonClaimSweep({ ...base, validUntil: NOW + 301 }), /expiry/);
    await assert.rejects(buildTonClaimSweep({ ...base, recipient: tonClaimAddress(SEED, "testnet") }), /own address/);
    await assert.rejects(buildTonClaimSweep({ ...base, recipient: tonClaimAddress(RECIP_SEED, "mainnet") }), /mainnet TON address/);
    await assert.rejects(buildTonClaimSweep({ ...base, seed: new Uint8Array(31) }), /32 bytes/);
  });
});
