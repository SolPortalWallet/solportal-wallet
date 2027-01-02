// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { practiceBalanceDisplay } from "./practice-balance.ts";
import { PRACTICE_KNOWN_ZERO_TOKENS, STARTER_HOLDINGS } from "./tokens.ts";

const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, String(value)),
    removeItem: (key: string) => memory.delete(key),
    clear: () => memory.clear(),
    key: (index: number) => [...memory.keys()][index] ?? null,
    get length() {
      return memory.size;
    },
  },
  configurable: true,
});
const { useVela } = await import("./store.ts");

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const NOW = 1_800_000_000_000;
const quote = (symbol: string, priceUsd: number, source: "live" | "fallback" = "live", mint = `${symbol}-mint`) => ({
  symbol,
  mint,
  name: symbol,
  priceUsd,
  change24hPct: null,
  image: null,
  source,
});
const DEAD_MINT = "8mQy1s2uSRri9uaibZRpw5F79QTpqevyou5tfBExtLqj";

describe("demo live regressions 2026-12-31", () => {
  it("known-zero registry is exactly the DEAD teaching coin and the starter holding stays", () => {
    assert.deepEqual(PRACTICE_KNOWN_ZERO_TOKENS, [{ symbol: "DEAD", mint: DEAD_MINT }]);
    assert.equal(STARTER_HOLDINGS.DEAD, 1_250_000, "Incinerator Practice example is not removed");
  });

  it("Practice total completes when only known-zero DEAD has no live price", () => {
    const display = practiceBalanceDisplay({
      holdings: { SOL: 2, USDC: 100, DEAD: 1_250_000, WIF: 0 },
      quotes: {
        SOL: quote("SOL", 100),
        USDC: quote("USDC", 1),
        DEAD: quote("DEAD", 0, "fallback", DEAD_MINT),
      },
      chainHoldings: { "eth.eth": { amount: 0.5 } },
      chainPrices: { "eth.eth": 2_000 },
      live: true,
      updatedAt: NOW,
      now: NOW,
      knownZeroTokens: PRACTICE_KNOWN_ZERO_TOKENS,
    });
    // Complete is the gate Home uses for the chart and change line.
    assert.deepEqual(display, { state: "complete", totalUsd: 1_300, missing: [] });
  });

  it("Practice total stays partial naming only the other unpriced coin beside DEAD", () => {
    const display = practiceBalanceDisplay({
      holdings: { SOL: 2, USDC: 100, DEAD: 1_250_000, WIF: 4 },
      quotes: {
        SOL: quote("SOL", 100),
        USDC: quote("USDC", 1),
        DEAD: quote("DEAD", 0, "fallback", DEAD_MINT),
        WIF: quote("WIF", 0.138, "fallback"),
      },
      chainHoldings: { "eth.eth": { amount: 0.5 }, "ton.gram": { amount: 10 } },
      chainPrices: { "eth.eth": 2_000, "ton.gram": null },
      live: true,
      updatedAt: NOW,
      now: NOW,
      knownZeroTokens: PRACTICE_KNOWN_ZERO_TOKENS,
    });
    assert.equal(display.state, "partial");
    assert.equal(display.totalUsd, 1_300);
    assert.deepEqual(display.missing, ["WIF", "GRAM"]);
  });

  it("a real live DEAD quote above $0 counts normally, and live $0 completes", () => {
    const base = {
      holdings: { SOL: 2, DEAD: 1_250_000 },
      chainHoldings: {},
      chainPrices: {},
      live: true,
      updatedAt: NOW,
      now: NOW,
      knownZeroTokens: PRACTICE_KNOWN_ZERO_TOKENS,
    };
    assert.deepEqual(
      practiceBalanceDisplay({ ...base, quotes: { SOL: quote("SOL", 100), DEAD: quote("DEAD", 0.0001, "live", DEAD_MINT) } }),
      { state: "complete", totalUsd: 325, missing: [] },
    );
    assert.deepEqual(
      practiceBalanceDisplay({ ...base, quotes: { SOL: quote("SOL", 100), DEAD: quote("DEAD", 0, "live", DEAD_MINT) } }),
      { state: "complete", totalUsd: 200, missing: [] },
    );
  });

  it("known-zero refuses a copycat mint, a nonzero fallback, and a missing quote", () => {
    const base = {
      holdings: { SOL: 2, DEAD: 1_250_000 },
      chainHoldings: {},
      chainPrices: {},
      live: true,
      updatedAt: NOW,
      now: NOW,
      knownZeroTokens: PRACTICE_KNOWN_ZERO_TOKENS,
    };
    for (const quotes of [
      { SOL: quote("SOL", 100), DEAD: quote("DEAD", 0, "fallback", "copycat-mint") },
      { SOL: quote("SOL", 100), DEAD: quote("DEAD", 0.001, "fallback", DEAD_MINT) },
      { SOL: quote("SOL", 100) },
    ]) {
      assert.deepEqual(practiceBalanceDisplay({ ...base, quotes }), {
        state: "partial",
        totalUsd: 200,
        missing: ["DEAD"],
      });
    }
    // Without the known-zero input nothing changes: DEAD is missing as before.
    const { knownZeroTokens: _omit, ...withoutKnownZero } = base;
    assert.deepEqual(
      practiceBalanceDisplay({ ...withoutKnownZero, quotes: { SOL: quote("SOL", 100), DEAD: quote("DEAD", 0, "fallback", DEAD_MINT) } }),
      { state: "partial", totalUsd: 200, missing: ["DEAD"] },
    );
  });

  it("Practice total is complete only when every held coin is live-priced or known-zero", () => {
    const display = practiceBalanceDisplay({
      holdings: { SOL: 2, DEAD: 0 },
      quotes: { SOL: quote("SOL", 100), DEAD: quote("DEAD", 0, "fallback", DEAD_MINT) },
      chainHoldings: {},
      chainPrices: {},
      live: true,
      updatedAt: NOW,
      now: NOW,
      knownZeroTokens: PRACTICE_KNOWN_ZERO_TOKENS,
    });
    assert.deepEqual(display, { state: "complete", totalUsd: 200, missing: [] });
  });

  it("Practice total dashes while the first live snapshot is still loading", () => {
    const display = practiceBalanceDisplay({
      holdings: { SOL: 2 },
      quotes: { SOL: quote("SOL", 100, "fallback") },
      chainHoldings: {},
      chainPrices: {},
      live: false,
      updatedAt: NOW,
      now: NOW,
    });
    assert.deepEqual(display, { state: "loading", totalUsd: null, missing: ["SOL"] });
  });

  it("Practice total dashes as stale; held other stable unpriced holds partial, non-registry never does", () => {
    const stale = practiceBalanceDisplay({
      holdings: { SOL: 2 },
      quotes: { SOL: quote("SOL", 100) },
      chainHoldings: { "eth.usdc": { amount: 50 }, "bsc.cap": { amount: 9 } },
      chainPrices: { "eth.usdc": null, "bsc.cap": null },
      live: true,
      updatedAt: NOW - 121_000,
      now: NOW,
    });
    assert.deepEqual(stale, { state: "stale", totalUsd: null, missing: ["USDC"] });

    const fresh = practiceBalanceDisplay({
      holdings: { SOL: 2 },
      quotes: { SOL: quote("SOL", 100) },
      chainHoldings: { "eth.usdc": { amount: 50 }, "bsc.cap": { amount: 9 } },
      chainPrices: { "eth.usdc": null, "bsc.cap": null },
      live: true,
      updatedAt: NOW,
      now: NOW,
    });
    assert.deepEqual(fresh, { state: "partial", totalUsd: 200, missing: ["USDC"] });
  });

  it("bottom More tab always returns to the More root, even from Staking", () => {
    useVela.setState({ tab: "more", more: "stake" });
    useVela.getState().setTab("more");
    assert.equal(useVela.getState().tab, "more");
    assert.equal(useVela.getState().more, "root");
  });

  it("card artwork is paint-contained inside balance and profile cards", () => {
    const balance = read("../../components/vela/balance-card.tsx");
    const more = read("../../components/vela/more-view.tsx");
    const home = read("../../components/vela/home.tsx");
    assert.match(balance, /data-card-art/);
    assert.match(balance, /overflow-hidden rounded-\[inherit\] \[contain:paint\]/);
    assert.match(balance, /relative z-10 flex flex-col/);
    assert.match(more, /data-profile-card-art/);
    assert.match(more, /object-\[72%_18%\] opacity-80/);
    assert.match(home, /relative isolate overflow-hidden rounded-\[32px\]/);
  });

  it("Practice stake success clears the amount behind the result", () => {
    const before = useVela.getState().stakeAmountResetSeq;
    useVela.getState().approve({
      kind: "stake",
      origin: "https://solportal.wallet",
      site: "SolPortal Stake",
      verified: true,
      title: "Stake 1 SOL to JitoSOL",
      from: "SOL",
      to: "JitoSOL",
      amountIn: 1,
      amountOut: 0.9,
      revUsd: 0,
      action: "stake",
      target: "lst",
      feeWallet: "11111111111111111111111111111111",
      networkFeeSol: 0.000005,
      effects: [],
      authorities: [],
      warnings: [],
    });
    assert.equal(useVela.getState().stakeAmountResetSeq, before + 1);
    const store = read("./store.ts");
    const stake = read("../../components/vela/stake-view.tsx");
    assert.match(store, /stakeAmountResetSeq/);
    assert.match(
      store,
      /intent\.kind === "stake"[\s\S]*stakeAmountResetSeq: get\(\)\.stakeAmountResetSeq \+ 1/,
    );
    assert.match(stake, /stakeAmountResetSeq > 0 \? "" : "1"/);
    assert.match(
      stake,
      /useEffect\(\(\) => \{\s*if \(stakeAmountResetSeq === seenStakeAmountResetSeq\.current\) return;/,
    );
  });
});
