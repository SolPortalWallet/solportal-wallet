// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addToAddressBook,
  ADDRESS_BOOK_MAX,
  isSavedAddress,
  parseAddressBook,
} from "@/lib/vela/address-book";
import { isSolanaAddress } from "@/lib/vela/address";

const A = "GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c";
const B = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

test("address book: parse drops junk and duplicates", () => {
  assert.deepEqual(parseAddressBook(null, isSolanaAddress), []);
  assert.deepEqual(parseAddressBook("not json", isSolanaAddress), []);
  assert.deepEqual(parseAddressBook('{"a":1}', isSolanaAddress), []);
  const raw = JSON.stringify([
    { address: A, name: " Mom ", savedAt: 1 },
    { address: "nope" },
    { address: A, name: "dup" },
    { address: B, name: "" },
  ]);
  assert.deepEqual(parseAddressBook(raw, isSolanaAddress), [
    { address: A, name: "Mom", savedAt: 1 },
    { address: B, name: null, savedAt: 0 },
  ]);
});

test("address book: add puts newest first, renames in place, caps size", () => {
  let book = addToAddressBook([], A, "Mom", 1);
  book = addToAddressBook(book, B, null, 2);
  assert.deepEqual(
    book.map((e) => e.address),
    [B, A],
  );
  assert.equal(isSavedAddress(book, A), true);
  book = addToAddressBook(book, A, "Mother", 3);
  assert.deepEqual(
    book.map((e) => [e.address, e.name]),
    [
      [A, "Mother"],
      [B, null],
    ],
  );
  let big = book;
  for (let i = 0; i < ADDRESS_BOOK_MAX + 5; i++) big = addToAddressBook(big, `${i}`, null, i);
  assert.equal(big.length, ADDRESS_BOOK_MAX);
});
