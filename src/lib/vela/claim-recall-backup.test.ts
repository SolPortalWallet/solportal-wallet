// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claimKeypair, encodeClaimFragment, newClaimSeed } from "./claim-link.ts";
import { decryptRecallBackup, encryptRecallBackup, type RecallBackupRecord } from "./claim-recall-backup.ts";

function rec(): RecallBackupRecord {
  const seed = newClaimSeed();
  const claimAddress = claimKeypair(seed).publicKey.toBase58();
  return { v: 1, id: claimAddress, network: "mainnet", token: "SOL", amount: "0.1", handle: null, note: null, createdAt: 1700000000000, claimAddress, ref: null, takenBack: false, fragment: encodeClaimFragment({ network: "mainnet", seed }, true) };
}
const PASS = "correct horse battery staple";

test("roundtrip; file contains no fragment", async () => {
  const r = rec();
  const file = await encryptRecallBackup([r], PASS);
  assert.ok(!JSON.stringify(file).includes(r.fragment));
  assert.deepEqual(await decryptRecallBackup(JSON.stringify(file), PASS), [r]);
});
test("wrong passphrase, tamper, short passphrase refuse", async () => {
  const file = await encryptRecallBackup([rec()], PASS);
  await assert.rejects(decryptRecallBackup(JSON.stringify(file), "wrong passphrase here"));
  const tampered = { ...file, ct: file.ct.slice(0, -4) + "AAAA" };
  await assert.rejects(decryptRecallBackup(JSON.stringify(tampered), PASS));
  await assert.rejects(encryptRecallBackup([rec()], "short"));
});
test("network/address mismatch and duplicate refuse", async () => {
  const r = rec();
  await assert.rejects(encryptRecallBackup([{ ...r, network: "devnet" }], PASS));
  const other = rec();
  await assert.rejects(encryptRecallBackup([{ ...r, claimAddress: other.claimAddress }], PASS));
  const file = await encryptRecallBackup([r], PASS);
  const payload = JSON.parse(JSON.stringify(file));
  assert.equal(payload.kind, "solportal-claim-recall-backup");
  await assert.rejects(decryptRecallBackup("not json", PASS));
  await assert.rejects(decryptRecallBackup(JSON.stringify({ ...file, iterations: 1 }), PASS));
});
