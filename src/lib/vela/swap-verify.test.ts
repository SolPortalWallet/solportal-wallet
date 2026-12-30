// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { checkResimulation, checkSwapFeeTerms, decodeJupiterRoute, JUPITER_ROUTE_V2_DISCRIMINATOR, JUPITER_SHARED_ROUTE_V2_DISCRIMINATOR, JUPITER_V6_PROGRAM_ID, swapWatchAccounts, verifySwapTx, type FeePin } from "@/lib/vela/swap-verify";
import { USDC_MINT, WSOL_MINT, type SwapBuildResponse } from "@/lib/vela/mainnet-swap";
import { ASSOCIATED_TOKEN_PROGRAM_ID, findAssociatedTokenAddress, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/vela/pda";
import { DEFAULT_FEE_WALLET } from "@/lib/vela/fee-wallet";
import { sendPreparedSwap, token2022AtaSize, type PreparedSwap } from "@/lib/vela/mainnet-swap-client";
import type { TxSummary, WatchedAccount } from "../../../extension/src/shared/summary.ts";
import { lstBySymbol } from "@/lib/vela/mainnet-stake";

const user = Keypair.generate().publicKey;
const U = user.toBase58();
const attacker = Keypair.generate().publicKey;
const TOKEN = new PublicKey(TOKEN_PROGRAM_ID);
const ATA = new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID);
const JUP = new PublicKey(JUPITER_V6_PROGRAM_ID);
const userWsol = new PublicKey(findAssociatedTokenAddress(U, WSOL_MINT));
const userUsdc = new PublicKey(findAssociatedTokenAddress(U, USDC_MINT));
const FEES_OFF: FeePin = { feesEnabled: false, feeBps: 0, feeWallet: DEFAULT_FEE_WALLET };
const FEES_ON: FeePin = { feesEnabled: true, feeBps: 85, feeWallet: DEFAULT_FEE_WALLET };
const feeAta = findAssociatedTokenAddress(DEFAULT_FEE_WALLET, WSOL_MINT);

const k = (pubkey: PublicKey, isSigner = false, isWritable = true) => ({ pubkey, isSigner, isWritable });
const ataCreate = (ata: PublicKey, owner: PublicKey, mint: string, payer = user) =>
  new TransactionInstruction({ programId: ATA, keys: [k(payer, true), k(ata), k(owner, false, false), k(new PublicKey(mint), false, false), k(SystemProgram.programId, false, false), k(TOKEN, false, false)], data: Buffer.from([1]) });
const syncNative = new TransactionInstruction({ programId: TOKEN, keys: [k(userWsol)], data: Buffer.from([17]) });
const closeWsol = new TransactionInstruction({ programId: TOKEN, keys: [k(userWsol), k(user), k(user, true)], data: Buffer.from([9]) });
/** Jupiter v6 route_v2 / shared_accounts_route_v2 data: scalars at fixed offsets, then a route plan. */
type Route = { inAmount: bigint; quotedOut: bigint; slippageBps: number; feeBps: number; positiveSlippageBps: number; shared: boolean; disc?: string };
const ROUTE: Route = { inAmount: 10_000_000n, quotedOut: 1_400_000n, slippageBps: 50, feeBps: 0, positiveSlippageBps: 0, shared: false };
function routeData(over: Partial<Route> = {}): Buffer {
  const r = { ...ROUTE, ...over };
  const head = Buffer.from(r.disc ?? (r.shared ? JUPITER_SHARED_ROUTE_V2_DISCRIMINATOR : JUPITER_ROUTE_V2_DISCRIMINATOR), "hex");
  const scalars = Buffer.alloc(22);
  scalars.writeBigUInt64LE(r.inAmount, 0);
  scalars.writeBigUInt64LE(r.quotedOut, 8);
  scalars.writeUInt16LE(r.slippageBps, 16);
  scalars.writeUInt16LE(r.feeBps, 18);
  scalars.writeUInt16LE(r.positiveSlippageBps, 20);
  const plan = Buffer.from([1, 0, 0, 0, 7, 0x10, 0x27, 0, 1]); // one step (opaque to the verifier)
  return Buffer.concat([head, r.shared ? Buffer.from([3]) : Buffer.alloc(0), scalars, plan]);
}
const WSOL = new PublicKey(WSOL_MINT);
const USDC = new PublicKey(USDC_MINT);
const jupiter = (extra: PublicKey[] = [], over: Partial<Route> = {}) =>
  new TransactionInstruction({
    programId: JUP,
    keys: over.shared
      ? [k(Keypair.generate().publicKey, false, false), k(user, true), k(userWsol), k(Keypair.generate().publicKey), k(Keypair.generate().publicKey), k(userUsdc), k(WSOL, false, false), k(USDC, false, false), k(TOKEN, false, false), k(TOKEN, false, false), ...extra.map((p) => k(p))]
      : [k(user, true), k(userWsol), k(userUsdc), k(WSOL, false, false), k(USDC, false, false), k(TOKEN, false, false), k(TOKEN, false, false), ...extra.map((p) => k(p))],
    data: routeData(over),
  });

function body(over: Partial<SwapBuildResponse> = {}): SwapBuildResponse {
  return {
    transaction: "",
    lastValidBlockHeight: 1,
    quote: { inputMint: WSOL_MINT, outputMint: USDC_MINT, inAmount: "10000000", outAmount: "1400000", otherAmountThreshold: "1393000", priceImpactPct: "0", slippageBps: 50, route: "x", swapUsdValue: 1.4, platformFeeAmount: null },
    feeBps: 0,
    fee: null,
    feeAccount: null,
    createsFeeAccount: false,
    ...over,
  };
}

function swapTx(...middle: TransactionInstruction[]): VersionedTransaction {
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }),
    ataCreate(userWsol, user, WSOL_MINT),
    SystemProgram.transfer({ fromPubkey: user, toPubkey: userWsol, lamports: 10_000_000 }),
    syncNative,
    ataCreate(userUsdc, user, USDC_MINT),
    ...middle,
  ];
  if (!middle.some((ix) => ix.programId.equals(JUP))) instructions.push(jupiter());
  instructions.push(closeWsol);
  return new VersionedTransaction(new TransactionMessage({ payerKey: user, recentBlockhash: "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N", instructions }).compileToV0Message());
}

test("H3: a normal Jupiter SOL→USDC swap passes the allowlist (shape seen on live /api/swap-build)", () => {
  assert.deepEqual(verifySwapTx(swapTx(), body(), U, undefined, FEES_OFF), { ok: true });
});

test("H3: anything a swap doesn't need is refused", () => {
  const cases: Array<[TransactionInstruction, RegExp]> = [
    [new TransactionInstruction({ programId: TOKEN, keys: [k(userUsdc), k(attacker), k(user, true)], data: Buffer.from([3, 1, 0, 0, 0, 0, 0, 0, 0]) }), /Unexpected token instruction/],
    [new TransactionInstruction({ programId: TOKEN, keys: [k(userUsdc), k(attacker), k(user, true)], data: Buffer.from([4, 1, 0, 0, 0, 0, 0, 0, 0]) }), /spend up to/],
    [new TransactionInstruction({ programId: TOKEN, keys: [k(userUsdc), k(attacker), k(user, true)], data: Buffer.from([9]) }), /Closes your token account/],
    [SystemProgram.transfer({ fromPubkey: user, toPubkey: attacker, lamports: 1 }), /Unexpected System Program/],
    [SystemProgram.transfer({ fromPubkey: user, toPubkey: userWsol, lamports: 20_000_000 }), /wraps more SOL/],
    [ataCreate(new PublicKey(findAssociatedTokenAddress(attacker.toBase58(), USDC_MINT)), attacker, USDC_MINT), /for someone else/],
    [new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [k(user, true)], data: Buffer.from([0]) }), /program SolPortal doesn't allow/],
    [ComputeBudgetProgram.requestHeapFrame({ bytes: 256 * 1024 }), /compute-budget/],
    [jupiter(), /single Jupiter swap/], // plus the default one = two swaps
  ];
  for (const [ix, re] of cases) {
    const extra = ix.programId.equals(JUP) ? [ix, jupiter()] : [ix];
    const r = verifySwapTx(swapTx(...extra), body(), U, undefined, FEES_OFF);
    assert.ok(!r.ok && re.test(r.reason), `${re}: ${JSON.stringify(r)}`);
  }
});

test("H3: a 2 SOL swap (new swap cap) still passes only with allowlisted programs", () => {
  const big = body({ quote: { ...body().quote, inAmount: "2000000000", outAmount: "280000000", otherAmountThreshold: "278600000" } });
  const bigRoute = jupiter([], { inAmount: 2_000_000_000n, quotedOut: 280_000_000n });
  assert.deepEqual(verifySwapTx(swapTx(bigRoute), big, U, undefined, FEES_OFF), { ok: true });
  // An unknown program anywhere in the swap is refused, whatever the amount.
  const unknown = new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [k(user, true), k(userWsol)], data: Buffer.from([1, 2, 3]) });
  const r = verifySwapTx(swapTx(unknown), big, U, undefined, FEES_OFF);
  assert.ok(!r.ok && /program SolPortal doesn't allow/.test(r.reason), JSON.stringify(r));
  // Memo-style program (not on the list) is refused too.
  const memo = new TransactionInstruction({ programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"), keys: [], data: Buffer.from("hi") });
  const m = verifySwapTx(swapTx(memo), big, U, undefined, FEES_OFF);
  assert.ok(!m.ok && /program SolPortal doesn't allow/.test(m.reason), JSON.stringify(m));
});

test("H3: wrong fee payer or an extra signer is refused", () => {
  const other = Keypair.generate().publicKey;
  const t = new VersionedTransaction(new TransactionMessage({ payerKey: other, recentBlockhash: "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N", instructions: [jupiter()] }).compileToV0Message());
  const r = verifySwapTx(t, body(), U, undefined, FEES_OFF);
  assert.ok(!r.ok && /fee payer/.test(r.reason));
});

test("H3: fee terms are pinned to the client's build config", () => {
  // fees off in this build: any fee from the server is refused
  assert.match(checkSwapFeeTerms(body({ feeBps: 85, fee: { mint: WSOL_MINT, side: "input" }, feeAccount: feeAta }), FEES_OFF)!, /doesn't charge/);
  assert.equal(checkSwapFeeTerms(body(), FEES_OFF), null);
  // fees on: exactly 85 bps, the treasury mint, and the ATA of the pinned fee wallet
  const good = body({ feeBps: 85, fee: { mint: WSOL_MINT, side: "input" }, feeAccount: feeAta });
  assert.equal(checkSwapFeeTerms(good, FEES_ON), null);
  assert.match(checkSwapFeeTerms({ ...good, feeBps: 100 }, FEES_ON)!, /isn't SolPortal's 85 bps/);
  assert.match(checkSwapFeeTerms({ ...good, fee: { mint: USDC_MINT, side: "output" } }, FEES_ON)!, /fee token/);
  const stolen = findAssociatedTokenAddress(attacker.toBase58(), WSOL_MINT);
  assert.match(checkSwapFeeTerms({ ...good, feeAccount: stolen }, FEES_ON)!, /isn't SolPortal's fee wallet/);
  assert.match(checkSwapFeeTerms(good, { ...FEES_ON, feeWallet: attacker.toBase58() })!, /isn't SolPortal's fee wallet/);
});

test("H3: with fees on, the Jupiter swap must pay the pinned fee account; its creation must be declared", () => {
  const fee = new PublicKey(feeAta);
  const good = body({ feeBps: 85, fee: { mint: WSOL_MINT, side: "input" }, feeAccount: feeAta, quote: { ...body().quote, platformFeeAmount: "12002" } });
  assert.deepEqual(verifySwapTx(swapTx(jupiter([fee], { feeBps: 85 })), good, U, undefined, FEES_ON), { ok: true });
  const noFee = verifySwapTx(swapTx(jupiter([], { feeBps: 85 })), good, U, undefined, FEES_ON);
  assert.ok(!noFee.ok && /doesn't pay the fee/.test(noFee.reason));
  const create = ataCreate(fee, new PublicKey(DEFAULT_FEE_WALLET), WSOL_MINT);
  const undeclared = verifySwapTx(swapTx(create, jupiter([fee], { feeBps: 85 })), good, U, undefined, FEES_ON);
  assert.ok(!undeclared.ok && /without saying so/.test(undeclared.reason));
  assert.deepEqual(verifySwapTx(swapTx(create, jupiter([fee], { feeBps: 85 })), { ...good, createsFeeAccount: true }, U, undefined, FEES_ON), { ok: true });
});

/** A watched token account: `before`/`after` null means it didn't exist then. */
function acct(account: string, mint: string, owner: string, before: string | null, after: string | null, rent = 2_039_280): WatchedAccount {
  const lam = (amt: string | null) => (amt === null ? 0 : rent + (mint === WSOL_MINT ? Number(amt) : 0));
  return {
    account,
    existedBefore: before !== null,
    existsAfter: after !== null,
    preLamports: lam(before),
    postLamports: lam(after),
    mintBefore: before === null ? null : mint,
    mintAfter: after === null ? null : mint,
    ownerBefore: before === null ? null : owner,
    ownerAfter: after === null ? null : owner,
    amountBefore: before,
    amountAfter: after,
  };
}

/** Default: SOL -> USDC, fees off, the user's (new) USDC ATA receives 1,400,000 (>= 1,393,000 minimum). */
function sim(over: Partial<Extract<TxSummary["simulation"], { ok: true }>> = {}, risks: TxSummary["risks"] = []): TxSummary {
  const w = swapWatchAccounts(body(), U);
  const watched = [acct(w.output[0]!, USDC_MINT, U, null, "1400000"), acct(w.output[1]!, USDC_MINT, U, null, null)];
  return { risks, simulation: { ok: true, solDelta: -0.010005, feeSol: 0.000005, tokenChanges: [], logs: [], unitsConsumed: 1, watched, ...over } } as unknown as TxSummary;
}

/** H3 cases: the H3 checks run first; the H4 output check gets what it needs (SOL out: no minimum). */
function resimH3(s: TxSummary, bb: SwapBuildResponse, r: number | null) {
  const w = swapWatchAccounts(bb, U);
  if (bb.quote.outputMint === WSOL_MINT && s.simulation.ok) {
    const watched = [acct(w.wsol!, WSOL_MINT, U, null, null)];
    return checkResimulation({ ...s, simulation: { ...s.simulation, watched } } as TxSummary, { ...bb, quote: { ...bb.quote, otherAmountThreshold: "0" } }, r, w);
  }
  return checkResimulation(s, bb, r, w);
}

test("H3: the re-simulation of the exact bytes must match what was reviewed", () => {
  const b = body();
  assert.deepEqual(resimH3(sim(), b, 10_000_000), { ok: true });
  assert.ok(!resimH3({ ...sim(), simulation: { ok: false, error: "boom", logs: [] } } as unknown as TxSummary, b, 10_000_000).ok);
  const more = resimH3(sim({ solDelta: -0.5 }), b, 10_000_000);
  assert.ok(!more.ok && /more SOL/.test(more.reason));
  const otherToken = resimH3(sim({ tokenChanges: [{ account: "a", before: "0", after: "0", mint: "Other1111111111111111111111111111111111111", delta: "-5" }] }), b, 10_000_000);
  assert.ok(!otherToken.ok && /didn't choose/.test(otherToken.reason));
  const usdcIn = body({ quote: { ...b.quote, inputMint: USDC_MINT, outputMint: WSOL_MINT, inAmount: "1000000" } });
  assert.ok(resimH3(sim({ solDelta: 0.007, tokenChanges: [{ account: "a", before: "0", after: "0", mint: USDC_MINT, delta: "-1000000" }] }), usdcIn, 0).ok);
  assert.ok(!resimH3(sim({ solDelta: 0.007, tokenChanges: [{ account: "a", before: "0", after: "0", mint: USDC_MINT, delta: "-1000001" }] }), usdcIn, 0).ok);
  const danger = resimH3(sim({}, [{ level: "danger", kind: "owner-change", message: "now belongs to someone else" }]), b, 10_000_000);
  assert.ok(!danger.ok && /belongs to someone else/.test(danger.reason));
  assert.ok(!resimH3(sim(), b, null).ok);
});

test("H3: sendPreparedSwap verifies before signing, and refuses if the signed bytes differ from the verified ones", async () => {
  const t = swapTx();
  const b = body();
  const p = {
    request: { inputMint: WSOL_MINT, outputMint: USDC_MINT, amountRaw: "10000000", slippageBps: 50, user: U, solPriceUsd: 140 },
    build: b,
    tx: t,
    summary: sim(),
    cap: { ok: true, spendLamports: 10_000_000, basis: "x" },
    feeRaw: 0n,
    networkFeeLamports: 5_000,
    networkFeeEstimated: false,
    setupRentLamports: 0,
    simulatedOutflowLamports: 10_000_000,
    preparedAt: 0,
  } as unknown as PreparedSwap;
  let verified = 0;
  await assert.rejects(
    sendPreparedSwap(p, undefined, {
      build: async () => ({ body: b, tx: t }),
      verify: async () => {
        verified++;
        throw new Error("refused by verify");
      },
      signAndSend: async () => "SIG",
    }),
    /refused by verify/,
  );
  assert.equal(verified, 1);
  await assert.rejects(
    sendPreparedSwap(p, undefined, {
      build: async () => ({ body: b, tx: t }),
      verify: async () => {},
      signAndSend: async (_tx, _l, guard) => {
        guard(swapTx(SystemProgram.transfer({ fromPubkey: user, toPubkey: userWsol, lamports: 1 })));
        return "SIG";
      },
    }),
    /changed after its final check/,
  );
  const ok = await sendPreparedSwap(p, undefined, {
    build: async () => ({ body: b, tx: t }),
    verify: async () => {},
    signAndSend: async (tx, _l, guard) => {
      guard(tx);
      return "SIG";
    },
  });
  assert.equal(ok, "SIG");
});

test("H4: the final simulation must deliver the quoted minimum to your own output account", () => {
  const b = body();
  const w = swapWatchAccounts(b, U);
  assert.deepEqual(checkResimulation(sim(), b, 10_000_000, w), { ok: true });
  // No watch / no watched accounts: fail closed.
  assert.ok(!checkResimulation(sim(), b, 10_000_000).ok);
  assert.ok(!checkResimulation(sim({ watched: undefined }), b, 10_000_000, w).ok);
  // Output routed elsewhere: your account gets nothing.
  const routed = checkResimulation(sim({ watched: [acct(w.output[0]!, USDC_MINT, U, null, "0"), acct(w.output[1]!, USDC_MINT, U, null, null)] }), b, 10_000_000, w);
  assert.ok(!routed.ok && /less than the quoted minimum/.test(routed.reason));
  // Below the minimum by one unit.
  assert.ok(!checkResimulation(sim({ watched: [acct(w.output[0]!, USDC_MINT, U, null, "1392999"), acct(w.output[1]!, USDC_MINT, U, null, null)] }), b, 10_000_000, w).ok);
  // Existing account counts only the increase; exactly the minimum passes.
  assert.ok(checkResimulation(sim({ watched: [acct(w.output[0]!, USDC_MINT, U, "500", "1393500"), acct(w.output[1]!, USDC_MINT, U, null, null)] }), b, 10_000_000, w).ok);
  assert.ok(!checkResimulation(sim({ watched: [acct(w.output[0]!, USDC_MINT, U, "1000000", "2000000"), acct(w.output[1]!, USDC_MINT, U, null, null)] }), b, 10_000_000, w).ok);
  // Tokens that land in "your" ATA but now owned by someone else don't count.
  assert.ok(!checkResimulation(sim({ watched: [acct(w.output[0]!, USDC_MINT, attacker.toBase58(), null, "1400000"), acct(w.output[1]!, USDC_MINT, U, null, null)] }), b, 10_000_000, w).ok);
  // A Token-2022 output ATA works too.
  assert.ok(checkResimulation(sim({ watched: [acct(w.output[0]!, USDC_MINT, U, null, null), acct(w.output[1]!, USDC_MINT, U, null, "1400000")] }), b, 10_000_000, w).ok);
});

test("H4: SOL output must arrive in the wallet (net of a closed pre-existing wSOL balance)", () => {
  const b = body({ quote: { ...body().quote, inputMint: USDC_MINT, outputMint: WSOL_MINT, inAmount: "1000000", outAmount: "7000000", otherAmountThreshold: "6965000" } });
  const w = swapWatchAccounts(b, U);
  const usdcOut = [{ account: "a", before: "1000000", after: "0", mint: USDC_MINT, delta: "-1000000" }];
  // Wallet +0.006995 SOL after a 5,000 lamport fee = 7,000,000 received; temp wSOL account opened and closed.
  const good = sim({ solDelta: 0.006995, tokenChanges: usdcOut, watched: [acct(w.wsol!, WSOL_MINT, U, null, null)] });
  assert.deepEqual(checkResimulation(good, b, 0, w), { ok: true });
  const short = sim({ solDelta: 0.0001, tokenChanges: usdcOut, watched: [acct(w.wsol!, WSOL_MINT, U, null, null)] });
  assert.ok(!checkResimulation(short, b, 0, w).ok);
  // Your old wSOL balance (7,000,000) closed back to you isn't swap output.
  const fake = sim({ solDelta: 0.006995 + 0.00203928, tokenChanges: usdcOut, watched: [acct(w.wsol!, WSOL_MINT, U, "7000000", null)] });
  assert.ok(!checkResimulation(fake, b, 0, w).ok);
});

test("H4: the fee account must receive roughly the quoted SolPortal fee", () => {
  // USDC -> SOL? Use SOL -> USDC with the fee on the input (wSOL) side: 85 bps of 10,000,000 = 85,000.
  const feeSide = body({ feeBps: 85, fee: { mint: WSOL_MINT, side: "input" }, feeAccount: feeAta });
  const w = swapWatchAccounts(feeSide, U);
  const out = [acct(w.output[0]!, USDC_MINT, U, null, "1400000"), acct(w.output[1]!, USDC_MINT, U, null, null)];
  const withFee = (after: string | null, before: string | null = "0") => sim({ watched: [...out, acct(feeAta, WSOL_MINT, DEFAULT_FEE_WALLET, before, after)] });
  assert.deepEqual(checkResimulation(withFee("85000"), feeSide, 10_000_000, w), { ok: true });
  // Only listed, never paid.
  assert.ok(!checkResimulation(withFee("0"), feeSide, 10_000_000, w).ok);
  // Inflated fee.
  const inflated = checkResimulation(withFee("850000"), feeSide, 10_000_000, w);
  assert.ok(!inflated.ok && /fee/.test(inflated.reason));
  // Fee account opened in this swap: rent isn't counted against you, fee still checked.
  assert.ok(checkResimulation(withFee("85000", null), { ...feeSide, createsFeeAccount: true }, 10_000_000, w).ok);
  // Fee account not watched at all: fail closed.
  assert.ok(!checkResimulation(sim({ watched: out }), feeSide, 10_000_000, w).ok);

  // Output-side fee (USDC out): quoted 7,000; real output can move within slippage.
  // Audit M7: the expected fee is recomputed (1,400,000 * 50 / 9,950 = 7,035), not read from platformFeeAmount.
  const outFee = body({ feeBps: 50, fee: { mint: USDC_MINT, side: "output" }, feeAccount: findAssociatedTokenAddress(DEFAULT_FEE_WALLET, USDC_MINT), quote: { ...body().quote, platformFeeAmount: "100" } });
  const wo = swapWatchAccounts(outFee, U);
  const of = (fee: string) => sim({ watched: [...out, acct(outFee.feeAccount!, USDC_MINT, DEFAULT_FEE_WALLET, "10", String(10 + Number(fee)))] });
  assert.ok(checkResimulation(of("7035"), outFee, 10_000_000, wo).ok);
  assert.ok(checkResimulation(of("7000"), outFee, 10_000_000, wo).ok);
  assert.ok(!checkResimulation(of("6990"), outFee, 10_000_000, wo).ok);
  assert.ok(!checkResimulation(of("14000"), outFee, 10_000_000, wo).ok);
  assert.ok(!checkResimulation(of("100"), outFee, 10_000_000, wo).ok);
});

/* ---------------- audit M6: Jupiter route instruction decode / bind ---------------- */

test("M6: route_v2 and shared_accounts_route_v2 decode at their fixed offsets", () => {
  const r = decodeJupiterRoute(routeData({ inAmount: 123n, quotedOut: 456n, slippageBps: 75, feeBps: 85, positiveSlippageBps: 0 }))!;
  assert.equal(r.kind, "route_v2");
  assert.equal(r.inAmount, 123n);
  assert.equal(r.quotedOutAmount, 456n);
  assert.equal(r.slippageBps, 75);
  assert.equal(r.platformFeeBps, 85);
  const s = decodeJupiterRoute(routeData({ shared: true, inAmount: 9n, quotedOut: 8n }))!;
  assert.equal(s.kind, "shared_accounts_route_v2");
  assert.equal(s.inAmount, 9n);
  assert.equal(s.quotedOutAmount, 8n);
  assert.deepEqual([s.authorityIndex, s.sourceMintIndex, s.destinationMintIndex], [1, 6, 7]);
  // Unknown / V1 / ExactOut discriminators and truncated data fail closed.
  for (const disc of ["e517cb977ae3ad2a" /* route (V1) */, "c1209b3341d69c81" /* shared_accounts_route (V1) */, "d033ef977b2bed5c" /* exact_out_route */, "0000000000000000"]) {
    assert.equal(decodeJupiterRoute(routeData({ disc })), null, disc);
  }
  assert.equal(decodeJupiterRoute(routeData().subarray(0, 20)), null);
  assert.equal(decodeJupiterRoute(new Uint8Array([229, 1, 2, 3])), null);
});

test("M6: the shared-accounts V2 swap passes when it matches what was approved", () => {
  assert.deepEqual(verifySwapTx(swapTx(jupiter([], { shared: true })), body(), U, undefined, FEES_OFF), { ok: true });
});

test("M6: the Jupiter instruction must enforce exactly the approved input, minimum and fee", () => {
  const cases: Array<[Partial<Route>, FeePin, SwapBuildResponse, RegExp]> = [
    [{ inAmount: 10_000_001n }, FEES_OFF, body(), /different amount/],
    [{ inAmount: 9_999_999n }, FEES_OFF, body(), /different amount/],
    // Wider slippage than approved: 1,400,000 * 0.98 = 1,372,000 < 1,393,000 shown.
    [{ slippageBps: 200 }, FEES_OFF, body(), /less than the minimum you approved/],
    [{ quotedOut: 1_390_000n }, FEES_OFF, body(), /less than the minimum you approved/],
    [{ slippageBps: 5_000, quotedOut: 10_000_000n }, FEES_OFF, body(), /more slippage/],
    [{ feeBps: 85 }, FEES_OFF, body(), /fee \(85 bps\) isn't the 0 bps/],
    [{ positiveSlippageBps: 50 }, FEES_OFF, body(), /better price/],
    [{ disc: "e517cb977ae3ad2a" }, FEES_OFF, body(), /can't read/],
  ];
  for (const [over, pin, b, re] of cases) {
    const r = verifySwapTx(swapTx(jupiter([], over)), b, U, undefined, pin);
    assert.ok(!r.ok && re.test(r.reason), `${JSON.stringify(over, (_k, v) => (typeof v === "bigint" ? String(v) : v))}: ${JSON.stringify(r)}`);
  }
  // Fees on: the instruction's bps must be the pinned 85.
  const fee = new PublicKey(feeAta);
  const good = body({ feeBps: 85, fee: { mint: WSOL_MINT, side: "input" }, feeAccount: feeAta, quote: { ...body().quote, platformFeeAmount: "12002" } });
  for (const bps of [0, 84, 86, 255]) {
    const r = verifySwapTx(swapTx(jupiter([fee], { feeBps: bps })), good, U, undefined, FEES_ON);
    assert.ok(!r.ok && /isn't the 85 bps/.test(r.reason), `${bps}: ${JSON.stringify(r)}`);
  }
  // One rounding unit of slack on the minimum (1,392,999 encoded vs 1,393,000 shown) is allowed; two is not.
  assert.ok(verifySwapTx(swapTx(jupiter([], { quotedOut: 1_399_999n })), body(), U, undefined, FEES_OFF).ok);
  assert.ok(!verifySwapTx(swapTx(jupiter([], { quotedOut: 1_399_997n })), body(), U, undefined, FEES_OFF).ok);
});

test("M6: wrong pair or a different signing authority inside the Jupiter instruction is refused", () => {
  const swapped = new TransactionInstruction({ programId: JUP, keys: [k(user, true), k(userWsol), k(userUsdc), k(USDC, false, false), k(WSOL, false, false)], data: routeData() });
  const r = verifySwapTx(swapTx(swapped), body(), U, undefined, FEES_OFF);
  assert.ok(!r.ok && /different pair/.test(r.reason), JSON.stringify(r));
  const other = new TransactionInstruction({ programId: JUP, keys: [k(attacker), k(userWsol), k(userUsdc), k(WSOL, false, false), k(USDC, false, false)], data: routeData() });
  const o = verifySwapTx(swapTx(other), body(), U, undefined, FEES_OFF);
  assert.ok(!o.ok && /signed by your wallet/.test(o.reason), JSON.stringify(o));
});

test("M6/#4: at swipe time the instruction is bound to the REVIEWED minimum, not the rebuilt quote's", () => {
  // The rebuilt quote is internally consistent but lower than what the user approved.
  const rebuilt = body({ quote: { ...body().quote, outAmount: "1300000", otherAmountThreshold: "1293500" } });
  const tx = swapTx(jupiter([], { quotedOut: 1_300_000n }));
  assert.ok(verifySwapTx(tx, rebuilt, U, undefined, FEES_OFF).ok);
  const r = verifySwapTx(tx, rebuilt, U, undefined, FEES_OFF, body().quote);
  assert.ok(!r.ok && /minimum you approved/.test(r.reason), JSON.stringify(r));
});

test("M7: a quote whose threshold or fee doesn't add up is refused before signing", () => {
  const lowMin = body({ quote: { ...body().quote, otherAmountThreshold: "1000000" } });
  const r = verifySwapTx(swapTx(), lowMin, U, undefined, FEES_OFF);
  assert.ok(!r.ok && /minimum received doesn't match/.test(r.reason), JSON.stringify(r));
  const fee = new PublicKey(feeAta);
  const inflated = body({ feeBps: 85, fee: { mint: WSOL_MINT, side: "input" }, feeAccount: feeAta, quote: { ...body().quote, platformFeeAmount: "850000" } });
  const f = verifySwapTx(swapTx(jupiter([fee], { feeBps: 85 })), inflated, U, undefined, FEES_ON);
  assert.ok(!f.ok && /fee doesn't match/.test(f.reason), JSON.stringify(f));
  const missing = body({ feeBps: 85, fee: { mint: WSOL_MINT, side: "input" }, feeAccount: feeAta });
  const m = verifySwapTx(swapTx(jupiter([fee], { feeBps: 85 })), missing, U, undefined, FEES_ON);
  assert.ok(!m.ok && /missing/.test(m.reason), JSON.stringify(m));
});

test("Stake signer binding: fees on still requires 0 bps, and only for pinned capped LST terms", () => {
  const jito = lstBySymbol("JitoSOL")!;
  const stake = body({ quote: { ...body().quote, outputMint: jito.mint, outAmount: "8000000", otherAmountThreshold: "7960000" } });
  assert.equal(checkSwapFeeTerms(stake, FEES_ON, "stake"), null);
  // The same pair through normal Swap does not inherit the exemption.
  assert.match(checkSwapFeeTerms(stake, FEES_ON, "swap")!, /isn't SolPortal's 85 bps/);
  // A normal pair, wider slippage, over-cap stake, or any fee terms cannot use Stake.
  assert.match(checkSwapFeeTerms(body(), FEES_ON, "stake")!, /pinned/);
  assert.match(checkSwapFeeTerms({ ...stake, quote: { ...stake.quote, slippageBps: 51 } }, FEES_ON, "stake")!, /0.5%/);
  assert.match(checkSwapFeeTerms({ ...stake, quote: { ...stake.quote, inAmount: "500000001" } }, FEES_ON, "stake")!, /beta staking/);
  assert.match(checkSwapFeeTerms({ ...stake, feeBps: 85, fee: { mint: WSOL_MINT, side: "input" }, feeAccount: feeAta }, FEES_ON, "stake")!, /no SolPortal fee/);

  const userJito = new PublicKey(findAssociatedTokenAddress(U, jito.mint));
  const route = (feeBps: number) => new TransactionInstruction({
    programId: JUP,
    keys: [k(user, true), k(userWsol), k(userJito), k(WSOL, false, false), k(new PublicKey(jito.mint), false, false), k(TOKEN, false, false), k(TOKEN, false, false)],
    data: routeData({ quotedOut: 8_000_000n, feeBps }),
  });
  assert.deepEqual(verifySwapTx(swapTx(route(0)), stake, U, undefined, FEES_ON, stake.quote, "stake"), { ok: true });
  const encodedFee = verifySwapTx(swapTx(route(85)), stake, U, undefined, FEES_ON, stake.quote, "stake");
  assert.ok(!encodedFee.ok && /fee \(85 bps\) isn't the 0 bps/.test(encodedFee.reason), JSON.stringify(encodedFee));

  // Wider encoded slippage is refused even if an inflated quoted output still meets the minimum.
  const wide = new TransactionInstruction({
    programId: JUP,
    keys: [k(user, true), k(userWsol), k(userJito), k(WSOL, false, false), k(new PublicKey(jito.mint), false, false), k(TOKEN, false, false), k(TOKEN, false, false)],
    data: routeData({ quotedOut: 9_000_000n, slippageBps: 500, feeBps: 0 }),
  });
  const wideCheck = verifySwapTx(swapTx(wide), stake, U, undefined, FEES_ON, stake.quote, "stake");
  assert.ok(!wideCheck.ok && /slippage \(500 bps\) isn't the 50 bps/.test(wideCheck.reason), JSON.stringify(wideCheck));

  // Unstake direction has the same encoded 0 bps binding.
  const unstake = body({ quote: { ...body().quote, inputMint: jito.mint, outputMint: WSOL_MINT, inAmount: "8000000", outAmount: "10000000", otherAmountThreshold: "9950000" } });
  const unstakeRoute = (feeBps: number) => new TransactionInstruction({
    programId: JUP,
    keys: [k(user, true), k(userJito), k(userWsol), k(new PublicKey(jito.mint), false, false), k(WSOL, false, false), k(TOKEN, false, false), k(TOKEN, false, false)],
    data: routeData({ inAmount: 8_000_000n, quotedOut: 10_000_000n, feeBps }),
  });
  const unstakeTx = (feeBps: number) => new VersionedTransaction(new TransactionMessage({
    payerKey: user,
    recentBlockhash: "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N",
    instructions: [unstakeRoute(feeBps)],
  }).compileToV0Message());
  assert.deepEqual(verifySwapTx(unstakeTx(0), unstake, U, undefined, FEES_ON, unstake.quote, "stake"), { ok: true });
  const unstakeFee = verifySwapTx(unstakeTx(85), unstake, U, undefined, FEES_ON, unstake.quote, "stake");
  assert.ok(!unstakeFee.ok && /fee \(85 bps\) isn't the 0 bps/.test(unstakeFee.reason), JSON.stringify(unstakeFee));
});

test("Token-2022 ATA rent size comes from GetAccountDataSize, not the classic 165 bytes", async () => {
  const mint = Keypair.generate().publicKey.toBase58();
  let seen: VersionedTransaction | null = null;
  const returned = Buffer.alloc(8);
  returned.writeBigUInt64LE(179n);
  const fake = {
    getLatestBlockhash: async () => ({ blockhash: "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N", lastValidBlockHeight: 1 }),
    simulateTransaction: async (tx: VersionedTransaction) => {
      seen = tx;
      return { value: { err: null, returnData: { programId: TOKEN_2022_PROGRAM_ID, data: [returned.toString("base64"), "base64"] } } };
    },
  } as unknown as Parameters<typeof token2022AtaSize>[0];
  assert.equal(await token2022AtaSize(fake, U, mint), 179);
  assert.deepEqual([...seen!.message.compiledInstructions[0]!.data], [21, 7, 0]); // GetAccountDataSize + ImmutableOwner

  const malformed = {
    getLatestBlockhash: fake.getLatestBlockhash,
    simulateTransaction: async () => ({ value: { err: null, returnData: { programId: TOKEN_2022_PROGRAM_ID, data: [Buffer.from([179]).toString("base64"), "base64"] } } }),
  } as unknown as Parameters<typeof token2022AtaSize>[0];
  await assert.rejects(token2022AtaSize(malformed, U, mint), /account size/);
});

test("batch2: Jupiter destination redirected to attacker ATA is refused", () => {
  const evil = new TransactionInstruction({
    programId: JUP,
    keys: [k(user, true), k(userWsol), k(new PublicKey(findAssociatedTokenAddress(attacker.toBase58(), USDC_MINT))), k(WSOL, false, false), k(USDC, false, false), k(TOKEN, false, false), k(TOKEN, false, false)],
    data: routeData(),
  });
  const r = verifySwapTx(swapTx(evil), body(), U, undefined, FEES_OFF);
  assert.ok(!r.ok && /send the output to someone else/.test(r.reason), JSON.stringify(r));
  const evilShared = new TransactionInstruction({
    programId: JUP,
    keys: [k(Keypair.generate().publicKey, false, false), k(user, true), k(userWsol), k(Keypair.generate().publicKey), k(Keypair.generate().publicKey), k(attacker), k(WSOL, false, false), k(USDC, false, false)],
    data: routeData({ shared: true }),
  });
  const r2 = verifySwapTx(swapTx(evilShared), body(), U, undefined, FEES_OFF);
  assert.ok(!r2.ok && /send the output to someone else/.test(r2.reason), JSON.stringify(r2));
});
