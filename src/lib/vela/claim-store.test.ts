// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { claimKeypair, encodeClaimFragment, newClaimSeed } from "./claim-link.ts";
import {
  CLAIM_LINKS_KEY,
  addClaimLink,
  assertClaimStoreWritable,
  markFundingConfirmed,
  markTakenBack,
  readClaimLinks,
  readClaimLinksState,
  removeClaimLink,
  type ClaimLinkRecord,
} from "./claim-store.ts";

function memStore(initial?: string) {
  const m = new Map<string, string>();
  if (initial !== undefined) m.set(CLAIM_LINKS_KEY, initial);
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    raw: () => m.get(CLAIM_LINKS_KEY) ?? null,
  };
}

function sealedRecord(over: Partial<ClaimLinkRecord> = {}): ClaimLinkRecord {
  const claimAddress = Keypair.generate().publicKey.toBase58();
  return {
    v: 1,
    id: claimAddress,
    network: "mainnet",
    token: "SOL",
    amount: "0.1",
    handle: "@friend_1",
    note: "thanks",
    createdAt: 1_700_000_000_000,
    claimAddress,
    ref: null,
    takenBack: false,
    funding: "pending",
    secret: { kind: "sealed", blob: { iv: "aXY=", ct: "Y2lwaGVy" } },
    ...over,
  };
}

test("empty and ok states; funding confirms only when marked, legacy records keep no funding field", () => {
  const store = memStore();
  assert.deepEqual(readClaimLinksState(store), { kind: "empty", records: [] });
  const rec = sealedRecord();
  addClaimLink(store, rec);
  assert.equal(readClaimLinksState(store).kind, "ok");
  assert.equal(readClaimLinks(store)[0]!.funding, "pending");
  markFundingConfirmed(store, rec.id);
  assert.equal(readClaimLinks(store)[0]!.funding, "confirmed");
  const legacy = sealedRecord();
  delete legacy.funding;
  addClaimLink(store, legacy);
  markTakenBack(store, legacy.id);
  const back = readClaimLinks(store).find((r) => r.id === legacy.id)!;
  assert.equal(back.takenBack, true);
  assert.equal("funding" in back, false);
});

test("corrupt top level: preserved byte for byte, every write refuses, creation gate throws", () => {
  for (const bad of ["{not json", '{"links":[]}', '"a string"', "42"]) {
    const store = memStore(bad);
    assert.deepEqual(readClaimLinksState(store), { kind: "corrupt" }, bad);
    assert.deepEqual(readClaimLinks(store), []);
    assert.throws(() => assertClaimStoreWritable(store), /could not be read/);
    assert.throws(() => addClaimLink(store, sealedRecord()), /could not be read/);
    assert.throws(() => markTakenBack(store, "x"), /could not be read/);
    assert.throws(() => markFundingConfirmed(store, "x"), /could not be read/);
    assert.throws(() => removeClaimLink(store, "x"), /could not be read/);
    assert.equal(store.raw(), bad, "raw bytes must survive untouched");
  }
  const unreadable = { getItem: () => { throw new Error("denied"); }, setItem: () => {} };
  assert.deepEqual(readClaimLinksState(unreadable), { kind: "corrupt" });
  assert.throws(() => assertClaimStoreWritable(unreadable), /could not be read/);
});

test("invalid and unknown entries are preserved verbatim on writes and never displayed", () => {
  const mainnetPlain = { ...sealedRecord(), secret: { kind: "plain", fragment: encodeClaimFragment({ network: "mainnet", seed: newClaimSeed(), charity: false }, true) } };
  const unknown = { v: 99, future: { nested: [1, 2, 3] }, note: "from a newer build" };
  const good = sealedRecord();
  const store = memStore(JSON.stringify([unknown, mainnetPlain, "a string", null, good]));
  assert.deepEqual(readClaimLinks(store).map((r) => r.id), [good.id]);
  const added = sealedRecord();
  addClaimLink(store, added);
  markTakenBack(store, good.id);
  removeClaimLink(store, added.id);
  const entries = JSON.parse(store.raw()!) as unknown[];
  assert.ok(entries.some((e) => JSON.stringify(e) === JSON.stringify(unknown)), "unknown entry verbatim");
  assert.ok(entries.some((e) => JSON.stringify(e) === JSON.stringify(mainnetPlain)), "invalid entry verbatim");
  assert.ok(entries.includes("a string") && entries.includes(null));
  assert.deepEqual(readClaimLinks(store).map((r) => r.id), [good.id]);
  assert.equal(readClaimLinks(store)[0]!.takenBack, true);
});

test("duplicate ids: first is displayed and updated, the rest stay verbatim", () => {
  const first = sealedRecord();
  const duplicate = { ...sealedRecord(), id: first.id, amount: "0.2" };
  const store = memStore(JSON.stringify([first, duplicate]));
  assert.deepEqual(readClaimLinks(store).map((r) => r.amount), ["0.1"]);
  markFundingConfirmed(store, first.id);
  const entries = JSON.parse(store.raw()!) as Array<Record<string, unknown>>;
  assert.equal(entries[0]!.funding, "confirmed");
  assert.deepEqual(entries[1], duplicate);
  // Removing the displayed record removes only it; the duplicate entry survives byte for byte.
  removeClaimLink(store, first.id);
  assert.equal(store.raw(), JSON.stringify([duplicate]));
});

test("strict validation: bad address, amount, handle, note, ref, time, funding, and secret shapes are untrusted", () => {
  const seed = newClaimSeed();
  const devnet: ClaimLinkRecord = {
    ...sealedRecord(),
    network: "devnet",
    claimAddress: claimKeypair(seed).publicKey.toBase58(),
    secret: { kind: "plain", fragment: encodeClaimFragment({ network: "devnet", seed, charity: false }) },
  };
  const bads: unknown[] = [
    { ...sealedRecord(), claimAddress: "not an address" },
    { ...sealedRecord(), amount: "-1" },
    { ...sealedRecord(), amount: "0" },
    { ...sealedRecord(), token: "USDC", amount: "1.1234567" },
    { ...sealedRecord(), handle: "no at sign" },
    { ...sealedRecord(), note: "x".repeat(81) },
    { ...sealedRecord(), ref: "https://evil.example" },
    { ...sealedRecord(), createdAt: Number.NaN },
    { ...sealedRecord(), createdAt: -5 },
    { ...sealedRecord(), funding: "landed" },
    { ...sealedRecord(), takenBack: "yes" },
    { ...sealedRecord(), secret: { kind: "sealed", blob: { iv: "not base64!", ct: "Y3Q=" } } },
    { ...devnet, secret: { kind: "plain", fragment: encodeClaimFragment({ network: "mainnet", seed, charity: false }, true) } },
    { ...devnet, secret: { kind: "plain", fragment: "c1dgarbage" } },
  ];
  const store = memStore(JSON.stringify([...bads, devnet]));
  assert.deepEqual(readClaimLinks(store).map((r) => r.id), [devnet.id]);
  assert.throws(() => addClaimLink(store, { ...sealedRecord(), amount: "0" }), /could not be saved/);
});

test("a write that does not land is caught by readback, never trusted", () => {
  const dropping = { getItem: () => null, setItem: () => {} };
  assert.throws(() => addClaimLink(dropping, sealedRecord()), /could not be verified/);
});

test("a retry of the same link replaces its own entry instead of duplicating it", () => {
  const store = memStore();
  const rec = sealedRecord();
  addClaimLink(store, rec);
  addClaimLink(store, { ...rec, createdAt: rec.createdAt + 1_000 });
  assert.equal(readClaimLinks(store).length, 1);
  assert.equal(readClaimLinks(store)[0]!.createdAt, rec.createdAt + 1_000);
});

test("proof signatures persist when valid, junk never saved, corrupted stored sig dropped not hidden", async () => {
  const { base58Encode } = await import("./crypto.ts");
  const fundSig = base58Encode(new Uint8Array(64).fill(7));
  const sweepSig = base58Encode(new Uint8Array(64).fill(9));
  const store = memStore();
  const rec = sealedRecord();
  addClaimLink(store, rec);
  markFundingConfirmed(store, rec.id, fundSig);
  assert.equal(readClaimLinks(store)[0]!.fundingSignature, fundSig);
  markTakenBack(store, rec.id, sweepSig);
  const back = readClaimLinks(store)[0]!;
  assert.equal(back.takenBack, true);
  assert.equal(back.sweepSignature, sweepSig);
  // Junk signature arguments are dropped, the state change still lands.
  const store2 = memStore();
  const rec2 = sealedRecord();
  addClaimLink(store2, rec2);
  markFundingConfirmed(store2, rec2.id, "https://evil.example/tx");
  assert.equal(readClaimLinks(store2)[0]!.funding, "confirmed");
  assert.equal(readClaimLinks(store2)[0]!.fundingSignature, undefined);
  // A tampered display-only signature is dropped; the record (Copy / Take back) stays.
  const tampered = { ...sealedRecord(), fundingSignature: "junk" };
  const store3 = memStore(JSON.stringify([tampered]));
  const shown = readClaimLinks(store3);
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.fundingSignature, undefined);
  assert.equal(store3.raw(), JSON.stringify([tampered]));
});

test("charity record: mainnet boolean only; legacy absent stays plain; corrupt values untrusted", () => {
  const store = memStore();
  addClaimLink(store, { ...sealedRecord(), charity: true });
  assert.equal(readClaimLinks(store)[0]!.charity, true);
  const legacy = memStore(JSON.stringify([sealedRecord()]));
  assert.equal(readClaimLinks(legacy)[0]!.charity, undefined);
  for (const bad of [{ ...sealedRecord(), charity: "yes" }, { ...sealedRecord(), network: "devnet", charity: true }]) {
    const raw = JSON.stringify([bad]);
    const corrupt = memStore(raw);
    assert.equal(readClaimLinks(corrupt).length, 0);
    assert.equal(corrupt.raw(), raw, "corrupt bytes preserved, never rewritten");
  }
});
