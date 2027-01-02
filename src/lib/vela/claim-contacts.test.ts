// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addPendingContact,
  claimSmsHref,
  claimTextMessage,
  claimedToFromSweep,
  cleanContactName,
  contactSaveDecision,
  dropPendingContact,
  parseClaimContacts,
  readClaimContacts,
  settlePendingContact,
} from "@/lib/vela/claim-contacts";

function kv() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    map,
  };
}

test("contacts: name cleaning caps, collapses, refuses controls", () => {
  assert.equal(cleanContactName("  Mike   Smith "), "Mike Smith");
  assert.equal(cleanContactName(""), null);
  assert.equal(cleanContactName("   "), null);
  assert.equal(cleanContactName("Mi\u0007ke"), null);
  assert.equal(cleanContactName("x".repeat(50))?.length, 32);
});

test("contacts: pending round-trip, settle never re-prompts, corrupt preserved", () => {
  const store = kv();
  assert.equal(addPendingContact(store, { recordId: "r1", name: "Mike", chain: "solana", createdAt: 1 }), true);
  assert.deepEqual(readClaimContacts(store), {
    pending: [{ recordId: "r1", name: "Mike", chain: "solana", createdAt: 1 }],
    settled: [],
  });
  assert.equal(settlePendingContact(store, "r1"), true);
  assert.deepEqual(readClaimContacts(store), { pending: [], settled: ["r1"] });
  // Settled record can never become pending again.
  assert.equal(addPendingContact(store, { recordId: "r1", name: "Mike", chain: "solana", createdAt: 2 }), false);
  // Take-back drop leaves no settle mark.
  assert.equal(addPendingContact(store, { recordId: "r2", name: "Ana", chain: "solana", createdAt: 3 }), true);
  assert.equal(dropPendingContact(store, "r2"), true);
  assert.deepEqual(readClaimContacts(store), { pending: [], settled: ["r1"] });
  // Corrupt is corrupt, never empty, and writes refuse.
  store.map.set("solportal.claim-contacts.v1", "{nope");
  assert.equal(readClaimContacts(store), "corrupt");
  assert.equal(addPendingContact(store, { recordId: "r3", name: "Bo", chain: "solana", createdAt: 4 }), false);
  assert.equal(store.map.get("solportal.claim-contacts.v1"), "{nope");
  assert.equal(parseClaimContacts('{"pending":[{"recordId":"x","name":"Mi\\u0007ke","chain":"solana","createdAt":1}],"settled":[]}'), "corrupt");
});

test("contacts: text has no amount, warns bearer, sms href encodes", () => {
  const msg = claimTextMessage("Mike", "https://app.solportalwallet.com/claim#abc");
  assert.match(msg, /^Hi Mike, I sealed a SolPortal claim link/);
  assert.match(msg, /anyone with this link can claim it/);
  assert.doesNotMatch(msg, /\d+(\.\d+)?\s*(SOL|USDC|BONK|PUMP)/);
  assert.ok(msg.endsWith("https://app.solportalwallet.com/claim#abc"));
  const href = claimSmsHref(msg);
  assert.ok(href.startsWith("sms:?&body="));
  assert.equal(decodeURIComponent(href.slice("sms:?&body=".length)), msg);
  assert.match(claimTextMessage(null, "https://x.example/c"), /^I sealed/);
});

test("contacts: save decision — conflict never silent, already by address", () => {
  const book = [{ address: "AddrA", name: "Mike", savedAt: 1 }];
  assert.deepEqual(contactSaveDecision(book, "Ana", "AddrB"), { kind: "save" });
  assert.equal(contactSaveDecision(book, "mike", "AddrB").kind, "conflict");
  assert.equal(contactSaveDecision(book, "Michael", "AddrA").kind, "already");
  assert.equal(contactSaveDecision([], "Mike", "AddrA").kind, "save");
});

test("contacts: claimed-to from sweep — SOL largest gain, token owner gain, ties refuse", () => {
  const sol = claimedToFromSweep(
    { keys: ["Claim", "Dest", "Fee"], preLamports: [1000, 10, 0], postLamports: [0, 960, 40], tokenPre: [], tokenPost: [] },
    "Claim",
    null,
  );
  assert.equal(sol, "Dest");
  const tie = claimedToFromSweep(
    { keys: ["Claim", "A", "B"], preLamports: [100, 0, 0], postLamports: [0, 50, 50], tokenPre: [], tokenPost: [] },
    "Claim",
    null,
  );
  assert.equal(tie, null);
  const tok = claimedToFromSweep(
    {
      keys: ["Claim", "DestAta", "FeeAta"],
      preLamports: [100, 0, 0],
      postLamports: [0, 90, 10],
      tokenPre: [{ accountIndex: 0, mint: "Mint", owner: "Claim", amountRaw: "1000" }],
      tokenPost: [
        { accountIndex: 1, mint: "Mint", owner: "Dest", amountRaw: "995" },
        { accountIndex: 2, mint: "Mint", owner: "Fee", amountRaw: "5" },
        { accountIndex: 1, mint: "Other", owner: "Copycat", amountRaw: "999999" },
      ],
    },
    "Claim",
    "Mint",
  );
  assert.equal(tok, "Dest");
  const none = claimedToFromSweep(
    { keys: ["Claim"], preLamports: [100], postLamports: [0], tokenPre: [], tokenPost: [] },
    "Claim",
    null,
  );
  assert.equal(none, null);
});
