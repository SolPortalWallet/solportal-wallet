// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  TON_CLAIM_CAP_NANO,
  TON_CLAIM_FEE_RESERVE_NANO,
  TON_CLAIM_FEE_WALLETS,
  TON_CLAIM_MAX_AMOUNT_NANO,
  TON_CLAIM_PARTNER_WALLETS,
  TON_CLAIM_SUBWALLET,
  buildTonClaimFundingLegs,
  buildTonClaimSweep,
  buildTonClaimUrl,
  checkTonClaimRecipient,
  decodeTonClaimFragment,
  encodeTonClaimFragment,
  guardTonClaimFundingLegs,
  guardTonClaimSweepBoc,
  parseTonFriendlyAddress,
  pinnedTonClaimPartnerWallet,
  planTonClaimFunding,
  sameTonAccount,
  scrubTonClaimUrl,
  takeTonClaimFragment,
  tonClaimAddress,
  tonClaimFeeNano,
  tonClaimFeeWallet,
  tonClaimNetworkAllowed,
  tonClaimPartnerShareNano,
} from "./ton-claim-link.ts";
import { scrubSecrets } from "./claim-scrub.ts";
import { tonClaimFundingDestRefused, tonFriendlyAddress as codecFriendly } from "./ton-address-codec.ts";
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
  it("derives the pinned v4R2 address; per-network subwallet makes testnet/mainnet different accounts", () => {
    assert.equal(tonClaimAddress(SEED, "testnet"), "0QA6xoMpJbMNH28q2WDOqbbKK1AIMQrUOHMmwSvPDOgx3K2k");
    assert.equal(tonClaimAddress(SEED, "mainnet"), "UQBgqnD497xWlrZ2GHj2-YiGqaMKvyW5eqPe3Uenb-orB1-J");
    assert.notEqual(TON_CLAIM_SUBWALLET.testnet, TON_CLAIM_SUBWALLET.mainnet);
    assert.notEqual(TON_CLAIM_SUBWALLET.testnet, TON_V4_SUBWALLET);
    assert.notEqual(TON_CLAIM_SUBWALLET.mainnet, TON_V4_SUBWALLET);
    assert.equal(sameTonAccount(tonClaimAddress(SEED, "testnet"), tonClaimAddress(SEED, "mainnet")), false);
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

  it("plans funding at the cap boundary: placed incl. reserve, fee on top, bounce=false", () => {
    const plan = planTonClaimFunding(SEED, "testnet", TON_CLAIM_MAX_AMOUNT_NANO);
    assert.equal(plan.destination, tonClaimAddress(SEED, "testnet"));
    assert.equal(plan.bounce, false);
    assert.equal(plan.feeReserveNano, TON_CLAIM_FEE_RESERVE_NANO);
    assert.equal(plan.placedNano, TON_CLAIM_CAP_NANO);
    assert.equal(plan.feeNano, tonClaimFeeNano(TON_CLAIM_MAX_AMOUNT_NANO));
    assert.equal(plan.totalNano, TON_CLAIM_CAP_NANO + plan.feeNano);
    assert.equal(plan.partner, null);
    const tiny = planTonClaimFunding(SEED, "testnet", 100_000_000n);
    assert.equal(tiny.placedNano, 100_000_000n + TON_CLAIM_FEE_RESERVE_NANO);
    assert.equal(tonClaimFeeNano(1n), 1n); // ceil: never rounds short
  });

  it("refuses over-cap incl. reserve, zero, negative and mainnet funding", () => {
    assert.throws(() => planTonClaimFunding(SEED, "testnet", TON_CLAIM_MAX_AMOUNT_NANO + 1n), /25 GRAM per link/);
    assert.throws(() => planTonClaimFunding(SEED, "testnet", TON_CLAIM_CAP_NANO), /25 GRAM per link/);
    assert.throws(() => planTonClaimFunding(SEED, "testnet", 0n), /above zero/);
    assert.throws(() => planTonClaimFunding(SEED, "testnet", -1n), /above zero/);
    assert.throws(() => planTonClaimFunding(SEED, "mainnet", 1_000_000_000n), /testnet-only/);
    assert.throws(() => planTonClaimFunding(SEED, "testnet", 99_999_999n), /start at 0.1 GRAM/);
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
    assert.equal(s.from, "0QA6xoMpJbMNH28q2WDOqbbKK1AIMQrUOHMmwSvPDOgx3K2k");
    assert.equal(s.to, recip);
    assert.equal(s.bodyHash, "28eb60ec0e945bcc72e8013c36e2bdd0b0d272a5a7cd21a41bdb8874c9372de8");
    assert.ok(s.boc.startsWith("te6cckECFwEAA6gAA+OIAHWNBlJLZho+3lWywZ1TbZRWoBBiFahw5k2CV54Z0GO4EZZtFqSbvSUcM9i/92iPxlzm8IIU5zPBLHUB3CV0s640NbcV2UeSzpIGOS4hz+je1E5gbiCNWuhDUYYPkaCy5qCFNTRjLWk6TwAAAAAAFBABFRYBFP8A9KQT9LzyyAsCAgEgAxACAUgEBwLm0AHQ0wMhcbCSXwTgItdJwSCSXwTgAtMfIYIQcGx1Z70ighBkc3RyvbCSXwXgA/pAMCD6RAHIygfL/8nQ7UTQgQFA1yH0BDBcgQEI9ApvoTGzkl8H4AXTP8glghBwbHVnupI4MOMNA4IQZHN0crqSXwbjDQUGAHgB+gD0BDD4J28iMFAKoSG+8uBQghBwbHVngx6xcIAYUATLBSbPFlj6Ahn0AMtpF8sfUmDLPyDJgED7AAYAilAEgQEI9Fkw7UTQgQFA1yDIAc8W9ADJ7VQBcrCOI4IQZHN0coMesXCAGFAFywVQA88WI/oCE8tqyx/LP8mAQPsAkl8D4gIBIAgPAgEgCQ4CAVgKCwA9sp37UTQgQFA1yH0BDACyMoHy//J0AGBAQj0Cm+hMYAIBIAwNABmtznaiaEAga5Drhf/AABmvHfaiaEAQa5DrhY/AABG4yX7UTQ1wsfgAWb0kK29qJoQICga5D6AhhHDUCAhHpJN9KZEM5pA+n/mDeBKAG3gQFImHFZ8xhAT48oMI1xgg0x/TH9MfAvgju/Jk7UTQ0x/TH9P/9ATRUUO68qFRUbryogX5AVQQZPkQ8qP4ACSkyMsfUkDLH1Iwy/9SEPQAye1U+A8B0wchwACfbFGTINdKltMH1AL7AOgw4CHAAeMAIcAC4wABwAORMOMNA6TIyx8Syx/L/xESExQAbtIH+gDU1CL5AAXIygcVy//J0Hd0gBjIywXLAiLPFlAF+gIUy2sSzMzJc/sAyEAUgQEI9FHypwIAcIEBCNcY+gDTP8hUIEeBAQj0UfKnghBub3RlcHSAGMjLBcsCUAbPFlAE+gIUy2oSyx/LP8lz+wACAGyBAQjXGPoA0z8wUiSBAQj0WfKnghBkc3RycHSAGMjLBcsCUAXPFlAD+gITy2rLHxLLP8lz+wAACvQAye1UAFEAAAAAKamjGXm1Vi6P5lT5QHixEuipi6eQH4U65pW+1+DjkQutBJZkQABgQgB0tTqkZH5IcmIDB7YZiMXNcUjLYfa9OpVqQhzFfjH3vQAAAAAAAAAAAAAAAAAAYB5Elg=="));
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
    assert.equal(body.loadUint(32), TON_CLAIM_SUBWALLET.testnet);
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
      .storeUint(TON_CLAIM_SUBWALLET.testnet, 32)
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
    await assert.rejects(buildTonClaimSweep({ ...base, validUntil: NOW }), /expiry/);
    await assert.rejects(buildTonClaimSweep({ ...base, validUntil: NOW + 181 }), /expiry/);
    await buildTonClaimSweep({ ...base, validUntil: NOW + 180 });
    await assert.rejects(buildTonClaimSweep({ ...base, recipient: tonClaimAddress(SEED, "testnet") }), /own address/);
    await assert.rejects(buildTonClaimSweep({ ...base, recipient: tonClaimAddress(RECIP_SEED, "mainnet") }), /mainnet TON address/);
    await assert.rejects(buildTonClaimSweep({ ...base, seed: new Uint8Array(31) }), /32 bytes/);
  });
});

describe("TON claim fee, split and funding legs", () => {
  const GRAM = 1_000_000_000n;
  // Throwaway testnet pins for split tests. Production partner map is empty.
  const feeWallet = tonClaimAddress(Uint8Array.from({ length: 32 }, (_, i) => 90 + i), "testnet");
  const partnerWallet = tonClaimAddress(Uint8Array.from({ length: 32 }, (_, i) => 120 + i), "testnet");
  const pins = { feeWallet, partnerWallets: { sweep: partnerWallet } };

  it("fee is 0.5% ceil on top; partner share is floor half; legs sum to the fee", () => {
    assert.equal(tonClaimFeeNano(GRAM), 5_000_000n); // 1 GRAM -> 0.005 GRAM
    assert.equal(tonClaimFeeNano(1n), 1n);
    assert.equal(tonClaimFeeNano(0n), 0n);
    assert.equal(tonClaimPartnerShareNano(5_000_001n), 2_500_000n);
    const plan = planTonClaimFunding(SEED, "testnet", GRAM, { partnerRef: "sweep", ...pins });
    assert.equal(plan.partner?.partnerFeeNano, 2_500_000n);
    const legs = buildTonClaimFundingLegs(plan, pins);
    assert.equal(legs.length, 3);
    assert.deepEqual(legs[0], { to: plan.destination, valueNano: GRAM + TON_CLAIM_FEE_RESERVE_NANO, bounce: false });
    assert.equal(legs[1]!.valueNano + legs[2]!.valueNano, plan.feeNano);
    assert.equal(legs[2]!.to, partnerWallet);
    guardTonClaimFundingLegs(legs, plan, pins);
  });

  it("fee wallet pinned per network (same raw account), partner map empty, default legs build on testnet and refuse mainnet", () => {
    assert.equal(TON_CLAIM_FEE_WALLETS.mainnet, "UQDB0QRydaKliXRALz8h1kKA3Ghu0RVfp--ExBpPq0HWyM4s");
    assert.equal(TON_CLAIM_FEE_WALLETS.testnet, "0QDB0QRydaKliXRALz8h1kKA3Ghu0RVfp--ExBpPq0HWyHWm");
    assert.ok(Object.isFrozen(TON_CLAIM_FEE_WALLETS));
    assert.equal(tonClaimFeeWallet("mainnet"), TON_CLAIM_FEE_WALLETS.mainnet);
    assert.equal(tonClaimFeeWallet("testnet"), TON_CLAIM_FEE_WALLETS.testnet);
    const main = parseTonFriendlyAddress(TON_CLAIM_FEE_WALLETS.mainnet);
    const test = parseTonFriendlyAddress(TON_CLAIM_FEE_WALLETS.testnet);
    assert.ok(main && test);
    assert.equal(main.testOnly, false); assert.equal(main.bounceable, false);
    assert.equal(test.testOnly, true); assert.equal(test.bounceable, false);
    assert.ok(sameTonAccount(TON_CLAIM_FEE_WALLETS.mainnet, TON_CLAIM_FEE_WALLETS.testnet));
    assert.equal(codecFriendly(main.accountId, { testOnly: true }), TON_CLAIM_FEE_WALLETS.testnet);
    assert.equal(codecFriendly(test.accountId), TON_CLAIM_FEE_WALLETS.mainnet);
    assert.deepEqual(TON_CLAIM_PARTNER_WALLETS, {});
    const plan = planTonClaimFunding(SEED, "testnet", GRAM, { partnerRef: "sweep" });
    assert.equal(plan.partner, null);
    const legs = buildTonClaimFundingLegs(plan);
    assert.equal(legs.length, 2);
    assert.deepEqual(legs[1], { to: TON_CLAIM_FEE_WALLETS.testnet, valueNano: plan.feeNano, bounce: false });
    guardTonClaimFundingLegs(legs, plan);
    // The pinned mainnet form does not open mainnet: plan and legs refuse.
    assert.throws(() => planTonClaimFunding(SEED, "mainnet", GRAM), /testnet-only/);
    const mainnetPlan = planTonClaimFunding(SEED, "mainnet", GRAM, { mainnetEnabled: true });
    assert.throws(() => buildTonClaimFundingLegs(mainnetPlan), /testnet-only/);
    // Explicit null / wrong-network pin overrides still refuse (fail closed).
    assert.throws(() => buildTonClaimFundingLegs(plan, { feeWallet: null }), /fee wallet not pinned/);
    assert.throws(() => buildTonClaimFundingLegs(plan, { feeWallet: TON_CLAIM_FEE_WALLETS.mainnet }), /does not match this network/);
  });

  it("funding dest binding: fee leg exact pin only, claim/partner never fee or main account, sender never funded", () => {
    const claim = "aa".repeat(32), fee = "bb".repeat(32), sender = "cc".repeat(32), main = "dd".repeat(32), partner = "ee".repeat(32);
    assert.equal(tonClaimFundingDestRefused([claim, fee], fee, sender, main), false);
    assert.equal(tonClaimFundingDestRefused([claim, fee, partner], fee, sender, main), false);
    // Pin IS the main account: fee leg exempt exactly, nothing else may pay it.
    assert.equal(tonClaimFundingDestRefused([claim, fee], fee, sender, fee), false);
    assert.equal(tonClaimFundingDestRefused([fee, fee], fee, sender, fee), true);
    assert.equal(tonClaimFundingDestRefused([claim, fee, fee], fee, sender, fee), true);
    // Wrong fee account, claim/partner to fee or main, any leg to sender.
    assert.equal(tonClaimFundingDestRefused([claim, partner], fee, sender, main), true);
    assert.equal(tonClaimFundingDestRefused([fee, fee], fee, sender, main), true);
    assert.equal(tonClaimFundingDestRefused([main, fee], fee, sender, main), true);
    assert.equal(tonClaimFundingDestRefused([claim, fee, main], fee, sender, main), true);
    assert.equal(tonClaimFundingDestRefused([claim, fee, claim], fee, sender, main), true);
    for (const dests of [[sender, fee], [claim, sender], [claim, fee, sender]])
      assert.equal(tonClaimFundingDestRefused(dests, fee, sender, main), true);
    assert.equal(tonClaimFundingDestRefused([claim], fee, sender, main), true);
    assert.equal(tonClaimFundingDestRefused([claim, fee, partner, partner], fee, sender, main), true);
  });

  it("unknown, reserved and prototype refs fail closed; duplicate/fee-wallet pins refuse", () => {
    for (const ref of ["nope", "coin_volya", "tonconnect-abc", "constructor", "__proto__", "a", null, undefined])
      assert.equal(pinnedTonClaimPartnerWallet(ref, "testnet", pins.partnerWallets, feeWallet), null, String(ref));
    assert.equal(
      pinnedTonClaimPartnerWallet("sweep", "testnet", { sweep: partnerWallet, other: partnerWallet }, feeWallet),
      null,
    );
    assert.equal(pinnedTonClaimPartnerWallet("sweep", "testnet", { sweep: feeWallet }, feeWallet), null);
    assert.equal(pinnedTonClaimPartnerWallet("sweep", "mainnet", pins.partnerWallets, feeWallet), null);
  });

  it("anti-self: sender is partner or fee wallet (EQ form cannot dodge) means no split", async () => {
    const ton = await import("@ton/core");
    const partnerBounceable = ton.Address.parse(partnerWallet).toString({ testOnly: true, bounceable: true });
    assert.ok(sameTonAccount(partnerBounceable, partnerWallet));
    for (const from of [partnerWallet, partnerBounceable, feeWallet]) {
      const plan = planTonClaimFunding(SEED, "testnet", GRAM, { partnerRef: "sweep", from, ...pins });
      assert.equal(plan.partner, null, from);
      assert.equal(buildTonClaimFundingLegs(plan, pins).length, 2);
    }
  });

  it("leg guard refuses mutated destination, value, bounce, order and count; EQ form passes", async () => {
    const ton = await import("@ton/core");
    const plan = planTonClaimFunding(SEED, "testnet", GRAM, { partnerRef: "sweep", ...pins });
    const legs = buildTonClaimFundingLegs(plan, pins);
    const eq = legs.map((l) => ({ ...l, to: ton.Address.parse(l.to).toString({ testOnly: true, bounceable: true }) }));
    guardTonClaimFundingLegs(eq, plan, pins);
    const mutations = [
      legs.map((l, i) => (i === 2 ? { ...l, to: feeWallet } : l)),
      legs.map((l, i) => (i === 0 ? { ...l, valueNano: l.valueNano + 1n } : l)),
      legs.map((l, i) => (i === 1 ? { ...l, bounce: true } : l)),
      [legs[1]!, legs[0]!, legs[2]!],
      legs.slice(0, 2),
      [...legs, legs[2]!],
    ];
    for (const bad of mutations) assert.throws(() => guardTonClaimFundingLegs(bad, plan, pins), /changed since review/);
    // A plan tampered to name another partner cannot become legs.
    const tampered = { ...plan, partner: { ref: "sweep", wallet: feeWallet, partnerFeeNano: 2_500_000n } };
    assert.throws(() => buildTonClaimFundingLegs(tampered, pins), /partner changed/);
    const tamperedFee = { ...plan, feeNano: plan.feeNano - 1n };
    assert.throws(() => buildTonClaimFundingLegs(tamperedFee, pins), /fee changed/);
    // Destination bound to seed: a swapped destination cannot sign when seed is given.
    const swapped = { ...plan, destination: partnerWallet };
    assert.throws(() => guardTonClaimFundingLegs(legs, swapped, { ...pins, seed: SEED }), /changed since review/);
    guardTonClaimFundingLegs(legs, plan, { ...pins, seed: SEED });
  });
});

describe("TON claim scrub and codec", () => {
  it("take/scrub strip the fragment; bare t1 payload is scrubbed from free text", () => {
    const frag = encodeTonClaimFragment({ network: "testnet", seed: SEED });
    const url = buildTonClaimUrl(frag);
    const taken = takeTonClaimFragment(url);
    assert.deepEqual(taken?.secret.seed, SEED);
    assert.equal(taken?.scrubbedUrl, "https://app.solportalwallet.com/claim-ton");
    assert.equal(scrubTonClaimUrl(url), "https://app.solportalwallet.com/claim-ton");
    assert.equal(takeTonClaimFragment("https://app.solportalwallet.com/claim-ton"), null);
    assert.equal(takeTonClaimFragment("https://app.solportalwallet.com/claim-ton#junk"), null);
    assert.ok(!scrubSecrets(`error at ${url} payload ${frag}`).includes(frag));
  });

  it("codec parses EQ/UQ to one raw account and refuses typos/raw/masterchain", async () => {
    const ton = await import("@ton/core");
    const uq = tonClaimAddress(SEED, "testnet");
    const eq = ton.Address.parse(uq).toString({ testOnly: true, bounceable: true });
    assert.equal(parseTonFriendlyAddress(eq)?.bounceable, true);
    assert.equal(parseTonFriendlyAddress(uq)?.address, uq);
    assert.ok(sameTonAccount(eq, uq));
    assert.equal(parseTonFriendlyAddress(ton.Address.parse(uq).toRawString()), null);
    assert.equal(parseTonFriendlyAddress(uq.slice(0, 10) + "A" + uq.slice(11))?.address === uq, false);
    assert.equal(parseTonFriendlyAddress(null), null);
  });
});

describe("TON claim sweep BoC guard", () => {
  const recip = tonClaimAddress(RECIP_SEED, "testnet");
  const base = { seed: SEED, network: "testnet" as const, recipient: recip, seqno: 0, validUntil: NOW + 120, deploy: true, nowSeconds: NOW };
  const expected = { seed: SEED, network: "testnet" as const, recipient: recip, seqno: 0, deploy: true, nowSeconds: NOW };

  it("accepts the exact built sweep, deploy and non-deploy", async () => {
    const s = await buildTonClaimSweep(base);
    await guardTonClaimSweepBoc(s.boc, expected);
    const s2 = await buildTonClaimSweep({ ...base, deploy: false, seqno: 3 });
    await guardTonClaimSweepBoc(s2.boc, { ...expected, deploy: false, seqno: 3 });
  });

  it("refuses wrong recipient, seqno, deploy flag, network and far expiry at guard time", async () => {
    const s = await buildTonClaimSweep(base);
    await assert.rejects(guardTonClaimSweepBoc(s.boc, { ...expected, recipient: tonClaimAddress(SEED, "testnet") }), /changed since review|own address/);
    await assert.rejects(guardTonClaimSweepBoc(s.boc, { ...expected, seqno: 1 }), /changed since review/);
    await assert.rejects(guardTonClaimSweepBoc(s.boc, { ...expected, deploy: false }), /changed since review/);
    await assert.rejects(guardTonClaimSweepBoc(s.boc, { ...expected, nowSeconds: NOW - 3600 }), /expiry/);
    await assert.rejects(guardTonClaimSweepBoc("not-a-boc", expected), /changed since review/);
    await assert.rejects(guardTonClaimSweepBoc(s.estimateBody, expected), /changed since review/);
  });

  it("refuses mode +2, bounce=true, nonzero value and tampered signature mutations", async () => {
    const ton = await import("@ton/core");
    const pub = ed25519.getPublicKey(SEED);
    const mutate = async (mode: number, bounce: boolean, value: bigint, signSeed = SEED) => {
      const code = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
      const data = ton.beginCell().storeUint(0, 32).storeUint(TON_CLAIM_SUBWALLET.testnet, 32).storeBuffer(Buffer.from(pub)).storeBit(0).endCell();
      const signing = ton
        .beginCell()
        .storeUint(TON_CLAIM_SUBWALLET.testnet, 32)
        .storeUint(NOW + 120, 32)
        .storeUint(0, 32)
        .storeUint(0, 8)
        .storeUint(mode, 8)
        .storeRef(ton.beginCell().store(ton.storeMessageRelaxed(ton.internal({ to: ton.Address.parse(recip), value, bounce }))));
      const signature = ed25519.sign(signing.endCell().hash(), signSeed);
      const body = ton.beginCell().storeBuffer(Buffer.from(signature)).storeBuilder(signing).endCell();
      return ton
        .beginCell()
        .store(ton.storeMessage(ton.external({ to: ton.Address.parse(tonClaimAddress(SEED, "testnet")), init: { code, data }, body })))
        .endCell()
        .toBoc()
        .toString("base64");
    };
    await guardTonClaimSweepBoc(await mutate(160, false, 0n), expected);
    await assert.rejects(guardTonClaimSweepBoc(await mutate(162, false, 0n), expected), /changed since review/);
    await assert.rejects(guardTonClaimSweepBoc(await mutate(160, true, 0n), expected), /changed since review/);
    await assert.rejects(guardTonClaimSweepBoc(await mutate(160, false, 1n), expected), /changed since review/);
    await assert.rejects(guardTonClaimSweepBoc(await mutate(160, false, 0n, RECIP_SEED), expected), /changed since review/);
  });
});
