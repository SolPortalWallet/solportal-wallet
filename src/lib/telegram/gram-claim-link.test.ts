// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GRAM_CLAIM_DEEP_LINK, gramClaimIntentFromSignedStartParam, openGramClaimEnvelope } from "./gram-claim-link.ts";
import { refFromStartParam } from "@/lib/vela/xchain";

describe("GRAM claim deep link", () => {
  it("exact signed claim_gram only, no bearer or suffix", () => {
    assert.equal(GRAM_CLAIM_DEEP_LINK, "https://t.me/SolPortalWalletbot?startapp=claim_gram");
    assert.equal(gramClaimIntentFromSignedStartParam("claim_gram"), true);
    for (const v of ["claim_gram_10", "CLAIM_GRAM", " claim_gram", "claim_gram ", "coin_gram", "", null, 7]) assert.equal(gramClaimIntentFromSignedStartParam(v), false, String(v));
    assert.equal(refFromStartParam("claim_gram"), null, "never a partner ref");
    let opened: string | null = null; let toasted: string | null = null;
    openGramClaimEnvelope({ practice: true, toast: (m) => { toasted = m; }, open: (u) => { opened = u; } });
    assert.equal(opened, null, "Practice never opens mainnet door");
    assert.match(toasted!, /Nothing sent/);
    openGramClaimEnvelope({ practice: false, toast: () => {}, open: (u) => { opened = u; } });
    assert.equal(opened, GRAM_CLAIM_DEEP_LINK);
  });
});
