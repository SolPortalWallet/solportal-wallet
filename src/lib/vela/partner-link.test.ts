// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isPartnerLinkPath, isWellFormedPartnerKey, partnerKeyFromHash } from "./partner-link.ts";

const KEY = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ABCDE"; // 43 chars, base64url

describe("partner link client helpers", () => {
  it("reads the key from #k=<key>", () => {
    assert.equal(partnerKeyFromHash(`#k=${KEY}`), KEY);
    assert.equal(partnerKeyFromHash(`k=${KEY}`), KEY);
    assert.equal(partnerKeyFromHash(`#x=1&k=${KEY}`), KEY);
  });

  it("rejects missing, short, or malformed fragments", () => {
    for (const h of ["", "#", "#k=", "#k=short", `#key=${KEY}`, `#k=${KEY}!`, `#k=${"a".repeat(200)}`, "#k=a b c d e f g h i j k l m n o p q r s"]) {
      assert.equal(partnerKeyFromHash(h), null, h);
    }
    assert.equal(partnerKeyFromHash(null), null);
    assert.equal(partnerKeyFromHash(undefined), null);
  });

  it("checks key shape", () => {
    assert.equal(isWellFormedPartnerKey(KEY), true);
    assert.equal(isWellFormedPartnerKey(123), false);
    assert.equal(isWellFormedPartnerKey(`${KEY}=`), false);
  });

  it("matches only the /partner/link path", () => {
    assert.equal(isPartnerLinkPath("https://app.solportalwallet.com/partner/link"), true);
    assert.equal(isPartnerLinkPath("https://app.solportalwallet.com/partner/link/"), true);
    assert.equal(isPartnerLinkPath("https://app.solportalwallet.com/partner"), false);
    assert.equal(isPartnerLinkPath("https://app.solportalwallet.com/partner/linkx"), false);
    assert.equal(isPartnerLinkPath("not a url"), false);
  });
});
