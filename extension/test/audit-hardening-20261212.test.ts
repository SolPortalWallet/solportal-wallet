// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { forcedSendOptions } from "../src/shared/protocol.ts";

describe("2026-12-12 extension hardening", () => {
  it("a dApp cannot skip preflight or weaken its commitment", () => {
    assert.deepEqual(forcedSendOptions({ skipPreflight: true, preflightCommitment: "processed", maxRetries: 999, minContextSlot: 123 }), {
      skipPreflight: false, maxRetries: 5, preflightCommitment: "confirmed", minContextSlot: 123,
    });
    assert.equal(forcedSendOptions(undefined).skipPreflight, false);
    assert.equal(forcedSendOptions({ maxRetries: 1.5, minContextSlot: -1 }).maxRetries, undefined);
    assert.equal(forcedSendOptions({ maxRetries: 1.5, minContextSlot: -1 }).minContextSlot, undefined);
  });
  it("the service worker broadcasts only through the forced options", () => {
    const src = readFileSync(new URL("../src/background/index.ts", import.meta.url), "utf8");
    assert.match(src, /sendRawTransaction\(signed, forcedSendOptions\(params\.options\)\)/);
    assert.doesNotMatch(src, /skipPreflight: params\.options/);
  });
});
