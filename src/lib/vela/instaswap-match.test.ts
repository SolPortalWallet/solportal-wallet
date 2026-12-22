// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { indexInstaswap, matchInstaswapCoin, parseInstaswapTokens, xchainTargetFor, type InstaswapToken } from "./instaswap-match.ts";

const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const LOOKALIKE = "0x000000000000000000000000000000000000dEaD";

function token(partial: Partial<InstaswapToken> & Pick<InstaswapToken, "network" | "symbol">): InstaswapToken {
  return {
    networkName: partial.network,
    name: partial.symbol,
    id: `${partial.network}.${partial.symbol.toLowerCase()}`,
    contract: null,
    native: partial.contract == null,
    usdPrice: null,
    decimals: 18,
    ...partial,
  };
}

const LIST: InstaswapToken[] = [
  token({ network: "eth", symbol: "ETH", name: "Ethereum", native: true }),
  token({ network: "eth", symbol: "USDT", contract: USDT.toLowerCase(), native: false }),
  token({ network: "eth", symbol: "USDC", contract: USDC.toLowerCase(), native: false }),
  token({ network: "eth", symbol: "WETH", contract: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", native: false }),
  token({ network: "eth", symbol: "PEPE", contract: "0x6982508145454ce325ddbe47a25d4ec3d2311933", native: false }),
  token({ network: "bsc", symbol: "BNB", native: true }),
  token({ network: "bsc", symbol: "ETH", contract: "0x2170ed0880ac9a755fd29b2688956bd959f933f8", native: false }),
  token({ network: "btc", symbol: "BTC", native: true }),
  token({ network: "ton", symbol: "TON", native: true }),
  token({ network: "base", symbol: "ETH", native: true }),
];

const index = indexInstaswap(LIST);

describe("instaswap matching", () => {
  it("matches a token by network and contract, ignoring the symbol", () => {
    const hit = matchInstaswapCoin({ network: "eth", contract: USDT, symbol: "NOT-USDT" }, index);
    assert.equal(hit?.symbol, "USDT");
    assert.equal(xchainTargetFor(hit), "eth.usdt");
    const usdc = matchInstaswapCoin({ network: "ETH", contract: `  ${USDC}  `, symbol: "USDC" }, index);
    assert.equal(xchainTargetFor(usdc), "eth.usdc");
  });

  it("matches native ETH, BNB, BTC and TON by network, not by a wrapped contract", () => {
    assert.equal(xchainTargetFor(matchInstaswapCoin({ network: "eth", contract: null, symbol: "ETH" }, index)), "eth.eth");
    assert.equal(xchainTargetFor(matchInstaswapCoin({ network: "bsc", contract: null, symbol: "BNB" }, index)), "bsc.bnb");
    assert.equal(xchainTargetFor(matchInstaswapCoin({ network: "btc", contract: "", symbol: "btc" }, index)), "btc.btc");
    assert.equal(xchainTargetFor(matchInstaswapCoin({ network: "ton", contract: "0x0000000000000000000000000000000000000000", symbol: "TON" }, index)), "ton.ton");
    assert.equal(xchainTargetFor(matchInstaswapCoin({ network: "base", contract: null, symbol: "ETH" }, index)), null, "Base removed: catalog row opens nothing");
    const weth = matchInstaswapCoin(
      { network: "eth", contract: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", symbol: "ETH" },
      index,
    );
    assert.equal(weth?.symbol, "WETH");
    assert.equal(xchainTargetFor(weth), "eth.weth");
  });

  it("opens any catalog token on a supported network, and none on an unknown one", () => {
    const pepe = matchInstaswapCoin({ network: "eth", contract: "0x6982508145454ce325ddbe47a25d4ec3d2311933", symbol: "PEPE" }, index);
    assert.equal(pepe?.symbol, "PEPE");
    assert.equal(xchainTargetFor(pepe), "eth.pepe");
    const arb = token({ network: "arb", symbol: "USDC", contract: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", native: false });
    assert.equal(xchainTargetFor(arb), null, "Arbitrum has no sheet chain yet");
    assert.equal(xchainTargetFor(null), null);
  });

  it("rejects a symbol lookalike on the wrong contract or the wrong network", () => {
    assert.equal(matchInstaswapCoin({ network: "eth", contract: LOOKALIKE, symbol: "USDT" }, index), null);
    assert.equal(matchInstaswapCoin({ network: "eth", contract: LOOKALIKE, symbol: "ETH" }, index), null);
    assert.equal(matchInstaswapCoin({ network: "bsc", contract: USDT, symbol: "USDT" }, index), null);
    assert.equal(matchInstaswapCoin({ network: "bsc", contract: null, symbol: "ETH" }, index), null);
    assert.equal(matchInstaswapCoin({ network: "eth", contract: null, symbol: "USDT" }, index), null);
  });

  it("reads contract_address from the /tokens payload and ignores a zero address", () => {
    const parsed = parseInstaswapTokens({
      tokens: [
        { network_shortname: "eth", network_display_name: "Ethereum", symbol: "USDT", name: "ethUSDT", contract_address: USDT, decimals: 6, usd_price: "1" },
        { network_shortname: "eth", symbol: "ETH", name: "Ethereum", contract_address: null, decimals: 18, usd_price: "1500" },
        { network: "base", symbol: "ETH", contract_address: "0x0000000000000000000000000000000000000000" },
        { id: "eth.pepe", network_shortname: "eth", symbol: "PEPE", name: "Pepe", contract_address: "0x6982508145454ce325ddbe47a25d4ec3d2311933", decimals: 18 },
      ],
    });
    assert.equal(parsed[0]?.contract, USDT.toLowerCase());
    assert.equal(parsed[0]?.native, false);
    assert.equal(parsed[0]?.id, "eth.usdt");
    assert.equal(parsed[1]?.native, true);
    assert.equal(parsed[1]?.contract, null);
    assert.equal(parsed[2]?.native, true);
    assert.equal(parsed[2]?.networkName, "base");
    assert.equal(parsed[3]?.id, "eth.pepe");
  });
});
