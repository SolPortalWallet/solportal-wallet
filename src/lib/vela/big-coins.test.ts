// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Big coins only (Joe, 2026-12-22): other ecosystems list/buy only the big
 * natives — ETH (Ethereum), BNB (BNB Chain), BTC, GRAM (TON); Base removed —
 * mainnet and Practice. Solana coins stay exactly as they were. Telegram's
 * SOL -> USDT on TON route is its own feature and stays.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { indexInstaswap, type InstaswapToken } from "./instaswap-match.ts";
import { filterSwappable, isBigWatchItem, withNatives, type MarketCoin } from "./market-coins.ts";
import { practiceChainHomeRows, practiceChainUsd } from "./xchain-practice.ts";
import {
  BIG_XCHAIN_IDS,
  bigXchainDestination,
  isBigXchainId,
  matchOtherChainCoins,
  matchTonCoins,
  resolveXchainTo,
  targetsOnChain,
} from "./xchain-targets.ts";

function token(partial: Partial<InstaswapToken> & Pick<InstaswapToken, "network" | "symbol">): InstaswapToken {
  return {
    networkName: partial.network,
    name: partial.symbol,
    id: `${partial.network}.${partial.symbol.toLowerCase()}`,
    contract: null,
    native: !partial.contract,
    usdPrice: 10,
    decimals: 18,
    ...partial,
  };
}

const CAP = "0x0000000000000000000000000000000000000cap";
const index = indexInstaswap([
  token({ network: "bsc", symbol: "BNB", native: true }),
  token({ network: "bsc", symbol: "CAP", contract: CAP, native: false }),
  token({ network: "bsc", symbol: "USDT", contract: "0x55d398326f99059ff775485246999027b3197955", native: false }),
  token({ network: "eth", symbol: "ETH", native: true }),
  token({ network: "ton", symbol: "TON", native: true }),
  token({ network: "ton", symbol: "USDT", contract: "equsdt", native: false }),
]);

function coin(partial: Partial<MarketCoin> & Pick<MarketCoin, "id" | "network" | "symbol">): MarketCoin {
  return {
    address: null, name: partial.symbol, image: null, decimals: 18, verified: false,
    priceUsd: 1, change1hPct: 0, change24hPct: 0, volume1hUsd: 0, volume24hUsd: 0,
    marketCapUsd: 0, txns1h: 0, txns24h: 0, xchainTarget: null, native: false, rank: 0,
    ...partial,
  };
}

describe("big coins only", () => {
  it("the big set is exactly the four natives (GRAM under both its ids)", () => {
    assert.deepEqual([...BIG_XCHAIN_IDS].sort(), ["bsc.bnb", "btc.btc", "eth.eth", "ton.gram", "ton.ton"]);
    assert.equal(isBigXchainId("base.eth"), false, "Base removed (Joe, 2026-12-22)");
    assert.equal(isBigXchainId("bsc.cap"), false);
    assert.equal(isBigXchainId("eth.usdt"), false);
    assert.equal(isBigXchainId("ton.usdt"), false);
    assert.equal(isBigXchainId("bsc.bnb"), true);
  });

  it("Market other-chain rows keep big natives + pinned registry coins; Solana is untouched", () => {
    const rows = withNatives(
      filterSwappable(
        [
          coin({ id: "cap", network: "bsc", symbol: "CAP", address: CAP }),
          coin({ id: "usdt", network: "bsc", symbol: "USDT", address: "0x55d398326f99059ff775485246999027b3197955" }),
          coin({ id: "bonk", network: "sol", symbol: "BONK", address: "BonkMint" }),
          coin({ id: "pepe-sol", network: "sol", symbol: "PEPE", address: "PepeMint" }),
        ],
        index,
      ),
      index,
      "bsc",
    );
    // BNB Market 5 gated rows always inject (Home/Send/Receive real);
    // CAP copycat dropped. Feed USDT row kept, other four injected.
    assert.deepEqual(rows.map((r) => r.id), ["usdt", "bonk", "pepe-sol", "bsc:native:BNB",
      "bsc:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", "bsc:0x000ae314e2a2172a039b26378814c252734f556a",
      "bsc:0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82", "bsc:0x4b0f1812e5df2a09796481ff14017e6005508003"],
      "exact BSC USDT contract row kept (BNB Market 5); CAP copycat dropped");
  });

  it("destination chips are native + pinned registry coins, except Telegram TON keeps USDT", () => {
    assert.deepEqual(targetsOnChain("bsc").map((t) => t.id), ["bsc.bnb"], "BNB Market 5 gated: no SOL-in destination chips (BNB swap coming)");
    assert.deepEqual(targetsOnChain("eth").map((t) => t.id), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.deepEqual(targetsOnChain("ton").map((t) => t.id), ["ton.gram"]);
    assert.deepEqual(targetsOnChain("ton", true).map((t) => t.id), ["ton.gram", "ton.usdt"]);
  });

  it("search/picker matches offer only big natives + pinned registry coins", () => {
    assert.deepEqual(matchOtherChainCoins("usdt").map((t) => t.id), ["eth.usdt"], "BNB five gated out of SOL-in search");
    assert.deepEqual(matchOtherChainCoins("usdc").map((t) => t.id), ["eth.usdc"]);
    assert.deepEqual(matchTonCoins("usdt"), []);
    assert.deepEqual(matchOtherChainCoins("bnb").map((t) => t.id), ["bsc.bnb"], "bnb query matches native only; Market 5 doors gate in detail");
    assert.deepEqual(matchTonCoins("gram").map((t) => t.id), ["ton.gram"]);
  });

  it("a handed-over non-big destination canonicalises to its chain's native", () => {
    assert.equal(bigXchainDestination({ id: "bsc.cap", chain: "bsc", symbol: "CAP", name: "Cap", native: false }).id, "bsc.bnb");
    assert.equal(bigXchainDestination({ id: "eth.usdt", chain: "eth", symbol: "USDT", name: "Tether", native: false }).id, "eth.usdt", "pinned registry coin kept (Batch 1)");
    assert.equal(bigXchainDestination({ id: "ton.usdt", chain: "ton", symbol: "USDT", name: "Tether", native: false }).id, "ton.gram");
    assert.equal(bigXchainDestination({ id: "base.eth", chain: "base" as never, symbol: "ETH", name: "Ether on Base", native: true }).id, "eth.eth", "stale Base hand-over lands on Ethereum ETH");
    const relabelled = bigXchainDestination({ id: "bsc.bnb", chain: "bsc", symbol: "CAP", name: "Cap", native: false });
    assert.equal(relabelled.symbol, "BNB", "a big id with a tampered label re-derives its real label");
  });

  it("the server gate refuses non-big ids even when Instaswap lists them; Telegram ton.usdt stays", () => {
    const list = new Set(["bsc.cap", "eth.usdt", "bsc.bnb", "ton.usdt", "ton.ton"]);
    assert.equal(resolveXchainTo("bsc.cap", list), null);
    assert.equal(resolveXchainTo("eth.usdt", list), "eth.usdt", "pinned registry stable passes when listed");
    assert.equal(resolveXchainTo("bsc.bnb", list), "bsc.bnb");
    assert.equal(resolveXchainTo("ton.usdt", list), "ton.usdt", "Telegram SOL -> USDT on TON is untouched");
    assert.equal(resolveXchainTo("eth.usdt", null), "eth.usdt", "no list: pinned registry stable passes on web");
    assert.equal(resolveXchainTo("ton.usdt", null), "ton.usdt");
  });

  it("a starred random other-chain coin no longer lists; Solana and big stars stay", () => {
    const base = { symbol: "CAP", name: "Cap", decimals: 18, image: null, addedAt: 1 };
    assert.equal(isBigWatchItem({ ...base, mint: "bsc:0xcap", network: "bsc", xchain: { id: "bsc.cap", chain: "bsc", symbol: "CAP", name: "Cap", native: false } }), false);
    assert.equal(isBigWatchItem({ ...base, mint: "BonkMint" }), true);
    assert.equal(isBigWatchItem({ ...base, mint: "bsc:native", network: "bsc", xchain: { id: "bsc.bnb", chain: "bsc", symbol: "BNB", name: "BNB", native: true } }), true);
    assert.equal(isBigWatchItem({ ...base, mint: "bsc:0xcap", network: "bsc", xchain: null }), false);
  });
  it("an old credited Practice CAP holding no longer lists or counts", () => {
    const holdings = {
      "bsc.cap": { targetId: "bsc.cap", chain: "bsc" as const, symbol: "CAP", name: "Cap", amount: 100, usd: 50 },
      "bsc.bnb": { targetId: "bsc.bnb", chain: "bsc" as const, symbol: "BNB", name: "BNB", amount: 1, usd: 442 },
    };
    assert.deepEqual(practiceChainHomeRows(holdings).map((r) => r.targetId), ["eth.eth", "bsc.bnb", "btc.btc", "ton.gram"], "CAP never lists; big four + pinned registry stables always do");
    assert.equal(practiceChainUsd(holdings), 442);
  });
});
