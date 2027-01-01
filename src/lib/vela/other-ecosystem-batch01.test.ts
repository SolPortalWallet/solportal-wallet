// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isPinnedOtherEcosystemRow, OTHER_ECOSYSTEM_COINS } from "./other-ecosystem-registry.ts";
import { bigXchainDestination, matchOtherChainCoins, resolveXchainTo, targetsOnChain } from "./xchain-targets.ts";
import { filterSwappable, pinnedOtherEcosystemCoins, withNatives, type MarketCoin } from "./market-coins.ts";
import { indexInstaswap } from "./instaswap-match.ts";
import { mainnetPortfolio } from "./mainnet-portfolio.ts";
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

  it("web gate allows only the two registry stables beyond big natives", () => {
    assert.equal(resolveXchainTo("eth.usdc", null), "eth.usdc");
    assert.equal(resolveXchainTo("eth.usdt", new Set(["eth.usdt"])), "eth.usdt");
    assert.equal(resolveXchainTo("eth.usdt", new Set(["eth.eth"])), null, "delisted registry coin refuses");
    assert.equal(resolveXchainTo("bsc.usdt", null), null, "Batch 2 not opened early");
    assert.equal(resolveXchainTo("eth.pepe", null), null);
    assert.deepEqual(targetsOnChain("eth").map((t) => t.id), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.equal(bigXchainDestination({ id: "eth.usdt", chain: "eth", symbol: "USDT", name: "x", native: false }).id, "eth.usdt");
    assert.equal(bigXchainDestination({ id: "bsc.usdt", chain: "bsc", symbol: "USDT", name: "x", native: false }).id, "bsc.bnb");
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
      { id: "eth.usdt", amount: null, quote: { priceUsd: 1, icon: null, change24hPct: 0 } },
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
    const refused = applyPracticeXchainCredit({ sol: 10, chainHoldings: {}, appliedIds: [] }, { ...credit, id: "practice-batch01-2", target: { id: "bsc.usdt", chain: "bsc" as const, symbol: "USDT", name: "Tether" } });
    assert.equal(refused.outcome, "refused", "Batch 2 coin refused in Practice too");
  });

  it("gas warning + no signer in registry surfaces", () => {
    const ui = readFileSync(new URL("../../components/vela/xchain-panel-ui.tsx", import.meta.url), "utf8");
    assert.match(ui, /otherEcosystemGasWarning\(targetId\)/);
    const registry = readFileSync(new URL("./other-ecosystem-registry.ts", import.meta.url), "utf8");
    assert.doesNotMatch(registry, /privateKey|mnemonic|signTransaction/i);
  });
});
