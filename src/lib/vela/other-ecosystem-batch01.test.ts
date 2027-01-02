// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isPinnedOtherEcosystemRow, OTHER_ECOSYSTEM_COINS } from "./other-ecosystem-registry.ts";
import { bigXchainDestination, matchOtherChainCoins, resolveXchainTo, targetsOnChain } from "./xchain-targets.ts";
import { filterSwappable, pinnedOtherEcosystemCoins, withNatives, type MarketCoin } from "./market-coins.ts";
import { indexInstaswap } from "./instaswap-match.ts";
import { mainnetHomeBalanceDisplay, mainnetPortfolio, mergeEvidencedTokenHolds, NO_EVIDENCED_TOKEN_HOLDS, NO_OTHER_CHAIN_AMOUNTS, otherChainHomeNote } from "./mainnet-portfolio.ts";
import { applyPracticeXchainCredit, practiceChainHomeRows, practiceChainUsd, simulatedPracticeEstimate } from "./xchain-practice.ts";

const USDC = OTHER_ECOSYSTEM_COINS[0];
const USDT = OTHER_ECOSYSTEM_COINS[1];

describe("other-ecosystem Batch 0+1 registry", () => {
  it("pins exact Ethereum contracts, never symbol identity", () => {
    assert.equal(USDC.contract, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
    assert.equal(USDT.contract, "0xdAC17F958D2ee523a2206206994597C13D831ec7");
    assert.equal(isPinnedOtherEcosystemRow("eth", USDC.contract.toLowerCase(), "eth.usdc"), true);
    assert.equal(isPinnedOtherEcosystemRow("eth", "0x0000000000000000000000000000000000000001", "eth.usdc"), false, "copycat USDC contract refused");
    assert.equal(isPinnedOtherEcosystemRow("bsc", USDC.contract, "eth.usdc"), false, "wrong chain refused");
    assert.equal(isPinnedOtherEcosystemRow("eth", USDC.contract, "eth.pepe"), false);
  });

  it("web gate allows Ethereum stables; BNB Market 5 SOL-in refuses (BNB swap coming)", () => {
    assert.equal(resolveXchainTo("eth.usdc", null), "eth.usdc");
    assert.equal(resolveXchainTo("eth.usdt", new Set(["eth.usdt"])), "eth.usdt");
    assert.equal(resolveXchainTo("eth.usdt", new Set(["eth.eth"])), null, "delisted registry coin refuses");
    assert.equal(resolveXchainTo("bsc.usdt", null), null, "BNB Market 5 SOL-in gated (Joe 2027-01-01 polish)");
    assert.equal(resolveXchainTo("bsc.aster", new Set(["bsc.aster"])), null, "even catalog-listed, SOL-in refuses");
    assert.equal(resolveXchainTo("eth.pepe", null), null);
    assert.equal(resolveXchainTo("bsc.pepe", null), null);
    assert.deepEqual(targetsOnChain("eth").map((t) => t.id), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.equal(bigXchainDestination({ id: "eth.usdt", chain: "eth", symbol: "USDT", name: "x", native: false }).id, "eth.usdt");
    assert.equal(bigXchainDestination({ id: "bsc.usdt", chain: "bsc", symbol: "USDT", name: "x", native: false }).id, "bsc.bnb", "gated hand-over canonicalises to native");
    assert.deepEqual(targetsOnChain("bsc").map((t) => t.id), ["bsc.bnb"]);
    assert.ok(matchOtherChainCoins("usdc").some((t) => t.id === "eth.usdc"));
  });

  it("Market feed keeps pinned contract, drops copycat symbol row", () => {
    const coin = (address: string): MarketCoin => ({
      id: `eth:${address}`, network: "eth", address, symbol: "USDC", name: "USD Coin", image: null, decimals: 6,
      verified: false, priceUsd: 1, change1hPct: null, change24hPct: 0, volume1hUsd: null, volume24hUsd: 1,
      marketCapUsd: null, txns1h: null, txns24h: null, xchainTarget: null, native: false, rank: 0,
    });
    const index = indexInstaswap([{ id: "eth.usdc", network: "eth", networkName: "Ethereum", symbol: "USDC", name: "USD Coin", contract: USDC.contract.toLowerCase(), decimals: 6, native: false, usdPrice: 1 }]);
    assert.equal(filterSwappable([coin(USDC.contract)], index).length, 1);
    assert.equal(filterSwappable([coin("0x1111111111111111111111111111111111111111")], index).length, 0, "copycat contract never lists");
    // Feed omitted the row: pinned injection lists it only on exact-contract index match.
    assert.deepEqual(pinnedOtherEcosystemCoins(index, "eth").map((c) => c.xchainTarget), ["eth.usdc", "eth.link", "eth.uni", "eth.pepe", "eth.aave", "eth.shib"], "buyable stable on exact index + ETH Market 5 gated rows");
    assert.equal(withNatives([], index, "eth").filter((c) => c.xchainTarget === "eth.usdc").length, 1);
    assert.equal(withNatives([coin(USDC.contract)], index, "eth").filter((c) => c.address?.toLowerCase() === USDC.contract.toLowerCase()).length, 1, "no duplicate row");
    const copycatIndex = indexInstaswap([{ id: "eth.usdc", network: "eth", networkName: "Ethereum", symbol: "USDC", name: "USD Coin", contract: "0x1111111111111111111111111111111111111111", decimals: 6, native: false, usdPrice: 1 }]);
    assert.ok(!pinnedOtherEcosystemCoins(copycatIndex, "eth").some((c) => c.xchainTarget === "eth.usdc"), "copycat index contract never injects the buyable stable");
  });

  it("Home rows: known balance totals, unknown stays null and out of total", () => {
    const base = { solLamports: 1_000_000_000, sol: { priceUsd: 60, icon: null, change24hPct: null }, tokens: [], meta: {} };
    const held = mainnetPortfolio({ ...base, otherTokens: [
      { id: "eth.usdc", amount: 12.5, quote: { priceUsd: 1, icon: null, change24hPct: 0 } },
      { id: "eth.usdt", amount: null, evidencedHold: true, quote: { priceUsd: 1, icon: null, change24hPct: 0 } },
    ] });
    assert.equal(held.rows.find((r) => r.xchain === "eth.usdc")?.name, "USD Coin on Ethereum", "held other stable visible labeled network");
    const usdt = held.rows.find((r) => r.xchain === "eth.usdt")!;
    assert.equal(usdt.name, "Tether USD on Ethereum");
    assert.equal(usdt.amount, null);
    assert.equal(usdt.usd, null, "unknown never fake 0 in state/total");
    assert.equal(held.totalUsd, 72.5, "held other stable totalled, never invisible");
  });

  it("Practice twin credits registry coin once; held USDC-Ethereum Home row visible", () => {
    const estimate = simulatedPracticeEstimate("1", "USDC")!;
    const credit = { id: "practice-batch01-1", amountSol: "1", target: { id: "eth.usdc", chain: "eth" as const, symbol: "USDC", name: "USD Coin on Ethereum" }, estimatedOut: estimate.estimatedOut, estimatedOutUsd: estimate.estimatedOutUsd, toPracticeAddress: true };
    const once = applyPracticeXchainCredit({ sol: 10, chainHoldings: {}, appliedIds: [] }, credit);
    assert.equal(once.outcome, "credited");
    const twice = applyPracticeXchainCredit({ sol: once.sol, chainHoldings: once.chainHoldings, appliedIds: once.appliedIds }, credit);
    assert.equal(twice.outcome, "duplicate");
    assert.equal(twice.chainHoldings["eth.usdc"]!.amount, once.chainHoldings["eth.usdc"]!.amount);
    const rows = practiceChainHomeRows(once.chainHoldings);
    assert.ok(rows.some((r) => r.targetId === "eth.usdc" && r.amount > 0), "held USDC-on-Ethereum Practice Home row");
    assert.ok(!rows.some((r) => r.targetId === "eth.usdt"), "zero USDT-on-Ethereum duplicate row removed");
    assert.ok(practiceChainUsd(once.chainHoldings, { "eth.usdc": 1 }) > 0, "held row totals");
    const refused = applyPracticeXchainCredit({ sol: 10, chainHoldings: {}, appliedIds: [] }, { ...credit, id: "practice-batch01-2", target: { id: "bsc.pepe", chain: "bsc" as const, symbol: "PEPE", name: "Pepe" } });
    assert.equal(refused.outcome, "refused", "non-registry BSC coin refused in Practice too");
  });

  it("gas warning + no signer in registry surfaces", () => {
    const ui = readFileSync(new URL("../../components/vela/xchain-panel-ui.tsx", import.meta.url), "utf8");
    assert.match(ui, /otherEcosystemGasWarning\(targetId\)/);
    const registry = readFileSync(new URL("./other-ecosystem-registry.ts", import.meta.url), "utf8");
    assert.doesNotMatch(registry, /privateKey|mnemonic|signTransaction/i);
  });
});

describe("BNB Market 5 registry/Home/Market/Practice", () => {
  const BSC = OTHER_ECOSYSTEM_COINS.filter((c) => c.chain === "bsc");
  const base = { solLamports: 1_000_000_000, sol: { priceUsd: 60, icon: null, change24hPct: null }, tokens: [], meta: {} };

  it("pins the five exact contracts, 18 decimals, peg flags honest", () => {
    assert.deepEqual(BSC.map((c) => [c.id, c.contract, c.decimals, c.binancePeg]), [
      ["bsc.usdc", "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", 18, true],
      ["bsc.usdt", "0x55d398326f99059fF775485246999027B3197955", 18, true],
      ["bsc.aster", "0x000ae314e2a2172a039b26378814c252734f556a", 18, false],
      ["bsc.cake", "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82", 18, false],
      ["bsc.twt", "0x4b0f1812e5df2a09796481ff14017e6005508003", 18, false],
    ]);
    for (const coin of BSC) {
      assert.equal(isPinnedOtherEcosystemRow("bsc", coin.contract, coin.id), true, coin.id);
      assert.equal(isPinnedOtherEcosystemRow("eth", coin.contract, coin.id), false, `${coin.id} wrong chain`);
      assert.equal(isPinnedOtherEcosystemRow("bsc", "0x1111111111111111111111111111111111111111", coin.id), false, `${coin.id} copycat`);
    }
  });

  it("Home: zero USDT/USDC list nothing; held stable + ASTER/CAKE/TWT list labelled and total", () => {
    const zero = mainnetPortfolio({ ...base, otherTokens: BSC.map((c) => ({ id: c.id, amount: 0, quote: { priceUsd: 1, icon: null, change24hPct: 0 } })) });
    assert.equal(zero.rows.some((r) => r.key.startsWith("token:bsc.")), false, "no zero Home rows for any Market 5 coin");
    assert.equal(zero.totalUsd, 60);
    const held = mainnetPortfolio({ ...base, otherTokens: [
      { id: "bsc.usdt", amount: 25, quote: { priceUsd: 1, icon: null, change24hPct: 0 } },
      { id: "bsc.usdc", amount: 0, quote: { priceUsd: 1, icon: null, change24hPct: 0 } },
      { id: "bsc.aster", amount: 100, quote: { priceUsd: 0.4, icon: null, change24hPct: 1 } },
      { id: "bsc.cake", amount: 10, quote: { priceUsd: 1.5, icon: null, change24hPct: 0 } },
      { id: "bsc.twt", amount: 200, quote: { priceUsd: 0.25, icon: null, change24hPct: 0 } },
    ] });
    for (const id of ["bsc.usdt", "bsc.aster", "bsc.cake", "bsc.twt"]) {
      const row = held.rows.find((r) => r.xchain === id)!;
      assert.ok(row, id);
      assert.doesNotMatch(row.name, /on BNB Chain/, `${id} short display name; network chip separate`);
      assert.ok((row.usd ?? 0) > 0, id);
    }
    assert.equal(held.rows.some((r) => r.xchain === "bsc.usdc"), false, "zero USDC still no row beside held coins");
    assert.equal(held.totalUsd, 60 + 25 + 40 + 15 + 50);
    // Chart: BSC tokens ride flat under their own ids, never merged into BNB.
    const chartIds = held.chartHoldings.map((h) => h.mint);
    assert.ok(chartIds.includes("flat-bsc-aster") && chartIds.includes("flat-bsc-cake") && chartIds.includes("flat-bsc-twt"));
    assert.equal(held.chartHoldings.find((h) => h.mint === "flat-bsc-aster")?.amount, 100);
  });

  it("Home: unknown evidenced stays unknown, delayed price displays but never totals as live", () => {
    const unknown = mainnetPortfolio({ ...base, otherTokens: [
      { id: "bsc.aster", amount: null, evidencedHold: true, quote: { priceUsd: 0.4, icon: null, change24hPct: 0 } },
      { id: "bsc.usdt", amount: null, evidencedHold: true, quote: { priceUsd: 1, icon: null, change24hPct: 0 } },
    ] });
    for (const id of ["bsc.aster", "bsc.usdt"]) {
      const row = unknown.rows.find((r) => r.xchain === id)!;
      assert.equal(row.amount, null, id);
      assert.equal(row.usd, null, `${id} unknown never fake zero`);
    }
    assert.equal(unknown.totalUsd, 60);
    const delayed = mainnetPortfolio({ ...base, otherTokens: [
      { id: "bsc.cake", amount: 10, quote: { priceUsd: 1.5, icon: null, change24hPct: 0, delayed: true } },
    ] });
    const cake = delayed.rows.find((r) => r.xchain === "bsc.cake")!;
    assert.equal(cake.amount, 10);
    assert.equal(cake.priceDelayed, true);
    assert.equal(cake.usd, null, "delayed never totalled as live");
    assert.equal(delayed.totalUsd, 60);
    assert.equal(delayed.chartHoldings.some((h) => h.mint === "flat-bsc-cake"), false);
  });

  it("Market: exact-contract rows list, copycats drop, pinned injection exact id+contract only", () => {
    const index = indexInstaswap(BSC.map((c) => ({
      id: c.id, network: "bsc", networkName: "BNB Chain", symbol: c.symbol, name: c.name,
      contract: c.contract.toLowerCase(), decimals: 18, native: false, usdPrice: 1,
    })));
    const coin = (address: string, symbol: string): MarketCoin => ({
      id: `bsc:${address}`, network: "bsc", address, symbol, name: symbol, image: null, decimals: 18,
      verified: false, priceUsd: 1, change1hPct: null, change24hPct: 0, volume1hUsd: null, volume24hUsd: 1,
      marketCapUsd: null, txns1h: null, txns24h: null, xchainTarget: null, native: false, rank: 0,
    });
    const feed = BSC.map((c) => coin(c.contract, c.symbol));
    assert.deepEqual(filterSwappable(feed, index).map((c) => c.xchainTarget).sort(),
      ["bsc.aster", "bsc.cake", "bsc.twt", "bsc.usdc", "bsc.usdt"]);
    const copycats = BSC.map((c) => coin("0x1111111111111111111111111111111111111111", c.symbol));
    assert.equal(filterSwappable(copycats, index).length, 0, "same-symbol copycat contracts never list");
    // Wrong-chain row wearing the BSC contract drops too.
    assert.equal(filterSwappable([{ ...coin(BSC[2]!.contract, "ASTER"), network: "eth" }], index).length, 0);
    assert.deepEqual(pinnedOtherEcosystemCoins(index, "bsc").map((c) => c.xchainTarget),
      ["bsc.usdc", "bsc.usdt", "bsc.aster", "bsc.cake", "bsc.twt"]);
    // Deprecated duplicate id for the same contract must not inject under a wrong id.
    const deprecated = indexInstaswap([{
      id: "bsc.aster-deprecated", network: "bsc", networkName: "BNB Chain", symbol: "ASTER(DEPRECATED)",
      name: "Aster", contract: BSC[2]!.contract.toLowerCase(), decimals: 18, native: false, usdPrice: 1,
    }]);
    // Gated rows inject regardless (Home/Send/Receive real), but a
    // deprecated/wrong catalog id lends no price: dash, never borrowed.
    const depRows = pinnedOtherEcosystemCoins(deprecated, "bsc");
    assert.equal(depRows.length, 5);
    assert.ok(depRows.every((r) => r.priceUsd === null), "wrong catalog id = price dash");
    assert.equal(resolveXchainTo("bsc.aster", new Set(["bsc.aster-deprecated"])), null, "SOL-in refuses regardless");
  });

  it("Practice: SOL-in credit for the five refuses (BNB swap coming); held rows still list", () => {
    for (const coin of BSC) {
      const estimate = simulatedPracticeEstimate("1", coin.symbol)!;
      const credit = { id: `practice-m5-${coin.symbol.toLowerCase()}`, amountSol: "1",
        target: { id: coin.id, chain: "bsc" as const, symbol: coin.symbol, name: coin.name },
        estimatedOut: estimate.estimatedOut, estimatedOutUsd: estimate.estimatedOutUsd, toPracticeAddress: true };
      const once = applyPracticeXchainCredit({ sol: 10, chainHoldings: {}, appliedIds: [] }, credit);
      assert.equal(once.outcome, "refused", `${coin.id} Practice SOL-in gated like mainnet`);
      assert.ok(practiceChainHomeRows({ [coin.id]: { targetId: coin.id, chain: "bsc", symbol: coin.symbol, name: coin.name, amount: 3, usd: 3 } })
        .some((r) => r.targetId === coin.id && r.amount > 0), `${coin.id} held Practice row lists`);
    }
    const estimate = simulatedPracticeEstimate("1", "ASTER")!;
    const copycat = applyPracticeXchainCredit({ sol: 10, chainHoldings: {}, appliedIds: [] },
      { id: "practice-m5-copycat", amountSol: "1", target: { id: "bsc.aster2", chain: "bsc" as const, symbol: "ASTER", name: "Aster" },
        estimatedOut: estimate.estimatedOut, estimatedOutUsd: estimate.estimatedOutUsd, toPracticeAddress: true });
    assert.equal(copycat.outcome, "refused");
    assert.equal(practiceChainHomeRows({}).some((r) => r.targetId.startsWith("bsc.") && r.targetId !== "bsc.bnb"), false,
      "no zero Practice Home rows for Market 5 coins");
  });

  it("Home locked/loading/failed: unknown registry coins list nothing without evidenced hold (PR #586 Medium)", () => {
    const allUnknown = OTHER_ECOSYSTEM_COINS.map((c) => ({ id: c.id, amount: null, quote: { priceUsd: 1, icon: null, change24hPct: 0 } }));
    const locked = mainnetPortfolio({ ...base, otherTokens: allUnknown });
    assert.equal(locked.rows.some((r) => r.key.startsWith("token:")), false,
      "locked/loading/failed with no evidence: zero registry fixtures, incl. BSC USDT/USDC");
    assert.equal(locked.totalUsd, 60);
    // One evidenced hold keeps exactly that row, named by state, still null/out of total.
    const evidenced = mainnetPortfolio({ ...base, otherTokens: allUnknown.map((t) =>
      t.id === "bsc.usdt" ? { ...t, evidencedHold: true } : t) });
    const rows = evidenced.rows.filter((r) => r.key.startsWith("token:"));
    assert.deepEqual(rows.map((r) => r.xchain), ["bsc.usdt"], "only the evidenced coin keeps its row");
    assert.equal(rows[0]!.amount, null);
    assert.equal(rows[0]!.usd, null);
    assert.equal(evidenced.totalUsd, 60);
    assert.deepEqual(mainnetHomeBalanceDisplay(rows[0]!, { status: "locked", loading: false }), { amountText: "Locked", usdText: "—" });
    assert.deepEqual(mainnetHomeBalanceDisplay(rows[0]!, { status: "ok", loading: true }), { amountText: "—", usdText: "—" }, "loading dashes");
    assert.deepEqual(mainnetHomeBalanceDisplay(rows[0]!, { status: "ok", loading: false }), { amountText: "Couldn't read", usdText: "—" }, "settled failed read named on row");
    // Invalid amount is unknown too: no evidence, no row.
    const invalid = mainnetPortfolio({ ...base, otherTokens: [{ id: "bsc.cake", amount: Number.NaN, quote: null }] });
    assert.equal(invalid.rows.some((r) => r.key.startsWith("token:")), false);
  });

  it("failed-read note names hidden registry coins; locked/loading notes invent no registry wall", () => {
    const tokenAmounts = Object.fromEntries(OTHER_ECOSYSTEM_COINS.map((c) => [c.id, null]));
    const failed = otherChainHomeNote({ status: "ok", loading: false,
      amounts: { eth: 0, bsc: 0, btc: 0, ton: 0 }, tokenAmounts })!;
    assert.match(failed, /Couldn't read your USDC on Ethereum, USDT on Ethereum, USDC on BNB Chain, USDT on BNB Chain, LINK on Ethereum, UNI on Ethereum, PEPE on Ethereum, AAVE on Ethereum, SHIB on Ethereum, ASTER on BNB Chain, CAKE on BNB Chain, TWT on BNB Chain balances just now\. Tap refresh/,
      "settled failed registry reads are named even though rows hide");
    assert.equal(otherChainHomeNote({ status: "ok", loading: true, amounts: NO_OTHER_CHAIN_AMOUNTS, tokenAmounts }), null, "loading: no note yet");
    assert.doesNotMatch(otherChainHomeNote({ status: "locked", loading: false, amounts: NO_OTHER_CHAIN_AMOUNTS, tokenAmounts })!,
      /USDT|ASTER/, "locked note stays the unlock line, no registry fixtures named");
    assert.equal(otherChainHomeNote({ status: "ok", loading: false,
      amounts: { eth: 0, bsc: 0, btc: 0, ton: 0 },
      tokenAmounts: Object.fromEntries(OTHER_ECOSYSTEM_COINS.map((c) => [c.id, 0])) }), null, "known-zero registry reads need no note");
  });

  it("mergeEvidencedTokenHolds: >0 evidences, known 0 clears, unknown keeps evidence only same wallet", () => {
    const held = { ...NO_EVIDENCED_TOKEN_HOLDS, "bsc.usdt": true, "bsc.aster": true };
    const unknown = Object.fromEntries(OTHER_ECOSYSTEM_COINS.map((c) => [c.id, null])) as Record<string, number | null>;
    assert.deepEqual(mergeEvidencedTokenHolds(held, true, unknown as never), held, "failed re-read same wallet keeps evidence");
    assert.deepEqual(mergeEvidencedTokenHolds(held, false, unknown as never), NO_EVIDENCED_TOKEN_HOLDS, "switch/lock clears");
    const fresh = { ...unknown, "bsc.usdt": 0, "bsc.aster": 0.000001, "eth.usdc": 5 };
    const merged = mergeEvidencedTokenHolds(held, true, fresh as never);
    assert.equal(merged["bsc.usdt"], false, "known 0 clears (spent)");
    assert.equal(merged["bsc.aster"], true, "dust evidences");
    assert.equal(merged["eth.usdc"], true);
    assert.equal(merged["bsc.twt"], false, "never-held unknown evidences nothing");
  });

  it("held registry coin unpriced/delayed labels the total Partial by network name (PR #586 Low2)", () => {
    const p = mainnetPortfolio({ ...base, otherTokens: [
      { id: "bsc.aster", amount: 100, quote: null },
      { id: "bsc.cake", amount: 10, quote: { priceUsd: 1.5, icon: null, change24hPct: 0, delayed: true } },
      { id: "bsc.twt", amount: 200, quote: { priceUsd: 0.25, icon: null, change24hPct: 0 } },
      { id: "bsc.usdt", amount: null, evidencedHold: true, quote: null },
    ] });
    assert.deepEqual(p.unpricedHeld, ["Aster on BNB Chain", "PancakeSwap on BNB Chain"],
      "held unpriced + delayed named; priced held and unknown-evidenced are not Partial-total names");
    assert.equal(p.totalUsd, 60 + 50, "unpriced/delayed held stay out of total");
    const home = readFileSync(new URL("../../components/vela/mainnet-home.tsx", import.meta.url), "utf8");
    assert.match(home, /Partial total · \$\{portfolio\.unpricedHeld\.join\(", "\)\} not priced/);
    assert.match(home, /evidencedHold: otherChains\.tokenEvidenced\[coin\.id\]/, "Home wires per-coin evidence");
    assert.match(home, /tokenAmounts: otherChains\.tokenAmounts/, "Home wires failed-read note names");
    const hook = readFileSync(new URL("./use-other-chain-balances.ts", import.meta.url), "utf8");
    assert.match(hook, /mergeEvidencedTokenHolds\(sameAddresses \? prev!\.tokenEvidenced : null, sameAddresses, tokenAmounts\)/);
    assert.match(hook, /unknownTokens/, "registry tokens get the same one bounded retry as native chains (2027-01-02 couldn't-read)");
    assert.match(hook, /readTokens\(unknownTokens\)/);
    assert.match(hook, /tokenEvidenced: current \? current\.tokenEvidenced : NO_EVIDENCED_TOKEN_HOLDS/);
  });
});
