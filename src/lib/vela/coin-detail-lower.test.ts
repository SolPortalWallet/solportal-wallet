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
  coinDetailCapsRowDoor,
  coinDetailStatExplain,
  coinDetailDoors,
  coinDetailSafetyLine,
  LOWER_BNB_SEND_CAP,
  LOWER_BTC_SEND_CAP,
  LOWER_CLAIM_FEE_BPS,
  LOWER_CLAIM_VALUE_CAP_SOL,
  LOWER_ETH_SEND_CAP,
  LOWER_GRAM_CLAIM_CAP_GRAM,
  LOWER_GRAM_CLAIM_FEE_BPS,
  LOWER_NATIVE_VALUE_CAP_SOL,
  LOWER_SWAP_FEE_BPS,
  type CoinDetailCoin,
} from "@/lib/vela/coin-detail";
import {
  BEP20_VALUE_CAP_SOL,
  BNB_CLAIM_CAP_WEI,
  BNB_CLAIM_FEE_BPS,
  BNB_CLAIM_VALUE_CAP_SOL,
  BNB_SEND_CAP_WEI,
  BNB_VALUE_CAP_SOL,
  ERC20_VALUE_CAP_SOL,
  ETH_CLAIM_CAP_WEI,
  ETH_CLAIM_FEE_BPS,
  ETH_CLAIM_VALUE_CAP_SOL,
  ETH_SEND_CAP_WEI,
  ETH_SWAP_ETH_CAP_WEI,
  ETH_SWAP_FEE_BPS,
  ETH_SWAP_VALUE_CAP_SOL,
  ETH_VALUE_CAP_SOL,
  formatBnb,
  formatEth,
} from "@/lib/vela/eth-send";
import { BTC_CLAIM_CAP_SATS, BTC_CLAIM_VALUE_CAP_SOL, BTC_SEND_CAP_SATS, BTC_VALUE_CAP_SOL, formatBtc } from "@/lib/vela/btc-send";
import { BNB_SWAP_BNB_CAP_WEI, BNB_SWAP_FEE_BPS, BNB_SWAP_VALUE_CAP_SOL } from "@/lib/vela/bnb-swap";
import { TON_CLAIM_CAP_GRAM } from "@/lib/vela/ton-claim-link";
import { TON_CLAIM_FEE_BPS } from "@/lib/vela/ton-address-codec";
import { XCHAIN_MAX_SOL } from "@/lib/vela/xchain";
import { MAINNET_SEND_CAP_SOL } from "@/lib/vela/mainnet-core";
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
const ethUsdt: CoinDetailCoin = { kind: "other", targetId: "eth.usdt", symbol: "USDT", name: "Tether USD on Ethereum", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null };
const bscUsdc: CoinDetailCoin = { kind: "other", targetId: "bsc.usdc", symbol: "USDC", name: "USD Coin on BNB Chain", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null };
const bscUsdt: CoinDetailCoin = { kind: "other", targetId: "bsc.usdt", symbol: "USDT", name: "Tether USD on BNB Chain", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null };
const tonTon: CoinDetailCoin = { kind: "other", targetId: "ton.ton", symbol: "GRAM", name: "Gram", networkName: "TON", icon: null, priceUsd: 2, change24hPct: null };
const doge: CoinDetailCoin = { kind: "other", targetId: "doge.doge", symbol: "DOGE", name: "Dogecoin", networkName: "Dogecoin", icon: null, priceUsd: 0.1, change24hPct: null };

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
    assert.match(t, /Claim link\|private DM only\|≤ 0\.2 BNB · ≤ 0\.5 SOL value\|0\.5% fee on top · receiver gets full\|FEE\|0\.5%/);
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
  it("GRAM derives 75 cap, Telegram claim 10 GRAM at the real 0.5% claim fee", () => {
    const t = text(gram);
    assert.match(t, /up to 75 GRAM/);
    assert.match(t, /Telegram/);
    assert.match(t, /≤ 10 GRAM per link/);
    assert.doesNotMatch(t, /0\.2|0\.04|0\.85%/);
  });
  it("SOL derives send/claim/swap caps passed in, fees from constants", () => {
    const t = text(sol);
    assert.match(t, /up to 1 SOL/);
    assert.match(t, /≤ 0\.5 SOL value/);
    assert.match(t, /2 SOL/);
    assert.match(t, /0\.85%/);
    assert.doesNotMatch(t, /0\.2 BNB|0\.04 ETH/);
  });
  it("Solana USDC claim + swap; BONK send ceiling + claim row naming unit and value caps", () => {
    assert.match(text(usdc), /Claim link/);
    const t = text(bonk);
    assert.match(t, /3,000,000 BONK/);
    assert.match(t, /Claim link\|private DM only\|≤ 1,500,000 BONK · ≤ 0\.5 SOL value\|0\.5% fee on top · receiver gets full\|FEE\|0\.5%/);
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


describe("lower detail ledger gated like the doors (Security Reviewer Medium)", () => {
  it("targetId-null copycat gets NO swap row and no rows at all", () => {
    assert.equal(coinDetailDoors(fakeBnb, false).swap.enabled, false);
    assert.deepEqual(coinDetailCapsLedger({ coin: fakeBnb, practice: false, ...caps }), []);
    assert.doesNotMatch(text(fakeBnb), /Swap|WHAT|0\.2 BNB|Claim link/);
  });
  it("unoffered targetId coin with a real swap door keeps only the swap row", () => {
    assert.equal(coinDetailDoors(doge, false).swap.enabled, true);
    const rows = coinDetailCapsLedger({ coin: doge, practice: false, ...caps });
    assert.deepEqual(rows.map((r) => r.id), ["swap"]);
    assert.match(text(doge), /SOL → DOGE · cross-chain/);
  });
  it("Solana decimals-null: no send row, no swap row (doors gated the same way)", () => {
    for (const base of [sol, usdc, bonk]) {
      const coin = { ...base, decimals: null } as CoinDetailCoin;
      assert.equal(coinDetailDoors(coin, false).swap.enabled, false, base.symbol);
      const ids = coinDetailCapsLedger({ coin, practice: false, ...caps }).map((r) => r.id);
      assert.ok(!ids.includes("send"), `${base.symbol} send row leaked: ${ids}`);
      assert.ok(!ids.includes("swap"), `${base.symbol} swap row leaked: ${ids}`);
    }
    // BONK claim door is exact-mint and needs no feed decimals: only its claim row stays.
    assert.deepEqual(coinDetailCapsLedger({ coin: { ...bonk, decimals: null } as CoinDetailCoin, practice: false, ...caps }).map((r) => r.id), ["claim"]);
  });
  it("Solana swap fee wording: 0.85% only named for SOL/USDC/USDT, shown-in-quote otherwise", () => {
    assert.match(text(sol), /typically 0\.85% fee/);
    assert.match(text(usdc), /typically 0\.85% fee/);
    const t = text(bonk);
    assert.doesNotMatch(t, /regular SOL\/USDC\/USDT swaps/);
    assert.match(t, /fee shown before you sign/);
  });
  it("fee facts live in visible row text, never only in the aria-hidden seal", () => {
    for (const coin of [sol, usdc, bonk, eth, bnb, btc, gram, link, cake, ethUsdc, bscUsdt]) {
      for (const row of coinDetailCapsLedger({ coin, practice: false, ...caps })) {
        const visible = `${row.label} ${row.sub} ${row.value} ${row.subValue}`;
        if (row.sealTop === "FEE" && /%$/.test(row.sealBottom)) {
          assert.ok(visible.includes(row.sealBottom), `${coin.symbol} ${row.id} fee ${row.sealBottom} only in seal`);
        }
        if (row.sealTop === "NO" && row.sealBottom === "FEE") {
          assert.match(visible, /no SolPortal fee/i, `${coin.symbol} ${row.id} no-fee only in seal`);
        }
      }
    }
  });
  it("native claim rows carry unit cap + value cap; GRAM claim cap is 10 GRAM with fee", () => {
    assert.match(text(eth), /≤ 0\.04 ETH · ≤ 0\.5 SOL value/);
    assert.match(text(btc), /≤ 0\.002 BTC · ≤ 0\.5 SOL value/);
    assert.match(text(btc), /no SolPortal fee/);
    const g = text(gram);
    assert.match(g, /≤ 10 GRAM per link/);
    assert.match(g, /0\.5% fee on top/);
    assert.match(g, /take back until claimed/);
  });
  it("native Buy/Swap cross-chain row completes the ledger at the xchain cap", () => {
    for (const coin of [eth, bnb, btc, gram, tonTon]) {
      assert.match(text(coin), /Buy \/ Swap\|SOL → \w+ · cross-chain\|≤ 1 SOL/, coin.symbol);
    }
  });
  it("ETH/BNB stables: send unit cap 50, ETH stables cross-chain swap, BSC stables PancakeSwap", () => {
    for (const coin of [ethUsdc, ethUsdt]) {
      const t = text(coin);
      assert.match(t, new RegExp(`up to 50 ${coin.symbol}`));
      assert.match(t, /Swap\|SOL → \w+ · cross-chain\|≤ 1 SOL/);
      assert.doesNotMatch(t, /Uniswap|PancakeSwap|Claim link/);
    }
    for (const coin of [bscUsdc, bscUsdt]) {
      const t = text(coin);
      assert.match(t, new RegExp(`up to 50 ${coin.symbol}`));
      assert.match(t, /PancakeSwap/);
      assert.doesNotMatch(t, /cross-chain|Claim link/);
    }
  });
  it("ton.ton is the same GRAM native: native safety line + GRAM ledger", () => {
    assert.equal(coinDetailSafetyLine(tonTon)!.kind, "native");
    assert.match(coinDetailSafetyLine(tonTon)!.text, /network must read TON\./);
    assert.match(text(tonTon), /up to 75 GRAM/);
    assert.match(text(tonTon), /≤ 10 GRAM per link/);
  });
  it("token swap rows carry unit + native-leg caps, not value cap alone", () => {
    assert.match(text(link), /≤ 15 LINK · ≤ 0\.04 ETH/);
    assert.match(text(cake), /≤ 50 CAKE · ≤ 0\.2 BNB/);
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
  it("Token Check card renders only on the Solana branch; safety line moved to the bottom (Joe 2027-01-02)", () => {
    const solanaBranch = detail.indexOf('coin.kind === "solana" ? (');
    const tokenCheck = detail.indexOf('data-testid="coin-detail-token-check"');
    const safety = detail.indexOf('data-testid="coin-detail-safety"');
    assert.ok(solanaBranch >= 0 && tokenCheck > solanaBranch, "Token Check not inside Solana branch");
    assert.ok(safety > tokenCheck, "safety line not below Token Check");
    assert.equal(coinDetailSafetyLine(sol), null, "Solana never gets the safety line");
  });
  it("lower order: stats, WHAT YOU CAN DO, Bronze, native safety, About last", () => {
    const at = (needle: string) => {
      const i = detail.indexOf(needle);
      assert.ok(i >= 0, needle);
      return i;
    };
    const stats = at('data-testid="coin-detail-stats"');
    const caps = at("WHAT YOU CAN DO");
    const bronze = at('data-testid="coin-detail-bronze"');
    const safety = at('data-testid="coin-detail-safety"');
    const about = at("About {coin.symbol}");
    assert.ok(stats < caps && caps < bronze && bronze < safety && safety < about, "lower section order moved");
  });
  it("caps rows are buttons only through the lever door map; Bronze opens Solomon Pass; seals are emblems", () => {
    assert.match(detail, /coinDetailCapsRowDoor\(row, coin, practice\)/);
    assert.match(detail, /door\.kind === "move" \? onMove\(door\.action\)/);
    assert.match(detail, /window\.location\.assign\("\/solomon-pass"\)/);
    assert.match(detail, /coin-detail-emblem-seal/);
    assert.doesNotMatch(detail, /scale-\[2\.7\]|object-\[10%_40%\]/, "Bronze art still cropped");
    assert.match(detail, /object-contain/, "Bronze art contained uncropped");
  });
  it("empty ledger hides the WHAT YOU CAN DO section; Bronze names Practice/mainnet honestly", () => {
    assert.match(detail, /capsLedger\.length > 0/);
    assert.match(detail, /Practice doesn't earn it/);
    assert.match(detail, /fee-paying Solana mainnet swap or reclaim/);
    assert.match(detail, /phone proof still being checked/);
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
    assert.equal(LOWER_NATIVE_VALUE_CAP_SOL, ERC20_VALUE_CAP_SOL);
    assert.equal(LOWER_NATIVE_VALUE_CAP_SOL, BEP20_VALUE_CAP_SOL);
    assert.equal(LOWER_NATIVE_VALUE_CAP_SOL, ETH_SWAP_VALUE_CAP_SOL);
    assert.equal(LOWER_NATIVE_VALUE_CAP_SOL, BNB_SWAP_VALUE_CAP_SOL);
    // Claim unit caps are the send caps; swap native legs likewise.
    assert.equal(ETH_CLAIM_CAP_WEI, ETH_SEND_CAP_WEI);
    assert.equal(BNB_CLAIM_CAP_WEI, BNB_SEND_CAP_WEI);
    assert.equal(BTC_CLAIM_CAP_SATS, BTC_SEND_CAP_SATS);
    assert.equal(ETH_SWAP_ETH_CAP_WEI, ETH_SEND_CAP_WEI);
    assert.equal(BNB_SWAP_BNB_CAP_WEI, BNB_SEND_CAP_WEI);
    assert.equal(LOWER_GRAM_CLAIM_CAP_GRAM, TON_CLAIM_CAP_GRAM);
    assert.equal(LOWER_GRAM_CLAIM_FEE_BPS, TON_CLAIM_FEE_BPS);
    assert.equal(XCHAIN_MAX_SOL, MAINNET_SEND_CAP_SOL);
    assert.match(readFileSync(new URL("../../components/vela/coin-detail.tsx", import.meta.url), "utf8"), /xchainCapSol: XCHAIN_MAX_SOL/);
  });
});

describe("WHAT YOU CAN DO rows redirect to the same lever doors (Joe 2027-01-02)", () => {
  const rowsFor = (coin: CoinDetailCoin, practice = false) =>
    coinDetailCapsLedger({ coin, practice, ...caps }).map((row) => ({ row, door: coinDetailCapsRowDoor(row, coin, practice) }));
  it("BNB rows map Send/Claim to MOVE actions, Sell to sell, Buy/Swap to swap", () => {
    const byId = new Map(rowsFor(bnb).map(({ row, door }) => [row.id, door]));
    assert.deepEqual(byId.get("send"), { kind: "move", action: { kind: "send-bnb" }, ariaLabel: "Send BNB — BNB Chain address" });
    assert.equal(byId.get("claim")?.kind, "move");
    assert.deepEqual((byId.get("claim") as { action: unknown }).action, { kind: "send-by-link-bnb" });
    assert.equal(byId.get("sell")?.kind, "sell");
    assert.equal(byId.get("swap")?.kind, "swap");
  });
  it("BONK claim row reuses the MOVE send-by-link BONK door exactly", () => {
    const byId = new Map(rowsFor(bonk).map(({ row, door }) => [row.id, door]));
    assert.deepEqual((byId.get("claim") as { action: unknown }).action, { kind: "send-by-link", token: "BONK" });
  });
  it("SOL rows reuse send / send-by-link SOL / swap doors exactly", () => {
    const byId = new Map(rowsFor(sol).map(({ row, door }) => [row.id, door]));
    assert.deepEqual((byId.get("send") as { action: unknown }).action, { kind: "send" });
    assert.deepEqual((byId.get("claim") as { action: unknown }).action, { kind: "send-by-link", token: "SOL" });
    assert.equal(byId.get("swap")?.kind, "swap");
  });
  it("every clickable row's door is an enabled lever door for that coin (no new money path)", () => {
    for (const coin of [sol, usdc, bonk, eth, bnb, btc, gram, link, cake, ethUsdc, ethUsdt, bscUsdc, bscUsdt, doge]) {
      const doors = coinDetailDoors(coin, false);
      for (const { row, door } of rowsFor(coin)) {
        assert.ok(door, `${coin.symbol} ${row.id} row present but no door`);
        if (door.kind === "move") {
          const lever = doors.move.find((d) => JSON.stringify(d.action) === JSON.stringify(door.action));
          assert.ok(lever?.enabled, `${coin.symbol} ${row.id} action is not an enabled lever door`);
        } else {
          assert.equal(doors[door.kind].enabled, true, `${coin.symbol} ${row.id} trade door gated`);
        }
      }
    }
  });
  it("gated/copycat/decimals-null rows are absent, never clickable", () => {
    assert.deepEqual(rowsFor(fakeBnb), []);
    const bonkNull = rowsFor({ ...bonk, decimals: null } as CoinDetailCoin);
    assert.deepEqual(bonkNull.map(({ row }) => row.id), ["claim"]);
    assert.deepEqual((bonkNull[0]!.door as { action: unknown }).action, { kind: "send-by-link", token: "BONK" });
    // SOL decimals-null keeps only the claim row, and its door is the enabled claim door.
    const solNull = rowsFor({ ...sol, decimals: null } as CoinDetailCoin);
    assert.deepEqual(solNull.map(({ row }) => row.id), ["claim"]);
    assert.equal(solNull[0]!.door?.kind, "move");
  });
  it("Practice row never maps to a door (simulated only, no mainnet cap promised)", () => {
    for (const coin of [sol, bnb, eth]) {
      const rows = rowsFor(coin, true);
      assert.deepEqual(rows.map(({ row }) => row.id), ["practice"], coin.symbol);
      assert.equal(rows[0]!.door, null, coin.symbol);
    }
  });
});

describe("stat sheet copy is short and invents no freshness (Joe 2027-01-02)", () => {
  const coins = [
    { kind: "solana" as const, symbol: "SOL", networkName: "Solana", targetId: null, poolName: null, poolAddress: null },
    { kind: "other" as const, symbol: "BNB", networkName: "BNB Chain", targetId: "bsc.bnb", poolName: "WBNB / USDT", poolAddress: "0xabc" },
    { kind: "other" as const, symbol: "LINK", networkName: "Ethereum", targetId: "eth.link", poolName: null, poolAddress: null },
    { kind: "other" as const, symbol: "CAKE", networkName: "BNB Chain", targetId: "bsc.cake", poolName: null, poolAddress: null },
  ];
  it("meaning/source/dash stay one short line each, no updated-at claim", () => {
    for (const coin of coins) {
      for (const id of ["market-cap", "pool-liquidity", "volume-24h", "transactions-24h", "holders"] as const) {
        const x = coinDetailStatExplain(id, coin);
        assert.ok(x.meaning.length <= 130, `${coin.symbol} ${id} meaning ${x.meaning.length}: ${x.meaning}`);
        assert.ok(x.source.length <= 190, `${coin.symbol} ${id} source ${x.source.length}: ${x.source}`);
        assert.ok(x.dash.length <= 80, `${coin.symbol} ${id} dash: ${x.dash}`);
        assert.doesNotMatch(`${x.meaning} ${x.source} ${x.dash}`, /updated|just now|fresh|seconds ago/i, `${coin.symbol} ${id} fake freshness`);
        assert.match(x.dash, /[Dd]ash =/, `${coin.symbol} ${id} dash line`);
      }
    }
  });
});
