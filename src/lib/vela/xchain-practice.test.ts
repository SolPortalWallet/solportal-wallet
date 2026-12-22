// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { isBusyUpstream, isRetryableQuoteError, parseXchainAmount, validateXchainRecipient } from "./xchain.ts";
import { XchainError, fetchXchainQuoteRetrying, quoteErrorText } from "./xchain-client.ts";
import { PRACTICE_DONE, PRACTICE_LABEL, PRACTICE_STEPS, checkPracticeAmount, isPracticeAddress, practiceAddress, runPracticeSwap, simulatedPracticeEstimate } from "./xchain-practice.ts";
import { practiceChartAllowed } from "./practice-pitch.ts";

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

  it("estimate is simulated locally: no fetch at all, no too-small error, unknown coin gets USD value only", async () => {
    const est = simulatedPracticeEstimate("0.001", "ETH");
    assert.ok(est && est.simulated);
    assert.ok(est.estimatedOut !== null && est.estimatedOut > 0, "tiny practice amount still estimates");
    assert.ok(Math.abs(est.estimatedOutUsd + est.feeUsd - 0.06) < 1e-9);
    const unknown = simulatedPracticeEstimate("0.5", "CIRBTC");
    assert.ok(unknown && unknown.estimatedOut === null && unknown.estimatedOutUsd > 0, "unknown coin: simulated USD value, never invented units");
    assert.equal(simulatedPracticeEstimate("0", "ETH"), null);
    assert.equal(simulatedPracticeEstimate("abc", "ETH"), null);
    const steps: number[] = [];
    const result = await runPracticeSwap({ amountSol: "0.5", to: "eth.eth", estimatedOut: est!.estimatedOut }, { sleep: async () => {}, onStep: (i) => steps.push(i) });
    assert.deepEqual(urls, [], "estimate + run make no network call");
    assert.deepEqual(steps, PRACTICE_STEPS.map((_, i) => i));
    assert.equal(result.simulated, true);
    assert.match(result.id, /^practice-/);
  });

  it("practice address auto-fills per chain, is clearly fake, and never validates as real", () => {
    for (const chain of ["ton", "eth", "bsc", "btc", "base"] as const) {
      const addr = practiceAddress(chain);
      assert.match(addr, /PRACTICE|practice/);
      assert.equal(isPracticeAddress(chain, addr), true);
      assert.equal(isPracticeAddress(chain, "0x0000000000000000000000000000000000000000"), false);
      assert.equal(validateXchainRecipient(chain, addr).ok, false, `${chain} practice address must never validate as real`);
    }
    assert.equal(practiceAddress("eth"), practiceAddress("base"), "one practice EVM address, like mainnet derivation");
  });

  it("door gate: practice only for web sandbox wallet not watching; mainnet/watch/telegram keep today", () => {
    assert.equal(practiceChartAllowed({ telegram: false, network: "sandbox", hasPracticeWallet: true, watching: false }), true);
    assert.equal(practiceChartAllowed({ telegram: false, network: "mainnet", hasPracticeWallet: true, watching: false }), false);
    assert.equal(practiceChartAllowed({ telegram: false, network: "sandbox", hasPracticeWallet: true, watching: true }), false);
    assert.equal(practiceChartAllowed({ telegram: true, network: "sandbox", hasPracticeWallet: true, watching: false }), false);
    assert.equal(practiceChartAllowed({ telegram: false, network: "sandbox", hasPracticeWallet: false, watching: false }), false);
  });

  it("every web openXchain caller is practice-gated or a mainnet/telegram-only surface", () => {
    const read = (f: string) => readFileSync(new URL(`../../../${f}`, import.meta.url), "utf8");
    // Gated doors: Practice opens the simulated panel instead.
    assert.match(read("src/components/vela/market-board.tsx"), /if \(practice\) openPracticeXchain\(dest\);\s*else openXchain\(dest\);/);
    assert.match(read("src/components/vela/explore-markets.tsx"), /practice \? useVela\.getState\(\)\.openPracticeXchain/);
    assert.match(read("src/components/vela/swap-view.tsx"), /if \(!onMainnet\) return setPracticeXchain\(target\);/);
    // Mainnet-only / Telegram-only surfaces keep openXchain (audited callers).
    for (const f of ["src/components/vela/mainnet-home.tsx", "src/components/vela/ton-home.tsx", "src/components/vela/ton-gram-actions.tsx", "src/components/vela/telegram-market.tsx", "src/components/vela/telegram-assets.tsx"]) {
      assert.ok(!read(f).includes("openPracticeXchain"), `${f} stays mainnet/telegram`);
    }
    assert.match(read("src/components/vela/explore-banners.tsx"), /TonHomeBanners/, "banner door is Telegram Home only");
    // Shared overlay is gate-checked in the app shell.
    assert.match(read("src/components/vela/app.tsx"), /practiceXchainTarget && practiceGate/);
  });

  it("the practice sheet and its module have no path to swap creation or sending", () => {
    for (const file of ["src/components/vela/practice-xchain.tsx", "src/lib/vela/xchain-practice.ts"]) {
      const src = readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");
      for (const banned of ["/api/xchain/swap", "/api/xchain/quote", "fetchXchainQuote", "createXchainSwap", "signAndSend", "prepareTransfer", "sendTransaction", "@/lib/vela/mainnet", "@/lib/vela/devnet"]) {
        assert.ok(!src.includes(banned), `${file} must not reference ${banned}`);
      }
    }
  });

  it("labels are plain about practice", () => {
    assert.equal(PRACTICE_LABEL, "Practice — no real coins move");
    assert.match(PRACTICE_DONE, /no real coins moved/);
    for (const s of [PRACTICE_LABEL, PRACTICE_DONE]) assert.ok(!/free/i.test(s));
  });

  it("no practice cap: balance is the only bound (Joe 2026-12-22)", () => {
    assert.deepEqual(checkPracticeAmount("0.5", 10), { ok: true, amount: "0.5" });
    assert.deepEqual(checkPracticeAmount("5", 10), { ok: true, amount: "5" }, "over the old 1 SOL practice cap");
    assert.deepEqual(checkPracticeAmount("18.42", 18.42), { ok: true, amount: "18.42" }, "full starter balance");
    assert.deepEqual(checkPracticeAmount(".5", 10), { ok: true, amount: "0.5" });
    assert.deepEqual(checkPracticeAmount("5.50", 10), { ok: true, amount: "5.5" });
    const poor = checkPracticeAmount("0.5", 0.1);
    assert.ok(!poor.ok && /Not enough practice SOL/.test(poor.reason));
    const over = checkPracticeAmount("18.43", 18.42);
    assert.ok(!over.ok && /Not enough practice SOL/.test(over.reason), "over balance still refused");
  });

  it("uncapped does not mean unparsed: malformed amounts refused", () => {
    for (const bad of ["abc", "-1", "1e3", "0", "0.0000000001", "5.", "1,000", "+5", "Infinity", "NaN"]) {
      const r = checkPracticeAmount(bad, 100);
      assert.ok(!r.ok && r.reason === "Enter a valid amount.", bad);
    }
    const blank = checkPracticeAmount("", 10);
    assert.ok(!blank.ok && blank.reason === "Enter an amount.");
  });

  it("unknown practice balance fails closed, never uncapped-unknown", () => {
    for (const bal of [null, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = checkPracticeAmount("0.5", bal);
      assert.ok(!r.ok && /Not enough practice SOL/.test(r.reason), String(bal));
    }
  });

  it("shared mainnet parser stays capped at 1 SOL (pin)", () => {
    assert.equal(parseXchainAmount("1"), "1");
    assert.equal(parseXchainAmount("1.01"), null);
    assert.equal(parseXchainAmount("5"), null);
    const src = readFileSync(new URL("./xchain-practice.ts", import.meta.url), "utf8");
    assert.ok(!src.includes("parseXchainAmount"), "practice parser must not use the shared capped parser");
  });

  it("copy: no practice limit label; mainnet beta-cap disclosure stays", () => {
    const sheet = readFileSync(new URL("../../components/vela/practice-xchain.tsx", import.meta.url), "utf8");
    assert.match(sheet, /label="Amount \(practice SOL\)"/);
    assert.doesNotMatch(sheet, /practice SOL, up to/);
    assert.match(sheet, /beta cap \{XCHAIN_MAX_SOL\} SOL/);
  });
});
