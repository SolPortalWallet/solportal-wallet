// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { matchTonCoins, targetLabel, targetSymbol, targetsOnChain, XCHAIN_TARGETS } from "./xchain-targets.ts";
import { telegramTonMarketCoins } from "@/lib/telegram/ton-market";
import { telegramCoinLogo, TON_NATIVE_LOGO } from "@/lib/telegram/market";
import type { MarketCoin } from "./market-coins.ts";

const coin = (over: Partial<MarketCoin>): MarketCoin => ({
  id: "ton:x", network: "ton", address: "EQC1q2w3e4r5t6y7u8i9o0p1a2s3d4f5g6h7j8k9l0z1x2c3v", symbol: "X", name: "X",
  image: null, decimals: 9, verified: false, priceUsd: 1, change1hPct: null, change24hPct: null,
  volume1hUsd: null, volume24hUsd: null, marketCapUsd: null, txns1h: null, txns24h: null,
  xchainTarget: null, native: false, rank: 1, ...over,
});

describe("Gram rename (coin GRAM, blockchain TON)", () => {
  it("one displayed native row, internal ids unchanged", () => {
    assert.equal(XCHAIN_TARGETS["ton.ton"].id, "ton.ton");
    assert.equal(XCHAIN_TARGETS["ton.ton"].symbol, "GRAM");
    assert.equal(targetSymbol("ton.ton"), "GRAM");
    assert.equal(targetLabel("ton.ton"), "GRAM on TON");
    assert.deepEqual(targetsOnChain("ton").filter((t) => t.native).map((t) => t.symbol), ["GRAM"]);
    assert.deepEqual(matchTonCoins("ton").filter((t) => t.native).map((t) => t.symbol), ["GRAM"]);
    assert.deepEqual(matchTonCoins("gram").filter((t) => t.native).map((t) => t.symbol), ["GRAM"]);
  });
  it("Market native row is GRAM; a jetton calling itself GRAM/TON gets no native row or logo", () => {
    const native = coin({ address: null, symbol: "TON", name: "Toncoin", native: true, xchainTarget: "ton.ton" });
    const fake = coin({ symbol: "GRAM", name: "Gram", image: "https://img.example/f.png" });
    const rows = telegramTonMarketCoins(native, [fake]);
    assert.equal(rows[0]?.symbol, "GRAM");
    assert.equal(rows[0]?.native, true);
    assert.equal(rows[1]?.native, false);
    assert.equal(telegramCoinLogo(rows[0]!), TON_NATIVE_LOGO);
    assert.equal(telegramCoinLogo(fake), "https://img.example/f.png");
    assert.equal(telegramCoinLogo({ network: "ton", native: false, image: null }), null);
  });
  it("amounts/caps/gas say GRAM, network/address/Connect stay TON", () => {
    const home = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    assert.match(home, /— GRAM/); assert.match(home, /Trade GRAM ↔/); assert.match(home, /TON wallet/); assert.match(home, /Copy TON address/);
    assert.doesNotMatch(home, /\} TON\b|75 TON|SOL → TON/);
    const trade = readFileSync(new URL("../../components/vela/ton-trade-panel.tsx", import.meta.url), "utf8");
    assert.match(trade, /plus GRAM for gas/); assert.doesNotMatch(trade, /\d TON\b|\} TON\b/);
  });
});
