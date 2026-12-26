// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  earnClaimMessage,
  earnConsumptionKeys,
  planEarnMint,
  verifyEarnTx,
  type EarnClaim,
} from "./solomon-pass-earn.ts";

const WALLET = "7fTy111111111111111111111111111111111111111";
const OTHER = "9e1E111111111111111111111111111111111111111";
const FEE_WALLET = "GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c";
const ACCT_A = "AcctA11111111111111111111111111111111111111";
const ACCT_B = "AcctB11111111111111111111111111111111111111";
const SIG = "5".repeat(88);
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const SYSTEM = "11111111111111111111111111111111";
const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const WSOL = "So11111111111111111111111111111111111111112";
const USDC_DEVNET = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const MEME = "Meme111111111111111111111111111111111111111";
const FEE_ATA = "FeeAta1111111111111111111111111111111111111";
const SRC_ACCT = "SrcAcct111111111111111111111111111111111111";
const DST_ACCT = "DstAcct111111111111111111111111111111111111";
const EVENT_AUTH = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";
const NOW = 1_767_000_000_000;

// base58 encode for Jupiter ix data fixtures
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = "1" + s; else break; }
  return s || "1";
}
function jupiterData(inAmount: bigint, quotedOut: bigint, feeBps = 85, slippageBps = 50): string {
  const buf = Buffer.alloc(8 + 22 + 4);
  Buffer.from("bb64facc31c4af14", "hex").copy(buf, 0); // route_v2 discriminator (swap-verify.ts)
  buf.writeBigUInt64LE(inAmount, 8);
  buf.writeBigUInt64LE(quotedOut, 16);
  buf.writeUInt16LE(slippageBps, 24);
  buf.writeUInt16LE(feeBps, 26);
  buf.writeUInt16LE(0, 28);
  return b58encode(buf);
}

type Ix = Record<string, unknown>;
function txResult(opts: {
  keys: string[];
  pre: number[];
  post: number[];
  ixs: Ix[];
  fee?: number;
  err?: unknown;
  sig?: string;
  signers?: string[];
  preToken?: unknown[];
  postToken?: unknown[];
}) {
  return {
    slot: 123_456,
    blockTime: Math.floor(NOW / 1000) - 60,
    meta: { err: opts.err ?? null, fee: opts.fee ?? 5_000, preBalances: opts.pre, postBalances: opts.post, preTokenBalances: opts.preToken ?? [], postTokenBalances: opts.postToken ?? [], innerInstructions: [] },
    transaction: {
      signatures: [opts.sig ?? SIG],
      message: {
        accountKeys: opts.keys.map((pubkey) => ({ pubkey, signer: (opts.signers ?? [WALLET]).includes(pubkey), writable: true })),
        instructions: opts.ixs,
      },
    },
  };
}
const closeIx = (account: string, programId = TOKEN, owner = WALLET, destination = WALLET): Ix => ({
  programId, parsed: { type: "closeAccount", info: { account, destination, owner } },
});
const feeIx = (lamports: number, destination = FEE_WALLET): Ix => ({
  programId: SYSTEM, parsed: { type: "transfer", info: { source: WALLET, destination, lamports } },
});

/** One standard rent close: gross 2,039,280, 2% fee leg, 5,000 tx fee. */
function reclaimTx(over: Partial<Parameters<typeof txResult>[0]> = {}) {
  const gross = 2_039_280, feeLeg = 40_785, fee = 5_000;
  return txResult({
    keys: [WALLET, ACCT_A, FEE_WALLET],
    pre: [10_000_000, gross, 0],
    post: [10_000_000 + gross - feeLeg - fee, 0, feeLeg],
    ixs: [closeIx(ACCT_A), feeIx(feeLeg)],
    fee, ...over,
  });
}
const reclaimClaim: EarnClaim = { wallet: WALLET, signature: SIG, kind: "reclaim" };
const swapClaim: EarnClaim = { wallet: WALLET, signature: SIG, kind: "swap" };
const baseOpts = { finalized: true, network: "devnet" as const, now: NOW };

describe("Solomon Pass earn verifier — reclaim", () => {
  it("accepts a signer-bound finalized reclaim above the net floor", () => {
    const r = verifyEarnTx(reclaimTx(), reclaimClaim, baseOpts);
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.equal(r.record.kind, "reclaim");
      assert.equal(r.record.closeCount, 1);
      assert.equal(r.record.grossLamports, "2039280");
      assert.equal(r.record.netLamports, String(2_039_280 - 40_785 - 5_000));
    }
  });

  it("accepts two small closes under the lamport floor", () => {
    const g = 750_000, fee = 5_000, feeLeg = 30_000; // exact 2% of 1_500_000 gross
    const r = verifyEarnTx(txResult({
      keys: [WALLET, ACCT_A, ACCT_B, FEE_WALLET], pre: [10_000_000, g, g, 0],
      post: [10_000_000 + 2 * g - feeLeg - fee, 0, 0, feeLeg],
      ixs: [closeIx(ACCT_A), closeIx(ACCT_B, TOKEN22), feeIx(feeLeg)], fee,
    }), reclaimClaim, baseOpts);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.record.closeCount, 2);
  });

  it("rejects one dust close below both floors", () => {
    const g = 900_000, fee = 5_000, feeLeg = 18_000;
    const r = verifyEarnTx(txResult({
      keys: [WALLET, ACCT_A, FEE_WALLET], pre: [10_000_000, g, 0], post: [10_000_000 + g - feeLeg - fee, 0, feeLeg],
      ixs: [closeIx(ACCT_A), feeIx(feeLeg)], fee,
    }), reclaimClaim, baseOpts);
    assert.equal(r.ok, false); // below net floor and below the minimum fee leg
  });

  it("rejects dummy accounts created in the same transaction", () => {
    // preBalance 0 = did not exist before this tx (create-then-close farming)
    const r = verifyEarnTx(reclaimTx({ pre: [10_000_000, 0, 0] }), reclaimClaim, baseOpts);
    assert.equal(r.ok, false);
    // explicit create for the closed account, even with a pre-balance shown
    const r2 = verifyEarnTx(reclaimTx({
      ixs: [{ programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", parsed: { type: "create", info: { account: ACCT_A, source: WALLET, wallet: WALLET } } }, closeIx(ACCT_A), feeIx(40_785)],
    }), reclaimClaim, baseOpts);
    assert.equal(r2.ok, false);
  });

  it("rejects unfinalized, failed, wrong-signature and wrong-signer transactions", () => {
    assert.equal(verifyEarnTx(reclaimTx(), reclaimClaim, { ...baseOpts, finalized: false }).ok, false);
    assert.equal(verifyEarnTx(reclaimTx(), reclaimClaim, { ...baseOpts, minBlockTime: Math.floor(NOW / 1000) }).ok, false);
    assert.equal(verifyEarnTx(reclaimTx({ err: { InstructionError: [0, "Custom"] } }), reclaimClaim, baseOpts).ok, false);
    assert.equal(verifyEarnTx(reclaimTx({ sig: "6".repeat(88) }), reclaimClaim, baseOpts).ok, false);
    assert.equal(verifyEarnTx(reclaimTx({ signers: [OTHER] }), reclaimClaim, baseOpts).ok, false);
    assert.equal(verifyEarnTx(reclaimTx({ keys: [WALLET, ACCT_A, FEE_WALLET, OTHER], pre: [10_000_000, 2_039_280, 0, 0], post: [10_000_000 + 2_039_280 - 40_785 - 5_000, 0, 40_785, 0], signers: [WALLET, OTHER] }), reclaimClaim, baseOpts).ok, false);
  });

  it("rejects closes owned by or paid to someone else, and duplicate closes", () => {
    assert.equal(verifyEarnTx(reclaimTx({ ixs: [closeIx(ACCT_A, TOKEN, OTHER), feeIx(40_785)] }), reclaimClaim, baseOpts).ok, false);
    assert.equal(verifyEarnTx(reclaimTx({ ixs: [closeIx(ACCT_A, TOKEN, WALLET, OTHER), feeIx(40_785)] }), reclaimClaim, baseOpts).ok, false);
    assert.equal(verifyEarnTx(reclaimTx({ ixs: [closeIx(ACCT_A), closeIx(ACCT_A), feeIx(40_785)] }), reclaimClaim, baseOpts).ok, false);
  });

  it("rejects a fee leg to an unpinned wallet or above 2% of gross", () => {
    assert.equal(verifyEarnTx(reclaimTx({ ixs: [closeIx(ACCT_A), feeIx(40_785, OTHER)] }), reclaimClaim, baseOpts).ok, false);
    const big = 500_000;
    const r = verifyEarnTx(txResult({
      keys: [WALLET, ACCT_A, FEE_WALLET], pre: [10_000_000, 2_039_280, 0],
      post: [10_000_000 + 2_039_280 - big - 5_000, 0, big],
      ixs: [closeIx(ACCT_A), feeIx(big)], fee: 5_000,
    }), reclaimClaim, baseOpts);
    assert.equal(r.ok, false);
  });

  it("rejects zero-fee, dust-fee, underpaid and split fee legs (sybil farming)", () => {
    const gross = 2_039_280, fee = 5_000;
    const mk = (legs: number[]) => {
      const total = legs.reduce((a, b) => a + b, 0);
      return txResult({
        keys: [WALLET, ACCT_A, FEE_WALLET], pre: [10_000_000, gross, 0],
        post: [10_000_000 + gross - total - fee, 0, total],
        ixs: [closeIx(ACCT_A), ...legs.map((l) => feeIx(l))], fee,
      });
    };
    assert.equal(verifyEarnTx(mk([]), reclaimClaim, baseOpts).ok, false); // zero fee: the farming hole
    assert.equal(verifyEarnTx(mk([1]), reclaimClaim, baseOpts).ok, false); // dust fee
    assert.equal(verifyEarnTx(mk([40_784]), reclaimClaim, baseOpts).ok, false); // 1 lamport under exact 2%
    assert.equal(verifyEarnTx(mk([20_000, 20_785]), reclaimClaim, baseOpts).ok, false); // split legs
    assert.equal(verifyEarnTx(mk([40_785]), reclaimClaim, baseOpts).ok, true); // exact leg passes
    // fee wallet balance delta must equal the leg (no phantom fee)
    const phantom = reclaimTx({ post: [10_000_000 + gross - 40_785 - fee, 0, 0] });
    assert.equal(verifyEarnTx(phantom, reclaimClaim, baseOpts).ok, false);
  });

  it("rejects when the wallet balance delta does not reconcile (hidden outflow)", () => {
    const r = verifyEarnTx(reclaimTx({ post: [10_000_000, 0, 40_785] }), reclaimClaim, baseOpts);
    assert.equal(r.ok, false);
  });

  it("rejects unknown top-level programs and malformed input without throwing", () => {
    assert.equal(verifyEarnTx(reclaimTx({ ixs: [{ programId: MEME, parsed: { type: "closeAccount", info: { account: ACCT_A, destination: WALLET, owner: WALLET } } }] }), reclaimClaim, baseOpts).ok, false);
    for (const bad of [null, 42, "x", {}, { meta: null }, []]) {
      assert.equal(verifyEarnTx(bad, reclaimClaim, baseOpts).ok, false);
    }
    assert.equal(verifyEarnTx(reclaimTx(), { wallet: "not an address", signature: SIG, kind: "reclaim" }, baseOpts).ok, false);
  });
});

// route_v2 fixed accounts (Jupiter IDL): [authority, userSource, userDestination,
// sourceMint, destinationMint, sourceTokenProgram, destinationTokenProgram,
// destinationTokenAccount?, eventAuthority, program, ...remaining]. There is NO
// named platform_fee_account slot in v2 — the fee account rides in remaining,
// so position alone proves nothing: the verifier also requires the pinned fee
// account's token-balance delta to show the fee actually arriving.
function jupiterAccounts(inMint: string, outMint: string, feeAt: number | "remaining" = "remaining"): string[] {
  const fixed = [WALLET, SRC_ACCT, DST_ACCT, inMint, outMint, TOKEN, TOKEN, DST_ACCT, EVENT_AUTH, JUPITER];
  if (feeAt === "remaining") return [...fixed, FEE_ATA];
  const a = [...fixed]; a[feeAt] = FEE_ATA; return a;
}
const tokenBal = (accountIndex: number, mint: string, owner: string, amount: bigint) => ({
  accountIndex, mint, owner, uiTokenAmount: { amount: amount.toString(), decimals: 9 },
});
/** Fee the pinned account receives: 85bps of the treasury side (input exact, output grossed up). */
function expectedFee(inMint: string, outMint: string, inAmount: bigint, quotedOut: bigint): { mint: string; amount: bigint } {
  for (const mint of [WSOL, USDC_DEVNET]) {
    if (mint === inMint) return { mint, amount: (inAmount * 85n) / 10_000n };
    if (mint === outMint) return { mint, amount: (quotedOut * 85n) / 9_915n };
  }
  return { mint: WSOL, amount: 0n };
}
function swapTx(inMint: string, outMint: string, inAmount: bigint, quotedOut: bigint, over: Record<string, unknown> = {}) {
  const fee = expectedFee(inMint, outMint, inAmount, quotedOut);
  const keys = [WALLET, SRC_ACCT, DST_ACCT, inMint, outMint, FEE_ATA];
  const { companions, feeDelta, feeOwner, feeMint, accounts, data, ...rest } = over as Record<string, unknown>;
  return txResult({
    keys,
    pre: [100_000_000, 0, 0, 0, 0, 0], post: [99_995_000, 0, 0, 0, 0, 0],
    preToken: [tokenBal(5, (feeMint as string) ?? fee.mint, (feeOwner as string) ?? FEE_WALLET, 1_000n)],
    postToken: [tokenBal(5, (feeMint as string) ?? fee.mint, (feeOwner as string) ?? FEE_WALLET, 1_000n + ((feeDelta as bigint) ?? fee.amount))],
    ixs: [
      ...((companions as Ix[]) ?? []),
      {
        programId: JUPITER,
        accounts: (accounts as string[]) ?? jupiterAccounts(inMint, outMint),
        data: (data as string) ?? jupiterData(inAmount, quotedOut),
      },
    ],
    ...rest,
  });
}
const swapOpts = { ...baseOpts, pinnedFeeAccounts: [FEE_ATA], solUsdPriceMicro: 150_000_000n }; // $150/SOL

describe("Solomon Pass earn verifier — swap", () => {
  it("accepts a >=0.05 SOL Jupiter swap paying the pinned fee account", () => {
    const r = verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1_000_000n), swapClaim, swapOpts);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.record.swapSide, "SOL");
  });

  it("rejects a swap below 0.05 SOL and a non-treasury pair", () => {
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 49_999_999n, 1_000_000n), swapClaim, swapOpts).ok, false);
    assert.equal(verifyEarnTx(swapTx(MEME, OTHER, 10_000_000_000n, 10_000_000_000n), swapClaim, swapOpts).ok, false);
  });

  it("values a USDC side at the server-supplied SOL price, fail-closed without one", () => {
    // 0.05 SOL at $150 = $7.50 = 7_500_000 raw USDC
    assert.equal(verifyEarnTx(swapTx(USDC_DEVNET, MEME, 7_500_000n, 1n), swapClaim, swapOpts).ok, true);
    assert.equal(verifyEarnTx(swapTx(USDC_DEVNET, MEME, 7_499_999n, 1n), swapClaim, swapOpts).ok, false);
    const { solUsdPriceMicro: _drop, ...noPrice } = swapOpts;
    assert.equal(verifyEarnTx(swapTx(USDC_DEVNET, MEME, 100_000_000n, 1n), swapClaim, noPrice).ok, false);
  });

  it("uses the slippage-floored minimum on an output treasury side", () => {
    // quoted 50_000_000 wSOL out, 50bps slippage -> min 49_750_000 < floor
    assert.equal(verifyEarnTx(swapTx(MEME, WSOL, 1_000_000n, 50_000_000n), swapClaim, swapOpts).ok, false);
    assert.equal(verifyEarnTx(swapTx(MEME, WSOL, 1_000_000n, 51_000_000n), swapClaim, swapOpts).ok, true);
  });

  it("rejects unpinned fee account, zero fee bps, wrong authority, second Jupiter ix", () => {
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n), swapClaim, { ...swapOpts, pinnedFeeAccounts: [OTHER] }).ok, false);
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n), swapClaim, { ...swapOpts, pinnedFeeAccounts: [] }).ok, false);
    const zeroFee = swapTx(WSOL, MEME, 50_000_000n, 1n, { data: jupiterData(50_000_000n, 1n, 0) });
    assert.equal(verifyEarnTx(zeroFee, swapClaim, swapOpts).ok, false);
    const wrongAuth = swapTx(WSOL, MEME, 50_000_000n, 1n, { accounts: [OTHER, SRC_ACCT, DST_ACCT, WSOL, MEME, TOKEN, TOKEN, DST_ACCT, EVENT_AUTH, JUPITER, FEE_ATA] });
    assert.equal(verifyEarnTx(wrongAuth, swapClaim, swapOpts).ok, false);
    const two = swapTx(WSOL, MEME, 50_000_000n, 1n);
    (two.transaction.message.instructions as Ix[]).push({ programId: JUPITER, accounts: jupiterAccounts(WSOL, MEME), data: jupiterData(50_000_000n, 1n) });
    assert.equal(verifyEarnTx(two, swapClaim, swapOpts).ok, false);
  });
});

describe("Solomon Pass earn verifier — swap fee pinning (farming fix)", () => {
  it("rejects dust/overstated platform fee bps; only SolPortal's exact 85 counts", () => {
    for (const bps of [1, 84, 86, 500]) {
      const tx = swapTx(WSOL, MEME, 50_000_000n, 1n, { data: jupiterData(50_000_000n, 1n, bps) });
      assert.equal(verifyEarnTx(tx, swapClaim, swapOpts).ok, false, `bps ${bps}`);
    }
  });

  it("rejects the pinned fee account listed in a fixed slot instead of remaining", () => {
    for (const at of [1, 2, 5, 7, 9]) {
      const tx = swapTx(WSOL, MEME, 50_000_000n, 1n, { accounts: jupiterAccounts(WSOL, MEME, at) });
      assert.equal(verifyEarnTx(tx, swapClaim, swapOpts).ok, false, `slot ${at}`);
    }
  });

  it("rejects a dummy fee listing: no fee actually arrives in the pinned account", () => {
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { feeDelta: 0n }), swapClaim, swapOpts).ok, false);
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { feeDelta: 1n }), swapClaim, swapOpts).ok, false);
    // 85bps of 0.05 SOL = 425_000 lamports; one lamport under the floor refuses
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { feeDelta: 424_999n }), swapClaim, swapOpts).ok, false);
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { feeDelta: 425_000n }), swapClaim, swapOpts).ok, true);
    // fee arriving to the wrong owner or in the wrong mint proves nothing
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { feeOwner: OTHER }), swapClaim, swapOpts).ok, false);
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { feeMint: MEME }), swapClaim, swapOpts).ok, false);
  });

  it("rejects extra companion instructions (fake fee transfer, memo, stranger ATA)", () => {
    const transfer = { programId: TOKEN, parsed: { type: "transferChecked", info: { source: SRC_ACCT, destination: FEE_ATA, authority: WALLET, tokenAmount: { amount: "425000" } } } };
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { companions: [transfer] }), swapClaim, swapOpts).ok, false);
    const memo = { programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", parsed: { type: "memo", info: "hi" } };
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { companions: [memo] }), swapClaim, swapOpts).ok, false);
    const strangerAta = { programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", parsed: { type: "createIdempotent", info: { account: ACCT_A, mint: WSOL, source: WALLET, wallet: OTHER } } };
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { companions: [strangerAta] }), swapClaim, swapOpts).ok, false);
    const drain = { programId: SYSTEM, parsed: { type: "transfer", info: { source: WALLET, destination: OTHER, lamports: 1 } } };
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { companions: [drain] }), swapClaim, swapOpts).ok, false);
  });

  it("accepts the honest companion set: compute budget, wrap, syncNative, own ATA, unwrap close", () => {
    const companions = [
      { programId: "ComputeBudget111111111111111111111111111111", parsed: { type: "setComputeUnitLimit", info: { units: 400_000 } } },
      { programId: SYSTEM, parsed: { type: "transfer", info: { source: WALLET, destination: SRC_ACCT, lamports: 50_000_000 } } },
      { programId: TOKEN, parsed: { type: "syncNative", info: { account: SRC_ACCT } } },
    ];
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { companions }), swapClaim, swapOpts).ok, true);
  });

  it("accepts shared_accounts_route_v2 with the fee account in remaining", () => {
    const buf = Buffer.alloc(9 + 22 + 4);
    Buffer.from("d19853937cfed8e9", "hex").copy(buf, 0);
    buf.writeBigUInt64LE(50_000_000n, 9); buf.writeBigUInt64LE(1n, 17);
    buf.writeUInt16LE(50, 25); buf.writeUInt16LE(85, 27); buf.writeUInt16LE(0, 29);
    const accounts = [OTHER, WALLET, SRC_ACCT, ACCT_A, ACCT_B, DST_ACCT, WSOL, MEME, TOKEN, TOKEN, EVENT_AUTH, JUPITER, FEE_ATA];
    const tx = swapTx(WSOL, MEME, 50_000_000n, 1n, { accounts, data: b58encode(buf) });
    assert.equal(verifyEarnTx(tx, swapClaim, swapOpts).ok, true);
    const fixedSlot = [...accounts]; fixedSlot[12] = ACCT_A; fixedSlot[5] = FEE_ATA;
    assert.equal(verifyEarnTx(swapTx(WSOL, MEME, 50_000_000n, 1n, { accounts: fixedSlot, data: b58encode(buf) }), swapClaim, swapOpts).ok, false);
  });

  it("rejects a devnet treasury mint presented as mainnet proof (wrong network)", () => {
    const tx = swapTx(USDC_DEVNET, MEME, 7_500_000n, 1n);
    assert.equal(verifyEarnTx(tx, swapClaim, { ...swapOpts, network: "mainnet" }).ok, false);
  });
});

describe("replay / consumption design (pure)", () => {
  it("keys consumption by signature AND wallet; either consumed blocks the mint", () => {
    const r = verifyEarnTx(reclaimTx(), reclaimClaim, baseOpts);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    const keys = earnConsumptionKeys(r.record);
    assert.match(keys.signatureKey, new RegExp(SIG));
    assert.match(keys.walletKey, new RegExp(WALLET));
    assert.equal(planEarnMint(r.record, { signatureConsumed: false, walletAlreadyMinted: false }).action, "mint");
    assert.equal(planEarnMint(r.record, { signatureConsumed: true, walletAlreadyMinted: false }).action, "refuse");
    assert.equal(planEarnMint(r.record, { signatureConsumed: false, walletAlreadyMinted: true }).action, "refuse");
    const mainnetKeys = earnConsumptionKeys({ ...r.record, network: "mainnet" });
    assert.notEqual(keys.signatureKey, mainnetKeys.signatureKey);
    assert.notEqual(keys.walletKey, mainnetKeys.walletKey);
  });

  it("binds the opt-in claim intent to wallet + signature + nonce + expiry", () => {
    const msg = earnClaimMessage({ wallet: WALLET, signature: SIG, network: "devnet", kind: "reclaim", nonce: "abc12345", expiresAt: NOW + 60_000 });
    assert.match(msg, new RegExp(WALLET));
    assert.match(msg, new RegExp(SIG));
    assert.match(msg, /Network: devnet/);
    assert.match(msg, /Kind: reclaim/);
    assert.match(msg, /abc12345/);
    // a devnet/reclaim intent can never be replayed as mainnet/swap: the signed bytes differ
    const other = earnClaimMessage({ wallet: WALLET, signature: SIG, network: "mainnet", kind: "swap", nonce: "abc12345", expiresAt: NOW + 60_000 });
    assert.notEqual(msg, other);
    assert.throws(() => earnClaimMessage({ wallet: WALLET, signature: SIG, network: "devnet", kind: "reclaim", nonce: "bad nonce!", expiresAt: NOW }));
    // @ts-expect-error wrong network must throw at runtime too
    assert.throws(() => earnClaimMessage({ wallet: WALLET, signature: SIG, network: "testnet", kind: "reclaim", nonce: "abc12345", expiresAt: NOW }));
    // @ts-expect-error wrong kind must throw at runtime too
    assert.throws(() => earnClaimMessage({ wallet: WALLET, signature: SIG, network: "devnet", kind: "stake", nonce: "abc12345", expiresAt: NOW }));
  });
});
