// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Shared support-secret detector: fake shapes only, never real secrets. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { looksLikeSecret } from "./support-secret.ts";

describe("looksLikeSecret (shared web + Telegram support)", () => {
  it("attack: key/token/claim shapes are refused wherever they sit", () => {
    const shapes = [
      `key:${"ab".repeat(32)}`,
      `{"apiKey":"${"x9".repeat(10)}"}`,
      `see https://app.solportalwallet.com/claim#c1m${"A".repeat(44)}`,
      `bot 123456789:${"A".repeat(35)}`,
      `-----BEGIN PRIVATE KEY-----`,
      `[${Array.from({ length: 64 }, (_, i) => i % 256).join(",")}]`,
    ];
    for (const s of shapes) assert.equal(looksLikeSecret(s), true, s.slice(0, 24));
  });

  it("normal: ordinary support text passes", () => {
    assert.equal(looksLikeSecret("is my private key safe here?"), false);
    assert.equal(looksLikeSecret("my swap failed, can you help?"), false);
    assert.equal(looksLikeSecret("see https://app.solportalwallet.com/token-check"), false);
  });
});
