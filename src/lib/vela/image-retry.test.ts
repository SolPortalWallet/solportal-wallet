// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { imageRetryDelayMs, imageRetrySrc } from "./image-retry.ts";

describe("image retry", () => {
  it("same-origin retries bust a bad cache entry; remote URLs stay untouched", () => {
    assert.equal(imageRetrySrc("/tokens/ton.svg", 0), "/tokens/ton.svg");
    assert.equal(imageRetrySrc("/tokens/ton.svg", 1), "/tokens/ton.svg?sp-img-retry=1");
    assert.equal(imageRetrySrc("/more-art/wallets.webp?v=1", 2), "/more-art/wallets.webp?v=1&sp-img-retry=2");
    assert.equal(imageRetrySrc("https://img.example/j.png?sig=abc", 1), "https://img.example/j.png?sig=abc");
  });
  it("bounded: two retries, then the clean fallback", () => {
    assert.ok(imageRetryDelayMs(0));
    assert.ok(imageRetryDelayMs(1));
    assert.equal(imageRetryDelayMs(2), null);
  });
});
