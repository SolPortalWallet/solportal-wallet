// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { isBusyUpstream, isRetryableQuoteError } from "./xchain.ts";
import { XchainError, fetchXchainQuoteRetrying, quoteErrorText } from "./xchain-client.ts";
import { PRACTICE_DONE, PRACTICE_LABEL, PRACTICE_STEPS, checkPracticeAmount, practiceQuote, runPracticeSwap } from "./xchain-practice.ts";

const QUOTE = { estimatedOut: 52.5, estimatedOutUsd: 42.1, depositAmountUsd: 42.4, feeUsd: 0.31, affiliateUsd: 0.13, subFeeUsd: null, etaSeconds: 300, minAmountSol: 0.01, minAmountUsd: 1 };
const BUSY = { error: "Route is temporarily busy. Please try again in a few seconds.", reason: "route_busy_upstream" };

const realFetch = globalThis.fetch;
let urls: string[];
function stubFetch(replies: { status: number; json: unknown }[]) {
  let i = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    urls.push(String(url));
    const r = replies[Math.min(i++, replies.length - 1)]!;
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

describe("busy rules", () => {
  it("server: busy is route_busy_upstream, or 429/503 without a long retry-after", () => {
    assert.equal(isBusyUpstream(400, BUSY), true);
    assert.equal(isBusyUpstream(503, null), true);
    assert.equal(isBusyUpstream(429, {}, "3"), true);
    assert.equal(isBusyUpstream(429, {}, "60"), false);
    assert.equal(isBusyUpstream(400, { reason: "min_amount" }), false);
    assert.equal(isBusyUpstream(502, null), false);
  });
  it("client: retries only the busy answer, never SolPortal's own limits or real errors", () => {
    assert.equal(isRetryableQuoteError(503, "route_busy_upstream"), true);
    assert.equal(isRetryableQuoteError(422, "route_busy_upstream"), true);
    assert.equal(isRetryableQuoteError(503, null), true);
    assert.equal(isRetryableQuoteError(503, "not_configured"), false);
    assert.equal(isRetryableQuoteError(429, "rate_limited"), false);
    assert.equal(isRetryableQuoteError(429, null), false);
    assert.equal(isRetryableQuoteError(422, "min_amount"), false);
    assert.equal(isRetryableQuoteError(400, "bad_recipient"), false);
  });
});

describe("fetchXchainQuoteRetrying", () => {
  beforeEach(() => {
    urls = [];
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const noWait = async () => {};

  it("re-asks a busy quote quietly and returns the quote", async () => {
    stubFetch([{ status: 503, json: BUSY }, { status: 200, json: { quote: QUOTE, at: 1 } }]);
    const retries: number[] = [];
    const r = await fetchXchainQuoteRetrying("0.5", null, { sleep: noWait, onRetry: (n) => retries.push(n) });
    assert.equal(r.quote.estimatedOut, 52.5);
    assert.deepEqual(retries, [1]);
    assert.deepEqual(urls, ["/api/xchain/quote", "/api/xchain/quote"]);
  });

  it("stops after two quiet retries and shows a calm message", async () => {
    stubFetch([{ status: 503, json: BUSY }]);
    await assert.rejects(fetchXchainQuoteRetrying("0.5", null, { sleep: noWait }), (e: unknown) => {
      assert.ok(e instanceof XchainError);
      assert.equal(quoteErrorText(e), "This route is busy right now. The quote will refresh in a moment.");
      return true;
    });
    assert.equal(urls.length, 3);
  });

  it("shows real errors at once, as they are", async () => {
    stubFetch([{ status: 422, json: { error: "Amount below minimum", reason: "min_amount" } }]);
    await assert.rejects(fetchXchainQuoteRetrying("0.001", null, { sleep: noWait }), (e: unknown) => {
      assert.equal(quoteErrorText(e), "Amount below minimum");
      return true;
    });
    assert.equal(urls.length, 1);
  });
});

describe("Playground practice swap to other chains", () => {
  beforeEach(() => {
    urls = [];
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("never hits /api/xchain/swap: the estimate reads the quote endpoint only, the run makes no call at all", async () => {
    stubFetch([{ status: 200, json: { quote: QUOTE, at: 1 } }]);
    const q = await practiceQuote("0.5", { to: "eth.eth" });
    assert.equal(q.quote.estimatedOut, 52.5);
    const before = urls.length;
    const steps: number[] = [];
    const result = await runPracticeSwap({ amountSol: "0.5", to: "eth.eth", estimatedOut: q.quote.estimatedOut }, { sleep: async () => {}, onStep: (i) => steps.push(i) });
    assert.equal(urls.length, before, "the simulated run makes no network call");
    assert.deepEqual(urls, ["/api/xchain/quote"]);
    assert.ok(!urls.some((u) => u.includes("/api/xchain/swap")), "never the swap endpoint");
    assert.deepEqual(steps, PRACTICE_STEPS.map((_, i) => i));
    assert.equal(result.simulated, true);
    assert.match(result.id, /^practice-/);
  });

  it("the practice sheet and its module have no path to swap creation or sending", () => {
    for (const file of ["src/components/vela/practice-xchain.tsx", "src/lib/vela/xchain-practice.ts"]) {
      const src = readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");
      for (const banned of ["/api/xchain/swap", "createXchainSwap", "signAndSend", "prepareTransfer", "sendTransaction", "@/lib/vela/mainnet", "@/lib/vela/devnet"]) {
        assert.ok(!src.includes(banned), `${file} must not reference ${banned}`);
      }
    }
  });

  it("labels are plain about practice", () => {
    assert.equal(PRACTICE_LABEL, "Practice — no real coins move");
    assert.match(PRACTICE_DONE, /no real coins moved/);
    for (const s of [PRACTICE_LABEL, PRACTICE_DONE]) assert.ok(!/free/i.test(s));
  });

  it("checks the amount against the cap and the Playground's practice SOL", () => {
    assert.deepEqual(checkPracticeAmount("0.5", 10), { ok: true, amount: "0.5" });
    assert.equal(checkPracticeAmount("", 10).ok, false);
    assert.equal(checkPracticeAmount("abc", 10).ok, false);
    assert.equal(checkPracticeAmount("5", 10).ok, false, "over the beta cap");
    const poor = checkPracticeAmount("0.5", 0.1);
    assert.ok(!poor.ok && /Not enough practice SOL/.test(poor.reason));
  });
});
