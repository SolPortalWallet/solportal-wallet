// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { indexInstaswap, type InstaswapToken } from "./instaswap-match.ts";
import { filterSwappable, parseGeckoPools, coinFromWatchItem, sortMarketCoins, watchItemForCoin, watchKey, withNatives, type MarketCoin } from "./market-coins.ts";

const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
const PEPE = "0x6982508145454ce325ddbe47a25d4ec3d2311933";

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

const index = indexInstaswap([
  token({ network: "eth", symbol: "ETH", native: true, usdPrice: 1500 }),
  token({ network: "eth", symbol: "USDT", contract: USDT, native: false, usdPrice: 1 }),
  token({ network: "eth", symbol: "PEPE", contract: PEPE, native: false, usdPrice: 0.00001 }),
  token({ network: "btc", symbol: "BTC", native: true, usdPrice: 50000 }),
  token({ network: "foo", symbol: "FOO", native: true, usdPrice: 1 }),
]);

function coin(partial: Partial<MarketCoin> & Pick<MarketCoin, "id" | "network" | "symbol">): MarketCoin {
  return {
    address: null,
    name: partial.symbol,
    image: null,
    decimals: 18,
    verified: false,
    priceUsd: 1,
    change1hPct: 0,
    change24hPct: 0,
    volume1hUsd: 0,
    volume24hUsd: 0,
    marketCapUsd: 0,
    txns1h: 0,
    txns24h: 0,
    xchainTarget: null,
    native: false,
    rank: 0,
    ...partial,
  };
}

describe("market coin list", () => {
  it("parses a gecko pool and keeps the base token address", () => {
    const rows = parseGeckoPools(
      {
        data: [
          {
            attributes: {
              base_token_price_usd: "1.5",
              market_cap_usd: "1000",
              price_change_percentage: { h1: "2", h24: "-4.5" },
              volume_usd: { h1: "10", h24: "80" },
              transactions: { h1: { buys: 3, sells: 1 }, h24: { buys: 9, sells: 2 } },
            },
            relationships: { base_token: { data: { id: "eth_0xabc" } } },
          },
        ],
        included: [{ type: "token", id: "eth_0xabc", attributes: { address: "0xAbC", symbol: "abc", name: "Abc", decimals: 18 } }],
      },
      "eth",
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.address, "0xAbC");
    assert.equal(rows[0]?.symbol, "ABC");
    assert.equal(rows[0]?.change1hPct, 2);
    assert.equal(rows[0]?.change24hPct, -4.5);
    assert.equal(rows[0]?.txns24h, 11);
    assert.equal(rows[0]?.marketCapUsd, 1000);
  });

  it("drops non-solana coins Instaswap cannot swap to, and keeps a contract match", () => {
    const rows = filterSwappable(
      [
        coin({ id: "1", network: "eth", symbol: "USDT", address: USDT, name: "Tether" }),
        coin({ id: "2", network: "eth", symbol: "USDT", address: "0xdead", name: "Fake tether" }),
        coin({ id: "3", network: "sol", symbol: "BONK", address: "BonkMint", name: "Bonk" }),
      ],
      index,
    );
    assert.deepEqual(rows.map((row) => row.id), ["1", "3"]);
    assert.equal(rows[0]?.xchainTarget, "eth.usdt");
    assert.equal(rows[0]?.verified, true);
    assert.equal(rows[1]?.xchainTarget, null);
  });

  it("every non-solana coin the market returns opens the swap sheet", () => {
    // The tap handler opens the sheet exactly when xchainTarget is set (Solana
    // always opens the Jupiter swap). The sheet now takes any Instaswap token, so
    // PEPE stays in the list with its own target ("eth.pepe"); FOO is a native
    // on a network the sheet cannot serve, so it never reaches the list.
    const rows = withNatives(
      filterSwappable(
        [
          coin({ id: "1", network: "eth", symbol: "USDT", address: USDT, name: "Tether" }),
          coin({ id: "2", network: "eth", symbol: "PEPE", address: PEPE, name: "Pepe" }),
          coin({ id: "3", network: "sol", symbol: "BONK", address: "BonkMint", name: "Bonk" }),
        ],
        index,
      ),
      index,
      "eth",
    );
    const opensSheet = (row: MarketCoin) => row.network === "sol" || row.xchainTarget !== null;
    assert.ok(rows.every(opensSheet));
    assert.deepEqual(rows.map((row) => row.id), ["1", "2", "3", "eth:native:ETH"]);
    assert.equal(rows.find((row) => row.id === "2")?.xchainTarget, "eth.pepe");
    assert.deepEqual(withNatives([], index, "foo"), []);
  });

  it("adds the native coin when pools only listed wrapped tokens", () => {
    const rows = withNatives([], index, "btc");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.symbol, "BTC");
    assert.equal(rows[0]?.xchainTarget, "btc.btc");
    assert.equal(rows[0]?.native, true);
  });

  it("sorts by the chosen window and sinks coins that lack that number", () => {
    const rows = [
      coin({ id: "a", network: "eth", symbol: "A", change1hPct: 1, change24hPct: 50, volume24hUsd: 5, txns24h: 2, rank: 0 }),
      coin({ id: "b", network: "eth", symbol: "B", change1hPct: 9, change24hPct: 3, volume24hUsd: 80, txns24h: 1, rank: 1 }),
      coin({ id: "c", network: "eth", symbol: "C", change1hPct: null, change24hPct: null, volume24hUsd: null, txns24h: null, rank: 2 }),
    ];
    assert.deepEqual(sortMarketCoins(rows, "change", "1h").map((row) => row.id), ["b", "a", "c"]);
    assert.deepEqual(sortMarketCoins(rows, "change", "24h").map((row) => row.id), ["a", "b", "c"]);
    assert.deepEqual(sortMarketCoins(rows, "volume", "24h").map((row) => row.id), ["b", "a", "c"]);
    assert.deepEqual(sortMarketCoins(rows, "popularity", "24h").map((row) => row.id), ["a", "b", "c"]);
  });
});

it("watch star: Solana coins key by mint, other chains by network:address with swap target", () => {
  const sol = coin({ id: "s", network: "sol", symbol: "BONK", address: "BonkMint", name: "Bonk" });
  assert.equal(watchKey(sol), "BonkMint");
  const solItem = watchItemForCoin(sol, null);
  assert.equal(solItem.mint, "BonkMint");
  assert.equal(solItem.network, undefined);

  const eth = { ...coin({ id: "e", network: "eth", symbol: "PEPE", address: "0xPepe", name: "Pepe" }), xchainTarget: "eth.pepe", priceUsd: 0.00001, marketCapUsd: 0 };
  const ethItem = watchItemForCoin(eth, null);
  assert.equal(ethItem.mint, "eth:0xPepe");
  assert.equal(ethItem.network, "eth");
  assert.equal(ethItem.xchain?.id, "eth.pepe");
  assert.equal(ethItem.priceUsd, 0.00001);
  assert.equal(ethItem.marketCapUsd, null, "a 0 cap is unknown, not $0");

  const noAddr = { ...coin({ id: "bsc.btcb", network: "bsc", symbol: "BTCB", address: null, name: "BTCB" }), xchainTarget: null };
  assert.equal(watchKey(noAddr), "bsc:bsc.btcb");
  assert.equal(watchItemForCoin(noAddr, null).xchain, null);
});

it("watchlist tab rows round-trip to the same watch key", () => {
  const sol = coin({ id: "s", network: "sol", symbol: "BONK", address: "BonkMint", name: "Bonk" });
  const solItem = { ...watchItemForCoin(sol, null), addedAt: 5 };
  const solRow = coinFromWatchItem(solItem, { priceUsd: 2, change24hPct: 3 });
  assert.equal(watchKey(solRow), solItem.mint);
  assert.equal(solRow.priceUsd, 2);

  const eth = { ...coin({ id: "e", network: "eth", symbol: "PEPE", address: "0xPepe", name: "Pepe" }), xchainTarget: "eth.pepe", priceUsd: 0.5 };
  const ethItem = { ...watchItemForCoin(eth, null), addedAt: 6 };
  const ethRow = coinFromWatchItem(ethItem);
  assert.equal(watchKey(ethRow), ethItem.mint);
  assert.equal(ethRow.network, "eth");
  assert.equal(ethRow.xchainTarget, "eth.pepe");
  assert.equal(ethRow.priceUsd, 0.5);
  assert.equal(watchItemForCoin(ethRow, null).mint, ethItem.mint);
});
