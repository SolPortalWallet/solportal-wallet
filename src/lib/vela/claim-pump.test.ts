// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * PUMP claim links (after BONK): descriptor drift pins, Token-2022 extension
 * admission gate at seal time, dual cap with the larger ATA-rent allowance,
 * fee, sweep discovery (175-byte Token-2022 account, leftover allowance sweeps
 * to the receiver), request/receipt/store twins, and the adversarial cases
 * (copycat mint, extension refusals, tampered amount/decimals/program, dust,
 * cap boundary, stale/divergent/missing price, receiver with no SOL/no ATA,
 * double-claim race, old SOL/USDC/BONK unchanged, Practice never mainnet).
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  CLAIM_SPL_ASSETS,
  CLAIM_TOKENS,
  PUMP_ATA_SIZE_BYTES,
  PUMP_CLAIM_UNIT_CEILING_RAW,
  PUMP_DECIMALS,
  PUMP_LOGO_PATH,
  PUMP_MINT,
  PUMP_RENT_ALLOWANCE_LAMPORTS,
  SWEEP_CU_LIMIT,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  buildFundTx,
  buildSweepTx,
  checkClaimAmount,
  checkClaimMintState,
  checkFundInstructions,
  checkSweepTx,
  claimDust,
  claimFeeRaw,
  claimKeypair,
  claimSplAsset,
  claimSummary,
  encodeClaimFragment,
  fundPlan,
  fundingReview,
  holdingsChanged,
  holdingsEmpty,
  newClaimSeed,
  sweepCuLimit,
  sweepSolLamports,
  tokenDecimals,
  type ClaimHoldings,
  type SweepPlan,
} from "./claim-link.ts";
import { parseTokenAccount, prepareSweep, readClaimHoldings } from "./claim-client.ts";
import { DEFAULT_FEE_WALLET } from "./fee-wallet.ts";
import { splSendAsset } from "./spl-send.ts";
import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./spl-lite.ts";
import { decodeClaimRequestHash, validateClaimRequest, buildClaimRequestUrl } from "./claim-request.ts";
import {
  REQUEST_ASSETS,
  addOutgoingRequest,
  addPreparedReceipt,
  formatReceiptText,
  mintRequestReference,
  parseReceiptText,
  parseRequestReference,
  practiceReceiptText,
  readOutgoingRequests,
  readRequestReceipts,
  type OutgoingRequest,
  type RequestReceipt,
} from "./request-reference.ts";
import { validClaimLink, type ClaimLinkRecord } from "./claim-store.ts";
import { claimFeesFor, parseClaimFeePost, verifyClaimFeeTx } from "./claim-fee-stats.ts";
import { externalFunded } from "./claim-external.ts";
import { claimPresets } from "./claim-design.ts";
import { parseClaimRequestCard, claimRequestCardFromRequest, encodeClaimRequestCard } from "./claim-request-og.ts";
import type { PriceQuote } from "./send-contract.ts";

const SENDER = Keypair.generate().publicKey.toBase58();
const RECEIVER = Keypair.generate().publicKey.toBase58();
const BH = "11111111111111111111111111111111";
const NOW = 1_800_000_000_000;
const quotes = (solPerUnit: number, atMs = NOW): [PriceQuote, PriceQuote] => [
  { solPerUnit, atMs },
  { solPerUnit: solPerUnit * 1.01, atMs },
];
const PUMP_1000 = 1_000_000_000n; // 1,000 PUMP raw (6dp)
/** Live rent for the real 175-byte PUMP ATA at step-3 rates (simulated create). */
const PUMP_ATA_RENT = 780_225;

beforeEach(() => { process.env.VITE_CLAIM_LINKS_MAINNET = "true"; });
afterEach(() => { delete process.env.VITE_CLAIM_LINKS_MAINNET; });

function holdings(over: Partial<ClaimHoldings> = {}): ClaimHoldings {
  const base: ClaimHoldings = {
    lamports: PUMP_RENT_ALLOWANCE_LAMPORTS + 10_000,
    usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" },
    bonkRaw: 0n, bonkAccount: false, bonkAta: { kind: "absent" },
    pumpRaw: PUMP_1000, pumpAccount: true, pumpAta: { kind: "valid", amountRaw: PUMP_1000 },
  };
  return Object.assign(base, over);
}
function sweepPlan(over: Partial<SweepPlan> = {}): SweepPlan {
  return {
    network: "mainnet",
    claimAddress: claimKeypair(newClaimSeed()).publicKey.toBase58(),
    to: RECEIVER,
    holdings: holdings(),
    receiverAta: { kind: "absent" },
    receiverBonkAta: { kind: "absent" },
    receiverPumpAta: { kind: "absent" },
    rentByToken: { PUMP: PUMP_ATA_RENT },
    ...over,
  };
}

/** Token-2022 mint bytes: 165-byte padded base, account-type byte, then TLVs. */
function t22Mint(exts: Array<[number, Uint8Array]> = [], opts: { decimals?: number; freeze?: boolean; initialized?: boolean } = {}): Uint8Array {
  const body = exts.flatMap(([type, value]) => {
    const head = new Uint8Array(4);
    head[0] = type & 0xff; head[1] = type >> 8;
    head[2] = value.length & 0xff; head[3] = value.length >> 8;
    return [head, value];
  });
  const total = 166 + body.reduce((n, b) => n + b.length, 0);
  const data = new Uint8Array(Math.max(total, 166));
  data[44] = opts.decimals ?? PUMP_DECIMALS;
  data[45] = opts.initialized === false ? 0 : 1;
  data[46] = opts.freeze ? 1 : 0;
  data[165] = 1;
  let at = 166;
  for (const b of body) { data.set(b, at); at += b.length; }
  return data;
}
/** The live PUMP extension shape: hook authority set/program unset, metadata pointer + metadata. */
function livePumpMint(): Uint8Array {
  const hook = new Uint8Array(64);
  hook.set(Keypair.generate().publicKey.toBytes(), 0); // authority; program bytes stay zero
  return t22Mint([[14, hook], [18, new Uint8Array(64)], [19, new Uint8Array(168)]]);
}

/* ---------------- descriptor / identity ---------------- */

test("PUMP descriptor is drift-pinned to the SPL send registry and logo file", () => {
  assert.deepEqual([...CLAIM_TOKENS], ["SOL", "USDC", "BONK", "PUMP"]);
  assert.deepEqual(CLAIM_SPL_ASSETS.map((a) => a.token), ["USDC", "BONK", "PUMP"]);
  const asset = claimSplAsset("PUMP")!;
  const send = splSendAsset(PUMP_MINT)!;
  assert.equal(asset.mints.mainnet, PUMP_MINT);
  assert.equal(asset.mints.devnet, null);
  assert.equal(asset.decimals, send.decimals);
  assert.equal(asset.programId, send.programId);
  assert.equal(asset.programId, TOKEN_2022_PROGRAM_ID.toBase58());
  assert.equal(asset.unitCeilingRaw, send.unitCeiling / 2n);
  assert.equal(PUMP_CLAIM_UNIT_CEILING_RAW, 7_500_000_000n);
  assert.equal(tokenDecimals("PUMP"), 6);
  assert.equal(asset.freezePolicy, "refuse-live");
  assert.equal(asset.ataSizeBytes, PUMP_ATA_SIZE_BYTES);
  assert.equal(PUMP_ATA_SIZE_BYTES, 175);
  // 512-byte step-rent allowance escrowed; the real 175-byte rent is smaller.
  assert.equal(PUMP_RENT_ALLOWANCE_LAMPORTS, 1_648_000);
  assert.equal(asset.rentAllowanceLamports, PUMP_RENT_ALLOWANCE_LAMPORTS);
  assert.ok(PUMP_RENT_ALLOWANCE_LAMPORTS > PUMP_ATA_RENT);
  assert.equal(PUMP_LOGO_PATH, `/tokens/market/${PUMP_MINT}.svg`);
  const logo = readFileSync(new URL(`../../../public${PUMP_LOGO_PATH}`, import.meta.url));
  assert.equal(createHash("sha256").update(logo).digest("hex"),
    "a4789c39eccab6e82413e5284e56d9787f13b4fdebda9a869eaf602d7a16c3f4");
});

test("PUMP presets fill plain amounts under the ceiling", () => {
  assert.deepEqual(claimPresets("PUMP").map((p) => p.value), ["100", "500", "1000", "5000"]);
  for (const p of claimPresets("PUMP")) assert.ok(BigInt(p.value) * 1_000_000n <= PUMP_CLAIM_UNIT_CEILING_RAW);
});

/* ---------------- Token-2022 admission gate ---------------- */

test("seal-time mint recheck: live PUMP shape passes, every dangerous extension refuses", () => {
  const prog = TOKEN_2022_PROGRAM_ID.toBase58();
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, livePumpMint()).ok, true);
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint()).ok, true);
  // Wrong program / decimals / uninitialized / live freeze.
  assert.equal(checkClaimMintState("PUMP", "mainnet", TOKEN_PROGRAM_ID.toBase58(), livePumpMint()).ok, false);
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([], { decimals: 5 })).ok, false);
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([], { initialized: false })).ok, false);
  const frozen = checkClaimMintState("PUMP", "mainnet", prog, t22Mint([], { freeze: true }));
  assert.equal(frozen.ok, false);
  if (!frozen.ok) assert.match(frozen.reason, /frozen by its issuer/);
  assert.equal(checkClaimMintState("PUMP", "devnet", prog, livePumpMint()).ok, false);
  // Transfer fee: zero config passes, any nonzero bps or max fee refuses.
  const fee = (bps: number, maxFee: bigint, newer = false) => {
    const v = new Uint8Array(108);
    const view = new DataView(v.buffer);
    const off = newer ? 90 : 72;
    view.setBigUint64(off + 8, maxFee, true);
    view.setUint16(off + 16, bps, true);
    return v;
  };
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[1, fee(0, 0n)]])).ok, true);
  const feeRefused = checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[1, fee(25, 1_000n)]]));
  assert.equal(feeRefused.ok, false);
  if (!feeRefused.ok) assert.match(feeRefused.reason, /wouldn't get the full amount/);
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[1, fee(0, 0n, true)]])).ok, true);
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[1, fee(1, 0n, true)]])).ok, false);
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[1, fee(0, 5n)]])).ok, false);
  // Set transfer hook refuses; unset (authority only) passes above.
  const hookSet = new Uint8Array(64);
  hookSet.set(Keypair.generate().publicKey.toBytes(), 32);
  const hookRefused = checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[14, hookSet]]));
  assert.equal(hookRefused.ok, false);
  if (!hookRefused.ok) assert.match(hookRefused.reason, /transfer-hook/);
  // Permanent delegate, non-transferable, confidential, pausable, scaled, interest.
  for (const type of [12, 9, 4, 16, 24, 26, 25, 10]) {
    assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[type, new Uint8Array(64)]])).ok, false, `ext ${type}`);
  }
  // Default-frozen refuses; default-initialized passes.
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[6, new Uint8Array([2])]])).ok, false);
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[6, new Uint8Array([1])]])).ok, true);
  // Unknown, duplicate, malformed TLV and wrong account-type all refuse.
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[99, new Uint8Array(4)]])).ok, false);
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, t22Mint([[18, new Uint8Array(64)], [18, new Uint8Array(64)]])).ok, false);
  const truncated = livePumpMint().slice(0, 200);
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, truncated).ok, false);
  const wrongType = livePumpMint();
  wrongType[165] = 2;
  assert.equal(checkClaimMintState("PUMP", "mainnet", prog, wrongType).ok, false);
  // Classic assets keep the exact 82-byte shape under their own program.
  const classic = new Uint8Array(82);
  classic[44] = 5; classic[45] = 1;
  assert.equal(checkClaimMintState("BONK", "mainnet", TOKEN_PROGRAM_ID.toBase58(), classic).ok, true);
});

/* ---------------- dual cap ---------------- */

test("PUMP dual cap: unit ceiling boundary, dust, and 1 base unit", () => {
  const cheap = quotes(0.00001);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "PUMP", amountRaw: PUMP_CLAIM_UNIT_CEILING_RAW, solPriceUsd: null, coinQuotes: cheap, nowMs: NOW }).ok, true);
  const over = checkClaimAmount({ network: "mainnet", token: "PUMP", amountRaw: PUMP_CLAIM_UNIT_CEILING_RAW + 1n, solPriceUsd: null, coinQuotes: cheap, nowMs: NOW });
  assert.equal(over.ok, false);
  if (!over.ok) assert.match(over.reason, /7,500|7500/);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "PUMP", amountRaw: 1n, solPriceUsd: null, coinQuotes: cheap, nowMs: NOW }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "PUMP", amountRaw: 0n, solPriceUsd: null, coinQuotes: cheap, nowMs: NOW }).ok, false);
});

test("PUMP value cap counts amount + fee + rent allowances + reserve, lower wins", () => {
  const fiveK = 5_000_000_000n; // 5,000 PUMP; debit with fee 5,025 coins
  // Rents: funding (allowance + reserve) + claim allowance + fee allowance.
  assert.equal(checkClaimAmount({ network: "mainnet", token: "PUMP", amountRaw: fiveK, solPriceUsd: null, coinQuotes: quotes(0.000097), nowMs: NOW }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "PUMP", amountRaw: fiveK, solPriceUsd: null, coinQuotes: quotes(0.0001), nowMs: NOW }).ok, false);
  // Partner split allowance is inside the total debit.
  assert.equal(checkClaimAmount({ network: "mainnet", token: "PUMP", amountRaw: fiveK, solPriceUsd: null, coinQuotes: quotes(0.0000975), nowMs: NOW }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "PUMP", amountRaw: fiveK, solPriceUsd: null, coinQuotes: quotes(0.0000975), nowMs: NOW, partnerSplit: true }).ok, false);
});

test("PUMP price refuses stale, divergent, missing quotes; mainnet only", () => {
  const base = { network: "mainnet" as const, token: "PUMP" as const, amountRaw: PUMP_1000, solPriceUsd: null, nowMs: NOW };
  assert.equal(checkClaimAmount({ ...base }).ok, false);
  assert.equal(checkClaimAmount({ ...base, coinQuotes: [null, null] }).ok, false);
  assert.equal(checkClaimAmount({ ...base, coinQuotes: quotes(0.00001, NOW - 121_000) }).ok, false);
  assert.equal(checkClaimAmount({ ...base, coinQuotes: [{ solPerUnit: 0.00001, atMs: NOW }, { solPerUnit: 0.00002, atMs: NOW }] }).ok, false);
  const stale = checkClaimAmount({ ...base, coinQuotes: [null, null] });
  if (!stale.ok) assert.match(stale.reason, /fresh PUMP price/);
  assert.equal(checkClaimAmount({ network: "devnet", token: "PUMP", amountRaw: PUMP_1000, solPriceUsd: null, coinQuotes: quotes(0.00001), nowMs: NOW }).ok, false);
  assert.throws(() => fundPlan({ network: "devnet", token: "PUMP", from: SENDER, claimAddress: RECEIVER, amountRaw: PUMP_1000 }), /mainnet only/);
});

/* ---------------- funding + guard ---------------- */

test("PUMP funding: 0.5% fee on top in PUMP, receiver full, Token-2022 legs, exact guard", () => {
  const claimAddress = claimKeypair(newClaimSeed()).publicKey.toBase58();
  const plan = fundPlan({ network: "mainnet", token: "PUMP", from: SENDER, claimAddress, amountRaw: PUMP_1000 });
  assert.equal(plan.feeRaw, claimFeeRaw(PUMP_1000));
  assert.equal(plan.feeRaw, 5_000_000n); // 5 PUMP
  assert.equal(plan.lamports, PUMP_RENT_ALLOWANCE_LAMPORTS + 10_000);
  const tx = buildFundTx(plan, null, BH, 1);
  assert.doesNotThrow(() => checkFundInstructions(tx.instructions, plan, null, true, undefined, { quotes: quotes(0.00001), nowMs: NOW }));
  // Transfer legs run on Token-2022; ATA creates name it as the token program.
  assert.ok(tx.instructions[2]!.programId.equals(TOKEN_2022_PROGRAM_ID));
  assert.ok(tx.instructions[4]!.programId.equals(TOKEN_2022_PROGRAM_ID));
  assert.ok(tx.instructions[1]!.keys[5]!.pubkey.equals(TOKEN_2022_PROGRAM_ID));
  const dst = getAssociatedTokenAddressSync(new PublicKey(PUMP_MINT), new PublicKey(claimAddress), false, TOKEN_2022_PROGRAM_ID);
  assert.ok(tx.instructions[2]!.keys[2]!.pubkey.equals(dst));
  const review = fundingReview(plan, 5_000);
  assert.equal(review.claimTokenRentLamports, PUMP_RENT_ALLOWANCE_LAMPORTS);
  assert.equal(review.feeTokenRentLamports, PUMP_RENT_ALLOWANCE_LAMPORTS);
  assert.equal(review.feeSolLamports, 0);
  assert.throws(() => checkFundInstructions(tx.instructions, plan, null, true), /fresh PUMP price/);
  assert.throws(() => checkFundInstructions(tx.instructions, plan, null, true, undefined, { quotes: quotes(0.001), nowMs: NOW }), /beta limit/);
});

test("PUMP guard refuses tampered amount, decimals, copycat mint, wrong program, fee, extra legs", () => {
  const claimAddress = claimKeypair(newClaimSeed()).publicKey.toBase58();
  const plan = fundPlan({ network: "mainnet", token: "PUMP", from: SENDER, claimAddress, amountRaw: PUMP_1000 });
  const coin = { quotes: quotes(0.00001), nowMs: NOW };
  const tamper = (fn: (ixs: ReturnType<typeof buildFundTx>["instructions"]) => void) => {
    const tx = buildFundTx(plan, null, BH, 1);
    fn(tx.instructions);
    assert.throws(() => checkFundInstructions(tx.instructions, plan, null, true, undefined, coin));
  };
  tamper((ixs) => { ixs[2]!.data.writeBigUInt64LE(PUMP_1000 + 1n, 1); });
  tamper((ixs) => { ixs[2]!.data[9] = 5; });
  tamper((ixs) => { ixs[2]!.keys[1]!.pubkey = Keypair.generate().publicKey; }); // copycat mint
  tamper((ixs) => { ixs[2]!.programId = TOKEN_PROGRAM_ID; }); // classic program leg
  tamper((ixs) => { ixs[1]!.keys[5]!.pubkey = TOKEN_PROGRAM_ID; }); // ATA create under classic
  tamper((ixs) => { ixs[4]!.data.writeBigUInt64LE(1n, 1); }); // fee leg shrunk
  tamper((ixs) => { ixs.push(ixs[0]!); }); // extra leg
  tamper((ixs) => { ixs[0]!.data.writeBigUInt64LE(BigInt(plan.lamports - 1), 4); }); // rent escrow short
});

/* ---------------- sweep discovery ---------------- */

test("PUMP sweep: receiver with no SOL and no ATA gets full PUMP, leftover allowance sweeps", () => {
  const p = sweepPlan();
  const tx = buildSweepTx(p, BH, 1);
  assert.doesNotThrow(() => checkSweepTx(tx, p));
  assert.equal(tx.instructions.length, 6); // limit, price, create, transfer, close, SOL
  const xfer = tx.instructions[3]!;
  assert.ok(xfer.programId.equals(TOKEN_2022_PROGRAM_ID));
  assert.equal(xfer.data.readBigUInt64LE(1), PUMP_1000);
  assert.equal(xfer.data[9], PUMP_DECIMALS);
  assert.ok(xfer.keys[1]!.pubkey.equals(new PublicKey(PUMP_MINT)));
  assert.ok(tx.instructions[2]!.keys[5]!.pubkey.equals(TOKEN_2022_PROGRAM_ID));
  // SOL remainder: escrowed allowance + reserve - sweep fee - real ATA rent.
  assert.equal(sweepSolLamports(p), PUMP_RENT_ALLOWANCE_LAMPORTS + 10_000 - 8_000 - PUMP_ATA_RENT);
  assert.equal(sweepCuLimit(p), SWEEP_CU_LIMIT);
  // Without a live rent read the step-rent figure for 175 bytes is identical.
  assert.equal(sweepSolLamports(sweepPlan({ rentByToken: undefined })), sweepSolLamports(p));
});

test("PUMP sweep: receiver ATA exists, frozen sides refuse, summary exact", () => {
  const has = sweepPlan({ receiverPumpAta: { kind: "valid", amountRaw: 5n } });
  const tx = buildSweepTx(has, BH, 1);
  assert.equal(tx.instructions.length, 5); // no create
  assert.equal(sweepSolLamports(has), PUMP_RENT_ALLOWANCE_LAMPORTS + 2_000);
  assert.doesNotThrow(() => checkSweepTx(tx, has));
  const frozenClaim = sweepPlan({ holdings: holdings({ pumpAta: { kind: "frozen", amountRaw: PUMP_1000 } }) });
  assert.throws(() => buildSweepTx(frozenClaim, BH, 1), /PUMP account is frozen/);
  const frozenReceiver = sweepPlan({ receiverPumpAta: { kind: "frozen", amountRaw: 0n } });
  assert.throws(() => buildSweepTx(frozenReceiver, BH, 1), /can't receive PUMP/);
  const summary = claimSummary(holdings())!;
  assert.equal(summary.token, "PUMP");
  assert.equal(summary.amount, "1000");
  assert.match(summary.detail, /Exactly 1000 PUMP/);
});

test("all three pinned assets sweep in one tx; copycat/unusable never moves", () => {
  const all = sweepPlan({
    holdings: holdings({
      lamports: PUMP_RENT_ALLOWANCE_LAMPORTS + 2 * TOKEN_ACCOUNT_RENT_LAMPORTS + 10_000,
      usdcRaw: 5_000_000n, usdcAccount: true, ata: { kind: "valid", amountRaw: 5_000_000n },
      bonkRaw: 10_000_000_000n, bonkAccount: true, bonkAta: { kind: "valid", amountRaw: 10_000_000_000n },
    }),
  });
  const tx = buildSweepTx(all, BH, 1);
  assert.equal(sweepCuLimit(all), 140_000);
  assert.doesNotThrow(() => checkSweepTx(tx, all));
  assert.equal(claimSummary(all.holdings)!.amount, "5 USDC + 100000 BONK + 1000 PUMP");
  const dusted = sweepPlan({
    holdings: holdings({ pumpRaw: 0n, pumpAccount: false, pumpAta: { kind: "unusable", reason: "wrong mint" } }),
  });
  const dustTx = buildSweepTx(dusted, BH, 1);
  assert.doesNotThrow(() => checkSweepTx(dustTx, dusted));
  assert.ok(dustTx.instructions.every((ix) => !ix.keys.some((k) => k.pubkey.equals(new PublicKey(PUMP_MINT)))));
});

test("readClaimHoldings discovers PUMP by exact mint/program; copycat and bad extensions unusable", async () => {
  const owner = claimKeypair(newClaimSeed()).publicKey;
  const pumpAta = getAssociatedTokenAddressSync(new PublicKey(PUMP_MINT), owner, false, TOKEN_2022_PROGRAM_ID);
  const accountData = (mint: PublicKey, amount: bigint, exts: Array<[number, Uint8Array]> = [[7, new Uint8Array(0)], [15, new Uint8Array([0])]]) => {
    const body = exts.flatMap(([type, value]) => {
      const head = new Uint8Array(4);
      head[0] = type & 0xff; head[2] = value.length & 0xff;
      return [head, value];
    });
    const data = new Uint8Array(166 + body.reduce((n, b) => n + b.length, 0));
    data.set(mint.toBytes(), 0);
    data.set(owner.toBytes(), 32);
    new DataView(data.buffer).setBigUint64(64, amount, true);
    data[108] = 1;
    data[165] = 2;
    let at = 166;
    for (const b of body) { data.set(b, at); at += b.length; }
    return data;
  };
  assert.equal(accountData(new PublicKey(PUMP_MINT), PUMP_1000).length, PUMP_ATA_SIZE_BYTES);
  const rpc = (pumpData: Uint8Array | null, program = TOKEN_2022_PROGRAM_ID) => ({
    getMultipleAccountsInfo: async (addrs: PublicKey[]) => addrs.map((a) =>
      a.equals(owner) ? { lamports: PUMP_RENT_ALLOWANCE_LAMPORTS + 10_000, owner: SystemProgram.programId, data: new Uint8Array(0) }
      : a.equals(pumpAta) && pumpData ? { lamports: PUMP_ATA_RENT, owner: program, data: pumpData }
      : null),
    getLatestBlockhash: async () => ({ blockhash: BH, lastValidBlockHeight: 1 }),
    simulateTransaction: async () => ({ value: { err: null, logs: [] } }),
    getMinimumBalanceForRentExemption: async (size: number) => size === 175 ? PUMP_ATA_RENT : TOKEN_ACCOUNT_RENT_LAMPORTS,
  });
  const real = await readClaimHoldings(rpc(accountData(new PublicKey(PUMP_MINT), PUMP_1000)) as never, "mainnet", owner.toBase58(), true);
  assert.equal(real.pumpRaw, PUMP_1000);
  assert.equal(real.pumpAccount, true);
  const copycat = await readClaimHoldings(rpc(accountData(Keypair.generate().publicKey, PUMP_1000)) as never, "mainnet", owner.toBase58(), true);
  assert.equal(copycat.pumpRaw, 0n);
  assert.equal(copycat.pumpAta.kind, "unusable");
  const wrongProgram = await readClaimHoldings(rpc(accountData(new PublicKey(PUMP_MINT), PUMP_1000), TOKEN_PROGRAM_ID) as never, "mainnet", owner.toBase58(), true);
  assert.equal(wrongProgram.pumpAta.kind, "unusable");
  // Memo-required and confidential account extensions are unusable, never swept.
  const memo = await readClaimHoldings(rpc(accountData(new PublicKey(PUMP_MINT), PUMP_1000, [[8, new Uint8Array([1])]])) as never, "mainnet", owner.toBase58(), true);
  assert.equal(memo.pumpAta.kind, "unusable");
  const confidential = await readClaimHoldings(rpc(accountData(new PublicKey(PUMP_MINT), PUMP_1000, [[5, new Uint8Array(64)]])) as never, "mainnet", owner.toBase58(), true);
  assert.equal(confidential.pumpAta.kind, "unusable");
  assert.equal(parseTokenAccount(
    { owner: TOKEN_2022_PROGRAM_ID, data: accountData(new PublicKey(PUMP_MINT), 1n) },
    new PublicKey(PUMP_MINT), owner, claimSplAsset("PUMP"),
  ).kind, "valid");
});

test("double-claim race: changed PUMP holdings refuse before signing", async () => {
  const seed = newClaimSeed();
  const owner = claimKeypair(seed).publicKey;
  const pumpAta = getAssociatedTokenAddressSync(new PublicKey(PUMP_MINT), owner, false, TOKEN_2022_PROGRAM_ID);
  const data = new Uint8Array(PUMP_ATA_SIZE_BYTES);
  data.set(new PublicKey(PUMP_MINT).toBytes(), 0);
  data.set(owner.toBytes(), 32);
  new DataView(data.buffer).setBigUint64(64, PUMP_1000 / 2n, true); // half already swept
  data[108] = 1;
  data[165] = 2;
  data[166] = 7; // ImmutableOwner, len 0
  data[170] = 15; data[172] = 1; // TransferHookAccount, len 1
  const rpc = {
    getMultipleAccountsInfo: async (addrs: PublicKey[]) => addrs.map((a) =>
      a.equals(owner) ? { lamports: PUMP_RENT_ALLOWANCE_LAMPORTS + 10_000, owner: SystemProgram.programId, data: new Uint8Array(0) }
      : a.equals(pumpAta) ? { lamports: PUMP_ATA_RENT, owner: TOKEN_2022_PROGRAM_ID, data }
      : null),
    getLatestBlockhash: async () => ({ blockhash: BH, lastValidBlockHeight: 1 }),
    simulateTransaction: async () => ({ value: { err: null, logs: [] } }),
    getMinimumBalanceForRentExemption: async (size: number) => size === 175 ? PUMP_ATA_RENT : TOKEN_ACCOUNT_RENT_LAMPORTS,
  };
  await assert.rejects(
    prepareSweep(rpc as never, "mainnet", seed, RECEIVER, true, holdings()),
    /changed since you saw it/,
  );
  assert.equal(holdingsChanged(holdings(), holdings({ pumpRaw: 1n, pumpAta: { kind: "valid", amountRaw: 1n } })), true);
  assert.equal(holdingsEmpty(holdings({ lamports: 0, pumpRaw: 0n, pumpAccount: false, pumpAta: { kind: "absent" } })), true);
  assert.equal(claimDust(holdings({ lamports: 8_000, pumpRaw: 0n, pumpAccount: false, pumpAta: { kind: "absent" } })), true);
});

/* ---------------- request / receipt / store twins ---------------- */

test("PUMP request: validates, ceilings, no direct pay, unknown asset refuses", () => {
  const req = validateClaimRequest({ token: "PUMP", amount: "1000", handle: "friend" });
  assert.ok(req);
  assert.equal(req.token, "PUMP");
  assert.equal(validateClaimRequest({ token: "PUMP", amount: "7500" })?.amount, "7500");
  assert.equal(validateClaimRequest({ token: "PUMP", amount: "7500.000001" }), null);
  assert.equal(validateClaimRequest({ token: "PUMP", amount: "1000", address: RECEIVER }), null);
  assert.equal(validateClaimRequest({ token: "WIF", amount: "10" }), null);
  assert.equal(validateClaimRequest({ token: "PUMP", amount: "1.0000001" }), null); // 7dp tamper
  const url = buildClaimRequestUrl(req);
  assert.match(url, /card=pump\.1000\.friend\.seal/);
  const decoded = decodeClaimRequestHash(new URL(url).hash);
  assert.equal(decoded.kind, "ok");
  if (decoded.kind === "ok") assert.equal(decoded.request.token, "PUMP");
  const card = parseClaimRequestCard(new URLSearchParams({ v: "1", card: encodeClaimRequestCard(claimRequestCardFromRequest(req)) }));
  assert.equal(card?.token, "PUMP");
});

test("receipt PUMP appended: old checksums unchanged, PUMP round-trips, tamper refuses", () => {
  assert.deepEqual([...REQUEST_ASSETS], ["SOL", "USDC", "ETH", "BNB", "BTC", "GRAM", "BONK", "PUMP"]);
  const fixed = (n: number) => new Uint8Array(n).fill(7);
  // Golden references minted before PUMP existed: index-bound checksum unchanged.
  assert.equal(mintRequestReference("SOL", fixed), "SP-SOL-0W3G-E1R7-0W3G-E1R7-A");
  assert.equal(mintRequestReference("USDC", fixed), "SP-USDC-0W3G-E1R7-0W3G-E1R7-H");
  assert.equal(mintRequestReference("BONK", fixed), "SP-BONK-0W3G-E1R7-0W3G-E1R7-M");
  const pumpRef = mintRequestReference("PUMP", fixed);
  assert.equal(pumpRef, "SP-PUMP-0W3G-E1R7-0W3G-E1R7-V");
  assert.equal(parseRequestReference(pumpRef, "PUMP")?.asset, "PUMP");
  assert.equal(parseRequestReference(pumpRef, "BONK"), null);
  assert.equal(parseRequestReference(pumpRef.slice(0, -1) + "0", "PUMP"), null);
  assert.equal(validateClaimRequest({ token: "BONK", amount: "1000", reference: pumpRef, expiresAt: NOW + 86_400_000, nowMs: NOW }), null);

  const store = new Map<string, string>();
  const kv = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  const outgoing: OutgoingRequest = {
    v: 1, reference: pumpRef, chain: "solana", asset: "PUMP", amount: "1000",
    handle: null, note: null, address: null, mode: "seal", createdAt: NOW, expiresAt: NOW + 86_400_000,
  };
  addOutgoingRequest(kv, outgoing);
  const outgoingRead = readOutgoingRequests(kv);
  assert.equal(outgoingRead.kind !== "corrupt" ? outgoingRead.records[0]?.asset : null, "PUMP");
  const receipt: RequestReceipt = {
    v: 1, id: "r1", reference: pumpRef, chain: "solana", asset: "PUMP", amount: "1000",
    mode: "seal", from: SENDER, to: null, envelope: RECEIVER, claimRecordId: RECEIVER,
    tx: null, status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW,
  };
  addPreparedReceipt(kv, receipt);
  const receiptsRead = readRequestReceipts(kv);
  assert.equal(receiptsRead.kind !== "corrupt" ? receiptsRead.records[0]?.asset : null, "PUMP");
  assert.throws(() => addPreparedReceipt(kv, { ...receipt, id: "r2", mode: "direct", to: RECEIVER, envelope: null, claimRecordId: null }));
  assert.throws(() => addPreparedReceipt(kv, { ...receipt, id: "r3" }), /already exists/);
  const text = formatReceiptText({
    reference: pumpRef, chain: "solana", asset: "PUMP", amount: "1000", mode: "seal",
    from: SENDER, to: null, envelope: RECEIVER, tx: null, status: "prepared", timeMs: NOW,
  });
  assert.equal(parseReceiptText(text)?.asset, "PUMP");
  const practice = practiceReceiptText("1000", "PUMP", NOW, fixed);
  assert.match(practice, /PRACTICE/);
  assert.equal(parseReceiptText(practice), null);
});

test("store: PUMP record valid on mainnet only, decimals exact", () => {
  const rec: ClaimLinkRecord = {
    v: 1, id: RECEIVER, network: "mainnet", token: "PUMP", amount: "1000",
    handle: null, note: null, createdAt: NOW, claimAddress: RECEIVER, ref: null,
    takenBack: false, funding: "confirmed",
    secret: { kind: "sealed", blob: { iv: "aXY=", ct: "Y3Q=" } },
  };
  assert.equal(validClaimLink(rec), true);
  assert.equal(validClaimLink({ ...rec, network: "devnet" }), false);
  assert.equal(validClaimLink({ ...rec, amount: "1.0000001" }), false);
  assert.equal(validClaimLink({ ...rec, token: "WIF" }), false);
});

/* ---------------- fee stats / external ---------------- */

test("partner fee stats: PUMP split proves by exact mint/program, copycat records nothing", () => {
  const partnerWallet = Keypair.generate().publicKey.toBase58();
  const wallets = { gamea: partnerWallet };
  const sig = "5".repeat(88);
  const post = parseClaimFeePost({ ref: "gamea", token: "PUMP", partnerFeeRaw: "2500000", signature: sig });
  assert.ok(post);
  assert.equal(parseClaimFeePost({ ref: "gamea", token: "PUMP", partnerFeeRaw: "999999999", signature: sig }), null);
  const ata = (owner: string) => getAssociatedTokenAddressSync(new PublicKey(PUMP_MINT), new PublicKey(owner), false, TOKEN_2022_PROGRAM_ID).toBase58();
  const leg = (destination: string, amount: string, mint = PUMP_MINT, programId = TOKEN_2022_PROGRAM_ID.toBase58()) => ({
    programId,
    parsed: { type: "transferChecked", info: { authority: SENDER, destination, mint, tokenAmount: { amount, decimals: PUMP_DECIMALS } } },
  });
  const txResult = (mint: string, programId?: string) => ({
    blockTime: Math.floor(NOW / 1000),
    meta: { err: null, innerInstructions: [] },
    transaction: { signatures: [sig], message: { instructions: [
      leg(ata(RECEIVER), PUMP_1000.toString(), mint, programId),
      leg(ata(DEFAULT_FEE_WALLET), "2500000", mint, programId),
      leg(ata(partnerWallet), "2500000", mint, programId),
    ] } },
  });
  const good = verifyClaimFeeTx(txResult(PUMP_MINT), post, NOW, wallets);
  assert.equal(good?.token, "PUMP");
  assert.equal(good?.partnerFeeRaw, "2500000");
  assert.equal(verifyClaimFeeTx(txResult(Keypair.generate().publicKey.toBase58()), post, NOW, wallets), null);
  assert.equal(verifyClaimFeeTx(txResult(PUMP_MINT, TOKEN_PROGRAM_ID.toBase58()), post, NOW, wallets), null);
  const fees = claimFeesFor("gamea", "2027-01", [
    { ref: "gamea", token: "PUMP", partnerFeeRaw: "2500000", signature: sig, month: "2027-01", at: NOW },
  ]);
  assert.equal(fees.pumpRaw, "2500000");
  assert.equal(fees.bonkRaw, "0");
  assert.equal(externalFunded({ lamports: PUMP_RENT_ALLOWANCE_LAMPORTS + 10_000, usdcRaw: 0n, pumpRaw: PUMP_1000 },
    fundPlan({ network: "mainnet", token: "PUMP", from: SENDER, claimAddress: RECEIVER, amountRaw: PUMP_1000 })), true);
  assert.equal(externalFunded({ lamports: PUMP_RENT_ALLOWANCE_LAMPORTS + 10_000, usdcRaw: PUMP_1000, pumpRaw: 0n },
    fundPlan({ network: "mainnet", token: "PUMP", from: SENDER, claimAddress: RECEIVER, amountRaw: PUMP_1000 })), false);
});

/* ---------------- old links unchanged / practice ---------------- */

test("old SOL/USDC/BONK links byte-identical: fragment, funding legs, sweep budgets", () => {
  assert.equal(encodeClaimFragment({ network: "mainnet", seed: new Uint8Array(32).fill(3) }, true),
    "c1mCktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8");
  const solPlan = fundPlan({ network: "mainnet", token: "SOL", from: SENDER, claimAddress: RECEIVER, amountRaw: 100_000_000n });
  assert.doesNotThrow(() => checkFundInstructions(buildFundTx(solPlan, null, BH, 1).instructions, solPlan, null, true));
  const bonkPlan = fundPlan({ network: "mainnet", token: "BONK", from: SENDER, claimAddress: RECEIVER, amountRaw: 10_000_000_000n });
  const bonkTx = buildFundTx(bonkPlan, null, BH, 1);
  assert.ok(bonkTx.instructions[2]!.programId.equals(TOKEN_PROGRAM_ID));
  assert.equal(bonkPlan.lamports, TOKEN_ACCOUNT_RENT_LAMPORTS + 10_000);
  assert.doesNotThrow(() => checkFundInstructions(bonkTx.instructions, bonkPlan, null, true, undefined, { quotes: quotes(0.0000001), nowMs: NOW }));
  const usdcSweep = sweepPlan({
    holdings: holdings({
      lamports: TOKEN_ACCOUNT_RENT_LAMPORTS + 10_000,
      pumpRaw: 0n, pumpAccount: false, pumpAta: { kind: "absent" },
      usdcRaw: 5_000_000n, usdcAccount: true, ata: { kind: "valid", amountRaw: 5_000_000n },
    }),
    rentByToken: undefined,
  });
  assert.equal(sweepCuLimit(usdcSweep), SWEEP_CU_LIMIT);
  assert.equal(sweepSolLamports(usdcSweep), 2_000);
  assert.doesNotThrow(() => checkSweepTx(buildSweepTx(usdcSweep, BH, 1), usdcSweep));
});

test("Practice PUMP is simulated only: no signer, no mainnet path in the page", () => {
  const page = readFileSync(new URL("../../components/vela/practice-claim.tsx", import.meta.url), "utf8");
  assert.match(page, /"PUMP"/);
  assert.ok(!/landSigned|signAndSend|mainnetConnection|prepareSweep|buildFundTx/.test(page));
  const sender = readFileSync(new URL("../../components/vela/claim-links-page.tsx", import.meta.url), "utf8");
  assert.match(sender, /CLAIM_TOKENS\.map/);
  assert.ok(!/"WIF"|"JUP"/.test(sender));
});
