// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Regression: 2026-12-11 iPhone, the wallet address ran off the demo screen. The connected
 * line already wrapped, but the ton_proof line (which embeds the friendly address), the
 * device line and the SDK error did not. Every dynamic long string on the page now shares
 * one wrap-in-full class; nothing is truncated, so reviewers still see the whole address.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const view = readFileSync(
  new URL("../../../src/components/vela/ton-connect-demo-view.tsx", import.meta.url),
  "utf8",
);

describe("demo long strings wrap at mobile width", () => {
  it("the shared class breaks anywhere and lets grid/flex items shrink", () => {
    assert.match(view, /const longText = "min-w-0 break-all \[overflow-wrap:anywhere\]";/);
  });

  it("address, device, proof, SDK error and every log line use it", () => {
    for (const line of [
      /className=\{`mt-2 text-sm \$\{longText\}`\}>Connected: \{wallet\.account\.address\}/,
      /className=\{`mt-1 text-sm text-muted \$\{longText\}`\}>\{wallet\.device\.appName\}/,
      /className=\{`mt-2 text-sm \$\{longText\}`\}><strong>ton_proof:<\/strong> \{proof\}/,
      /className=\{`mt-2 text-sm text-muted \$\{longText\}`\}>\{loadError\}/,
      /<li key=\{i\} className=\{longText\}>\{line\}<\/li>/,
    ])
      assert.match(view, line);
  });

  it("no truncation hides part of an address, and raw payloads/keys stay unrendered", () => {
    assert.doesNotMatch(view, /truncate|line-clamp|text-ellipsis/);
    // The BOC is shown as a length only; public key, StateInit and the proof payload are
    // passed to verification, never printed — so the wrapped lines above are all there is.
    assert.match(view, /result\.boc\.length/);
    assert.doesNotMatch(view, /\{wallet\.account\.(publicKey|walletStateInit)\}/);
  });
});
