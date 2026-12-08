// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { it } from "node:test";
import assert from "node:assert/strict";
import { indexInstaswap, type InstaswapToken } from "./instaswap-match.ts";
import { pickerNetworks } from "./market-feed.server.ts";

function token(partial: Partial<InstaswapToken> & Pick<InstaswapToken, "network" | "symbol">): InstaswapToken {
  return { networkName: partial.network, name: partial.symbol, id: `${partial.network}.${partial.symbol.toLowerCase()}`, contract: null, native: false, usdPrice: 1, decimals: 18, ...partial };
}

it("picker lists only networks Swap to other chains can open", () => {
  const index = indexInstaswap([
    token({ network: "eth", symbol: "ETH", native: true }),
    token({ network: "arb", symbol: "USDC", contract: "0xa" }),
    token({ network: "worldchain", symbol: "WLD", contract: "0xw" }),
    token({ network: "doge", symbol: "DOGE", native: true }),
  ]);
  const ids = pickerNetworks(index).map((n) => n.id);
  for (const id of ["all", "sol", "eth", "bsc", "base", "btc", "ton"]) assert.ok(ids.includes(id), id);
  for (const id of ["arb", "worldchain", "doge"]) assert.ok(!ids.includes(id), id);
});
