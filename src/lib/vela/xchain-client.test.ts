// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { XchainError, fetchXchainQuote, quoteErrorText } from "./xchain-client.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(status: number, body: unknown): void {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
}

async function quoteError(): Promise<XchainError> {
  try {
    await fetchXchainQuote("0.001", null, undefined, "ton.ton");
  } catch (e) {
    assert.ok(e instanceof XchainError, String(e));
    return e;
  }
  throw new Error("the quote should have failed");
}

describe("cross-chain quote errors in the browser", () => {
  it("keeps a too-small refusal's own words and the minimum it carried", async () => {
    answer(422, { error: "That amount is too small for this route. Minimum for this route is about 0.1728 SOL.", reason: "minimum", minAmountSol: 0.17276303486612915, minAmountUsd: 10.71 });
    const e = await quoteError();
    assert.equal(e.status, 422);
    assert.equal(e.reason, "minimum");
    assert.equal(e.minAmountSol, 0.17276303486612915);
    assert.equal(quoteErrorText(e), "That amount is too small for this route. Minimum for this route is about 0.1728 SOL.");
  });

  it("says network error only when no answer came back at all", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    const e = await quoteError();
    assert.equal(e.status, 0);
    assert.equal(e.reason, null);
    assert.equal(e.minAmountSol, null);
    assert.equal(quoteErrorText(e), "Network error. Check your connection.");
  });

  it("keeps an upstream refusal distinct, with no minimum read into it", async () => {
    answer(502, { error: "Quote unavailable. Try again shortly.", reason: null });
    const e = await quoteError();
    assert.equal(e.status, 502);
    assert.equal(e.minAmountSol, null);
    assert.equal(quoteErrorText(e), "Quote unavailable. Try again shortly.");
    answer(422, { error: "Pair is disabled", reason: "pair_disabled", minAmountSol: "0.17" });
    const refused = await quoteError();
    assert.equal(refused.reason, "pair_disabled");
    assert.equal(refused.minAmountSol, null, "only a real number is a minimum");
  });

  it("returns a usable quote untouched", async () => {
    answer(200, { quote: { amountSol: "0.001", estimatedOut: 52.5, minAmountSol: 0.17276303486612915 }, at: 1 });
    const r = await fetchXchainQuote("0.001", null, undefined, "ton.ton");
    assert.equal(r.quote.estimatedOut, 52.5);
    assert.equal(r.quote.minAmountSol, 0.17276303486612915);
  });
});
