// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { isBusyUpstream, isRetryableQuoteError, parseXchainAmount, validateXchainRecipient } from "./xchain.ts";
import { XchainError, fetchXchainQuoteRetrying, quoteErrorText } from "./xchain-client.ts";
import { PRACTICE_DONE, PRACTICE_LABEL, PRACTICE_STEPS, applyPracticeXchainCredit, checkPracticeAmount, isPracticeAddress, practiceAddress, practiceChainHomeRows, practiceChainUsd, practicePercentAmount, runPracticeSwap, sanitizePracticeAppliedIds, sanitizePracticeChainHoldings, simulatedPracticeEstimate, type PracticeChainHoldings, type PracticeXchainCredit } from "./xchain-practice.ts";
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
    for (const chain of ["ton", "eth", "bsc", "btc"] as const) {
      const addr = practiceAddress(chain);
      assert.match(addr, /PRACTICE|practice/);
      assert.equal(isPracticeAddress(chain, addr), true);
      assert.equal(isPracticeAddress(chain, "0x0000000000000000000000000000000000000000"), false);
      assert.equal(validateXchainRecipient(chain, addr).ok, false, `${chain} practice address must never validate as real`);
    }
    assert.equal(practiceAddress("eth"), practiceAddress("bsc"), "one practice EVM address, like mainnet derivation");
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

  it("percent chips: share of practice balance only, never above it, unknown fails closed", () => {
    assert.equal(practicePercentAmount(18.42, 25), "4.605");
    assert.equal(practicePercentAmount(18.42, 50), "9.21");
    assert.equal(practicePercentAmount(18.42, 75), "13.815");
    assert.equal(practicePercentAmount(18.42, 100), "18.42");
    for (const pct of [25, 50, 75, 100]) {
      const a = practicePercentAmount(0.000000003, pct);
      assert.ok(a === null || Number(a) <= 0.000000003, `${pct}% never above balance`);
    }
    for (const bal of [null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 728_592_851_258.748]) assert.equal(practicePercentAmount(bal, 50), null, String(bal));
    for (const pct of [0, 10, 101, Number.NaN]) assert.equal(practicePercentAmount(18.42, pct), null, String(pct));
  });

  it("copy: Practice sheet matches mainnet layout, simulated wording stays", () => {
    const sheet = readFileSync(new URL("../../components/vela/practice-xchain.tsx", import.meta.url), "utf8");
    assert.match(sheet, />You pay</);
    assert.match(sheet, />You receive</);
    assert.match(sheet, /\[25, 50, 75, 100\]/);
    assert.match(sheet, /Balance \{formatAmt\(heldCoin\)\} practice \{sym\}/);
    assert.match(sheet, /formatAmt\(simulatedSol\)\} practice SOL/);
    assert.match(sheet, /Estimated, not guaranteed · simulated estimate, not a live quote/);
    assert.doesNotMatch(sheet, /live Instaswap quote/);
    assert.doesNotMatch(sheet, /label="Amount \(practice SOL\)"/);
    assert.match(sheet, /beta cap \$\{XCHAIN_MAX_SOL\} SOL/);
  });
});

describe("Practice cross-chain credit (Practice Home)", () => {
  const credit = (over: Partial<PracticeXchainCredit> = {}): PracticeXchainCredit => {
    const est = simulatedPracticeEstimate(over.amountSol ?? "1", over.target?.symbol ?? "ETH")!;
    return {
      id: "practice-test1",
      amountSol: "1",
      target: { id: "eth.eth", chain: "eth", symbol: "ETH", name: "Ether" },
      estimatedOut: est.estimatedOut,
      estimatedOutUsd: est.estimatedOutUsd,
      toPracticeAddress: true,
      ...over,
    };
  };
  const fresh = (): { sol: number; chainHoldings: PracticeChainHoldings; appliedIds: string[] } => ({ sol: 18.42, chainHoldings: {}, appliedIds: [] });

  it("credits ETH on Practice Home and debits practice SOL once", () => {
    const r = applyPracticeXchainCredit(fresh(), credit());
    assert.equal(r.outcome, "credited");
    assert.equal(r.sol, 17.42);
    assert.ok(Math.abs((r.chainHoldings["eth.eth"]?.amount ?? 0) - 0.0198) < 1e-12);
    assert.equal(practiceChainUsd(r.chainHoldings), 59.4);
    const rows = practiceChainHomeRows(r.chainHoldings);
    assert.deepEqual(rows.map((row) => row.targetId), ["eth.eth", "bsc.bnb", "btc.btc", "ton.gram", "eth.usdt", "bsc.usdc", "bsc.usdt"], "big four + pinned registry stables always list");
    assert.ok((rows[0]?.amount ?? 0) > 0, "ETH row credited");
    assert.ok(practiceChainHomeRows({}).every((row) => row.amount === 0), "fresh Practice wallet: big four at zero");
  });

  it("credits every native destination; ton.ton lands on the one GRAM row", () => {
    let state = fresh();
    const targets = [
      { id: "eth.eth", chain: "eth", symbol: "ETH", name: "Ether" },
      { id: "bsc.bnb", chain: "bsc", symbol: "BNB", name: "BNB" },
      { id: "btc.btc", chain: "btc", symbol: "BTC", name: "Bitcoin" },
      { id: "ton.ton", chain: "ton", symbol: "GRAM", name: "Gram" },
    ] as const;
    targets.forEach((target, i) => {
      const r = applyPracticeXchainCredit(state, credit({ id: `practice-native${i}`, target: { ...target } }));
      assert.equal(r.outcome, "credited", target.id);
      state = { sol: r.sol ?? 0, chainHoldings: r.chainHoldings, appliedIds: r.appliedIds };
    });
    assert.equal(state.sol, 14.42);
    assert.ok(!("ton.ton" in state.chainHoldings), "no second TON row");
    assert.ok((state.chainHoldings["ton.gram"]?.amount ?? 0) > 0);
    assert.ok(practiceChainHomeRows(state.chainHoldings).filter((row) => row.native).every((row) => row.amount > 0));
  });

  it("replay and double-apply never double-credit or double-debit", () => {
    const once = applyPracticeXchainCredit(fresh(), credit());
    const replay = applyPracticeXchainCredit(
      { sol: once.sol, chainHoldings: once.chainHoldings, appliedIds: once.appliedIds },
      credit(),
    );
    assert.equal(replay.outcome, "duplicate");
    assert.equal(replay.sol, once.sol);
    assert.deepEqual(replay.chainHoldings, once.chainHoldings);
    // Same id with a different amount is still the same run.
    const mutated = applyPracticeXchainCredit(
      { sol: once.sol, chainHoldings: once.chainHoldings, appliedIds: once.appliedIds },
      credit({ amountSol: "5" }),
    );
    assert.equal(mutated.outcome, "duplicate");
    assert.deepEqual(mutated.chainHoldings, once.chainHoldings);
  });

  it("tampered, unknown-unit, insufficient and mismatched credits refuse whole (no debit)", () => {
    const cases: PracticeXchainCredit[] = [
      credit({ estimatedOut: 100 }),
      credit({ estimatedOutUsd: 100000 }),
      credit({ target: { id: "eth.pepe", chain: "eth", symbol: "PEPE", name: "Pepe" }, estimatedOut: null }),
      credit({ amountSol: "19" }),
      credit({ id: "not-a-practice-run" }),
      credit({ target: { id: "eth.eth", chain: "bsc", symbol: "ETH", name: "Ether" } }),
      credit({ target: { id: "sol.sol", chain: "eth", symbol: "SOL", name: "Solana" } }),
    ];
    for (const c of cases) {
      const r = applyPracticeXchainCredit(fresh(), c);
      assert.equal(r.outcome, "refused", JSON.stringify(c));
      assert.equal(r.sol, 18.42, "no debit on refusal");
      assert.deepEqual(r.chainHoldings, {}, "no credit on refusal");
      assert.deepEqual(r.appliedIds, []);
    }
    const unknownSol = applyPracticeXchainCredit({ sol: null, chainHoldings: {}, appliedIds: [] }, credit());
    assert.equal(unknownSol.outcome, "refused", "unknown practice balance fails closed");
  });

  it("edited recipient debits practice SOL with no Home credit", () => {
    const r = applyPracticeXchainCredit(fresh(), credit({ toPracticeAddress: false }));
    assert.equal(r.outcome, "debited");
    assert.equal(r.sol, 17.42);
    assert.deepEqual(r.chainHoldings, {});
  });

  it("cancel/abort rejects before any credit can apply; panel applies only after the run resolves", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await assert.rejects(
      runPracticeSwap({ amountSol: "1", to: "eth.eth", estimatedOut: 0.0198 }, { signal: ctrl.signal, sleep: async () => {} }),
      /Aborted/,
    );
    const sheet = readFileSync(new URL("../../components/vela/practice-xchain.tsx", import.meta.url), "utf8");
    assert.ok(sheet.indexOf("await runPracticeSwap") < sheet.indexOf("applyPracticeXchain({"), "credit only after completion");
    assert.match(sheet, /if \(runningRef\.current\) return;/, "double-tap guard");
    assert.match(sheet, /Credited about .* practice .* on Practice Home/);
    assert.doesNotMatch(sheet, /Playground balance stays as it is/);
  });

  it("persisted credits are re-validated on load; malformed entries drop", () => {
    const clean = sanitizePracticeChainHoldings({
      "eth.eth": { targetId: "eth.eth", chain: "eth", symbol: "ETH", name: "Ether", amount: 0.5, usd: 1500 },
      "ton.ton": { targetId: "ton.ton", chain: "ton", symbol: "GRAM", name: "Gram", amount: 10, usd: 15 },
      "btc.btc": { targetId: "btc.btc", chain: "eth", symbol: "BTC", name: "Bitcoin", amount: 1, usd: 90000 },
      "bsc.bnb": { targetId: "bsc.bnb", chain: "bsc", symbol: "BNB", name: "BNB", amount: -3, usd: 1 },
      junk: "nope",
    });
    assert.deepEqual(Object.keys(clean).sort(), ["eth.eth", "ton.gram"]);
    assert.deepEqual(sanitizePracticeChainHoldings(null), {});
    assert.deepEqual(sanitizePracticeAppliedIds(["practice-a", "practice-a", "evil", 42, "practice-b"]), ["practice-a", "practice-b"]);
    assert.deepEqual(sanitizePracticeAppliedIds("practice-a"), []);
  });

  it("Practice credits never reach mainnet Home; Practice Home never reads real chain balances", () => {
    const read = (f: string) => readFileSync(new URL(`../../../${f}`, import.meta.url), "utf8");
    const home = read("src/components/vela/home.tsx");
    assert.match(home, /practiceChainHomeRows\(practiceChainHoldings\)/, "Sandbox Home lists practice chain rows");
    assert.doesNotMatch(home, /useOtherChainBalances|fetchChainBalance/, "Practice Home reads no real balance");
    const mainnetHome = read("src/components/vela/mainnet-home.tsx");
    assert.doesNotMatch(mainnetHome, /practiceChainHoldings|applyPracticeXchain|practiceChainHomeRows/, "no Practice credit in mainnet Home");
  });
});
