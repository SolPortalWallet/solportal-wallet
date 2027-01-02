// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Adversarial tests for the claim-link referral fee split. Split plans are
 * mostly built with a test-fixture map injected into
 * fundPlan/checkFundInstructions — production code paths always use the real
 * pinned map, and tests prove the pinned "sweep" partner resolves while
 * unknown refs stay inert.
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction } from "@solana/web3.js";
import {
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  USDC_MINTS,
  buildFundTx,
  checkFundInstructions,
  claimFeeRaw,
  claimKeypair,
  fundPlan,
  fundingReview,
  newClaimSeed,
  solportalFeeRaw,
  type FundPlan,
} from "./claim-link.ts";
import { verifyExternalFundSigned, verifyFundedTxMessage } from "./claim-external.ts";
import {
  PARTNER_WALLETS,
  partnerFeeShareRaw,
  partnerWalletProblems,
  pinnedPartnerWallet,
  resolveClaimPartnerSplit,
} from "./partner-wallets.ts";
import { DEFAULT_FEE_WALLET } from "./fee-wallet.ts";
import { getAssociatedTokenAddressSync } from "./spl-lite.ts";
import { claimFeesFor, parseClaimFeePost, verifyClaimFeeTx } from "./claim-fee-stats.ts";
import { MemoryClaimFeeStore, handleClaimFeePost } from "./claim-fee-stats.server.ts";
import { claimFeePostBody } from "./claim-fee-stats-client.ts";
import { base58Encode } from "./crypto.ts";
import { setRateStore, MemoryRateStore } from "../../lib/rate-store.ts";

const SENDER_KP = Keypair.generate();
const SENDER = SENDER_KP.publicKey.toBase58();
const PARTNER = Keypair.generate().publicKey.toBase58();
const ATTACKER = Keypair.generate().publicKey.toBase58();
const BH = "11111111111111111111111111111111";
/** Test fixture only — never a real partner. The real pinned map holds "sweep". */
const SWEEP_WALLET = "48FtgvA2KqiYRMmeCmqAbhhWwQiVMj8WKhDuLatrUtHL";
const FIXTURE = { gamea: PARTNER } as const;

beforeEach(() => {
  process.env.VITE_CLAIM_LINKS_MAINNET = "true";
});
afterEach(() => {
  delete process.env.VITE_CLAIM_LINKS_MAINNET;
  setRateStore(null);
});

function splitPlan(token: "SOL" | "USDC", amountRaw: bigint, from = SENDER, ref: string | null = "gamea"): FundPlan {
  const claimAddress = claimKeypair(newClaimSeed()).publicKey.toBase58();
  return fundPlan({ network: "mainnet", token, from, claimAddress, amountRaw, partnerRef: ref }, true, FIXTURE);
}

/* ---------------- pinned map ---------------- */

test("pinned sweep partner resolves; unknown refs stay inert", () => {
  assert.deepEqual({ ...PARTNER_WALLETS }, { sweep: SWEEP_WALLET });
  assert.deepEqual(partnerWalletProblems(), []);
  assert.equal(PublicKey.isOnCurve(new PublicKey(SWEEP_WALLET).toBuffer()), true);
  assert.equal(pinnedPartnerWallet("sweep"), SWEEP_WALLET);
  assert.equal(pinnedPartnerWallet("SWEEP"), SWEEP_WALLET, "ref codes canonicalise");
  assert.equal(pinnedPartnerWallet("gamea"), null, "unpinned ref resolves to nothing");
  assert.equal(resolveClaimPartnerSplit({ ref: "gamea", from: SENDER, feeRaw: 500_000n }), null);
  const claimAddress = claimKeypair(newClaimSeed()).publicKey.toBase58();
  const plan = fundPlan({ network: "mainnet", token: "SOL", from: SENDER, claimAddress, amountRaw: 100_000_000n, partnerRef: "gamea" });
  assert.equal(plan.partner, null);
  assert.equal(solportalFeeRaw(plan), plan.feeRaw);
  const tx = buildFundTx(plan, null, BH, 100);
  assert.equal(tx.instructions.length, 2);
  assert.doesNotThrow(() => checkFundInstructions(tx.instructions, plan, 200));
  // The real pinned sweep split, through production code paths (no fixture):
  // SOL 3 instructions, USDC 7, guard exact, total fee unchanged.
  const sweepSol = fundPlan({ network: "mainnet", token: "SOL", from: SENDER, claimAddress, amountRaw: 100_000_000n, partnerRef: "sweep" });
  assert.equal(sweepSol.partner?.wallet, SWEEP_WALLET);
  assert.equal(sweepSol.partner?.partnerFeeRaw, 250_000n);
  assert.equal(solportalFeeRaw(sweepSol) + sweepSol.partner!.partnerFeeRaw, sweepSol.feeRaw);
  const sweepTx = buildFundTx(sweepSol, null, BH, 100);
  assert.equal(sweepTx.instructions.length, 3);
  assert.ok(sweepTx.instructions[2]!.keys[1]!.pubkey.equals(new PublicKey(SWEEP_WALLET)));
  assert.doesNotThrow(() => checkFundInstructions(sweepTx.instructions, sweepSol, 200));
  const sweepUsdc = fundPlan({ network: "mainnet", token: "USDC", from: SENDER, claimAddress, amountRaw: 5_000_000n, partnerRef: "sweep" });
  const sweepUsdcTx = buildFundTx(sweepUsdc, null, BH, 100);
  assert.equal(sweepUsdcTx.instructions.length, 7);
  assert.doesNotThrow(() => checkFundInstructions(sweepUsdcTx.instructions, sweepUsdc, 200));
});

test("partnerWalletProblems catches bad pins before they ship", () => {
  assert.equal(partnerWalletProblems(FIXTURE).length, 0);
  assert.ok(partnerWalletProblems({ GameA: PARTNER }).length > 0, "non-canonical ref");
  assert.ok(partnerWalletProblems({ "coin_x": PARTNER }).length > 0, "reserved namespace");
  assert.ok(partnerWalletProblems({ gamea: "not-an-address" }).length > 0, "bad wallet");
  assert.ok(partnerWalletProblems({ gamea: ` ${PARTNER} ` }).length > 0, "padded wallet");
  assert.ok(partnerWalletProblems({ gamea: DEFAULT_FEE_WALLET }).length > 0, "fee wallet as partner");
  assert.equal(pinnedPartnerWallet("gamea", { gamea: DEFAULT_FEE_WALLET }), null);
  assert.equal(pinnedPartnerWallet("GAMEA", FIXTURE), PARTNER, "ref codes canonicalise");
  assert.equal(pinnedPartnerWallet("coin_gamea", FIXTURE), null);
  assert.equal(pinnedPartnerWallet(null, FIXTURE), null);
  // Off-curve pin (a PDA, e.g. an associated token account): flagged in
  // problems AND refused at runtime, or referred USDC claims would break.
  const offCurve = getAssociatedTokenAddressSync(new PublicKey(USDC_MINTS.mainnet), new PublicKey(PARTNER)).toBase58();
  assert.equal(PublicKey.isOnCurve(new PublicKey(offCurve).toBuffer()), false);
  assert.ok(partnerWalletProblems({ gamea: offCurve }).some((p) => p.includes("off-curve")), "off-curve pin");
  assert.equal(pinnedPartnerWallet("gamea", { gamea: offCurve }), null);
  assert.equal(resolveClaimPartnerSplit({ ref: "gamea", from: SENDER, feeRaw: 500_000n }, { gamea: offCurve }), null);
  // Same wallet under two refs: flagged AND refused for both (stats would be
  // ambiguous about which partner earned the fee).
  const dup = { gamea: PARTNER, gameb: PARTNER };
  assert.ok(partnerWalletProblems(dup).some((p) => p.includes("also pinned")), "duplicate wallet");
  assert.equal(pinnedPartnerWallet("gamea", dup), null);
  assert.equal(pinnedPartnerWallet("gameb", dup), null);
  // Prototype names are canonical ref codes: they must fail closed to null,
  // never resolve through Object.prototype and throw (a ?ref=constructor
  // link would otherwise poison first-touch storage and block claim creation).
  for (const ref of ["constructor", "__proto__"]) {
    assert.equal(pinnedPartnerWallet(ref), null, ref);
    assert.equal(pinnedPartnerWallet(ref, FIXTURE), null, ref);
    assert.equal(resolveClaimPartnerSplit({ ref, from: SENDER, feeRaw: 500_000n }), null, ref);
    const claimAddress = claimKeypair(newClaimSeed()).publicKey.toBase58();
    const plan = fundPlan({ network: "mainnet", token: "SOL", from: SENDER, claimAddress, amountRaw: 100_000_000n, partnerRef: ref });
    assert.equal(plan.partner, null, ref);
  }
});

/* ---------------- split math ---------------- */

test("partner share is half the fee, floor; SolPortal remainder; total unchanged", () => {
  assert.equal(partnerFeeShareRaw(500_000n), 250_000n);
  assert.equal(partnerFeeShareRaw(25_001n), 12_500n);
  assert.equal(partnerFeeShareRaw(1n), 0n);
  assert.equal(partnerFeeShareRaw(0n), 0n);
  const plan = splitPlan("SOL", 100_000_000n);
  assert.equal(plan.feeRaw, claimFeeRaw(100_000_000n));
  assert.equal(plan.partner?.partnerFeeRaw, 250_000n);
  assert.equal(solportalFeeRaw(plan), 250_000n);
  assert.equal(solportalFeeRaw(plan) + plan.partner!.partnerFeeRaw, plan.feeRaw);
});

test("unknown ref, no ref, self-send and tiny rounding all mean no split", () => {
  assert.equal(splitPlan("SOL", 100_000_000n, SENDER, "unknownref").partner, null);
  assert.equal(splitPlan("SOL", 100_000_000n, SENDER, null).partner, null);
  assert.equal(splitPlan("SOL", 100_000_000n, PARTNER).partner, null, "sender is the partner");
  assert.equal(splitPlan("SOL", 100_000_000n, DEFAULT_FEE_WALLET).partner, null, "sender is the fee wallet");
  // Fee of 1 raw unit: partner half floors to 0, no partner leg.
  const tiny = splitPlan("USDC", 100n);
  assert.equal(tiny.feeRaw, 1n);
  assert.equal(tiny.partner, null);
  const tx = buildFundTx(tiny, null, BH, 100);
  assert.equal(tx.instructions.length, 5);
  assert.doesNotThrow(() => checkFundInstructions(tx.instructions, tiny, 200, true, FIXTURE));
});

/* ---------------- builder + exact guard ---------------- */

test("SOL split: 3 instructions, exact legs, guard accepts", () => {
  const plan = splitPlan("SOL", 100_000_000n);
  const tx = buildFundTx(plan, null, BH, 100);
  assert.equal(tx.instructions.length, 3);
  assert.doesNotThrow(() => checkFundInstructions(tx.instructions, plan, 200, true, FIXTURE));
  const partnerLeg = tx.instructions[2]!;
  assert.ok(partnerLeg.keys[1]!.pubkey.equals(new PublicKey(PARTNER)));
  assert.equal(partnerLeg.data.readBigUInt64LE(4), 250_000n);
});

test("USDC split: 7 instructions, exact legs, guard accepts; rent counted in review total", () => {
  const plan = splitPlan("USDC", 5_000_000n);
  const tx = buildFundTx(plan, null, BH, 100);
  assert.equal(tx.instructions.length, 7);
  assert.doesNotThrow(() => checkFundInstructions(tx.instructions, plan, 200, true, FIXTURE));
  const review = fundingReview(plan, 8_000);
  assert.equal(review.partnerSplit, true);
  assert.equal(review.partnerFeeRaw, 12_500n);
  assert.equal(review.partnerTokenRentLamports, TOKEN_ACCOUNT_RENT_LAMPORTS);
  const noSplit = fundingReview(splitPlan("USDC", 5_000_000n, SENDER, null), 8_000);
  assert.equal(review.totalSenderSolLamports, noSplit.totalSenderSolLamports + TOKEN_ACCOUNT_RENT_LAMPORTS);
  assert.equal(review.feeRaw, noSplit.feeRaw, "total fee unchanged by the split");
  // SOL split adds no rent.
  const solReview = fundingReview(splitPlan("SOL", 100_000_000n), 5_000);
  assert.equal(solReview.partnerTokenRentLamports, 0);
  assert.equal(solReview.totalSenderSolLamports, fundingReview(splitPlan("SOL", 100_000_000n, SENDER, null), 5_000).totalSenderSolLamports);
});

test("guard refuses tampered partner wallet, amount, count and sum", () => {
  const plan = splitPlan("SOL", 100_000_000n);
  const tx = buildFundTx(plan, null, BH, 100);
  // Plan claims a different partner wallet than the pinned map.
  const wrongWallet: FundPlan = { ...plan, partner: { ...plan.partner!, wallet: ATTACKER } };
  assert.throws(() => checkFundInstructions(buildFundTx(wrongWallet, null, BH, 100).instructions, wrongWallet, 200, true, FIXTURE), /referral partner/);
  // Plan claims a ref the map does not pin.
  const wrongRef: FundPlan = { ...plan, partner: { ...plan.partner!, ref: "otherref" } };
  assert.throws(() => checkFundInstructions(tx.instructions, wrongRef, 200, true, FIXTURE), /referral partner/);
  // Plan inflates the partner share (sum would exceed the fee).
  const inflated: FundPlan = { ...plan, partner: { ...plan.partner!, partnerFeeRaw: plan.partner!.partnerFeeRaw + 1n } };
  assert.throws(() => checkFundInstructions(buildFundTx(inflated, null, BH, 100).instructions, inflated, 200, true, FIXTURE), /referral partner/);
  // Instructions redirect the partner leg to an attacker, plan untouched.
  const redirected = buildFundTx(wrongWallet, null, BH, 100);
  assert.throws(() => checkFundInstructions(redirected.instructions, plan, 200, true, FIXTURE), /doesn't go to the partner/);
  // Extra / missing instruction.
  const extra = SystemProgram.transfer({ fromPubkey: SENDER_KP.publicKey, toPubkey: new PublicKey(ATTACKER), lamports: 1 });
  assert.throws(() => checkFundInstructions([...tx.instructions, extra], plan, 200, true, FIXTURE), /Unexpected instructions/);
  assert.throws(() => checkFundInstructions(tx.instructions.slice(0, 2), plan, 200, true, FIXTURE), /Unexpected instructions/);
  // Split instructions checked against a no-split plan (and vice versa).
  const noSplit = splitPlan("SOL", 100_000_000n, SENDER, null);
  assert.throws(() => checkFundInstructions(tx.instructions, { ...noSplit, claimAddress: plan.claimAddress, lamports: plan.lamports }, 200, true, FIXTURE), /Unexpected instructions/);
  // Self-send plan forged with a partner leg.
  const selfPlan: FundPlan = { ...splitPlan("SOL", 100_000_000n, PARTNER), partner: { ref: "gamea", wallet: PARTNER, partnerFeeRaw: 250_000n } };
  assert.throws(() => checkFundInstructions(buildFundTx(selfPlan, null, BH, 100).instructions, selfPlan, 200, true, FIXTURE), /referral partner/);
  // The real pinned map (sweep only) refuses a fixture-ref split plan.
  assert.throws(() => checkFundInstructions(tx.instructions, plan, 200), /referral partner/);
});

test("guard refuses tampered USDC partner account and amount", () => {
  const plan = splitPlan("USDC", 5_000_000n);
  const wrongWallet: FundPlan = { ...plan, partner: { ...plan.partner!, wallet: ATTACKER } };
  assert.throws(() => checkFundInstructions(buildFundTx(wrongWallet, null, BH, 100).instructions, plan, 200, true, FIXTURE), /partner token account/);
  const inflated: FundPlan = { ...plan, partner: { ...plan.partner!, partnerFeeRaw: plan.partner!.partnerFeeRaw + 1n } };
  assert.throws(() => checkFundInstructions(buildFundTx(inflated, null, BH, 100).instructions, plan, 200, true, FIXTURE), /changed since review/);
  const tx = buildFundTx(plan, null, BH, 100);
  assert.throws(() => checkFundInstructions(tx.instructions.slice(0, 6), plan, 200, true, FIXTURE), /Unexpected instructions/);
});

test("external signer path verifies split funding exactly", () => {
  const plan = splitPlan("SOL", 100_000_000n);
  const tx = buildFundTx(plan, null, BH, 100);
  const vtx = new VersionedTransaction(tx.compileMessage());
  vtx.sign([SENDER_KP]);
  const signed = vtx.serialize();
  assert.doesNotThrow(() => verifyExternalFundSigned(signed, plan, 200, BH, true, FIXTURE));
  assert.doesNotThrow(() => verifyFundedTxMessage(vtx.message, plan, 200, true, FIXTURE));
  // Redirected partner leg signed by the external wallet still fails.
  const evil: FundPlan = { ...plan, partner: { ...plan.partner!, wallet: ATTACKER } };
  const evilTx = new VersionedTransaction(buildFundTx(evil, null, BH, 100).compileMessage());
  evilTx.sign([SENDER_KP]);
  assert.throws(() => verifyExternalFundSigned(evilTx.serialize(), plan, 200, BH, true, FIXTURE));
  assert.throws(() => verifyFundedTxMessage(evilTx.message, plan, 200, true, FIXTURE));
  void Transaction;
});

/* ---------------- stats: proof, dedupe, own-ref ---------------- */

const SIG = base58Encode(new Uint8Array(64).fill(7));
const BLOCK_TIME = Math.floor(Date.UTC(2026, 11, 18, 12) / 1000);

function solTxResult(plan: FundPlan, overrides: { partnerTo?: string; partnerAmount?: bigint; feeAmount?: bigint; claimAmount?: bigint; err?: unknown; signature?: string } = {}) {
  const leg = (destination: string, lamports: bigint) => ({
    programId: SystemProgram.programId.toBase58(),
    parsed: { type: "transfer", info: { source: plan.from, destination, lamports: Number(lamports) } },
  });
  return {
    blockTime: BLOCK_TIME,
    meta: { err: overrides.err ?? null },
    transaction: {
      signatures: [overrides.signature ?? SIG],
      message: {
        instructions: [
          leg(plan.claimAddress, overrides.claimAmount ?? BigInt(plan.lamports)),
          leg(DEFAULT_FEE_WALLET, overrides.feeAmount ?? solportalFeeRaw(plan)),
          leg(overrides.partnerTo ?? PARTNER, overrides.partnerAmount ?? plan.partner!.partnerFeeRaw),
        ],
      },
    },
  };
}

test("stats verify only a real on-chain split; fakes record nothing", () => {
  const plan = splitPlan("SOL", 100_000_000n);
  const post = parseClaimFeePost(claimFeePostBody(plan, SIG))!;
  assert.ok(post);
  const rec = verifyClaimFeeTx(solTxResult(plan), post, BLOCK_TIME * 1000 + 60_000, FIXTURE);
  assert.deepEqual(rec, { ref: "gamea", token: "SOL", partnerFeeRaw: "250000", signature: SIG, month: "2026-12", at: BLOCK_TIME * 1000 });
  const now = BLOCK_TIME * 1000 + 60_000;
  assert.equal(verifyClaimFeeTx(solTxResult(plan, { partnerTo: ATTACKER }), post, now, FIXTURE), null, "wrong partner wallet");
  assert.equal(verifyClaimFeeTx(solTxResult(plan, { partnerAmount: 250_001n }), post, now, FIXTURE), null, "inflated partner leg");
  assert.equal(verifyClaimFeeTx(solTxResult(plan, { feeAmount: 1n }), post, now, FIXTURE), null, "missing SolPortal leg");
  assert.equal(verifyClaimFeeTx(solTxResult(plan, { claimAmount: BigInt(plan.lamports) + 1_000_000n }), post, now, FIXTURE), null, "fee not 0.5% of claim leg");
  assert.equal(verifyClaimFeeTx(solTxResult(plan, { err: { InstructionError: [0, "Custom"] } }), post, now, FIXTURE), null, "failed tx");
  assert.equal(verifyClaimFeeTx(solTxResult(plan, { signature: base58Encode(new Uint8Array(64).fill(9)) }), post, now, FIXTURE), null, "signature mismatch");
  assert.equal(verifyClaimFeeTx(null, post, now, FIXTURE), null);
  const extra = solTxResult(plan); extra.transaction.message.instructions.push({ programId: SystemProgram.programId.toBase58(), parsed: { type: "transfer", info: { source: plan.from, destination: ATTACKER, lamports: 1 } } });
  assert.equal(verifyClaimFeeTx(extra, post, now, FIXTURE), null, "fourth leg");
  const inner = solTxResult(plan); (inner.meta as any).innerInstructions = [{ index: 0, instructions: [] }];
  assert.equal(verifyClaimFeeTx(inner, post, now, FIXTURE), null, "inner instructions under transfer");
  const realistic = solTxResult(plan);
  realistic.transaction.message.instructions.unshift(
    { programId: "ComputeBudget111111111111111111111111111111", parsed: { type: "setComputeUnitLimit", info: { units: 200000 } } } as never,
    { programId: "ComputeBudget111111111111111111111111111111", parsed: { type: "setComputeUnitPrice", info: { microLamports: 1000 } } } as never,
  );
  assert.ok(verifyClaimFeeTx(realistic, post, now, FIXTURE), "priority instructions allowed");
  // Fixture ref is not in the real pinned map: even a perfect tx records nothing.
  assert.equal(verifyClaimFeeTx(solTxResult(plan), post, now), null);
  // Post shape bounds.
  assert.equal(parseClaimFeePost({ ref: "gamea", token: "SOL", partnerFeeRaw: "999999999", signature: SIG }), null, "over cap bound");
  assert.equal(parseClaimFeePost({ ref: "gamea", token: "SOL", partnerFeeRaw: "0", signature: SIG }), null);
  assert.equal(parseClaimFeePost({ ref: "gamea", token: "SOL", partnerFeeRaw: 250000, signature: SIG }), null, "raw must be a string");
  assert.equal(parseClaimFeePost({ ref: "gamea", token: "SOL", partnerFeeRaw: "250000", signature: "nope" }), null);
  assert.equal(claimFeePostBody({ ...plan, network: "devnet" }, SIG), null, "devnet splits never post stats");
});

test("stats verify a USDC split by exact token accounts", () => {
  const plan = splitPlan("USDC", 5_000_000n);
  const post = parseClaimFeePost(claimFeePostBody(plan, SIG))!;
  const mint = new PublicKey(USDC_MINTS.mainnet);
  const ata = (owner: string) => getAssociatedTokenAddressSync(mint, new PublicKey(owner)).toBase58();
  const leg = (destination: string, amount: bigint) => ({
    programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    parsed: {
      type: "transferChecked",
      info: { authority: plan.from, destination, mint: USDC_MINTS.mainnet, tokenAmount: { amount: amount.toString(), decimals: 6 } },
    },
  });
  const result = {
    blockTime: BLOCK_TIME,
    meta: { err: null },
    transaction: {
      signatures: [SIG],
      message: {
        instructions: [
          { programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", parsed: { type: "createIdempotent", info: {} } },
          leg(ata(plan.claimAddress), plan.amountRaw),
          leg(ata(DEFAULT_FEE_WALLET), solportalFeeRaw(plan)),
          leg(ata(PARTNER), plan.partner!.partnerFeeRaw),
        ],
      },
    },
  };
  const rec = verifyClaimFeeTx(result, post, BLOCK_TIME * 1000 + 60_000, FIXTURE);
  assert.equal(rec?.partnerFeeRaw, "12500");
  assert.equal(rec?.token, "USDC");
});

test("stats endpoint: records once, replay dedupes, own-ref aggregation only", async () => {
  setRateStore(new MemoryRateStore());
  const plan = splitPlan("SOL", 100_000_000n);
  const store = new MemoryClaimFeeStore();
  const deps = {
    now: BLOCK_TIME * 1000 + 60_000,
    store,
    partnerWallets: FIXTURE,
    fetchTx: async () => solTxResult(plan),
  };
  const req = (body: unknown) =>
    new Request("https://app.solportalwallet.com/api/partner/claim-fee", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://app.solportalwallet.com", "sec-fetch-site": "same-origin" },
      body: JSON.stringify(body),
    });
  const body = claimFeePostBody(plan, SIG);
  const first = await handleClaimFeePost(req(body), deps);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { recorded: true, duplicate: false });
  const replay = await handleClaimFeePost(req(body), deps);
  assert.deepEqual(await replay.json(), { recorded: false, duplicate: true });
  const records = await store.month("2026-12");
  assert.equal(records.length, 1);
  assert.ok(!JSON.stringify(records).includes(SENDER), "no sender stored");
  assert.deepEqual(claimFeesFor("gamea", "2026-12", records), { month: "2026-12", claims: 1, solRaw: "250000", usdcRaw: "0", bonkRaw: "0", pumpRaw: "0" });
  assert.deepEqual(claimFeesFor("otherref", "2026-12", records), { month: "2026-12", claims: 0, solRaw: "0", usdcRaw: "0", bonkRaw: "0", pumpRaw: "0" });
  // Unknown ref / ref absent from the real pinned map: refused before any chain read.
  let fetched = false;
  const inert = await handleClaimFeePost(req({ ...body, ref: "unknownref" }), { ...deps, fetchTx: async () => { fetched = true; return null; } });
  assert.equal(inert.status, 400);
  assert.equal(fetched, false);
  const prod = await handleClaimFeePost(req(body), { now: deps.now, store: new MemoryClaimFeeStore(), fetchTx: async () => { fetched = true; return null; } });
  assert.equal(prod.status, 400);
  // Prototype ref names get the uniform 400, never a 500.
  const proto = await handleClaimFeePost(req({ ...body, ref: "constructor" }), deps);
  assert.equal(proto.status, 400);
  assert.equal(fetched, false, "unpinned ref = no chain read");
});
