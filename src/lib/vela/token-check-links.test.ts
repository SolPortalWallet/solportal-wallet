// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { geckoPoolUrl, solscanAccountUrl, solscanTokenUrl, trapSectionId } from "@/lib/vela/token-check-links";
import { outboundLinkAllowed } from "@/lib/telegram/mode";

const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

test("established explorer formats for a real base58 address", () => {
  assert.equal(solscanTokenUrl(MINT), `https://solscan.io/token/${MINT}`);
  assert.equal(solscanAccountUrl(MINT), `https://solscan.io/account/${MINT}`);
  assert.equal(geckoPoolUrl(MINT), `https://www.geckoterminal.com/solana/pools/${MINT}`);
});

test("upstream junk never becomes a link", () => {
  for (const bad of [null, undefined, "", "P1", "javascript:alert(1)", "https://evil.example/x", `${MINT}/../x`, "0OIl".repeat(10)]) {
    assert.equal(solscanTokenUrl(bad), null, String(bad));
    assert.equal(solscanAccountUrl(bad), null, String(bad));
    assert.equal(geckoPoolUrl(bad), null, String(bad));
  }
});

test("Telegram hides these outbound links, web allows them", () => {
  for (const url of [solscanTokenUrl(MINT)!, solscanAccountUrl(MINT)!, geckoPoolUrl(MINT)!]) {
    assert.equal(outboundLinkAllowed(url, true), false, url);
    assert.equal(outboundLinkAllowed(url, false), true, url);
  }
});

test("trap checks scroll to sections that exist in each layout", () => {
  assert.equal(trapSectionId("liquidity"), "tc-pool-map");
  assert.equal(trapSectionId("holders"), "tc-whale");
  assert.equal(trapSectionId("trading"), "tc-flow");
  assert.equal(trapSectionId("controls"), "tc-numbers");
  assert.equal(trapSectionId("liquidity", true), "tc-exit");
  assert.equal(trapSectionId("trading", true), "tc-numbers");
});
