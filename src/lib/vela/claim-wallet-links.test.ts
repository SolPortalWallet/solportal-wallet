// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CLAIM_LINKS_URL, walletBrowseLinks } from "@/lib/vela/claim-wallet-links";

test("wallet browse links open fixed claim-links in each wallet browser", () => {
  const links = walletBrowseLinks();
  assert.deepEqual(links.map((l) => l.name), ["Phantom", "Solflare", "Backpack"]);
  for (const l of links) {
    const u = new URL(l.href);
    assert.equal(u.protocol, "https:");
    assert.ok(["phantom.com", "solflare.com", "backpack.app"].includes(u.hostname));
    assert.ok(decodeURIComponent(u.pathname).endsWith(CLAIM_LINKS_URL));
    assert.equal(u.searchParams.get("ref"), "https://app.solportalwallet.com");
    assert.equal(u.hash, "");
    assert.ok(!l.href.includes("#"), "no fragment/secret can ride the deeplink");
  }
});

test("claim target carries no query or fragment", () => {
  const u = new URL(CLAIM_LINKS_URL);
  assert.equal(u.search, "");
  assert.equal(u.hash, "");
  assert.equal(u.pathname, "/claim-links");
});
