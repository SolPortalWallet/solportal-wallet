// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Lower coin-detail (Joe 2027-01-02, Designer 4 glass + Designer 5
 * stamps): safety line replaces dead Token Check off Solana, and the
 * caps ledger derives every number per exact coin class from the
 * existing cap/fee constants — BNB numbers never leak onto ETH/BTC/
 * Solana, BTC claim stays fee-free, copycats get no native rows.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  coinDetailCapsLedger,
  coinDetailSafetyLine,
  LOWER_BNB_SEND_CAP,
  LOWER_BTC_SEND_CAP,
  LOWER_CLAIM_FEE_BPS,
  LOWER_CLAIM_VALUE_CAP_SOL,
  LOWER_ETH_SEND_CAP,
  LOWER_NATIVE_VALUE_CAP_SOL,
  LOWER_SWAP_FEE_BPS,
  type CoinDetailCoin,
} from "@/lib/vela/coin-detail";
import {
  BNB_CLAIM_FEE_BPS,
  BNB_CLAIM_VALUE_CAP_SOL,
  BNB_SEND_CAP_WEI,
  BNB_VALUE_CAP_SOL,
  ETH_CLAIM_FEE_BPS,
  ETH_CLAIM_VALUE_CAP_SOL,
  ETH_SEND_CAP_WEI,
  ETH_SWAP_FEE_BPS,
  ETH_VALUE_CAP_SOL,
  formatBnb,
  formatEth,
} from "@/lib/vela/eth-send";
import { BTC_CLAIM_VALUE_CAP_SOL, BTC_SEND_CAP_SATS, BTC_VALUE_CAP_SOL, formatBtc } from "@/lib/vela/btc-send";
import { BNB_SWAP_FEE_BPS } from "@/lib/vela/bnb-swap";
import { USDC_MINT, WSOL_MINT } from "@/lib/vela/mainnet-swap";

const caps = { swapCapSol: 2, xchainCapSol: 1, claimCapSol: 0.5, sendCapSol: 1, gramSendCap: 75 };
const sol: CoinDetailCoin = { kind: "solana", mint: WSOL_MINT, symbol: "SOL", name: "Solana", decimals: 9, icon: null, priceUsd: 60, change24hPct: 1 };
const usdc: CoinDetailCoin = { kind: "solana", mint: USDC_MINT, symbol: "USDC", name: "USD Coin", decimals: 6, icon: null, priceUsd: 1, change24hPct: 0 };
const bonk: CoinDetailCoin = { kind: "solana", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", name: "Bonk", decimals: 5, icon: null, priceUsd: null, change24hPct: null };
const fakeBnb: CoinDetailCoin = { kind: "other", targetId: null, symbol: "BNB", name: "BNB", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null };
const eth: CoinDetailCoin = { kind: "other", targetId: "eth.eth", symbol: "ETH", name: "Ether", networkName: "Ethereum", icon: null, priceUsd: 3000, change24hPct: null };
const bnb: CoinDetailCoin = { kind: "other", targetId: "bsc.bnb", symbol: "BNB", name: "BNB", networkName: "BNB Chain", icon: null, priceUsd: 600, change24hPct: null };
const btc: CoinDetailCoin = { kind: "other", targetId: "btc.btc", symbol: "BTC", name: "Bitcoin", networkName: "Bitcoin", icon: null, priceUsd: 90000, change24hPct: null };
const gram: CoinDetailCoin = { kind: "other", targetId: "ton.gram", symbol: "GRAM", name: "Gram", networkName: "TON", icon: null, priceUsd: 2, change24hPct: null };
const link: CoinDetailCoin = { kind: "other", targetId: "eth.link", symbol: "LINK", name: "Chainlink on Ethereum", networkName: "Ethereum", icon: null, priceUsd: 20, change24hPct: null };
const cake: CoinDetailCoin = { kind: "other", targetId: "bsc.cake", symbol: "CAKE", name: "PancakeSwap on BNB Chain", networkName: "BNB Chain", icon: null, priceUsd: 3, change24hPct: null };
const ethUsdc: CoinDetailCoin = { kind: "other", targetId: "eth.usdc", symbol: "USDC", name: "USD Coin on Ethereum", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null };

const text = (coin: CoinDetailCoin, practice = false) =>
  coinDetailCapsLedger({ coin, practice, ...caps })
    .map((r) => `${r.label}|${r.sub}|${r.value}|${r.subValue}|${r.sealTop}|${r.sealBottom}`)
    .join("\n");

describe("lower detail safety line (Token Check hidden off Solana)", () => {
  it("Solana coins keep Token Check: no safety line", () => {
    for (const coin of [sol, usdc, bonk]) assert.equal(coinDetailSafetyLine(coin), null, coin.symbol);
  });
  it("exact natives get the native-coin line naming their network", () => {
    assert.match(coinDetailSafetyLine(bnb)!.text, /Native coin — no contract to copy\. Before sending, network must read BNB Chain\./);
    assert.match(coinDetailSafetyLine(eth)!.text, /network must read Ethereum\./);
    assert.match(coinDetailSafetyLine(btc)!.text, /network must read Bitcoin\./);
    assert.match(coinDetailSafetyLine(gram)!.text, /network must read TON\./);
    assert.equal(coinDetailSafetyLine(bnb)!.kind, "native");
  });
  it("pinned ETH/BNB tokens get exact-contract line, never native or Token Check promise", () => {
    for (const coin of [link, cake, ethUsdc]) {
      const line = coinDetailSafetyLine(coin)!;
      assert.equal(line.kind, "contract", coin.symbol);
      assert.match(line.text, /exact pinned .* contract/);
      assert.doesNotMatch(line.text, /Native coin|Token Check/);
    }
  });
  it("copycat wearing BNB symbol gets no native line", () => {
    const line = coinDetailSafetyLine(fakeBnb)!;
    assert.notEqual(line.kind, "native");
    assert.doesNotMatch(line.text, /Native coin/);
  });
});

describe("lower detail caps ledger derivation per chain class", () => {
  it("BNB native matches approved still numbers from code constants", () => {
    const t = text(bnb);
    assert.match(t, /Send\|BNB Chain address\|up to 0\.2 BNB\|≤ 1 SOL · lower wins\|CAP\|0\.2 BNB/);
    assert.match(t, /Claim link\|private DM only\|≤ 0\.5 SOL value\|receiver gets full\|FEE\|0\.5%/);
    assert.match(t, /Sell\|BNB → SOL · external\|quote \+ cap first\|shown before send\|QUOTE\|FIRST/);
  });
  it("ETH native derives 0.04, never BNB 0.2", () => {
    const t = text(eth);
    assert.match(t, /up to 0\.04 ETH/);
    assert.doesNotMatch(t, /0\.2|BNB/);
    assert.match(t, /FEE\|0\.5%/);
  });
  it("BTC claim is fee-free, send 0.002 incl miner fee, no 0.5% anywhere", () => {
    const t = text(btc);
    assert.match(t, /up to 0\.002 BTC/);
    assert.match(t, /miner fee/);
    assert.match(t, /NO\|FEE/);
    assert.doesNotMatch(t, /0\.5%/);
  });
  it("GRAM derives 75 cap, Telegram claim, no invented fee", () => {
    const t = text(gram);
    assert.match(t, /up to 75 GRAM/);
    assert.match(t, /Telegram/);
    assert.doesNotMatch(t, /0\.5%|0\.2|0\.04/);
  });
  it("SOL derives send/claim/swap caps passed in, fees from constants", () => {
    const t = text(sol);
    assert.match(t, /up to 1 SOL/);
    assert.match(t, /≤ 0\.5 SOL value/);
    assert.match(t, /2 SOL/);
    assert.match(t, /0\.85%/);
    assert.doesNotMatch(t, /0\.2 BNB|0\.04 ETH/);
  });
  it("Solana USDC claim + swap; BONK send ceiling from registry, no claim row", () => {
    assert.match(text(usdc), /Claim link/);
    const t = text(bonk);
    assert.match(t, /3,000,000 BONK/);
    assert.doesNotMatch(t, /Claim link/);
  });
  it("ETH token LINK: registry unit cap 15, Uniswap ETH swap fee, no SOL claim", () => {
    const t = text(link);
    assert.match(t, /up to 15 LINK/);
    assert.match(t, /Uniswap/);
    assert.match(t, /0\.85%/);
    assert.doesNotMatch(t, /Claim link|0\.2 BNB/);
  });
  it("BNB token CAKE: registry unit cap 50, PancakeSwap fee, no claim row", () => {
    const t = text(cake);
    assert.match(t, /up to 50 CAKE/);
    assert.match(t, /PancakeSwap/);
    assert.doesNotMatch(t, /Claim link/);
  });
  it("copycat BNB gets no native caps", () => {
    assert.doesNotMatch(text(fakeBnb), /0\.2 BNB|Claim link/);
  });
  it("Practice ledger is simulated, no mainnet caps promised", () => {
    const t = text(bnb, true);
    assert.match(t, /Practice/);
    assert.doesNotMatch(t, /0\.2 BNB|0\.5%/);
  });
});

describe("lower detail component guards", () => {
  const detail = readFileSync(new URL("../../components/vela/coin-detail.tsx", import.meta.url), "utf8");
  it("non-Solana Token Check card is gone; safety line + postmark + Bronze art in", () => {
    assert.doesNotMatch(detail, /Token Check reads Solana mints/);
    assert.match(detail, /coin-detail-safety/);
    assert.match(detail, /coin-detail-postmark/);
    assert.match(detail, /\/solomon-pass-tier-earned\.svg/);
    assert.match(detail, /1 free burn\/reclaim a month/);
    assert.match(detail, /FREE · NO NFT/);
  });
  it("no duplicate NETWORK columns, no repeated transactions count card", () => {
    assert.doesNotMatch(detail, /grid grid-cols-3 gap-2 text-sm/);
    assert.match(detail, /Buy \/ sell split unavailable/);
    assert.doesNotMatch(detail, /transactions <span/);
  });
  it("example still figures never hardcoded", () => {
    for (const sample of ["58.8B", "7.44M", "221,446", "Updated just now"]) assert.ok(!detail.includes(sample), sample);
  });
});

describe("lower detail mirrors pinned to signer constants (keystore chunk stays lazy)", () => {
  it("display mirrors equal the signer-enforced values", () => {
    assert.equal(LOWER_ETH_SEND_CAP, formatEth(ETH_SEND_CAP_WEI));
    assert.equal(LOWER_BNB_SEND_CAP, formatBnb(BNB_SEND_CAP_WEI));
    assert.equal(LOWER_BTC_SEND_CAP, formatBtc(BTC_SEND_CAP_SATS));
    assert.equal(LOWER_NATIVE_VALUE_CAP_SOL, ETH_VALUE_CAP_SOL);
    assert.equal(LOWER_NATIVE_VALUE_CAP_SOL, BNB_VALUE_CAP_SOL);
    assert.equal(LOWER_NATIVE_VALUE_CAP_SOL, BTC_VALUE_CAP_SOL);
    assert.equal(LOWER_CLAIM_VALUE_CAP_SOL, ETH_CLAIM_VALUE_CAP_SOL);
    assert.equal(LOWER_CLAIM_VALUE_CAP_SOL, BNB_CLAIM_VALUE_CAP_SOL);
    assert.equal(LOWER_CLAIM_VALUE_CAP_SOL, BTC_CLAIM_VALUE_CAP_SOL);
    assert.equal(LOWER_CLAIM_FEE_BPS, ETH_CLAIM_FEE_BPS);
    assert.equal(LOWER_CLAIM_FEE_BPS, BNB_CLAIM_FEE_BPS);
    assert.equal(LOWER_SWAP_FEE_BPS, ETH_SWAP_FEE_BPS);
    assert.equal(LOWER_SWAP_FEE_BPS, BNB_SWAP_FEE_BPS);
  });
});
