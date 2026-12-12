// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTonContacts, removeTonContact, tonContactFor, upsertTonContact } from "./ton-contacts.ts";
import { tonAddressIdentity } from "./ton-parse.ts";

const EQ = "EQAEumNikj21IkDvgbqy-BOEmtzF-_FSdifbjqso1feSUJ7f";
const UQ = "UQAEumNikj21IkDvgbqy-BOEmtzF-_FSdifbjqso1feSUMMa";
const OTHER = "UQDvr_S6wiD4iy6Y6x2c_8yjv-O2bs4xp9bFiQ0w39evpYZV";

test("TON contacts: checksum-valid friendly forms only, names sanitized, identity dedupe", () => {
  assert.equal(tonAddressIdentity(EQ), tonAddressIdentity(UQ));
  const raw = JSON.stringify([
    { address: EQ, name: "  Mo\u202em  ", savedAt: 1 },
    { address: UQ, name: "duplicate account" },
    { address: tonAddressIdentity(OTHER), name: "raw refused" },
    { address: OTHER, name: "" },
    { address: "nope", name: "junk" },
  ]);
  assert.deepEqual(parseTonContacts(raw), [{ address: EQ, name: "Mom", savedAt: 1 }]);
});

test("TON contacts: newest form wins and activity identities match EQ/UQ/raw", () => {
  let book = upsertTonContact([], EQ, "Mom", 1)!;
  book = upsertTonContact(book, OTHER, "Exchange", 2)!;
  book = upsertTonContact(book, UQ, "Mother", 3)!;
  assert.deepEqual(book.map((c) => [c.address, c.name]), [[UQ, "Mother"], [OTHER, "Exchange"]]);
  assert.equal(tonContactFor(book, EQ)?.name, "Mother");
  assert.equal(tonContactFor(book, tonAddressIdentity(EQ))?.name, "Mother");
  assert.deepEqual(removeTonContact(book, EQ).map((c) => c.name), ["Exchange"]);
  assert.equal(upsertTonContact([], EQ, " ", 1), null);
});
