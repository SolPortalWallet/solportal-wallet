// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { base58Encode } from "./crypto.ts";
import { claimProofText, classifyClaimTxs, solscanTxUrl, validTxSignature, type ClaimAccountTx } from "./claim-proof.ts";

const sig = (fill: number) => base58Encode(new Uint8Array(64).fill(fill));
const FUND = sig(7);
const SWEEP = sig(9);
const DUST = sig(3);
const TOPUP = sig(4);

function tx(over: Partial<ClaimAccountTx>): ClaimAccountTx {
  return { signature: FUND, failed: false, claimSigned: false, preLamports: 0, postLamports: 0, ...over };
}

test("validTxSignature accepts only canonical base58 for exactly 64 bytes", () => {
  assert.equal(validTxSignature(FUND), FUND);
  assert.equal(validTxSignature(sig(0)), null); // all-zero fails closed in the shared decoder
  for (const bad of ["", "abc", "0OIl".repeat(22), `${FUND}x`, FUND.slice(1), "1".repeat(64), "https://solscan.io/tx/x", null, undefined, 42, {}]) {
    assert.equal(validTxSignature(bad), null, String(bad));
  }
});

test("solscanTxUrl is fixed-host, devnet cluster only for devnet, null for junk", () => {
  assert.equal(solscanTxUrl("mainnet", FUND), `https://solscan.io/tx/${FUND}`);
  assert.equal(solscanTxUrl("devnet", FUND), `https://solscan.io/tx/${FUND}?cluster=devnet`);
  assert.equal(solscanTxUrl("mainnet", "evil.com/tx"), null);
  assert.equal(solscanTxUrl("mainnet", null), null);
});

test("classify: funding then claim sweep, dust and top-ups never mislabelled", () => {
  const out = classifyClaimTxs([
    tx({ signature: FUND, preLamports: 0, postLamports: 1_002_000 }),
    tx({ signature: DUST, preLamports: 1_002_000, postLamports: 1_002_001 }),
    tx({ signature: TOPUP, preLamports: 1_002_001, postLamports: 2_002_001 }),
    tx({ signature: SWEEP, claimSigned: true, preLamports: 2_002_001, postLamports: 0 }),
    tx({ signature: DUST, preLamports: 0, postLamports: 500 }),
  ], 1_002_000);
  assert.deepEqual(out, { funding: FUND, sweep: SWEEP });
});

test("classify: failed, unsigned drain, and sweep-before-funding are not proof", () => {
  assert.deepEqual(
    classifyClaimTxs([
      tx({ signature: FUND, failed: true, preLamports: 0, postLamports: 1_000_000 }),
      tx({ signature: SWEEP, claimSigned: true, preLamports: 1_000_000, postLamports: 0 }),
    ], 1_000_000),
    { funding: null, sweep: SWEEP },
  );
  // Someone else draining (not claim-signed) is not the sweep.
  assert.deepEqual(
    classifyClaimTxs([
      tx({ signature: FUND, preLamports: 0, postLamports: 1_000_000 }),
      tx({ signature: SWEEP, claimSigned: false, preLamports: 1_000_000, postLamports: 0 }),
    ], 1_000_000),
    { funding: FUND, sweep: null },
  );
  // Partial signed spend that leaves balance is not the sweep.
  assert.deepEqual(
    classifyClaimTxs([
      tx({ signature: FUND, preLamports: 0, postLamports: 1_000_000 }),
      tx({ signature: SWEEP, claimSigned: true, preLamports: 1_000_000, postLamports: 10 }),
    ], 1_000_000),
    { funding: FUND, sweep: null },
  );
  assert.deepEqual(classifyClaimTxs([], 1_000_000), { funding: null, sweep: null });
  assert.deepEqual(classifyClaimTxs([tx({ signature: "junk", preLamports: 0, postLamports: 5 })], 1_000_000), { funding: null, sweep: null });
  // Dust-first / truncated window: dust never reaches the funding floor, sweep stands alone.
  assert.deepEqual(
    classifyClaimTxs([
      tx({ signature: DUST, preLamports: 1_002_000, postLamports: 1_002_001 }),
      tx({ signature: TOPUP, preLamports: 1_002_001, postLamports: 1_002_002 }),
      tx({ signature: SWEEP, claimSigned: true, preLamports: 1_002_002, postLamports: 0 }),
    ], 1_002_000),
    { funding: null, sweep: SWEEP },
  );
  // No floor known: no funding label at all.
  assert.deepEqual(classifyClaimTxs([tx({ signature: FUND, preLamports: 0, postLamports: 1_002_000 })], 0), { funding: null, sweep: null });
});

test("proof text: exact shape, label wording, no secret-shaped input can ride it", () => {
  const text = claimProofText({
    amount: "0.001",
    token: "SOL",
    network: "mainnet",
    statusLabel: "Claimed",
    handle: "@Dmzkyyy",
    fundingSignature: FUND,
    sweepSignature: SWEEP,
    sweepLabel: "Claim transaction",
  });
  assert.equal(
    text,
    [
      "SolPortal claim link — 0.001 SOL · Claimed",
      "Labelled for @Dmzkyyy (label only — anyone holding the private link could claim it)",
      `Sealed (funding) transaction: https://solscan.io/tx/${FUND}`,
      `Claim transaction: https://solscan.io/tx/${SWEEP}`,
    ].join("\n"),
  );
  assert.ok(!text!.includes("claim#") && !text!.includes("#c1"));
});

test("proof text refuses corrupted amount/handle/labels and omits junk signatures", () => {
  const base = {
    amount: "0.001",
    token: "SOL" as const,
    network: "mainnet" as const,
    statusLabel: "Claimed",
    handle: null,
    fundingSignature: FUND,
    sweepSignature: null,
    sweepLabel: "Claim transaction",
  };
  assert.equal(claimProofText({ ...base, amount: "0.001 SOL https://evil" }), null);
  assert.equal(claimProofText({ ...base, handle: "@x #c1secret" }), null);
  assert.equal(claimProofText({ ...base, statusLabel: "Claimed https://evil" }), null);
  assert.equal(claimProofText({ ...base, fundingSignature: "junk", sweepSignature: "junk" }), null);
  const partial = claimProofText({ ...base, sweepSignature: "junk" });
  assert.ok(partial && !partial.includes("junk") && !partial.includes("Claim transaction"));
  const devnet = claimProofText({ ...base, network: "devnet" });
  assert.ok(devnet!.includes("· devnet") && devnet!.includes("?cluster=devnet"));
});

test("proof text discloses charity without any bearer secret", () => {
  const text = claimProofText({
    amount: "0.1",
    token: "SOL",
    network: "mainnet",
    statusLabel: "Claimed",
    handle: null,
    fundingSignature: FUND,
    sweepSignature: SWEEP,
    sweepLabel: "Claim transaction",
    charity: true,
  });
  assert.match(text!, /Charity on close: sender added 0\.0003 SOL for the public charity pool/);
  assert.ok(!text!.includes("claim#") && !text!.includes("#c2"));
});
