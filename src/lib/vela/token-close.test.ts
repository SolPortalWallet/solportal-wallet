// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { closeBlockedFor } from "./token-close.ts";

const fee = (withheldAmount: unknown) => [{ extension: "transferFeeAmount", state: { withheldAmount } }];

describe("closeBlockedFor", () => {
  it("withheld transfer fees block close, zero does not", () => {
    assert.equal(closeBlockedFor({ owner: "me", extensions: fee("1") }), "withheld-fees");
    assert.equal(closeBlockedFor({ owner: "me", extensions: fee("0") }), null);
    assert.equal(closeBlockedFor({ owner: "me", extensions: [{ extension: "immutableOwner", state: {} }] }), null);
    assert.equal(closeBlockedFor({ owner: "me" }), null);
  });
  it("non-owner close authority blocks, owner authority does not", () => {
    assert.equal(closeBlockedFor({ owner: "me", closeAuthority: "other" }), "close-authority");
    assert.equal(closeBlockedFor({ owner: "me", closeAuthority: "me" }), null);
    assert.equal(closeBlockedFor({ closeAuthority: "other" }, "me"), "close-authority");
    assert.equal(closeBlockedFor({ owner: "me", closeAuthority: null }), null);
  });
  it("malformed close fields fail closed as unknown, never reclaimable", () => {
    assert.equal(closeBlockedFor({ owner: "me", extensions: fee("1.5") }), "unknown");
    assert.equal(closeBlockedFor({ owner: "me", extensions: fee(5) }), "unknown");
    assert.equal(closeBlockedFor({ owner: "me", extensions: "nope" }), "unknown");
    assert.equal(closeBlockedFor({ owner: "me", extensions: [null] }), "unknown");
    assert.equal(closeBlockedFor({ owner: "me", closeAuthority: 7 }), "unknown");
    assert.equal(closeBlockedFor({ closeAuthority: "other" }), "unknown");
    assert.equal(closeBlockedFor(null), "unknown");
  });
});
