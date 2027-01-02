// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Phase 1 BONK claim links: descriptor drift pins, dual cap, fee, mint-state
 * recheck, sweep discovery, request/receipt/store twins, and the adversarial
 * cases (copycat mint, tampered amount/decimals, dust, cap boundary, stale/
 * divergent/missing price, receiver with no SOL/no ATA, double-claim race,
 * old SOL/USDC unchanged, Practice never mainnet).
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  BONK_CLAIM_UNIT_CEILING_RAW,
  BONK_DECIMALS,
  BONK_LOGO_PATH,
  BONK_MINT,
  CLAIM_SPL_ASSETS,
  CLAIM_TOKENS,
  SWEEP_CU_LIMIT,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  buildFundTx,
  buildSweepTx,
  checkClaimAmount,
  checkClaimMintState,
  checkFundInstructions,
  checkSweepTx,
  claimCoinQuotes,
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
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "./spl-lite.ts";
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
const BONK_100K = 10_000_000_000n; // 100,000 BONK raw (5dp)

beforeEach(() => { process.env.VITE_CLAIM_LINKS_MAINNET = "true"; });
afterEach(() => { delete process.env.VITE_CLAIM_LINKS_MAINNET; });

function holdings(over: Partial<ClaimHoldings> = {}): ClaimHoldings {
  const base: ClaimHoldings = {
    lamports: TOKEN_ACCOUNT_RENT_LAMPORTS + 10_000,
    usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" },
    bonkRaw: BONK_100K, bonkAccount: true, bonkAta: { kind: "valid", amountRaw: BONK_100K },
    pumpRaw: 0n, pumpAccount: false, pumpAta: { kind: "absent" },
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
    receiverBonkAta: { kind: "absent" }, receiverPumpAta: { kind: "absent" },
    ...over,
  };
}
function mintBytes(opts: { decimals?: number; initialized?: boolean; freeze?: boolean; length?: number } = {}): Uint8Array {
  const data = new Uint8Array(opts.length ?? 82);
  data[44] = opts.decimals ?? BONK_DECIMALS;
  data[45] = opts.initialized === false ? 0 : 1;
  data[46] = opts.freeze ? 1 : 0;
  return data;
}

/* ---------------- descriptor / identity ---------------- */

test("BONK descriptor is drift-pinned to the SPL send registry and logo file", () => {
  assert.deepEqual([...CLAIM_TOKENS], ["SOL", "USDC", "BONK", "PUMP"]);
  assert.deepEqual(CLAIM_SPL_ASSETS.map((a) => a.token), ["USDC", "BONK", "PUMP"]);
  const asset = claimSplAsset("BONK")!;
  const send = splSendAsset(BONK_MINT)!;
  assert.equal(asset.mints.mainnet, BONK_MINT);
  assert.equal(asset.mints.devnet, null);
  assert.equal(asset.decimals, send.decimals);
  assert.equal(asset.programId, send.programId);
  assert.equal(asset.unitCeilingRaw, send.unitCeiling / 2n);
  assert.equal(BONK_CLAIM_UNIT_CEILING_RAW, 150_000_000_000n);
  assert.equal(tokenDecimals("BONK"), 5);
  assert.equal(BONK_LOGO_PATH, `/tokens/market/${BONK_MINT}.svg`);
  const logo = readFileSync(new URL(`../../../public${BONK_LOGO_PATH}`, import.meta.url));
  assert.equal(createHash("sha256").update(logo).digest("hex"),
    "74c813c73f8f40b871fc41f8a57d5262da518b7dcd876533c62dd64cecf9de68");
  // USDC stays first and grandfathered; SOL has no descriptor.
  assert.equal(claimSplAsset("USDC")!.freezePolicy, "grandfathered");
  assert.equal(asset.freezePolicy, "refuse-live");
  assert.equal(claimSplAsset("SOL"), null);
});

test("BONK presets fill plain amounts under the ceiling", () => {
  assert.deepEqual(claimPresets("BONK").map((p) => p.value), ["10000", "50000", "100000", "500000"]);
});

/* ---------------- dual cap ---------------- */

test("BONK dual cap: unit ceiling boundary, dust, and 1 base unit", () => {
  const cheap = quotes(0.0000001);
  const atCeiling = checkClaimAmount({ network: "mainnet", token: "BONK", amountRaw: BONK_CLAIM_UNIT_CEILING_RAW, solPriceUsd: null, coinQuotes: cheap, nowMs: NOW });
  assert.equal(atCeiling.ok, true);
  const overCeiling = checkClaimAmount({ network: "mainnet", token: "BONK", amountRaw: BONK_CLAIM_UNIT_CEILING_RAW + 1n, solPriceUsd: null, coinQuotes: cheap, nowMs: NOW });
  assert.equal(overCeiling.ok, false);
  if (!overCeiling.ok) assert.match(overCeiling.reason, /1,500,000|1500000/);
  // 1 base unit (0.00001 BONK) and dust seal fine at a fresh price.
  assert.equal(checkClaimAmount({ network: "mainnet", token: "BONK", amountRaw: 1n, solPriceUsd: null, coinQuotes: cheap, nowMs: NOW }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "BONK", amountRaw: 0n, solPriceUsd: null, coinQuotes: cheap, nowMs: NOW }).ok, false);
});

test("BONK value cap counts amount + fee + every rent + reserve, lower wins", () => {
  const million = 100_000_000_000n; // 1,000,000 BONK; debit with fee 1,005,000 coins
  assert.equal(checkClaimAmount({ network: "mainnet", token: "BONK", amountRaw: million, solPriceUsd: null, coinQuotes: quotes(0.00000048), nowMs: NOW }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "BONK", amountRaw: million, solPriceUsd: null, coinQuotes: quotes(0.0000005), nowMs: NOW }).ok, false);
  // Partner split rent is inside the total debit: same price passes without, refuses with.
  assert.equal(checkClaimAmount({ network: "mainnet", token: "BONK", amountRaw: million, solPriceUsd: null, coinQuotes: quotes(0.00000049), nowMs: NOW }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "BONK", amountRaw: million, solPriceUsd: null, coinQuotes: quotes(0.00000049), nowMs: NOW, partnerSplit: true }).ok, false);
});

test("BONK price refuses stale, divergent, missing, and malformed quotes", () => {
  const base = { network: "mainnet" as const, token: "BONK" as const, amountRaw: BONK_100K, solPriceUsd: null, nowMs: NOW };
  assert.equal(checkClaimAmount({ ...base }).ok, false);
  assert.equal(checkClaimAmount({ ...base, coinQuotes: [null, null] }).ok, false);
  assert.equal(checkClaimAmount({ ...base, coinQuotes: quotes(0.0000001, NOW - 121_000) }).ok, false);
  assert.equal(checkClaimAmount({ ...base, coinQuotes: [{ solPerUnit: 0.0000001, atMs: NOW }, { solPerUnit: 0.0000002, atMs: NOW }] }).ok, false);
  assert.equal(checkClaimAmount({ ...base, coinQuotes: [{ solPerUnit: Number.NaN, atMs: NOW }, { solPerUnit: 0.0000001, atMs: NOW }] }).ok, false);
  // Malformed /api/send-price bodies parse to null quotes, never a guess.
  assert.deepEqual(claimCoinQuotes(null), [null, null]);
  assert.deepEqual(claimCoinQuotes({ quotes: "x" }), [null, null]);
  assert.deepEqual(claimCoinQuotes({ quotes: [{ tokenUsd: "1", solUsd: 100, atMs: NOW }] }), [null, null]);
  const good = claimCoinQuotes({ quotes: [
    { source: "jupiter", tokenUsd: 0.00001, solUsd: 100, atMs: NOW },
    { source: "dexscreener", tokenUsd: 0.0000101, solUsd: 100, atMs: NOW },
  ] });
  assert.equal(checkClaimAmount({ ...base, coinQuotes: good }).ok, true);
});

test("BONK is mainnet only at every creation step", () => {
  assert.equal(checkClaimAmount({ network: "devnet", token: "BONK", amountRaw: BONK_100K, solPriceUsd: null, coinQuotes: quotes(0.0000001), nowMs: NOW }).ok, false);
  assert.throws(() => fundPlan({ network: "devnet", token: "BONK", from: SENDER, claimAddress: RECEIVER, amountRaw: BONK_100K }), /mainnet only/);
});

/* ---------------- funding + guard ---------------- */

test("BONK funding: 0.5% fee on top in BONK, receiver full, exact guard passes", () => {
  const claimAddress = claimKeypair(newClaimSeed()).publicKey.toBase58();
  const plan = fundPlan({ network: "mainnet", token: "BONK", from: SENDER, claimAddress, amountRaw: BONK_100K });
  assert.equal(plan.feeRaw, claimFeeRaw(BONK_100K));
  assert.equal(plan.feeRaw, 50_000_000n); // 500 BONK
  assert.equal(plan.lamports, TOKEN_ACCOUNT_RENT_LAMPORTS + 10_000); // receiver rent + sweep reserve
  const tx = buildFundTx(plan, null, BH, 1);
  assert.doesNotThrow(() => checkFundInstructions(tx.instructions, plan, null, true, undefined, { quotes: quotes(0.0000001), nowMs: NOW }));
  const review = fundingReview(plan, 5_000);
  assert.equal(review.claimTokenRentLamports, TOKEN_ACCOUNT_RENT_LAMPORTS);
  assert.equal(review.feeTokenRentLamports, TOKEN_ACCOUNT_RENT_LAMPORTS);
  assert.equal(review.feeSolLamports, 0);
  // Guard refuses without fresh quotes (signer-enforced cap, not UI-only).
  assert.throws(() => checkFundInstructions(tx.instructions, plan, null, true), /fresh BONK price/);
  assert.throws(() => checkFundInstructions(tx.instructions, plan, null, true, undefined, { quotes: quotes(0.00001), nowMs: NOW }), /beta limit/);
});

test("BONK guard refuses tampered amount, decimals, copycat mint, fee, and extra legs", () => {
  const claimAddress = claimKeypair(newClaimSeed()).publicKey.toBase58();
  const plan = fundPlan({ network: "mainnet", token: "BONK", from: SENDER, claimAddress, amountRaw: BONK_100K });
  const coin = { quotes: quotes(0.0000001), nowMs: NOW };
  const tamper = (fn: (ixs: ReturnType<typeof buildFundTx>["instructions"]) => void) => {
    const tx = buildFundTx(plan, null, BH, 1);
    fn(tx.instructions);
    assert.throws(() => checkFundInstructions(tx.instructions, plan, null, true, undefined, coin));
  };
  tamper((ixs) => { ixs[2]!.data.writeBigUInt64LE(BONK_100K + 1n, 1); }); // amount +1 raw
  tamper((ixs) => { ixs[2]!.data[9] = 6; }); // decimals lie
  tamper((ixs) => { ixs[2]!.keys[1]!.pubkey = Keypair.generate().publicKey; }); // copycat mint
  tamper((ixs) => { ixs[4]!.data.writeBigUInt64LE(1n, 1); }); // fee leg shrunk
  tamper((ixs) => { ixs.push(ixs[0]!); }); // extra leg
  tamper((ixs) => { ixs[0]!.data.writeBigUInt64LE(BigInt(plan.lamports + 1), 4); }); // SOL reserve inflated
});

/* ---------------- mint-state recheck ---------------- */

test("seal-time mint recheck: BONK freeze refuses, USDC grandfathered, shape exact", () => {
  const prog = TOKEN_PROGRAM_ID.toBase58();
  assert.equal(checkClaimMintState("BONK", "mainnet", prog, mintBytes()).ok, true);
  assert.equal(checkClaimMintState("BONK", "mainnet", prog, mintBytes({ freeze: true })).ok, false);
  assert.equal(checkClaimMintState("USDC", "mainnet", prog, mintBytes({ decimals: 6, freeze: true })).ok, true);
  assert.equal(checkClaimMintState("BONK", "mainnet", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", mintBytes()).ok, false);
  assert.equal(checkClaimMintState("BONK", "mainnet", prog, mintBytes({ decimals: 6 })).ok, false);
  assert.equal(checkClaimMintState("BONK", "mainnet", prog, mintBytes({ initialized: false })).ok, false);
  // Extension-bearing shape (transfer-fee/hook/default-frozen live there) refuses.
  assert.equal(checkClaimMintState("BONK", "mainnet", prog, mintBytes({ length: 182 })).ok, false);
  assert.equal(checkClaimMintState("BONK", "devnet", prog, mintBytes()).ok, false);
});

/* ---------------- sweep discovery ---------------- */

test("BONK sweep: receiver with no SOL and no ATA gets full BONK, rent from the link", () => {
  const p = sweepPlan();
  const tx = buildSweepTx(p, BH, 1);
  assert.doesNotThrow(() => checkSweepTx(tx, p));
  // limit, price, create receiver ATA, transferChecked, close, SOL remainder
  assert.equal(tx.instructions.length, 6);
  const xfer = tx.instructions[3]!;
  assert.equal(xfer.data.readBigUInt64LE(1), BONK_100K);
  assert.equal(xfer.data[9], BONK_DECIMALS);
  assert.ok(xfer.keys[1]!.pubkey.equals(new PublicKey(BONK_MINT)));
  // SOL remainder: reserve 10,000 - sweep fee 8,000 (rent allowance spent on receiver ATA)
  assert.equal(sweepSolLamports(p), 2_000);
  assert.equal(sweepCuLimit(p), SWEEP_CU_LIMIT);
});

test("BONK sweep: receiver ATA exists, frozen sides refuse, summary exact", () => {
  const has = sweepPlan({ receiverBonkAta: { kind: "valid", amountRaw: 5n } });
  const tx = buildSweepTx(has, BH, 1);
  assert.equal(tx.instructions.length, 5); // no create
  assert.equal(sweepSolLamports(has), TOKEN_ACCOUNT_RENT_LAMPORTS + 2_000);
  assert.doesNotThrow(() => checkSweepTx(tx, has));
  const frozenClaim = sweepPlan({ holdings: holdings({ bonkAta: { kind: "frozen", amountRaw: BONK_100K } }) });
  assert.throws(() => buildSweepTx(frozenClaim, BH, 1), /BONK account is frozen/);
  const frozenReceiver = sweepPlan({ receiverBonkAta: { kind: "frozen", amountRaw: 0n } });
  assert.throws(() => buildSweepTx(frozenReceiver, BH, 1), /can't receive BONK/);
  const summary = claimSummary(holdings())!;
  assert.equal(summary.token, "BONK");
  assert.equal(summary.amount, "100000");
  assert.match(summary.detail, /Exactly 100000 BONK/);
});

test("both pinned assets sweep in one tx; copycat/unusable never moves", () => {
  const both = sweepPlan({
    holdings: holdings({
      lamports: 3 * TOKEN_ACCOUNT_RENT_LAMPORTS + 10_000,
      usdcRaw: 5_000_000n, usdcAccount: true, ata: { kind: "valid", amountRaw: 5_000_000n },
    }),
  });
  const tx = buildSweepTx(both, BH, 1);
  assert.equal(sweepCuLimit(both), 100_000);
  assert.doesNotThrow(() => checkSweepTx(tx, both));
  const summary = claimSummary(both.holdings)!;
  assert.equal(summary.amount, "5 USDC + 100000 BONK");
  // Unusable BONK account (wrong mint dusted at the address): SOL still sweeps, BONK untouched.
  const dusted = sweepPlan({
    holdings: holdings({ bonkRaw: 0n, bonkAccount: false, bonkAta: { kind: "unusable", reason: "wrong mint" } }),
  });
  const dustTx = buildSweepTx(dusted, BH, 1);
  assert.doesNotThrow(() => checkSweepTx(dustTx, dusted));
  assert.ok(dustTx.instructions.every((ix) => !ix.keys.some((k) => k.pubkey.equals(new PublicKey(BONK_MINT)))));
});

test("readClaimHoldings discovers BONK by exact mint; copycat account is unusable", async () => {
  const owner = claimKeypair(newClaimSeed()).publicKey;
  const bonkAta = getAssociatedTokenAddressSync(new PublicKey(BONK_MINT), owner);
  const accountData = (mint: PublicKey, amount: bigint) => {
    const data = new Uint8Array(165);
    data.set(mint.toBytes(), 0);
    data.set(owner.toBytes(), 32);
    new DataView(data.buffer).setBigUint64(64, amount, true);
    data[108] = 1;
    return data;
  };
  const rpc = (bonkData: Uint8Array | null) => ({
    getMultipleAccountsInfo: async (addrs: PublicKey[]) => addrs.map((a) =>
      a.equals(owner) ? { lamports: 764_475, owner: SystemProgram.programId, data: new Uint8Array(0) }
      : a.equals(bonkAta) && bonkData ? { lamports: TOKEN_ACCOUNT_RENT_LAMPORTS, owner: TOKEN_PROGRAM_ID, data: bonkData }
      : null),
    getLatestBlockhash: async () => ({ blockhash: BH, lastValidBlockHeight: 1 }),
    simulateTransaction: async () => ({ value: { err: null, logs: [] } }),
    getMinimumBalanceForRentExemption: async () => TOKEN_ACCOUNT_RENT_LAMPORTS,
  });
  const real = await readClaimHoldings(rpc(accountData(new PublicKey(BONK_MINT), BONK_100K)) as never, "mainnet", owner.toBase58(), true);
  assert.equal(real.bonkRaw, BONK_100K);
  assert.equal(real.bonkAccount, true);
  const copycat = await readClaimHoldings(rpc(accountData(Keypair.generate().publicKey, BONK_100K)) as never, "mainnet", owner.toBase58(), true);
  assert.equal(copycat.bonkRaw, 0n);
  assert.equal(copycat.bonkAta.kind, "unusable");
  // parseTokenAccount itself refuses a copycat mint account.
  assert.equal(parseTokenAccount({ owner: TOKEN_PROGRAM_ID, data: accountData(Keypair.generate().publicKey, 1n) }, new PublicKey(BONK_MINT), owner).kind, "unusable");
});

test("double-claim race: changed BONK holdings refuse before signing", async () => {
  const seed = newClaimSeed();
  const owner = claimKeypair(seed).publicKey;
  const bonkAta = getAssociatedTokenAddressSync(new PublicKey(BONK_MINT), owner);
  const data = new Uint8Array(165);
  data.set(new PublicKey(BONK_MINT).toBytes(), 0);
  data.set(owner.toBytes(), 32);
  new DataView(data.buffer).setBigUint64(64, BONK_100K / 2n, true); // half already swept
  data[108] = 1;
  const rpc = {
    getMultipleAccountsInfo: async (addrs: PublicKey[]) => addrs.map((a) =>
      a.equals(owner) ? { lamports: 764_475, owner: SystemProgram.programId, data: new Uint8Array(0) }
      : a.equals(bonkAta) ? { lamports: TOKEN_ACCOUNT_RENT_LAMPORTS, owner: TOKEN_PROGRAM_ID, data }
      : null),
    getLatestBlockhash: async () => ({ blockhash: BH, lastValidBlockHeight: 1 }),
    simulateTransaction: async () => ({ value: { err: null, logs: [] } }),
    getMinimumBalanceForRentExemption: async () => TOKEN_ACCOUNT_RENT_LAMPORTS,
  };
  await assert.rejects(
    prepareSweep(rpc as never, "mainnet", seed, RECEIVER, true, holdings()),
    /changed since you saw it/,
  );
  assert.equal(holdingsChanged(holdings(), holdings({ bonkRaw: 1n, bonkAta: { kind: "valid", amountRaw: 1n } })), true);
  assert.equal(holdingsEmpty(holdings({ lamports: 0, bonkRaw: 0n, bonkAccount: false, bonkAta: { kind: "absent" }, pumpRaw: 0n, pumpAccount: false, pumpAta: { kind: "absent" } })), true);
  assert.equal(claimDust(holdings({ lamports: 8_000, bonkRaw: 0n, bonkAccount: false, bonkAta: { kind: "absent" }, pumpRaw: 0n, pumpAccount: false, pumpAta: { kind: "absent" } })), true);
});

/* ---------------- request / receipt / store twins ---------------- */

test("BONK request: validates, ceilings, no direct pay, unknown asset refuses", () => {
  const req = validateClaimRequest({ token: "BONK", amount: "100000", handle: "friend" });
  assert.ok(req);
  assert.equal(req.token, "BONK");
  assert.equal(validateClaimRequest({ token: "BONK", amount: "1500000" })?.amount, "1500000");
  assert.equal(validateClaimRequest({ token: "BONK", amount: "1500000.00001" }), null);
  assert.equal(validateClaimRequest({ token: "BONK", amount: "100000", address: RECEIVER }), null);
  assert.equal(validateClaimRequest({ token: "WIF", amount: "10" }), null);
  assert.equal(validateClaimRequest({ token: "BONK", amount: "1.000001" }), null); // 6dp tamper
  const url = buildClaimRequestUrl(req);
  assert.match(url, /card=bonk\.100000\.friend\.seal/);
  const decoded = decodeClaimRequestHash(new URL(url).hash);
  assert.equal(decoded.kind, "ok");
  if (decoded.kind === "ok") assert.equal(decoded.request.token, "BONK");
  const card = parseClaimRequestCard(new URLSearchParams({ v: "1", card: encodeClaimRequestCard(claimRequestCardFromRequest(req)) }));
  assert.equal(card?.token, "BONK");
});

test("receipt BONK appended: old checksums unchanged, BONK round-trips, tamper refuses", () => {
  assert.deepEqual([...REQUEST_ASSETS], ["SOL", "USDC", "ETH", "BNB", "BTC", "GRAM", "BONK", "PUMP"]);
  const fixed = (n: number) => new Uint8Array(n).fill(7);
  // Golden references minted before BONK existed: index-bound checksum unchanged.
  assert.equal(mintRequestReference("SOL", fixed), "SP-SOL-0W3G-E1R7-0W3G-E1R7-A");
  assert.equal(mintRequestReference("USDC", fixed), "SP-USDC-0W3G-E1R7-0W3G-E1R7-H");
  const bonkRef = mintRequestReference("BONK", fixed);
  assert.equal(parseRequestReference(bonkRef, "BONK")?.asset, "BONK");
  assert.equal(parseRequestReference(bonkRef, "SOL"), null);
  assert.equal(parseRequestReference(bonkRef.slice(0, -1) + "0", "BONK"), null);
  // A BONK reference on a SOL request refuses whole.
  assert.equal(validateClaimRequest({ token: "SOL", amount: "0.1", reference: bonkRef, expiresAt: NOW + 86_400_000, nowMs: NOW }), null);

  const store = new Map<string, string>();
  const kv = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  const outgoing: OutgoingRequest = {
    v: 1, reference: bonkRef, chain: "solana", asset: "BONK", amount: "100000",
    handle: null, note: null, address: null, mode: "seal", createdAt: NOW, expiresAt: NOW + 86_400_000,
  };
  addOutgoingRequest(kv, outgoing);
  const outgoingRead = readOutgoingRequests(kv);
  assert.equal(outgoingRead.kind !== "corrupt" ? outgoingRead.records[0]?.asset : null, "BONK");
  const receipt: RequestReceipt = {
    v: 1, id: "r1", reference: bonkRef, chain: "solana", asset: "BONK", amount: "100000",
    mode: "seal", from: SENDER, to: null, envelope: RECEIVER, claimRecordId: RECEIVER,
    tx: null, status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW,
  };
  addPreparedReceipt(kv, receipt);
  const receiptsRead = readRequestReceipts(kv);
  assert.equal(receiptsRead.kind !== "corrupt" ? receiptsRead.records[0]?.asset : null, "BONK");
  // Direct-pay BONK receipt is tampered shape: refused at write.
  assert.throws(() => addPreparedReceipt(kv, { ...receipt, id: "r2", mode: "direct", to: RECEIVER, envelope: null, claimRecordId: null }));
  // Already-paid guard: second active receipt for the reference refuses.
  assert.throws(() => addPreparedReceipt(kv, { ...receipt, id: "r3" }), /already exists/);
  const text = formatReceiptText({
    reference: bonkRef, chain: "solana", asset: "BONK", amount: "100000", mode: "seal",
    from: SENDER, to: null, envelope: RECEIVER, tx: null, status: "prepared", timeMs: NOW,
  });
  assert.equal(parseReceiptText(text)?.asset, "BONK");
  // Practice BONK receipt is watermarked and never parses as real.
  const practice = practiceReceiptText("100000", "BONK", NOW, fixed);
  assert.match(practice, /PRACTICE/);
  assert.equal(parseReceiptText(practice), null);
});

test("store: BONK record valid on mainnet only, decimals exact", () => {
  const rec: ClaimLinkRecord = {
    v: 1, id: RECEIVER, network: "mainnet", token: "BONK", amount: "100000",
    handle: null, note: null, createdAt: NOW, claimAddress: RECEIVER, ref: null,
    takenBack: false, funding: "confirmed",
    secret: { kind: "sealed", blob: { iv: "aXY=", ct: "Y3Q=" } },
  };
  assert.equal(validClaimLink(rec), true);
  assert.equal(validClaimLink({ ...rec, network: "devnet" }), false);
  assert.equal(validClaimLink({ ...rec, amount: "1.000001" }), false);
  assert.equal(validClaimLink({ ...rec, token: "WIF" }), false);
});

/* ---------------- fee stats / external ---------------- */

test("partner fee stats: BONK split proves by exact mint, copycat records nothing", () => {
  const partnerWallet = Keypair.generate().publicKey.toBase58();
  const wallets = { gamea: partnerWallet };
  const sig = "5".repeat(88);
  const post = parseClaimFeePost({ ref: "gamea", token: "BONK", partnerFeeRaw: "25000000", signature: sig });
  assert.ok(post);
  assert.equal(parseClaimFeePost({ ref: "gamea", token: "WIF", partnerFeeRaw: "1", signature: sig }), null);
  const ata = (owner: string) => getAssociatedTokenAddressSync(new PublicKey(BONK_MINT), new PublicKey(owner)).toBase58();
  const leg = (destination: string, amount: string, mint = BONK_MINT, decimals = BONK_DECIMALS) => ({
    programId: TOKEN_PROGRAM_ID.toBase58(),
    parsed: { type: "transferChecked", info: { authority: SENDER, destination, mint, tokenAmount: { amount, decimals } } },
  });
  const txResult = (mint: string) => ({
    blockTime: Math.floor(NOW / 1000),
    meta: { err: null, innerInstructions: [] },
    transaction: { signatures: [sig], message: { instructions: [
      leg(ata(RECEIVER), BONK_100K.toString(), mint),
      leg(ata(DEFAULT_FEE_WALLET), "25000000", mint),
      leg(ata(partnerWallet), "25000000", mint),
    ] } },
  });
  const good = verifyClaimFeeTx(txResult(BONK_MINT), post, NOW, wallets);
  assert.equal(good?.token, "BONK");
  assert.equal(good?.partnerFeeRaw, "25000000");
  const copycat = verifyClaimFeeTx(txResult(Keypair.generate().publicKey.toBase58()), post, NOW, wallets);
  assert.equal(copycat, null);
  const fees = claimFeesFor("gamea", "2027-01", [
    { ref: "gamea", token: "BONK", partnerFeeRaw: "25000000", signature: sig, month: "2027-01", at: NOW },
  ]);
  assert.equal(fees.bonkRaw, "25000000");
  assert.equal(fees.usdcRaw, "0");
  assert.equal(externalFunded({ lamports: 764_475, usdcRaw: 0n, bonkRaw: BONK_100K },
    fundPlan({ network: "mainnet", token: "BONK", from: SENDER, claimAddress: RECEIVER, amountRaw: BONK_100K })), true);
  assert.equal(externalFunded({ lamports: 764_475, usdcRaw: BONK_100K, bonkRaw: 0n },
    fundPlan({ network: "mainnet", token: "BONK", from: SENDER, claimAddress: RECEIVER, amountRaw: BONK_100K })), false);
});

/* ---------------- old links unchanged / practice ---------------- */

test("old SOL/USDC links byte-identical: fragment, SOL funding, USDC sweep budget", () => {
  assert.equal(encodeClaimFragment({ network: "mainnet", seed: new Uint8Array(32).fill(3) }, true),
    "c1mCktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8");
  const solPlan = fundPlan({ network: "mainnet", token: "SOL", from: SENDER, claimAddress: RECEIVER, amountRaw: 100_000_000n });
  const solTx = buildFundTx(solPlan, null, BH, 1);
  assert.equal(solTx.instructions.length, 2);
  assert.doesNotThrow(() => checkFundInstructions(solTx.instructions, solPlan, null, true));
  const usdcPlan = sweepPlan({
    holdings: holdings({
      bonkRaw: 0n, bonkAccount: false, bonkAta: { kind: "absent" },
      usdcRaw: 5_000_000n, usdcAccount: true, ata: { kind: "valid", amountRaw: 5_000_000n },
    }),
  });
  assert.equal(sweepCuLimit(usdcPlan), SWEEP_CU_LIMIT);
  const usdcTx = buildSweepTx(usdcPlan, BH, 1);
  assert.equal(usdcTx.instructions[0]!.data.readUInt32LE(1), SWEEP_CU_LIMIT);
  assert.doesNotThrow(() => checkSweepTx(usdcTx, usdcPlan));
});

test("Practice BONK is simulated only: no signer, no mainnet path in the page", () => {
  const page = readFileSync(new URL("../../components/vela/practice-claim.tsx", import.meta.url), "utf8");
  assert.match(page, /"BONK"/);
  assert.ok(!/landSigned|signAndSend|mainnetConnection|prepareSweep|buildFundTx/.test(page));
  const sender = readFileSync(new URL("../../components/vela/claim-links-page.tsx", import.meta.url), "utf8");
  assert.match(sender, /CLAIM_TOKENS\.map/);
  assert.ok(!/"WIF"|"JUP"/.test(sender));
});
