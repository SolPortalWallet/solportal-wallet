// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Regression tests for audit 2026-12-09: H4 (summary side: explicit watch of swap output / fee
 * accounts), M1 (approval expiry + single claim), M4 (domain check must finish before approval).
 * Each item has an attack case that must be blocked and a normal case that must pass.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, type AccountInfo } from "@solana/web3.js";
import { APPROVAL_TTL_MS, ApprovalClaims, approvalExpired, pendingAdmission, type PendingLike } from "../src/shared/approval-lifecycle.ts";
import { domainAllowsApproval, recheckDomainBeforeSigning, type DomainRisk } from "../src/shared/domain-risk.ts";
import { summarizeTx, TOKEN_PROGRAM } from "../src/shared/summary.ts";

/* ---------------- M1 ---------------- */

describe("M1: approvals expire and can be decided only once", () => {
  it("attack: a request older than 60 s (or with a missing / future createdAt) can't be approved", () => {
    const now = 1_000_000_000;
    assert.equal(approvalExpired(now - APPROVAL_TTL_MS - 1, now), true);
    assert.equal(approvalExpired(undefined, now), true);
    assert.equal(approvalExpired(Number.NaN, now), true);
    assert.equal(approvalExpired(now + 60_000, now), true);
  });

  it("normal: a fresh request is live", () => {
    const now = 1_000_000_000;
    assert.equal(approvalExpired(now, now), false);
    assert.equal(approvalExpired(now - 59_000, now), false);
  });

  it("attack: two racing approve messages for one request: only one may sign", async () => {
    const claims = new ApprovalClaims();
    let signed = 0;
    const decide = async (id: string) => {
      if (!claims.tryClaim(id)) throw new Error("already decided");
      await new Promise((r) => setTimeout(r, 5)); // storage / RPC awaits in between
      signed += 1;
    };
    const results = await Promise.allSettled([decide("req-1"), decide("req-1"), decide("req-1")]);
    assert.equal(signed, 1);
    assert.equal(results.filter((r) => r.status === "rejected").length, 2);
  });

  it("normal: different requests are claimed independently", () => {
    const claims = new ApprovalClaims();
    assert.ok(claims.tryClaim("a"));
    assert.ok(claims.tryClaim("b"));
    assert.ok(!claims.tryClaim("a"));
  });
});

/* ---------------- M4 ---------------- */

describe("M4: approval waits for the full domain check, and re-checks before signing", () => {
  const unknown: DomainRisk = { host: "new-dapp.example", level: "unknown", reasons: [] };
  const danger: DomainRisk = { host: "phish.example", level: "danger", reasons: ["blocklist"] };

  it("attack: approving before the blocklist answered is refused", () => {
    assert.equal(domainAllowsApproval(false, unknown), false);
    assert.equal(domainAllowsApproval(true, danger), false);
  });

  it("normal: a checked, unblocked site can be approved", () => {
    assert.equal(domainAllowsApproval(true, unknown), true);
  });

  it("attack: a site the blocklist flags at signing time is refused even if the screen said ok", async () => {
    await assert.rejects(recheckDomainBeforeSigning("https://late-flagged.example", async () => ({ level: "danger", reasons: ["blocklist"] })), /phishing/);
    await assert.rejects(recheckDomainBeforeSigning("http://localhost:3000"), /Devnet/);
    // Explore review 2026-12-14: plain http and a blocklist that cannot answer refuse too.
    await assert.rejects(recheckDomainBeforeSigning("http://jup.ag", async () => ({ level: "trusted", reasons: [] })), /not HTTPS/);
    await assert.rejects(recheckDomainBeforeSigning("https://jup.ag", async () => null), /couldn't check/);
  });

  it("normal: a clean site passes the re-check", async () => {
    const r = await recheckDomainBeforeSigning("https://jup.ag", async () => ({ level: "trusted", reasons: [] }));
    assert.notEqual(r.level, "danger");
  });
});

/* ---------------- H4 (summary side) ---------------- */

const me = Keypair.generate();
const fee = Keypair.generate().publicKey;
const MINT = Keypair.generate().publicKey;
type Acct = { lamports: number; owner: PublicKey; data: Uint8Array };
const tok = (owner: PublicKey, amount: bigint): Acct => {
  const d = Buffer.alloc(165);
  MINT.toBuffer().copy(d, 0);
  owner.toBuffer().copy(d, 32);
  d.writeBigUInt64LE(amount, 64);
  d[108] = 1;
  return { lamports: 2_039_280, owner: new PublicKey(TOKEN_PROGRAM), data: new Uint8Array(d) };
};

function fakeRpc(pre: Map<string, Acct>, post: Map<string, Acct | null>) {
  const info = (a: Acct): AccountInfo<Buffer> => ({ lamports: a.lamports, owner: a.owner, data: Buffer.from(a.data), executable: false, rentEpoch: 0 });
  const simCalls: string[][] = [];
  const conn = {
    getAddressLookupTable: async () => ({ context: { slot: 1 }, value: null }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => (pre.has(k.toBase58()) ? info(pre.get(k.toBase58())!) : null)),
    getFeeForMessage: async () => ({ context: { slot: 1 }, value: 5_000 }),
    simulateTransaction: async (_tx: unknown, config: { accounts: { addresses: string[] } }) => {
      simCalls.push(config.accounts.addresses);
      return {
        context: { slot: 1 },
        value: {
          err: null,
          logs: [],
          unitsConsumed: 1,
          accounts: config.accounts.addresses.map((addr) => {
            const a = post.has(addr) ? post.get(addr)! : (pre.get(addr) ?? null);
            return a ? { lamports: a.lamports, owner: a.owner.toBase58(), data: [Buffer.from(a.data).toString("base64"), "base64"], executable: false, rentEpoch: 0 } : null;
          }),
        },
      };
    },
  } as unknown as Parameters<typeof summarizeTx>[0];
  return { conn, simCalls };
}

describe("H4: summarizeTx reports accounts the swap check asks to watch, even new or not yours", () => {
  const out = Keypair.generate().publicKey; // the user's output account, created by the tx
  const feeAcct = Keypair.generate().publicKey; // fee wallet's account (not the signer's)
  const bytes = new Transaction({ feePayer: me.publicKey, recentBlockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k" })
    .add(new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [{ pubkey: me.publicKey, isSigner: true, isWritable: true }], data: Buffer.from([1]) }))
    .serialize({ requireAllSignatures: false, verifySignatures: false });
  const SIGNER: Acct = { lamports: 5_000_000_000, owner: SystemProgram.programId, data: new Uint8Array() };

  it("normal: output created and filled, fee account credited: both visible with before/after", async () => {
    const pre = new Map<string, Acct>([[me.publicKey.toBase58(), SIGNER], [feeAcct.toBase58(), tok(fee, 10n)]]);
    const post = new Map<string, Acct | null>([[out.toBase58(), tok(me.publicKey, 1_400_000n)], [feeAcct.toBase58(), tok(fee, 7_010n)]]);
    const { conn, simCalls } = fakeRpc(pre, post);
    const s = await summarizeTx(conn, bytes, me.publicKey, "mainnet", { alsoWatch: [out.toBase58(), feeAcct.toBase58()] });
    assert.ok(s.simulation.ok);
    const w = s.simulation.ok ? s.simulation.watched! : [];
    assert.ok(simCalls.flat().includes(out.toBase58()) && simCalls.flat().includes(feeAcct.toBase58()));
    const o = w.find((x) => x.account === out.toBase58())!;
    assert.equal(o.existedBefore, false);
    assert.equal(o.amountAfter, "1400000");
    assert.equal(o.ownerAfter, me.publicKey.toBase58());
    const f = w.find((x) => x.account === feeAcct.toBase58())!;
    assert.equal(f.amountBefore, "10");
    assert.equal(f.amountAfter, "7010");
  });

  it("attack: output never arrives: the watched account shows no balance (the swap check then refuses)", async () => {
    const pre = new Map<string, Acct>([[me.publicKey.toBase58(), SIGNER]]);
    const { conn } = fakeRpc(pre, new Map());
    const s = await summarizeTx(conn, bytes, me.publicKey, "mainnet", { alsoWatch: [out.toBase58()] });
    const o = s.simulation.ok ? s.simulation.watched!.find((x) => x.account === out.toBase58())! : null;
    assert.ok(o);
    assert.equal(o.existsAfter, false);
    assert.equal(o.amountAfter, null);
  });

  it("normal: without alsoWatch the summary is unchanged (no watched field)", async () => {
    const { conn } = fakeRpc(new Map([[me.publicKey.toBase58(), SIGNER]]), new Map());
    const s = await summarizeTx(conn, bytes, me.publicKey, "mainnet");
    assert.ok(s.simulation.ok && s.simulation.watched === undefined);
  });
});


describe("approval spam admission (Medium fix)", () => {
  const now = 1_000_000_000;
  const p = (over: Partial<PendingLike>): PendingLike => ({
    id: "p1", origin: "https://a.example", tabId: 1, fingerprint: "sign:tx1", createdAt: now, ...over,
  });
  const cand = { origin: "https://a.example", tabId: 1, fingerprint: "sign:tx2" };

  it("attack: 2nd same-origin and duplicate requests are refused", () => {
    assert.equal(pendingAdmission([p({})], cand, now).admit, false);
    assert.equal(pendingAdmission([p({})], cand, now).reason, "origin-cap");
    const dup = pendingAdmission([p({})], { ...cand, fingerprint: "sign:tx1" }, now);
    assert.equal(dup.admit, false);
    assert.equal(dup.reason, "duplicate");
  });

  it("attack: 4th pending overall is refused even from fresh origins", () => {
    const live = [p({ id: "1", origin: "https://a.example" }), p({ id: "2", origin: "https://b.example" }), p({ id: "3", origin: "https://c.example" })];
    const v = pendingAdmission(live, { origin: "https://d.example", tabId: 9, fingerprint: "sign:x" }, now);
    assert.equal(v.admit, false);
    assert.equal(v.reason, "total-cap");
  });

  it("normal: expired unclaimed are swept and free their slot; claimed never swept or counted", () => {
    const stale = p({ id: "stale", createdAt: now - APPROVAL_TTL_MS - 1 });
    const v = pendingAdmission([stale], cand, now);
    assert.equal(v.admit, true);
    assert.deepEqual(v.sweepIds, ["stale"]);
    const claimed = p({ id: "claimed", claimed: true, createdAt: now - APPROVAL_TTL_MS - 1 });
    const v2 = pendingAdmission([claimed], cand, now);
    assert.equal(v2.admit, true);
    assert.deepEqual(v2.sweepIds, []);
    const badClock = p({ id: "bad", createdAt: "soon" });
    assert.deepEqual(pendingAdmission([badClock], cand, now).sweepIds, ["bad"]);
  });

  it("normal: first request from an origin is admitted", () => {
    assert.equal(pendingAdmission([], cand, now).admit, true);
  });
});
