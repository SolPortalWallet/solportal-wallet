// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { claimKeypair, encodeClaimFragment } from "@/lib/vela/claim-link";
import {
  decryptRecallEntry, encryptRecallEntry, recallAuthMessage, recallExpired,
  recallKeyMessage, sortRecallFirst, validRecallEntry,
} from "@/lib/vela/claim-recall-index";
import { handleClaimRecall, type RecallRedis } from "@/lib/vela/claim-recall-index.server";

const senderKp = Keypair.generate();
const sender = senderKp.publicKey.toBase58();
const sign = (kp: Keypair, msg: string) => ed25519.sign(new TextEncoder().encode(msg), kp.secretKey.slice(0, 32));

function fixture() {
  const seed = new Uint8Array(32).fill(7);
  const claimAddress = claimKeypair(seed).publicKey.toBase58();
  const fragment = encodeClaimFragment({ network: "mainnet", seed }, true);
  const record = {
    v: 1 as const, id: claimAddress, network: "mainnet" as const, token: "SOL" as const,
    amount: "0.05", handle: null, note: null, createdAt: 1_700_000_000_000,
    claimAddress, ref: null, takenBack: false, funding: "confirmed" as const,
    expiresAt: 1_700_000_000_000 + 7 * 86_400_000,
  };
  return { seed, claimAddress, fragment, record };
}

describe("claim recall index crypto", () => {
  it("round-trips with the same wallet key signature; ciphertext carries no fragment", async () => {
    const { fragment, record } = fixture();
    const entry = await encryptRecallEntry(sender, record, fragment, sign(senderKp, recallKeyMessage(sender)));
    assert.ok(validRecallEntry(entry));
    assert.ok(!JSON.stringify(entry).includes(fragment));
    const back = await decryptRecallEntry(sender, entry, sign(senderKp, recallKeyMessage(sender)));
    assert.equal(back.fragment, fragment);
    assert.equal(back.expiresAt, record.expiresAt);
  });

  it("wrong wallet signature cannot decrypt", async () => {
    const { fragment, record } = fixture();
    const entry = await encryptRecallEntry(sender, record, fragment, sign(senderKp, recallKeyMessage(sender)));
    const other = Keypair.generate();
    await assert.rejects(() => decryptRecallEntry(sender, entry, sign(other, recallKeyMessage(sender))));
  });

  it("tampered ciphertext and malformed entries refuse", async () => {
    const { fragment, record } = fixture();
    const entry = await encryptRecallEntry(sender, record, fragment, sign(senderKp, recallKeyMessage(sender)));
    const tampered = { ...entry, ct: entry.ct.slice(0, -4) + "AAAA" };
    await assert.rejects(() => decryptRecallEntry(sender, tampered, sign(senderKp, recallKeyMessage(sender))));
    assert.equal(validRecallEntry({ ...entry, ct: "short" }), false);
    assert.equal(validRecallEntry({ ...entry, expiresAt: entry.createdAt }), false);
    assert.equal(validRecallEntry(null), false);
  });

  it("auth and key messages are distinct; expiry sorts first", () => {
    assert.notEqual(recallKeyMessage(sender), recallAuthMessage(sender, "list", 1));
    assert.ok(recallKeyMessage(sender).includes("does not move money"));
    const now = 2_000_000_000_000;
    const rows = [
      { createdAt: now - 1000, expiresAt: now + 1000 },
      { createdAt: now - 5000, expiresAt: now - 1 },
    ];
    assert.equal(sortRecallFirst(rows, now)[0], rows[1]);
    assert.ok(recallExpired({ expiresAt: now - 1 }, now));
  });
});

function fakeRedis(): RecallRedis & { store: Map<string, Record<string, string>> } {
  const store = new Map<string, Record<string, string>>();
  return {
    store,
    hset: async (k, f) => { store.set(k, { ...(store.get(k) ?? {}), ...f }); },
    hgetall: async (k) => store.get(k) ?? null,
    hlen: async (k) => Object.keys(store.get(k) ?? {}).length,
    expire: async () => 1,
  };
}

function req(body: unknown): Request {
  return new Request("https://app.solportalwallet.com/api/claim-recall", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });
}

describe("claim recall index server", () => {
  it("save then list with wallet auth; stored value is ciphertext only", async () => {
    const { fragment, record } = fixture();
    const entry = await encryptRecallEntry(sender, record, fragment, sign(senderKp, recallKeyMessage(sender)));
    const redis = fakeRedis();
    const now = Date.now();
    const save = await handleClaimRecall(req({
      sender, action: "save", issuedAt: now, entry,
      signature: Buffer.from(sign(senderKp, recallAuthMessage(sender, "save", now))).toString("base64"),
    }), { redis, now, rateOk: true });
    assert.equal(save.status, 200);
    assert.ok(!JSON.stringify([...redis.store.values()]).includes(fragment));
    const list = await handleClaimRecall(req({
      sender, action: "list", issuedAt: now,
      signature: Buffer.from(sign(senderKp, recallAuthMessage(sender, "list", now))).toString("base64"),
    }), { redis, now, rateOk: true });
    assert.equal(list.status, 200);
    const body = await list.json() as { entries: unknown[] };
    assert.equal(body.entries.length, 1);
  });

  it("code-alone, wrong wallet, stale auth, and replayed save-as-list all refuse", async () => {
    const redis = fakeRedis();
    const now = Date.now();
    // No signature at all (a code/email alone): refused.
    assert.equal((await handleClaimRecall(req({ sender, action: "list", issuedAt: now, code: "123456" }), { redis, now, rateOk: true })).status, 400);
    const other = Keypair.generate();
    assert.equal((await handleClaimRecall(req({
      sender, action: "list", issuedAt: now,
      signature: Buffer.from(sign(other, recallAuthMessage(sender, "list", now))).toString("base64"),
    }), { redis, now, rateOk: true })).status, 401);
    const stale = now - 10 * 60_000;
    assert.equal((await handleClaimRecall(req({
      sender, action: "list", issuedAt: stale,
      signature: Buffer.from(sign(senderKp, recallAuthMessage(sender, "list", stale))).toString("base64"),
    }), { redis, now, rateOk: true })).status, 400);
    // A save signature replayed as list: action is bound in the message.
    assert.equal((await handleClaimRecall(req({
      sender, action: "list", issuedAt: now,
      signature: Buffer.from(sign(senderKp, recallAuthMessage(sender, "save", now))).toString("base64"),
    }), { redis, now, rateOk: true })).status, 401);
  });

  it("fails closed without Redis", async () => {
    const now = Date.now();
    const res = await handleClaimRecall(req({
      sender, action: "list", issuedAt: now,
      signature: Buffer.from(sign(senderKp, recallAuthMessage(sender, "list", now))).toString("base64"),
    }), { redis: null, now, rateOk: true });
    assert.equal(res.status, 503);
  });
});
