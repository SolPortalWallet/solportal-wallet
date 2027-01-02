// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { practiceBalanceDisplay } from "./practice-balance.ts";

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
const quote = (symbol: string, priceUsd: number, source: "live" | "fallback" = "live") => ({
  symbol,
  mint: `${symbol}-mint`,
  name: symbol,
  priceUsd,
  change24hPct: null,
  image: null,
  source,
});

describe("demo live regressions 2026-12-31", () => {
  it("Practice total resolves as an honest partial when a held coin has no live price", () => {
    const display = practiceBalanceDisplay({
      holdings: { SOL: 2, USDC: 100, DEAD: 1_250_000, WIF: 0 },
      quotes: {
        SOL: quote("SOL", 100),
        USDC: quote("USDC", 1),
        DEAD: quote("DEAD", 0.001, "fallback"),
      },
      chainHoldings: { "eth.eth": { amount: 0.5 }, "ton.gram": { amount: 10 } },
      chainPrices: { "eth.eth": 2_000, "ton.gram": null },
      live: true,
      updatedAt: NOW,
      now: NOW,
    });
    assert.equal(display.state, "partial");
    assert.equal(display.totalUsd, 1_300);
    assert.deepEqual(display.missing, ["DEAD", "GRAM"]);
  });

  it("Practice total is complete only when every held coin is live-priced", () => {
    const display = practiceBalanceDisplay({
      holdings: { SOL: 2, DEAD: 0 },
      quotes: { SOL: quote("SOL", 100), DEAD: quote("DEAD", 0.001, "fallback") },
      chainHoldings: {},
      chainPrices: {},
      live: true,
      updatedAt: NOW,
      now: NOW,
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
