// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ComputeBudgetProgram, Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { checkRebuiltSwap, NEW_REVIEW_MESSAGE, USDC_MINT, WSOL_MINT, type SwapBuildResponse } from "@/lib/vela/mainnet-swap";
import { sendPreparedSwap, SwapNeedsReviewError, type PreparedSwap } from "@/lib/vela/mainnet-swap-client";

const user = Keypair.generate().publicKey;
const feeAccount = Keypair.generate().publicKey.toBase58();

// Joe's case: 0.05 USDC → SOL, 50 bps slippage, fee in USDC on the input side.
function build(p: Partial<SwapBuildResponse["quote"]> = {}, extra: Partial<SwapBuildResponse> = {}): SwapBuildResponse {
  return {
    transaction: "",
    lastValidBlockHeight: 1_000,
    quote: {
      inputMint: USDC_MINT,
      outputMint: WSOL_MINT,
      inAmount: "50000",
      outAmount: "350000",
      otherAmountThreshold: "348250",
      priceImpactPct: "0",
      slippageBps: 50,
      route: "Deriverse",
      swapUsdValue: 0.05,
      platformFeeAmount: "425",
      ...p,
    },
    feeBps: 85,
    fee: { mint: USDC_MINT, side: "input" },
    feeAccount,
    createsFeeAccount: false,
    ...extra,
  };
}

test("rebuild guard: same swap with the same or a better minimum → send", () => {
  const confirmed = build();
  assert.deepEqual(checkRebuiltSwap(confirmed, build()), { ok: true });
  assert.deepEqual(checkRebuiltSwap(confirmed, build({ otherAmountThreshold: "349000" })), { ok: true });
});

test("rebuild guard: any minimum below the approved one → stop and ask for a new review (no second slippage haircut)", () => {
  // Before the fix, 348250 * (1 - 0.005) = 346508 was still accepted.
  for (const min of ["348249", "346508"]) {
    const r = checkRebuiltSwap(build(), build({ otherAmountThreshold: min }));
    assert.ok(!r.ok && r.review && r.reason === NEW_REVIEW_MESSAGE, min);
  }
  // At the 10% max slippage the old double haircut let ~19% through: 0.9 * 0.9 = 0.81 of the quote.
  const tenPct = build({ outAmount: "1000000", otherAmountThreshold: "900000", slippageBps: 1_000 });
  assert.equal(checkRebuiltSwap(tenPct, build({ outAmount: "1000000", otherAmountThreshold: "810000", slippageBps: 1_000 })).ok, false);
  assert.equal(checkRebuiltSwap(tenPct, build({ outAmount: "1000000", otherAmountThreshold: "899999", slippageBps: 1_000 })).ok, false);
  assert.equal(checkRebuiltSwap(tenPct, build({ outAmount: "1000001", otherAmountThreshold: "900000", slippageBps: 1_000 })).ok, true);
  // A rebuild with different slippage is a different swap.
  assert.equal(checkRebuiltSwap(build(), build({ slippageBps: 100 })).ok, false);
});

test("rebuild guard: pair, amount, fee terms, fee account and new setup rent are all checked", () => {
  const confirmed = build();
  const bad: Array<[SwapBuildResponse, RegExp]> = [
    [build({ outputMint: Keypair.generate().publicKey.toBase58() }), /different pair or amount/],
    [build({ inAmount: "50001" }), /different pair or amount/],
    [build({}, { feeBps: 100 }), /fee changed/],
    [build({}, { fee: { mint: USDC_MINT, side: "output" } }), /fee changed/],
    [build({}, { feeAccount: Keypair.generate().publicKey.toBase58() }), /fee account changed/],
    [build({}, { createsFeeAccount: true }), /one-time account setup/],
  ];
  for (const [rebuilt, re] of bad) {
    const r = checkRebuiltSwap(confirmed, rebuilt);
    assert.ok(!r.ok && re.test(r.reason), JSON.stringify(r));
  }
  // setup that was reviewed and is no longer needed is fine
  assert.equal(checkRebuiltSwap(build({}, { createsFeeAccount: true }), build()).ok, true);
});

const noVerify = async () => {};

function v0(priceMicro: number, units = 300_000): VersionedTransaction {
  const msg = new TransactionMessage({
    payerKey: user,
    recentBlockhash: "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N",
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priceMicro }),
      SystemProgram.transfer({ fromPubkey: user, toPubkey: user, lamports: 1 }),
    ],
  }).compileToV0Message();
  return new VersionedTransaction(msg);
}

function prepared(): PreparedSwap {
  const b = build();
  return {
    request: { inputMint: USDC_MINT, outputMint: WSOL_MINT, amountRaw: "50000", slippageBps: 50, user: user.toBase58(), solPriceUsd: 140 },
    build: b,
    tx: v0(10_000),
    summary: { simulation: { ok: true, solDelta: 0.00035, feeSol: 0.000023156, tokenChanges: [], logs: [] } } as unknown as PreparedSwap["summary"],
    cap: { ok: true, spendLamports: 350_000, basis: "x" },
    feeRaw: 425n,
    networkFeeLamports: 23_156,
    networkFeeEstimated: false,
    setupRentLamports: 0,
    simulatedOutflowLamports: 0,
    preparedAt: 0,
  };
}

test("send: rebuilds at swipe time and signs the REBUILT tx with its fresh lastValidBlockHeight", async () => {
  const fresh = v0(400_000); // 120_000 lamports priority, under the 0.0002 SOL cap
  let builds = 0;
  let signed: { tx: VersionedTransaction; lvbh: number } | null = null;
  const sig = await sendPreparedSwap(prepared(), undefined, {
      // The H3 allowlist/re-simulation has its own tests (swap-verify.test.ts); here it passes.
      verify: noVerify,
    build: async () => {
      builds++;
      return { body: build({ otherAmountThreshold: "348300" }, { lastValidBlockHeight: 2_000 }), tx: fresh };
    },
    signAndSend: async (tx, lvbh, guard) => {
      guard(tx);
      signed = { tx, lvbh };
      return "SIG";
    },
  });
  assert.equal(sig, "SIG");
  assert.equal(builds, 1);
  assert.equal(signed!.tx, fresh);
  assert.equal(signed!.lvbh, 2_000);
});

test("send: a rebuilt quote outside slippage never reaches signing", async () => {
  let signedCalls = 0;
  await assert.rejects(
    sendPreparedSwap(prepared(), undefined, {
      // The H3 allowlist/re-simulation has its own tests (swap-verify.test.ts); here it passes.
      verify: noVerify,
      build: async () => ({ body: build({ otherAmountThreshold: "300000" }), tx: v0(10_000) }),
      signAndSend: async () => {
        signedCalls++;
        return "SIG";
      },
    }),
    (e) => e instanceof SwapNeedsReviewError && e.message === NEW_REVIEW_MESSAGE,
  );
  assert.equal(signedCalls, 0);
});

test("send: a rebuilt tx over the priority-fee cap is refused at signing", async () => {
  await assert.rejects(
    sendPreparedSwap(prepared(), undefined, {
      // The H3 allowlist/re-simulation has its own tests (swap-verify.test.ts); here it passes.
      verify: noVerify,
      build: async () => ({ body: build(), tx: v0(1_000_000) }), // 300k CU × 1 SOL-µ = 0.0003 SOL
      signAndSend: async (tx, _l, guard) => {
        guard(tx);
        return "SIG";
      },
    }),
    /Priority fee too high/,
  );
});

test("send: a rebuilt swap over the beta cap is refused", async () => {
  await assert.rejects(
    sendPreparedSwap(prepared(), undefined, {
      // The H3 allowlist/re-simulation has its own tests (swap-verify.test.ts); here it passes.
      verify: noVerify,
      // 0.05 USDC → 2.1 SOL can't happen, but the cap is re-checked on the rebuilt quote anyway
      build: async () => ({ body: build({ outAmount: "2100000000", otherAmountThreshold: "2100000000" }), tx: v0(10_000) }),
      signAndSend: async () => "SIG",
    }),
    /Over the beta swap limit/,
  );
});
