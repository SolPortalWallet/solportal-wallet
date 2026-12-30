// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { heldAssetsBoxVisible } from "./home-search-collapse.ts";

describe("home search held box", () => {
  it("collapses only while searching with no held/other/address result", () => {
    assert.equal(heldAssetsBoxVisible({ query: "pu", heldMatches: 0, otherMatches: 0, isAddress: false }), false);
    assert.equal(heldAssetsBoxVisible({ query: "", heldMatches: 0, otherMatches: 0, isAddress: false }), true);
    assert.equal(heldAssetsBoxVisible({ query: "pu", heldMatches: 1, otherMatches: 0, isAddress: false }), true);
    assert.equal(heldAssetsBoxVisible({ query: "bnb", heldMatches: 0, otherMatches: 1, isAddress: false }), true);
    assert.equal(heldAssetsBoxVisible({ query: "addr", heldMatches: 0, otherMatches: 0, isAddress: true }), true);
    assert.equal(heldAssetsBoxVisible({ query: "pu", heldMatches: 0, otherMatches: 0, isAddress: false, loading: true }), true);
  });
});
