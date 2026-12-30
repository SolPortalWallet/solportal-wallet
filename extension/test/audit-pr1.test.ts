// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Fresh-audit PR1 regressions (2026-12-30): M1 M2 M3 M4 + L1 L2 L4 L8 L11 L12 L13.
 * Each test is written against the attack in the audit, not the fix's shape. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { assessDomain, domainBlocksOnMainnet, isLocalDevHost } from "../src/shared/domain-risk.ts";
import {
  clearRejections, cooldownRemainingMs, recordRejection,
} from "../src/shared/approval-lifecycle.ts";

const bg = readFileSync(new URL("../src/background/index.ts", import.meta.url), "utf8");

test("M3: every loopback/private host variant blocks on mainnet, ordinary sites do not", () => {
  for (const host of [
    "localhost", "app.localhost", "deep.app.localhost", "localhost.",
    "127.0.0.1", "127.0.0.2", "127.255.0.9", "0.0.0.0", "0.1.2.3",
    "[::1]", "::1", "[::]", "printer.local", "db.internal", "a.b.internal",
  ]) assert.equal(isLocalDevHost(host), true, host);
  for (const host of ["example.com", "localhost.example.com", "127.0.0.1.example.com", "local.example.com", "internal.example.com", "128.0.0.1", "10.0.0.1"])
    assert.equal(isLocalDevHost(host), false, host);
  // Through the real assessor: https variants a content script would actually run on.
  for (const origin of ["https://app.localhost", "https://127.0.0.2", "https://[::1]", "https://db.internal", "http://foo.localhost:5173"])
    assert.equal(domainBlocksOnMainnet(assessDomain(origin)), true, origin);
  assert.equal(domainBlocksOnMainnet(assessDomain("https://example.com")), false);
});

test("L1: rejected/expired origin cools down, escalates, then recovers; other origins unaffected", () => {
  const t0 = 1_000_000;
  let records = recordRejection([], "https://spam.example", t0);
  assert.ok(cooldownRemainingMs(records, "https://spam.example", t0 + 1_000) > 0);
  assert.equal(cooldownRemainingMs(records, "https://spam.example", t0 + 16_000), 0);
  assert.equal(cooldownRemainingMs(records, "https://other.example", t0 + 1_000), 0);
  records = recordRejection(records, "https://spam.example", t0 + 16_000);
  assert.ok(cooldownRemainingMs(records, "https://spam.example", t0 + 16_000 + 30_000) > 0, "second rejection waits longer");
  records = recordRejection(records, "https://spam.example", t0 + 80_000);
  assert.ok(cooldownRemainingMs(records, "https://spam.example", t0 + 80_000 + 120_000) > 0, "third rejection waits longest");
  // A successful approval clears it; stale records stop escalating.
  assert.equal(cooldownRemainingMs(clearRejections(records, "https://spam.example"), "https://spam.example", t0), 0);
  const stale = recordRejection(records, "https://spam.example", t0 + 20 * 60_000);
  assert.ok(cooldownRemainingMs(stale, "https://spam.example", t0 + 20 * 60_000 + 16_000) === 0);
  // Background wiring: admission checks, reject/expire/window-close record, approve clears.
  assert.match(bg, /cooldownRemainingMs\(await rejectionRecords\(\), origin\)/);
  assert.match(bg, /reject\(p, ERR\.USER_REJECTED, true\)/);
  assert.match(bg, /reject\(value as Pending, ERR\.USER_REJECTED, true\)/);
  assert.match(bg, /clearRejections\(await rejectionRecords\(\), p\.origin\)/);
});

test("L2: approval is bound to the wallet address shown at request time", () => {
  assert.match(bg, /address: state\.address,/);
  assert.match(bg, /p\.address && p\.address !== kp\.publicKey\.toBase58\(\)/);
  // Connect too: stored address must equal the unlocked keypair before connecting.
  const connect = bg.slice(bg.indexOf('case "standard:connect": {', bg.indexOf("async function approve")));
  assert.match(connect.slice(0, 400), /address !== kp\.publicKey\.toBase58\(\)/);
});

import { assertMessageBinding, checkMessageToSign, parseSiwsMessage } from "../src/shared/tx-risk.ts";

const ME = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const siws = (domain: string, address = ME, extra = "") =>
  new TextEncoder().encode(
    `${domain} wants you to sign in with your Solana account:\n${address}\n\nSign in.\n\nURI: https://${domain}/login\nVersion: 1\nChain ID: mainnet\nNonce: abc123\nIssued At: 2026-12-30T00:00:00Z${extra}`,
  );

test("M2: SIWS binds domain, URI, address and chain; lookalike replay is refused", () => {
  assert.equal(parseSiwsMessage(new TextDecoder().decode(siws("jup.ag")))?.domain, "jup.ag");
  // Legit: exact host, subdomain of named domain, matching wallet + chain.
  assert.equal(checkMessageToSign(siws("jup.ag"), { origin: "https://jup.ag", address: ME, network: "mainnet" }).ok, true);
  assert.equal(checkMessageToSign(siws("jup.ag"), { origin: "https://app.jup.ag", address: ME, network: "mainnet" }).ok, true);
  // Lookalike collecting a login for the real service.
  const evil = checkMessageToSign(siws("jup.ag"), { origin: "https://jup-ag.example", address: ME, network: "mainnet" });
  assert.equal(evil.ok, false);
  assert.match(evil.ok === false ? evil.error : "", /sign-in message for jup\.ag/);
  // Parent-domain trick: named domain is a subdomain of the asker's host, not the reverse.
  assert.equal(checkMessageToSign(siws("app.jup.ag"), { origin: "https://jup.ag", address: ME, network: "mainnet" }).ok, false);
  // URI pointing elsewhere, wrong wallet, Devnet signing a Mainnet login.
  const badUri = new TextEncoder().encode(new TextDecoder().decode(siws("jup.ag")).replace("https://jup.ag/login", "https://evil.example/login"));
  assert.equal(checkMessageToSign(badUri, { origin: "https://jup.ag", address: ME, network: "mainnet" }).ok, false);
  assert.equal(checkMessageToSign(siws("jup.ag", "11111111111111111111111111111111"), { origin: "https://jup.ag", address: ME, network: "mainnet" }).ok, false);
  assert.equal(checkMessageToSign(siws("jup.ag"), { origin: "https://jup.ag", address: ME, network: "devnet" }).ok, false);
  assert.throws(() => assertMessageBinding(siws("jup.ag"), { origin: "https://evil.example", address: ME, network: "mainnet" }), /Refused/);
  // Ordinary text is untouched; SIWS without context warns instead of silently passing.
  assert.equal(checkMessageToSign(new TextEncoder().encode("hello"), { origin: "https://evil.example" }).ok, true);
  const noCtx = checkMessageToSign(siws("jup.ag"));
  assert.equal(noCtx.ok, true);
  assert.match(noCtx.ok ? (noCtx.warning ?? "") : "", /sign-in message for jup\.ag/);
  // Wiring: background + web bridge enforce at signing, not only on screen.
  assert.match(bg, /assertMessageBinding\(message, \{ origin: p\.origin/);
  const bridge = readFileSync(new URL("../../src/components/vela/mainnet-bridge.tsx", import.meta.url), "utf8");
  assert.match(bridge, /assertMessageBinding\(new Uint8Array\(msg\), \{ origin/);
});

import { Buffer } from "buffer";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { batchCap, betaCheck } from "../src/shared/networks.ts";
import { summarizeTx } from "../src/shared/summary.ts";
import { decodeTxRisks, hasConfidentialExtension, mintStateRisks, parseMintState, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../src/shared/tx-risk.ts";

const BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const kp = Keypair.generate();
const ME58 = kp.publicKey.toBase58();
const ATTACKER = Keypair.generate().publicKey;
const bytes = (...ixs: TransactionInstruction[]) =>
  new Transaction({ feePayer: kp.publicKey, recentBlockhash: BH }).add(...ixs)
    .serialize({ requireAllSignatures: false, verifySignatures: false });
const ixTo = (programId: PublicKey, accounts: PublicKey[] = [], data = Buffer.from([1])) =>
  new TransactionInstruction({
    programId,
    keys: [...accounts.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })), { pubkey: kp.publicKey, isSigner: true, isWritable: true }],
    data,
  });

type Acct = { lamports: number; owner: PublicKey; data: Uint8Array };
function fakeRpc(pre: Map<string, Acct>, post: Map<string, Acct | null>) {
  const info = (a: Acct) => ({ lamports: a.lamports, owner: a.owner, data: Buffer.from(a.data), executable: false, rentEpoch: 0 });
  return {
    getAddressLookupTable: async () => ({ context: { slot: 1 }, value: null }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => (pre.has(k.toBase58()) ? info(pre.get(k.toBase58())!) : null)),
    getFeeForMessage: async () => ({ context: { slot: 1 }, value: 5_000 }),
    simulateTransaction: async (_tx: unknown, config: { accounts: { addresses: string[] }; replaceRecentBlockhash?: boolean }) => {
      assert.equal(config.replaceRecentBlockhash, false, "sign-only simulation must use the exact blockhash");
      const accounts = config.accounts.addresses.map((addr) => {
        const a = post.has(addr) ? post.get(addr)! : (pre.get(addr) ?? null);
        return a ? { lamports: a.lamports, owner: a.owner.toBase58(), data: [Buffer.from(a.data).toString("base64"), "base64"], executable: false, rentEpoch: 0 } : null;
      });
      return { context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 1_000, accounts } };
    },
  } as unknown as Parameters<typeof summarizeTx>[0];
}
const SIGNER: Acct = { lamports: 10_000_000_000, owner: SystemProgram.programId, data: new Uint8Array() };
const afterFee: Acct = { ...SIGNER, lamports: SIGNER.lamports - 5_000 };
const summarize = (pre: Map<string, Acct>, post: Map<string, Acct | null>, tx: Uint8Array) =>
  summarizeTx(fakeRpc(pre, post), tx, kp.publicKey, "mainnet", { exactBlockhash: true });

test("M1: cNFT / MPL Core / Metadata program calls are danger, fee-only delta or not", () => {
  for (const id of [
    "BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY",
    "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d",
    "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s",
  ]) {
    const tx = VersionedTransaction.deserialize(bytes(ixTo(new PublicKey(id))));
    const risks = decodeTxRisks(tx, kp.publicKey);
    assert.ok(risks.some((r) => r.level === "danger" && r.kind === "unvalued"), id);
  }
  // Token-2022 confidential transfer instruction naming the signer.
  const conf = VersionedTransaction.deserialize(bytes(ixTo(new PublicKey(TOKEN_2022_PROGRAM_ID), [], Buffer.from([27, 7]))));
  assert.ok(decodeTxRisks(conf, kp.publicKey).some((r) => r.kind === "unvalued"));
});

test("M1: CPI-side unvalued account, mint authority, confidential account and escrow changes block", async () => {
  const unknown = Keypair.generate().publicKey;
  // cNFT tree account (compression-owned) changed via an unknown program: fee-only SOL delta.
  const tree = Keypair.generate().publicKey;
  const treeAcct: Acct = { lamports: 1_000_000, owner: new PublicKey("cmtDvXumGCrqC1Age74AVPhSRVXJMd8PJS91L8KbNCK"), data: new Uint8Array(64).fill(1) };
  let s = await summarize(
    new Map([[ME58, SIGNER], [tree.toBase58(), treeAcct]]),
    new Map([[ME58, afterFee], [tree.toBase58(), { ...treeAcct, data: new Uint8Array(64).fill(2) }]]),
    bytes(ixTo(unknown, [tree])),
  );
  assert.ok(s.risks.some((r) => r.kind === "unvalued" && r.level === "danger"), "cNFT tree change");
  assert.ok(betaCheck({ ...s, batchSize: 1, signOnly: true }, "mainnet").blocked.length > 0);

  // Mint authority handed to attacker via CPI.
  const mint = Keypair.generate().publicKey;
  const mintData = (auth: PublicKey) => {
    const d = Buffer.alloc(82);
    d.writeUInt32LE(1, 0); auth.toBuffer().copy(d, 4); d.writeBigUInt64LE(1000n, 36); d[44] = 6; d[45] = 1;
    d.writeUInt32LE(1, 46); kp.publicKey.toBuffer().copy(d, 50);
    return new Uint8Array(d);
  };
  assert.equal(parseMintState(mintData(kp.publicKey))?.mintAuthority, ME58);
  assert.ok(mintStateRisks(mint.toBase58(), parseMintState(mintData(kp.publicKey)), parseMintState(mintData(ATTACKER)), ME58).length > 0);
  const mintAcct: Acct = { lamports: 1_461_600, owner: new PublicKey(TOKEN_PROGRAM_ID), data: mintData(kp.publicKey) };
  s = await summarize(
    new Map([[ME58, SIGNER], [mint.toBase58(), mintAcct]]),
    new Map([[ME58, afterFee], [mint.toBase58(), { ...mintAcct, data: mintData(ATTACKER) }]]),
    bytes(ixTo(unknown, [mint])),
  );
  assert.ok(s.risks.some((r) => r.kind === "set-authority" && r.level === "danger"), "CPI mint authority");

  // Signer's confidential Token-2022 account changed (hidden balance).
  const confAcct = Keypair.generate().publicKey;
  const confData = (fill: number) => {
    const d = Buffer.alloc(166 + 4 + 8);
    mint.toBuffer().copy(d, 0); kp.publicKey.toBuffer().copy(d, 32); d.writeBigUInt64LE(0n, 64);
    d[165] = 2; d.writeUInt16LE(5, 166); d.writeUInt16LE(8, 168); d.fill(fill, 170);
    return new Uint8Array(d);
  };
  assert.equal(hasConfidentialExtension(confData(1)), true);
  const confPre: Acct = { lamports: 2_039_280, owner: new PublicKey(TOKEN_2022_PROGRAM_ID), data: confData(1) };
  s = await summarize(
    new Map([[ME58, SIGNER], [confAcct.toBase58(), confPre]]),
    new Map([[ME58, afterFee], [confAcct.toBase58(), { ...confPre, data: confData(2) }]]),
    bytes(ixTo(unknown, [confAcct])),
  );
  assert.ok(s.risks.some((r) => r.kind === "unvalued"), "confidential account change");

  // Unknown-program escrow naming the signer loses SOL; a profile update that keeps
  // the signer and lamports is not blocked by this rule.
  const escrow = Keypair.generate().publicKey;
  const escrowData = () => { const d = Buffer.alloc(64); kp.publicKey.toBuffer().copy(d, 8); return new Uint8Array(d); };
  const escrowPre: Acct = { lamports: 5_000_000_000, owner: unknown, data: escrowData() };
  s = await summarize(
    new Map([[ME58, SIGNER], [escrow.toBase58(), escrowPre]]),
    new Map([[ME58, afterFee], [escrow.toBase58(), { ...escrowPre, lamports: 1_000_000 }]]),
    bytes(ixTo(unknown, [escrow])),
  );
  assert.ok(s.risks.some((r) => r.kind === "unvalued"), "escrow drain");
  const profileData = escrowData(); profileData[40] = 9;
  s = await summarize(
    new Map([[ME58, SIGNER], [escrow.toBase58(), escrowPre]]),
    new Map([[ME58, afterFee], [escrow.toBase58(), { ...escrowPre, data: profileData }]]),
    bytes(ixTo(unknown, [escrow])),
  );
  assert.ok(!s.risks.some((r) => r.kind === "unvalued"), "profile update keeping signer+lamports passes this rule");
});

test("M4: unknown-program batches refused, aggregate cap, sign-only sim failure refused", () => {
  const base = {
    signerIsFeePayer: true, decodedOutSol: 0.3, onlyDecodedTransfers: false,
    simulation: { ok: true as const, solDelta: -0.300005, feeSol: 0.000005 },
    programs: ["9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"],
  };
  const single = betaCheck({ ...base, batchSize: 1, signOnly: true }, "mainnet");
  assert.equal(single.needsProgramAck, true);
  assert.equal(single.blocked.length, 0);
  const inBatch = betaCheck({ ...base, batchSize: 2, signOnly: true }, "mainnet");
  assert.ok(inBatch.blocked.some((r) => /one at a time/.test(r.message)));
  assert.equal(inBatch.needsProgramAck, false);
  const batch = batchCap([inBatch, inBatch], "mainnet");
  assert.equal(batch.blocked, true);
  assert.equal(batch.overCap, true, "0.3 + 0.3 aggregate over 0.5 cap");
  // Sign-only with failed simulation: no ack path. Sign-and-send keeps the old ack.
  const failed = { ...base, programs: ["11111111111111111111111111111111"], onlyDecodedTransfers: true, simulation: { ok: false as const } };
  assert.ok(betaCheck({ ...failed, signOnly: true, batchSize: 1 }, "mainnet").blocked.length > 0);
  assert.equal(betaCheck({ ...failed, signOnly: false, batchSize: 1 }, "mainnet").blocked.length, 0);
  // Devnet untouched.
  assert.equal(betaCheck({ ...base, batchSize: 2, signOnly: true }, "devnet").blocked.length, 0);
});

import { decryptVault, encryptVault, PBKDF2_MAX_ITERATIONS, toB64 } from "../src/shared/vault.ts";

test("L4: tampered KDF params cannot hang unlock; legit vault still opens", async () => {
  const blob = await encryptVault("hello", "pw-12345678", 1000);
  assert.equal(await decryptVault(blob, "pw-12345678"), "hello");
  for (const bad of [
    { ...blob, iterations: PBKDF2_MAX_ITERATIONS + 1 },
    { ...blob, iterations: 999_999_999 },
    { ...blob, iterations: 0 },
    { ...blob, iterations: 1.5 },
    { ...blob, iterations: Number.NaN },
    { ...blob, salt: toB64(new Uint8Array(4)) },
    { ...blob, iv: toB64(new Uint8Array(16)) },
    { ...blob, ct: toB64(new Uint8Array(10)) },
    { ...blob, ct: toB64(new Uint8Array(70_000)) },
    { ...blob, kdf: "PBKDF2-SHA1" as never },
    { ...blob, v: 2 as never },
  ]) {
    const t0 = Date.now();
    await assert.rejects(() => decryptVault(bad, "pw-12345678"), /damaged or was changed/);
    assert.ok(Date.now() - t0 < 1000, "refused before PBKDF2 work");
  }
});

test("L8: background gates network/revoke on unlock and Send on explicit confirmation", () => {
  const setNetwork = bg.slice(bg.indexOf('case "ui:setNetwork"'), bg.indexOf('case "ui:create"'));
  assert.match(setNetwork, /sessionKeypair\(\)\)\) throw new Error\("Wallet is locked/);
  const revoke = bg.slice(bg.indexOf('case "ui:revoke"'), bg.indexOf('case "ui:reset"'));
  assert.match(revoke, /sessionKeypair\(\)\)\) throw new Error\("Wallet is locked/);
  const send = bg.slice(bg.indexOf('case "ui:send"'), bg.indexOf('case "ui:revoke"'));
  assert.match(send, /msg\.confirmed !== true/);
  // Reset keeps its typed confirmation in the background (forgot-password path).
  const reset = bg.slice(bg.indexOf('case "ui:reset"'), bg.indexOf('case "approval:get"'));
  assert.match(reset, /resetConfirmed\(msg\.confirmation\)/);
  const popup = readFileSync(new URL("../src/ui/popup.tsx", import.meta.url), "utf8");
  assert.match(popup, /Confirm send on \{net\.label\}/);
  assert.match(popup, /confirmed: true/);
  assert.match(popup, /setConfirming\(false\)/);
});

/* ---------------- L11 / L12 / L13 hygiene ---------------- */
import { BoundedCache, X_COIN_CACHE_MAX } from "../src/shared/x-coin-card.ts";
import { walletSignature } from "../src/shared/tx-risk.ts";

test("L11: buffer is a declared dependency at the locked version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"));
  assert.equal(pkg.dependencies.buffer, "6.0.3");
  assert.equal(lock.packages[""].dependencies.buffer, "6.0.3");
  assert.equal(lock.packages["node_modules/buffer"].version, "6.0.3");
});

test("L12: x-coin cache is bounded LRU; content scan is mutation-scoped", () => {
  const c = new BoundedCache<number>(3);
  c.set("a", 1); c.set("b", 2); c.set("c", 3);
  assert.equal(c.get("a"), 1); // refresh a
  c.set("d", 4);
  assert.equal(c.size, 3);
  assert.equal(c.get("b"), undefined, "oldest evicted");
  assert.equal(c.get("a"), 1);
  for (let i = 0; i < X_COIN_CACHE_MAX * 3; i++) c.set(`k${i}`, i);
  assert.equal(c.size, 3);
  const content = readFileSync(new URL("../src/content/x-coin.ts", import.meta.url), "utf8");
  assert.match(content, /BoundedCache/);
  assert.doesNotMatch(content, /new Map<string, Promise<XCoinLookupResult>>/);
  assert.equal((content.match(/scan\(document\.body\)/g) ?? []).length, 1, "whole-body scan only at load");
  assert.match(content, /pendingRoots/);
  assert.match(content, /X_COIN_SCAN_MAX_NODES/);
});

test("L13: bridge returns the wallet signer's signature, not the fee payer's", () => {
  const feePayer = Keypair.generate();
  const wallet = Keypair.generate();
  const to = Keypair.generate().publicKey;
  const msg = new TransactionMessage({
    payerKey: feePayer.publicKey, recentBlockhash: BH,
    instructions: [SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: to, lamports: 1 })],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([feePayer, wallet]);
  const mine = walletSignature(tx, wallet.publicKey);
  assert.deepEqual([...mine], [...tx.signatures[1]!]);
  assert.notDeepEqual([...mine], [...tx.signatures[0]!]);
  assert.throws(() => walletSignature(tx, to), /does not require this wallet/);
  const bridge = readFileSync(new URL("../../src/components/vela/mainnet-bridge.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(bridge, /signatures\[0\]/);
  assert.match(bridge, /walletSignature\(signed\[0\]!, owner!\)/);
});
