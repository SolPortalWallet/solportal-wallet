// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  claimLinkAllowed,
  coinDetailAbout,
  coinDetailDoors,
  coinDetailKey,
  coinDetailLeverFooter,
  coinDetailLeverKey,
  isBtcCoin,
  leverGripOffsetPx,
  leverSideAfterDrag,
  leverSideForTrackTap,
  parseCoinDetailLeverSide,
  coinDetailSmallPrint,
  coinDetailStats,
  coinDetailTradeRoute,
  coinDetailTxns,
  isSolCoin,
  txnBarSplit,
  type CoinDetailCoin,
} from "@/lib/vela/coin-detail";
import { USDC_MINT, WSOL_MINT } from "@/lib/vela/mainnet-swap";

const sol: CoinDetailCoin = { kind: "solana", mint: WSOL_MINT, symbol: "SOL", name: "Solana", decimals: 9, icon: null, priceUsd: 60, change24hPct: 1 };
const usdc: CoinDetailCoin = { kind: "solana", mint: USDC_MINT, symbol: "USDC", name: "USD Coin", decimals: 6, icon: null, priceUsd: 1, change24hPct: 0 };
// A copycat wearing SOL's symbol at another mint: identity is the mint.
const fakeSol: CoinDetailCoin = { kind: "solana", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v".replace("E", "F"), symbol: "SOL", name: "Solana", decimals: 9, icon: null, priceUsd: 60, change24hPct: 1 };
const meme: CoinDetailCoin = { kind: "solana", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", name: "Bonk", decimals: null, icon: null, priceUsd: null, change24hPct: null };
const btc: CoinDetailCoin = { kind: "other", targetId: "btc.btc", symbol: "BTC", name: "Bitcoin", networkName: "Bitcoin", icon: null, priceUsd: 90000, change24hPct: -1 };
const gram: CoinDetailCoin = { kind: "other", targetId: "ton.gram", symbol: "GRAM", name: "Gram", networkName: "TON", icon: null, priceUsd: 2, change24hPct: null };
const unlisted: CoinDetailCoin = { kind: "other", targetId: null, symbol: "XYZ", name: "Xyz", networkName: "Ethereum", icon: null, priceUsd: null, change24hPct: null };

describe("coin detail identity", () => {
  it("SOL is the exact wSOL mint, never the symbol", () => {
    assert.equal(isSolCoin(sol), true);
    assert.equal(isSolCoin(fakeSol), false);
    assert.equal(claimLinkAllowed(fakeSol), false);
  });
  it("Send by link only for exact SOL/USDC/BONK/PUMP mints, never symbol", () => {
    assert.equal(claimLinkAllowed(sol), true);
    assert.equal(claimLinkAllowed(usdc), true);
    // meme is the exact pinned BONK mint (claim #609), decimals unproven.
    assert.equal(claimLinkAllowed(meme), true);
    const fakeBonk: CoinDetailCoin = { ...meme, decimals: 5, mint: fakeSol.mint };
    assert.equal(claimLinkAllowed(fakeBonk), false, "copycat BONK symbol at another mint");
    const pump: CoinDetailCoin = { ...meme, decimals: 6, symbol: "PUMP", name: "Pump", mint: "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn" };
    assert.equal(claimLinkAllowed(pump), true, "exact pinned PUMP mint (claim #614)");
    const pumpSymbol: CoinDetailCoin = { ...pump, mint: fakeSol.mint };
    assert.equal(claimLinkAllowed(pumpSymbol), false, "copycat PUMP symbol at another mint");
    assert.equal(claimLinkAllowed(btc), false);
    assert.equal(claimLinkAllowed(gram), false);
  });
  it("keys separate coins and networks (race identity)", () => {
    assert.notEqual(coinDetailKey(sol), coinDetailKey(fakeSol));
    assert.notEqual(coinDetailKey(btc), coinDetailKey(gram));
  });
});

describe("coin detail Vault Lever doors", () => {
  const moveIds = (coin: CoinDetailCoin, practice: boolean) => coinDetailDoors(coin, practice).move.map((d) => [d.id, d.enabled]);
  it("SOL mainnet + Practice: Send, Receive, Send by link labeled, trade open, stake present", () => {
    for (const practice of [false, true]) {
      const d = coinDetailDoors(sol, practice);
      assert.deepEqual(moveIds(sol, practice), [["send", true], ["receive", true], ["send-by-link", true]]);
      assert.deepEqual(d.move.map((door) => door.label), ["Send", "Receive", "Send by link"]);
      assert.deepEqual(d.move.map((door) => door.action), [
        { kind: "send" },
        { kind: "receive", chain: "sol", coinId: sol.mint, symbol: "SOL", icon: sol.icon },
        { kind: "send-by-link", token: "SOL" },
      ]);
      assert.deepEqual([d.sell.enabled, d.swap.enabled, d.buy.enabled, d.stake?.enabled], [true, true, true, true]);
    }
  });
  it("USDC mainnet: PR1 real Send + Receive + Send by link preselecting USDC", () => {
    const d = coinDetailDoors(usdc, false);
    assert.deepEqual(moveIds(usdc, false), [["send", true], ["receive", true], ["send-by-link", true]]);
    assert.deepEqual(d.move[2]!.action, { kind: "send-by-link", token: "USDC" });
    assert.deepEqual(d.move[0]!.action, { kind: "send-spl", mint: USDC_MINT });
  });
  it("USDC Practice: simulated Send, Send by link honestly gated, no SOL demo wearing USDC words", () => {
    const d = coinDetailDoors(usdc, true);
    assert.deepEqual(moveIds(usdc, true), [["send", true], ["receive", true], ["send-by-link", false]]);
    assert.match(d.move[2]!.reason!, /practice SOL only/);
  });
  it("copycat SOL/USDC symbols get gated Send + Receive only — identity is the mint", () => {
    const fakeUsdc: CoinDetailCoin = { ...usdc, mint: fakeSol.mint };
    for (const coin of [fakeSol, fakeUsdc]) {
      assert.deepEqual(moveIds(coin, false), [["send", false], ["receive", true]]);
      assert.equal(claimLinkAllowed(coin), false);
    }
  });
  it("BONK exact mint: Send + Receive + Send by link preselecting BONK, both twins", () => {
    const bonk: CoinDetailCoin = { ...meme, decimals: 5 };
    for (const practice of [false, true]) {
      const d = coinDetailDoors(bonk, practice);
      assert.deepEqual(moveIds(bonk, practice), [["send", true], ["receive", true], ["send-by-link", true]], `practice=${practice}`);
      assert.deepEqual(d.move.map((door) => door.label), ["Send", "Receive", "Send by link"]);
      assert.deepEqual(d.move[0]!.action, { kind: "send-spl", mint: bonk.mint });
      assert.deepEqual(d.move[2]!.action, { kind: "send-by-link", token: "BONK" });
      assert.match(d.move[2]!.ariaLabel, practice ? /practice BONK by link/ : /BONK by link, private DM/);
      if (practice) assert.match(d.move[2]!.sublabel, /Practice/);
    }
  });
  it("PUMP exact mint: Send + Receive + Send by link preselecting PUMP, both twins", () => {
    const pump: CoinDetailCoin = { ...meme, decimals: 6, symbol: "PUMP", name: "Pump", mint: "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn" };
    for (const practice of [false, true]) {
      const d = coinDetailDoors(pump, practice);
      assert.deepEqual(moveIds(pump, practice), [["send", true], ["receive", true], ["send-by-link", true]], `practice=${practice}`);
      assert.deepEqual(d.move[0]!.action, { kind: "send-spl", mint: pump.mint });
      assert.deepEqual(d.move[2]!.action, { kind: "send-by-link", token: "PUMP" });
      assert.match(d.move[2]!.ariaLabel, practice ? /practice PUMP by link/ : /PUMP by link, private DM/);
      if (practice) assert.match(d.move[2]!.sublabel, /Practice/);
    }
    const unproven: CoinDetailCoin = { ...pump, decimals: null };
    assert.deepEqual(moveIds(unproven, false), [["send", false], ["receive", true], ["send-by-link", true]]);
  });
  it("BONK decimals unproven: Send gated, claim door still exact-mint open; copycat/gated coins get no claim door", () => {
    const d = coinDetailDoors(meme, false);
    assert.deepEqual(moveIds(meme, false), [["send", false], ["receive", true], ["send-by-link", true]]);
    assert.deepEqual([d.sell.enabled, d.swap.enabled, d.buy.enabled], [false, false, false]);
    assert.equal(d.stake, null);
    assert.match(d.swap.reason!, /Decimals/);
    const fakeBonk: CoinDetailCoin = { ...meme, decimals: 5, mint: fakeSol.mint };
    const gated: CoinDetailCoin = { ...meme, decimals: 6, symbol: "PUMP", name: "PUMP", mint: fakeSol.mint };
    for (const coin of [fakeBonk, gated]) {
      for (const practice of [false, true]) {
        assert.ok(!coinDetailDoors(coin, practice).move.some((door) => door.id === "send-by-link"), `${coin.symbol} practice=${practice}`);
      }
    }
  });
  it("companion natives + pinned registry coins (Ethereum stables, BNB Market 5) Send live; other ERC-20/BEP-20 gated", () => {
    const cases: Array<[Extract<CoinDetailCoin, { kind: "other" }>, string]> = [
      [btc, "btc"],
      [{ kind: "other", targetId: "eth.eth", symbol: "ETH", name: "Ether", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null }, "eth"],
      [{ kind: "other", targetId: "bsc.bnb", symbol: "BNB", name: "BNB", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null }, "bsc"],
      [{ kind: "other", targetId: "eth.usdc", symbol: "USDC", name: "USD Coin on Ethereum", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null }, "eth"],
      [{ kind: "other", targetId: "eth.usdt", symbol: "USDT", name: "Tether USD on Ethereum", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null }, "eth"],
      [{ kind: "other", targetId: "bsc.usdc", symbol: "USDC", name: "USD Coin on BNB Chain", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null }, "bsc"],
      [{ kind: "other", targetId: "bsc.usdt", symbol: "USDT", name: "Tether USD on BNB Chain", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null }, "bsc"],
      [{ kind: "other", targetId: "bsc.aster", symbol: "ASTER", name: "Aster on BNB Chain", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null }, "bsc"],
      [{ kind: "other", targetId: "bsc.cake", symbol: "CAKE", name: "PancakeSwap on BNB Chain", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null }, "bsc"],
      [{ kind: "other", targetId: "bsc.twt", symbol: "TWT", name: "Trust Wallet Token on BNB Chain", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null }, "bsc"],
    ];
    for (const [coin, chain] of cases) {
      const d = coinDetailDoors(coin, false);
      // PR3-PR6 + BNB Market 5: exact natives + pinned registry coins Send live.
      const live = true;
      assert.deepEqual(moveIds(coin, false),
        coin.targetId === "eth.eth" || coin.targetId === "bsc.bnb" || coin.targetId === "btc.btc" ? [["send", true], ["receive", true], ["send-by-link", true]] : [["send", live], ["receive", true]], coin.symbol);
      if (coin.targetId === "eth.eth") assert.deepEqual(d.move[2]!.action, { kind: "send-by-link-eth" });
      if (coin.targetId === "bsc.bnb") assert.deepEqual(d.move[2]!.action, { kind: "send-by-link-bnb" });
      if (coin.targetId === "btc.btc") assert.deepEqual(d.move[2]!.action, { kind: "send-by-link-btc" });
      assert.deepEqual(d.move[0]!.action,
        coin.targetId === "eth.eth" ? { kind: "send-eth" }
        : coin.targetId === "eth.usdc" || coin.targetId === "eth.usdt" ? { kind: "send-erc20", assetId: coin.targetId }
        : coin.targetId === "bsc.bnb" ? { kind: "send-bnb" }
        : coin.targetId?.startsWith("bsc.") && coin.targetId !== "bsc.bnb" ? { kind: "send-bep20", assetId: coin.targetId }
        : { kind: "send-btc" });
      if (live) assert.equal(d.move[0]!.reason, null);
      assert.deepEqual(d.move[1]!.action, { kind: "receive", chain, coinId: coin.targetId, symbol: coin.symbol, icon: null });
      assert.match(d.move[1]!.ariaLabel, new RegExp(coin.networkName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.deepEqual(
        [d.sell.enabled, d.swap.enabled, d.buy.enabled],
        coin.targetId === "btc.btc" || coin.targetId === "eth.eth" || coin.targetId === "bsc.bnb" ? [true, true, true]
        : coin.targetId?.startsWith("bsc.") ? [true, true, true] // BNB Market 5: TRADE open BNB <-> coin on PancakeSwap
        : [false, true, false], // Ethereum stables: Sell/Buy gated with reason, Swap forward only
        coin.symbol,
      );
    }
  });
  it("copycat/other ERC-20/BEP-20 stays gated Send (exact pinned ids only)", () => {
    for (const targetId of ["bsc.dai", "bsc.usdt-copycat", null]) {
      const coin: CoinDetailCoin = { kind: "other", targetId, symbol: "USDT", name: "Tether USD", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null };
      const d = coinDetailDoors(coin, false);
      assert.deepEqual(d.move[0]!.action, { kind: "send-gated" }, String(targetId));
      assert.equal(d.move[0]!.enabled, false);
      assert.match(d.move[0]!.reason!, /only BNB and the pinned USDT, USDC, ASTER, CAKE and TWT contracts/);
    }
    for (const targetId of ["eth.dai", "eth.usdc-copycat", null]) {
      const coin: CoinDetailCoin = { kind: "other", targetId, symbol: "USDC", name: "USD Coin", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null };
      const d = coinDetailDoors(coin, false);
      assert.deepEqual(d.move[0]!.action, { kind: "send-gated" }, String(targetId));
      assert.equal(d.move[0]!.enabled, false);
      assert.match(d.move[0]!.reason!, /only pinned coins/);
    }
    // Practice twins: pinned Ethereum stables simulated-live, simulated Receive open.
    const usdc: CoinDetailCoin = { kind: "other", targetId: "eth.usdc", symbol: "USDC", name: "USD Coin on Ethereum", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null };
    assert.deepEqual(moveIds(usdc, true), [["send", true], ["receive", true]]);
    assert.deepEqual(coinDetailDoors(usdc, true).move[0]!.action, { kind: "send-erc20", assetId: "eth.usdc" });
  });
  it("companion Practice Receive opens simulated QR detail, never the simulated Solana address", () => {
    const d = coinDetailDoors(btc, true);
    assert.deepEqual(moveIds(btc, true), [["send", true], ["receive", true], ["send-by-link", true]]);
    assert.deepEqual(d.move[0]!.action, { kind: "send-btc" });
  });
  it("GRAM: web Send + TON Receive + Send by link in Telegram words, both twins", () => {
    const mainnet = coinDetailDoors(gram, false);
    assert.deepEqual(moveIds(gram, false), [["send", true], ["receive", true], ["send-by-link", true]]);
    assert.deepEqual(mainnet.move.map((door) => door.action), [
      { kind: "send-gram" },
      { kind: "receive", chain: "ton", coinId: gram.targetId, symbol: "GRAM", icon: gram.icon },
      { kind: "send-by-link-gram" },
    ]);
    assert.match(mainnet.move[2]!.ariaLabel, /in Telegram/);
    assert.equal(mainnet.move[0]!.reason, null);
    assert.deepEqual(moveIds(gram, true), [["send", true], ["receive", true], ["send-by-link", true]]);
    assert.match(coinDetailSmallPrint({ coin: gram, practice: false, swapCapSol: 2, xchainCapSol: 1, claimCapSol: 0.5 }), /Send by link:.*Telegram.*Claim GRAM/);
  });
  it("unlisted other-chain coin: Send + Receive gated with reasons, Swap gated too", () => {
    const d = coinDetailDoors(unlisted, false);
    assert.deepEqual(moveIds(unlisted, false), [["send", false], ["receive", false]]);
    assert.match(d.move[1]!.reason!, /isn't offered/);
    assert.equal(d.swap.enabled, false);
  });
  it("exact BTC only: copycat BTC symbol gets no Sell/Buy/Send doors", () => {
    const fakeBtc: CoinDetailCoin = { kind: "other", targetId: "eth.btc", symbol: "BTC", name: "Bitcoin", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null };
    assert.equal(isBtcCoin(btc), true);
    assert.equal(isBtcCoin(fakeBtc), false);
    const d = coinDetailDoors(fakeBtc, false);
    assert.deepEqual([d.sell.enabled, d.buy.enabled], [false, false]);
    // PR0 gated Send shows-and-explains; it never opens a real send.
    assert.deepEqual(d.move.filter((door) => door.id === "send").map((door) => [door.enabled, door.action]), [[false, { kind: "send-gated" }]]);
    const noTarget: CoinDetailCoin = { ...fakeBtc, targetId: null };
    assert.equal(isBtcCoin(noTarget), false);
    assert.deepEqual([coinDetailDoors(noTarget, false).sell.enabled, coinDetailDoors(noTarget, false).buy.enabled], [false, false]);
  });
  it("exact ETH/BNB/GRAM trade route both twins; GRAM direction is ton_to_sol", () => {
    const eth: CoinDetailCoin = { kind: "other", targetId: "eth.eth", symbol: "ETH", name: "Ether", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null };
    const bnb: CoinDetailCoin = { kind: "other", targetId: "bsc.bnb", symbol: "BNB", name: "BNB", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null };
    const gramTon: CoinDetailCoin = { ...gram, targetId: "ton.ton" };
    assert.deepEqual(coinDetailTradeRoute(eth), { targetId: "eth.eth", sellDirection: "other_to_sol" });
    assert.deepEqual(coinDetailTradeRoute(bnb), { targetId: "bsc.bnb", sellDirection: "other_to_sol" });
    assert.deepEqual(coinDetailTradeRoute(gram), { targetId: "ton.gram", sellDirection: "ton_to_sol" });
    assert.deepEqual(coinDetailTradeRoute(gramTon), { targetId: "ton.ton", sellDirection: "ton_to_sol" });
    for (const coin of [eth, bnb, gram, gramTon]) {
      for (const practice of [false, true]) {
        const d = coinDetailDoors(coin, practice);
        assert.deepEqual([d.sell.enabled, d.swap.enabled, d.buy.enabled], [true, true, true], `${coin.symbol} practice=${practice}`);
      }
    }
  });
  it("copycats and ETH/BSC stables get no trade route and stay gated", () => {
    const gated: CoinDetailCoin[] = [
      { kind: "other", targetId: "bsc.eth", symbol: "ETH", name: "Ether", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null },
      { kind: "other", targetId: null, symbol: "BNB", name: "BNB", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null },
      { kind: "other", targetId: "ton.jetton", symbol: "GRAM", name: "Gram", networkName: "TON", icon: null, priceUsd: 1, change24hPct: null },
      { kind: "other", targetId: "ETH.ETH", symbol: "ETH", name: "Ether", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null },
      { kind: "other", targetId: "eth.usdc", symbol: "USDC", name: "USD Coin on Ethereum", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null },
      { kind: "other", targetId: "eth.usdt", symbol: "USDT", name: "Tether USD on Ethereum", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null },
    ];
    // BSC stables: no SOL trade route, but PancakeSwap BNB doors open.
    for (const targetId of ["bsc.usdc", "bsc.usdt"]) {
      const coin: CoinDetailCoin = { kind: "other", targetId, symbol: "USDC", name: "USD Coin on BNB Chain", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null };
      assert.equal(coinDetailTradeRoute(coin), null, targetId);
      const d = coinDetailDoors(coin, false);
      assert.deepEqual([d.sell.enabled, d.swap.enabled, d.buy.enabled], [true, true, true], targetId);
    }
    for (const coin of gated) {
      assert.equal(coinDetailTradeRoute(coin), null, String(coin.kind === "other" && coin.targetId));
      for (const practice of [false, true]) {
        const d = coinDetailDoors(coin, practice);
        assert.deepEqual([d.sell.enabled, d.buy.enabled], [false, false], `${coin.symbol} practice=${practice}`);
      }
    }
  });
  it("lever drag: snap past threshold, spring back short, grip clamped, track tap halves", () => {
    assert.equal(leverSideAfterDrag("move", 80), "trade");
    assert.equal(leverSideAfterDrag("move", 20), "move");
    assert.equal(leverSideAfterDrag("trade", -80), "move");
    assert.equal(leverSideAfterDrag("trade", -20), "trade");
    assert.equal(leverSideAfterDrag("move", Number.NaN), "move");
    assert.equal(leverGripOffsetPx("move", 500, 360), 360 * 0.76 - 64);
    assert.equal(leverGripOffsetPx("move", -50, 360), 0);
    assert.equal(leverGripOffsetPx("trade", -500, 360), -(360 * 0.76 - 64));
    assert.equal(leverGripOffsetPx("trade", 50, 360), 0);
    assert.equal(leverSideForTrackTap(40, 360), "move");
    assert.equal(leverSideForTrackTap(320, 360), "trade");
    assert.equal(leverSideForTrackTap(10, 0), null);
  });
  it("lever memory: first visit MOVE, junk MOVE, exact-identity keys", () => {
    assert.equal(parseCoinDetailLeverSide(null), "move");
    assert.equal(parseCoinDetailLeverSide(undefined), "move");
    assert.equal(parseCoinDetailLeverSide("junk"), "move");
    assert.equal(parseCoinDetailLeverSide("trade"), "trade");
    assert.equal(parseCoinDetailLeverSide("move"), "move");
    assert.notEqual(coinDetailLeverKey(sol), coinDetailLeverKey(fakeSol));
    assert.match(coinDetailLeverKey(sol), new RegExp(WSOL_MINT));
  });
});

describe("coin detail small print", () => {
  const caps = { swapCapSol: 2, xchainCapSol: 1, claimCapSol: 0.5 };
  it("cross-chain names beta, live quote, cap, delivery unproven", () => {
    const text = coinDetailSmallPrint({ coin: btc, practice: false, ...caps });
    assert.match(text, /cross-chain beta via Instaswap/);
    assert.match(text, /1 SOL cap/);
    assert.match(text, /delivery is not proven/);
  });
  it("ETH/BNB Sell small print names external deposit, never sell-from-balance", () => {
    const eth: CoinDetailCoin = { kind: "other", targetId: "eth.eth", symbol: "ETH", name: "Ether", networkName: "Ethereum", icon: null, priceUsd: 1, change24hPct: null };
    const bnb: CoinDetailCoin = { kind: "other", targetId: "bsc.bnb", symbol: "BNB", name: "BNB", networkName: "BNB Chain", icon: null, priceUsd: 1, change24hPct: null };
    for (const [coin, network] of [[eth, "Ethereum"], [bnb, "BNB Chain"]] as const) {
      const text = coinDetailSmallPrint({ coin, practice: false, ...caps });
      assert.match(text, new RegExp(`Sell: ${coin.symbol} → SOL by external deposit`));
      assert.match(text, /from another wallet to a one-time deposit address/);
      assert.match(text, new RegExp(`SolPortal signs nothing on ${network}`));
      assert.match(text, /delivery is not proven or guaranteed, start small/);
      assert.match(text, new RegExp(`Buy and Swap: SOL → ${coin.symbol}`));
      assert.doesNotMatch(text, /No fake native Buy\/Sell/);
    }
  });
  it("GRAM Sell small print names its own cap, not external deposit", () => {
    const text = coinDetailSmallPrint({ coin: gram, practice: false, ...caps });
    assert.match(text, /Sell: GRAM → SOL cross-chain beta via Instaswap, beta cap 75 GRAM/);
    assert.match(text, /delivery not proven or guaranteed, start small/);
    assert.match(text, /Buy and Swap: SOL → GRAM/);
    assert.doesNotMatch(text, /external deposit|signs nothing/);
  });
  it("SOL names claim cap/fee, swap cap/fee, Coinbase", () => {
    const text = coinDetailSmallPrint({ coin: sol, practice: false, ...caps });
    assert.match(text, /0\.5 SOL beta cap, 0\.5% fee on top, private DM only/);
    assert.match(text, /beta cap 2 SOL/);
    assert.match(text, /0\.85% fee/);
    assert.match(text, /Coinbase/);
  });
  it("BONK/PUMP small print names claim caps/fee; other Solana coins name SOL/USDC/BONK/PUMP only", () => {
    const bonk: CoinDetailCoin = { ...meme, decimals: 5 };
    const text = coinDetailSmallPrint({ coin: bonk, practice: false, ...caps });
    assert.match(text, /Send by link: seal BONK in a DM claim link/);
    assert.match(text, /1,500,000 BONK/);
    assert.match(text, /0\.5 SOL/);
    assert.match(text, /0\.5% fee on top/);
    assert.match(text, /private DM only/);
    const pump: CoinDetailCoin = { ...meme, decimals: 6, symbol: "PUMP", name: "Pump", mint: "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn" };
    const pumpText = coinDetailSmallPrint({ coin: pump, practice: false, ...caps });
    assert.match(pumpText, /Send by link: seal PUMP in a DM claim link/);
    assert.match(pumpText, /7,500 PUMP/);
    assert.match(pumpText, /0\.5% fee on top/);
    const other = coinDetailSmallPrint({ coin: fakeSol, practice: false, ...caps });
    assert.match(other, /claim links send SOL, USDC, BONK or PUMP only/);
    assert.doesNotMatch(other, /SOL or USDC only/);
  });
  it("Practice names no mainnet doors", () => {
    const text = coinDetailSmallPrint({ coin: sol, practice: true, ...caps });
    assert.match(text, /PRACTICE/);
    assert.match(text, /No Coinbase, no mainnet claim link/);
  });
});

describe("coin detail stats and transactions (real fields only)", () => {
  it("missing, zero, negative and NaN stats dash, never sample numbers", () => {
    const stats = coinDetailStats({ kind: "solana", marketCapUsd: null, poolLiquidityUsd: 0, volume24hUsd: -5, holderCount: Number.NaN });
    assert.deepEqual(stats.map((s) => s.value), [null, null, null, null]);
    assert.deepEqual(stats.map((s) => s.label), ["Market cap", "Pool liquidity", "Volume 24h", "Holders"]);
  });
  it("real stats pass through", () => {
    const stats = coinDetailStats({ kind: "solana", marketCapUsd: 10, poolLiquidityUsd: 20, volume24hUsd: 30, holderCount: 40 });
    assert.deepEqual(stats.map((s) => s.value), [10, 20, 30, 40]);
  });
  it("sample trades win and stay labelled sample", () => {
    const t = coinDetailTxns({ sample: { buys: 3, sells: 1, buyUsd: 30, sellUsd: 10 }, poolBuys24h: 99, poolSells24h: 99, feedTxns24h: 99 });
    assert.deepEqual([t.buys, t.sells, t.sample], [3, 1, true]);
  });
  it("feed total never invents a buy/sell split", () => {
    const t = coinDetailTxns({ sample: null, poolBuys24h: null, poolSells24h: null, feedTxns24h: 1234 });
    assert.deepEqual([t.buys, t.sells, t.total24h], [null, null, 1234]);
    assert.equal(txnBarSplit(t.buys, t.sells), null);
  });
  it("bar split needs both sides and a nonzero total", () => {
    assert.equal(txnBarSplit(3, 1), 0.75);
    assert.equal(txnBarSplit(0, 0), null);
    assert.equal(txnBarSplit(null, 1), null);
  });
  it("about text only for known coins", () => {
    assert.match(coinDetailAbout(sol)!, /Solana/);
    assert.equal(coinDetailAbout(meme), null);
    assert.equal(coinDetailAbout(fakeSol), null);
  });
});

describe("coin detail lever footer (exactly one line per coin class)", () => {
  const other = (targetId: string | null, symbol: string, networkName: string): CoinDetailCoin => ({
    kind: "other", targetId, symbol, name: symbol, networkName, icon: null, priceUsd: null, change24hPct: null,
  });
  const count = (text: string, needle: string) => text.split(needle).length - 1;
  const BNB_LINE = "Swap with BNB on PancakeSwap, or slide the lever for Send and Receive. This page opens on MOVE.";

  it("ETH five: Uniswap ETH line + generic line, each once, never gated copy", () => {
    for (const [id, symbol] of [["eth.link", "LINK"], ["eth.uni", "UNI"], ["eth.pepe", "PEPE"], ["eth.aave", "AAVE"], ["eth.shib", "SHIB"]] as const) {
      for (const side of ["move", "trade"] as const) {
        const footer = coinDetailLeverFooter(other(id, symbol, "Ethereum"), side, "Send · Receive");
        assert.equal(count(footer, `Buy and Sell swap ${symbol} with ETH on Uniswap — never SOL.`), 1, `${id} ${side}`);
        assert.equal(count(footer, "Slide the lever"), 1, id);
        assert.doesNotMatch(footer, /swap coming|BNB/, id);
      }
    }
  });

  it("BNB five: the BNB line once, never the ETH line or the generic line", () => {
    for (const [id, symbol] of [["bsc.usdt", "USDT"], ["bsc.usdc", "USDC"], ["bsc.aster", "ASTER"], ["bsc.cake", "CAKE"], ["bsc.twt", "TWT"]] as const) {
      for (const side of ["move", "trade"] as const) {
        const footer = coinDetailLeverFooter(other(id, symbol, "BNB Chain"), side, "Send · Receive");
        assert.equal(footer, BNB_LINE, `${id} ${side}`);
        assert.equal(count(footer, "PancakeSwap"), 1, id);
        assert.doesNotMatch(footer, /ETH swap|Slide the lever/, id);
      }
    }
  });

  it("generic/other coins: the generic line once, never a gated line or a duplicate", () => {
    const generic: CoinDetailCoin[] = [
      sol, usdc, meme, btc, gram, unlisted,
      other("eth.eth", "ETH", "Ethereum"),
      other("bsc.bnb", "BNB", "BNB Chain"),
      other("eth.usdc", "USDC", "Ethereum"),
      other("eth.pepe-copycat", "PEPE", "Ethereum"),
      other("bsc.aster-copycat", "ASTER", "BNB Chain"),
    ];
    for (const coin of generic) {
      const move = coinDetailLeverFooter(coin, "move", "Send · Receive");
      assert.equal(move, "Slide the lever or tap TRADE for Sell · Swap · Buy. Each coin remembers your last side.", coin.symbol);
      assert.equal(count(move, "Slide the lever"), 1, coin.symbol);
      const trade = coinDetailLeverFooter(coin, "trade", "Send · Receive");
      assert.equal(trade, `Slide the lever or tap MOVE ${coin.symbol} for Send · Receive. Each coin remembers your last side.`, coin.symbol);
      assert.equal(count(trade, "Slide the lever"), 1, coin.symbol);
      assert.doesNotMatch(move + trade, /swap coming/, coin.symbol);
    }
  });

  it("component renders the footer exactly once (no paired ternaries left by a union)", () => {
    const detail = readFileSync(new URL("../../components/vela/coin-detail.tsx", import.meta.url), "utf8");
    assert.equal(count(detail, "coinDetailLeverFooter(coin,"), 1, "one footer call site");
    assert.doesNotMatch(detail, /ETH swap coming — Send and Receive on Ethereum work today/);
    assert.doesNotMatch(detail, /BNB swap coming — Send and Receive on BNB Chain work today/);
  });
});
