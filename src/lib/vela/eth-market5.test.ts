// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * ETH Market 5 (Joe 2027-01-01): LINK/UNI/PEPE/AAVE/SHIB, no cbBTC.
 * Home detection first, exact chainId-1 contracts, picker/send/receive
 * dual caps, fresh two-source price refuse, Practice simulated,
 * Market Buy/Sell gated (no proven cross-chain route).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  ERC20_GAS_LIMIT, ERC20_SEND_ASSETS, bytesHex, checkErc20SendCap,
  erc20AssetByContract, erc20BalanceOfCalldata, erc20EthCallOk, erc20SendAsset,
  erc20TransferCalldata, ethTxRaw, parseErc20RawTx, type EthTxFields,
} from "@/lib/vela/eth-send";
import { signErc20TransferFromPhrase } from "@/lib/vela/mainnet-multichain";
import {
  OTHER_ECOSYSTEM_COINS, SEND_VISIBLE_OTHER_ECOSYSTEM_COINS,
  isEthMarketGatedCoinId, isPinnedOtherEcosystemRow, isXchainBuyableRegistryCoinId,
  otherEcosystemCoin, otherEcosystemGasWarning,
} from "@/lib/vela/other-ecosystem-registry";
import { mainnetPortfolio } from "@/lib/vela/mainnet-portfolio";
import { coinDetailDoors, coinDetailSmallPrint, type CoinDetailCoin } from "@/lib/vela/coin-detail";
import { filterSwappable, isBigWatchItem, pinnedOtherEcosystemCoins, watchItemForCoin, xchainDestinationForCoin, type MarketCoin } from "@/lib/vela/market-coins";
import { indexInstaswap } from "@/lib/vela/instaswap-match";
import { resolveXchainTo, targetsOnChain } from "@/lib/vela/xchain-targets";
import { applyPracticeXchainCredit } from "@/lib/vela/xchain-practice";
import { sendCapRow } from "@/lib/vela/send-contract";
import {
  ETH_SEND_PRICE_ASSET_IDS, ethSendPriceStateForTests, isEthSendPriceAssetId,
  loadEthSendPrices, resetEthSendPriceStateForTests,
} from "@/lib/vela/eth-send-price.server";

const NOW = 1_800_000_000_000;
const DEST = "0x3535353535353535353535353535353535353535";
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FROM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const ETH_PRICES = [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 50.5, atMs: NOW }] as const;

const FIVE = [
  { id: "eth.link", symbol: "LINK", contract: "0x514910771AF9Ca656af840dff83E8264EcF986CA", unitCap: 15 },
  { id: "eth.uni", symbol: "UNI", contract: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", unitCap: 25 },
  { id: "eth.pepe", symbol: "PEPE", contract: "0x6982508145454Ce325dDbE47a25d4ec3d2311933", unitCap: 30_000_000 },
  { id: "eth.aave", symbol: "AAVE", contract: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9", unitCap: 1.5 },
  { id: "eth.shib", symbol: "SHIB", contract: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", unitCap: 30_000_000 },
] as const;

describe("ETH Market 5 registry identity", () => {
  it("pins exact chainId-1 contracts, 18 decimals, no cbBTC, signer cannot drift", () => {
    for (const want of FIVE) {
      const coin = otherEcosystemCoin(want.id)!;
      assert.equal(coin.contract, want.contract, want.id);
      assert.equal(coin.chainId, 1);
      assert.equal(coin.chain, "eth");
      assert.equal(coin.decimals, 18);
      assert.equal(coin.unitCap, want.unitCap);
      assert.equal(coin.priceMint, null, "no invented Solana price mint");
      const asset = erc20SendAsset(want.id)!;
      assert.equal(asset.contract, want.contract);
      assert.equal(asset.decimals, 18);
      assert.equal(asset.capUnits, BigInt(Math.round(want.unitCap * 1e6)) * 10n ** 12n, `${want.id} cap units`);
      assert.equal(isPinnedOtherEcosystemRow("eth", want.contract.toLowerCase(), want.id), true);
      assert.equal(isPinnedOtherEcosystemRow("bsc", want.contract, want.id), false, "wrong chain refused");
      assert.equal(isPinnedOtherEcosystemRow("eth", "0x1111111111111111111111111111111111111111", want.id), false, "copycat refused");
      assert.equal(erc20AssetByContract(want.contract)?.id, want.id);
    }
    assert.ok(!OTHER_ECOSYSTEM_COINS.some((c) => (c.symbol as string) === "cbBTC"), "no cbBTC in this batch");
    assert.equal(erc20SendAsset("eth.cbbtc"), null);
    assert.deepEqual(ERC20_SEND_ASSETS.map((a) => a.id),
      OTHER_ECOSYSTEM_COINS.filter((c) => c.chain === "eth").map((c) => c.id));
    const row = sendCapRow("ethereum.erc20")!;
    assert.equal(row.enabled, true);
    assert.equal(row.valueCapSol, 1);
    assert.deepEqual(SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.map((c) => c.id),
      OTHER_ECOSYSTEM_COINS.map((c) => c.id), "picker send rows: every registry coin (ETH + BNB Market 5)");
  });

  it("Market Buy/Sell gated: not xchain-buyable anywhere", () => {
    for (const want of FIVE) {
      assert.equal(isEthMarketGatedCoinId(want.id), true);
      assert.equal(isXchainBuyableRegistryCoinId(want.id), false);
      assert.equal(resolveXchainTo(want.id, null), null, "server quote gate refuses");
      assert.equal(resolveXchainTo(want.id, new Set([want.id])), null, "even if Instaswap lists it");
    }
    assert.deepEqual(targetsOnChain("eth").map((t) => t.id), ["eth.eth", "eth.usdc", "eth.usdt"], "no swap chips");
    const credit = applyPracticeXchainCredit({ sol: 10, chainHoldings: {}, appliedIds: [] }, {
      id: "practice-eth5-1", amountSol: "1",
      target: { id: "eth.pepe", chain: "eth", symbol: "PEPE", name: "Pepe on Ethereum" },
      estimatedOut: 1, estimatedOutUsd: 60, toPracticeAddress: true,
    });
    assert.equal(credit.outcome, "refused", "Practice buy credit refused too");
    assert.match(otherEcosystemGasWarning("eth.link"), /15 LINK/);
    assert.match(otherEcosystemGasWarning("eth.link"), /isn't offered yet/);
  });
});

describe("ETH Market 5 dual cap + fresh price refuse", () => {
  // Token price sized so the unit ceiling is ~0.5 SOL of value.
  const capFor = (id: string) => {
    const asset = erc20SendAsset(id)!;
    const unitCap = otherEcosystemCoin(id)!.unitCap;
    const solPerUnit = 0.5 / unitCap;
    return {
      asset, amountUnits: asset.capUnits, maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 100_000_000n, gasLimit: ERC20_GAS_LIMIT,
      tokenPrices: [{ solPerUnit, atMs: NOW }, { solPerUnit: solPerUnit * 1.01, atMs: NOW }] as const,
      ethPrices: ETH_PRICES, nowMs: NOW,
    };
  };
  it("unit ceiling passes, ceiling+1 refuses with the coin's own cap words", () => {
    for (const want of FIVE) {
      const base = capFor(want.id);
      assert.equal(checkErc20SendCap(base).ok, true, want.id);
      const over = checkErc20SendCap({ ...base, amountUnits: base.asset.capUnits + 1n });
      assert.equal(over.ok, false, want.id);
      if (!over.ok) assert.match(over.reason, new RegExp(`${base.asset.capLabel.replace(",", ",")} ${want.symbol}`));
      assert.throws(() => erc20TransferCalldata(DEST, base.asset.capUnits + 1n, base.asset), /Beta cap/);
      assert.equal(erc20TransferCalldata(DEST, base.asset.capUnits, base.asset).length, 68);
    }
  });
  it("value cap incl. gas maximum refuses under the unit ceiling; stale/divergent/unpriced refuse", () => {
    const base = capFor("eth.link");
    const rich = [{ solPerUnit: 0.1, atMs: NOW }, { solPerUnit: 0.1, atMs: NOW }] as const; // 15 LINK = 1.5 SOL
    assert.equal(checkErc20SendCap({ ...base, tokenPrices: rich }).ok, false);
    assert.equal(checkErc20SendCap({ ...base, tokenPrices: [null, base.tokenPrices[1]] }).ok, false);
    assert.equal(checkErc20SendCap({ ...base, tokenPrices: [{ solPerUnit: base.tokenPrices[0].solPerUnit, atMs: NOW - 120_001 }, base.tokenPrices[1]] }).ok, false, "stale");
    assert.equal(checkErc20SendCap({ ...base, tokenPrices: [base.tokenPrices[0], { solPerUnit: base.tokenPrices[0].solPerUnit * 2, atMs: NOW }] }).ok, false, "divergent");
    assert.equal(checkErc20SendCap({ ...base, ethPrices: [null, ETH_PRICES[1]] }).ok, false, "gas leg unpriced");
    assert.equal(checkErc20SendCap({ ...base, gasLimit: 21_000n }).ok, false);
  });
  it("signer signs exact pinned transfer; copycat id / over-cap / unpriced refuse", () => {
    const link = erc20SendAsset("eth.link")!;
    const args = {
      assetId: "eth.link" as const, destination: DEST, amountUnits: 10n ** 18n, nonce: 0n,
      maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n,
      expectedFrom: FROM,
      tokenPrices: [{ solPerUnit: 0.05, atMs: NOW }, { solPerUnit: 0.0505, atMs: NOW }] as const,
      ethPrices: ETH_PRICES, nowMs: NOW, expiresAtMs: NOW + 60_000,
    };
    const signed = signErc20TransferFromPhrase(PHRASE, args);
    assert.equal(signed.contract, link.contract);
    assert.deepEqual(parseErc20RawTx(signed.rawTx),
      { assetId: "eth.link", contract: link.contract, destination: DEST, amountUnits: 10n ** 18n });
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...args, amountUnits: link.capUnits + 1n }), /15 LINK/);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...args, tokenPrices: [null, null] }), /price/i);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE,
      { ...args, assetId: "eth.cbbtc" as typeof args.assetId }), /Only pinned coins/);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...args, destination: link.contract }), /contract itself/);
  });
  it("relay + eth_call guards bind per-coin caps and exact contracts", () => {
    const pepe = erc20SendAsset("eth.pepe")!;
    const tx: EthTxFields = {
      chainId: 1n, nonce: 0n, maxPriorityFeePerGas: 100_000_000n, maxFeePerGas: 2_000_000_000n,
      gasLimit: ERC20_GAS_LIMIT, to: pepe.contract, value: 0n,
      data: erc20TransferCalldata(DEST, pepe.capUnits, pepe), accessList: [],
    };
    const rawHex = (patch: Partial<EthTxFields>) => bytesHex(ethTxRaw({ ...tx, ...patch }, 0, 12345n, 6789n));
    assert.equal(parseErc20RawTx(rawHex({}))?.assetId, "eth.pepe", "30M PEPE relays under its own cap");
    const over = Uint8Array.from(tx.data);
    over.set(Buffer.from((pepe.capUnits + 1n).toString(16).padStart(64, "0"), "hex"), 36);
    assert.equal(parseErc20RawTx(rawHex({ data: over })), null, "cap+1 never relays");
    assert.equal(parseErc20RawTx(rawHex({ chainId: 56n })), null);
    assert.equal(parseErc20RawTx(rawHex({ to: "0x1111111111111111111111111111111111111111" })), null, "copycat contract");
    assert.equal(erc20EthCallOk({ to: pepe.contract, data: erc20BalanceOfCalldata(FROM) }), true);
    assert.equal(erc20EthCallOk({ from: FROM, to: pepe.contract, data: bytesHex(tx.data), value: "0x0" }), true);
    assert.equal(erc20EthCallOk({ from: FROM, to: pepe.contract, data: bytesHex(over), value: "0x0" }), false);
  });
});

describe("ETH Market 5 Home / Market / doors", () => {
  it("held coin shows on Home with amount, honest dash, partial total named", () => {
    const held = mainnetPortfolio({
      solLamports: 1_000_000_000, sol: { priceUsd: 60, icon: null, change24hPct: null },
      tokens: [], meta: {},
      otherTokens: FIVE.map((c) => ({ id: c.id, amount: c.id === "eth.link" ? 2.5 : 0, quote: null })),
    });
    const row = held.rows.find((r) => r.xchain === "eth.link")!;
    assert.equal(row.amount, 2.5);
    assert.equal(row.usd, null, "unpriced never fake $0");
    assert.equal(row.name, "Chainlink on Ethereum");
    assert.ok(held.unpricedHeld.includes("Chainlink on Ethereum"), "partial total names it");
    assert.equal(held.totalUsd, 60);
    assert.ok(!held.rows.some((r) => r.xchain === "eth.pepe"), "known zero hides");
  });

  it("Market rows list exact-contract only; destination never routes to swap", () => {
    const empty = indexInstaswap([]);
    const pinned = pinnedOtherEcosystemCoins(empty, "eth");
    assert.deepEqual(pinned.map((c) => c.xchainTarget), FIVE.map((c) => c.id),
      "five list even with no Instaswap hit; buyable stables still need the index");
    assert.ok(pinned.every((c) => c.priceUsd === null), "no index hit = price dash, never invented");
    const coin = (address: string): MarketCoin => ({
      id: `eth:${address}`, network: "eth", address, symbol: "PEPE", name: "Pepe", image: null, decimals: 18,
      verified: false, priceUsd: 0.000004, change1hPct: null, change24hPct: 0, volume1hUsd: null, volume24hUsd: 1,
      marketCapUsd: null, txns1h: null, txns24h: null, xchainTarget: null, native: false, rank: 0,
    });
    const pepe = otherEcosystemCoin("eth.pepe")!;
    const index = indexInstaswap([{ id: "eth.pepe", network: "eth", networkName: "Ethereum", symbol: "PEPE", name: "Pepe", contract: pepe.contract.toLowerCase(), decimals: 18, native: false, usdPrice: 0.000004 }]);
    const listed = filterSwappable([coin(pepe.contract)], index);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.xchainTarget, "eth.pepe");
    assert.equal(xchainDestinationForCoin(listed[0]!), null, "gated coin is never a swap destination");
    assert.equal(filterSwappable([coin("0x1111111111111111111111111111111111111111")], index).length, 0, "copycat PEPE dropped");
    const watch = watchItemForCoin(listed[0]!, null);
    assert.equal(watch.xchain?.id, "eth.pepe");
    assert.equal(isBigWatchItem({ ...watch, addedAt: 1 }), true, "starred gated coin still lists");
  });

  it("coin doors: Send/Receive open, Buy/Sell/Swap gated with reason, both twins", () => {
    for (const practice of [false, true]) {
      const coin: CoinDetailCoin = {
        kind: "other", targetId: "eth.aave", symbol: "AAVE", name: "Aave on Ethereum",
        networkName: "Ethereum", icon: null, priceUsd: null, change24hPct: null,
      };
      const doors = coinDetailDoors(coin, practice);
      assert.equal(doors.move[0]!.enabled, true, "Send open");
      assert.deepEqual(doors.move[0]!.action, { kind: "send-erc20", assetId: "eth.aave" });
      assert.equal(doors.move[1]!.enabled, true, "Receive open");
      for (const door of [doors.buy, doors.sell, doors.swap]) {
        assert.equal(door.enabled, false);
        assert.match(door.reason!, /isn't offered yet/);
      }
    }
    const print = coinDetailSmallPrint({
      coin: { kind: "other", targetId: "eth.aave", symbol: "AAVE", name: "Aave on Ethereum", networkName: "Ethereum", icon: null, priceUsd: null, change24hPct: null },
      practice: false, swapCapSol: 2, xchainCapSol: 1, claimCapSol: 0.5,
    });
    assert.match(print, /beta cap 1\.5 AAVE/);
    assert.match(print, /no cross-chain route is proven/);
  });

  it("surfaces wiring: picker/receive/practice read the registry, caps interpolate", () => {
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
    const panel = read("../../components/vela/spl-send-panel.tsx");
    assert.ok(panel.includes("SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.map"), "send picker registry rows");
    assert.ok(panel.includes("coin.unitCap"), "per-coin cap words, not hard-coded 50");
    const receive = read("../../components/vela/mainnet-receive.tsx");
    assert.ok(receive.includes("OTHER_ECOSYSTEM_COINS.map"), "receive picker registry rows");
    const sheets = read("../../components/vela/sheets.tsx");
    assert.ok(sheets.includes("erc20.unitCap"), "Practice cap words interpolate");
    assert.ok(sheets.includes("Practice simulated — nothing broadcasts"));
    const priceServer = read("./eth-send-price.server.ts");
    assert.ok(priceServer.includes("loadEthAssetLeg(assetId, native, nowMs)"), "price legs scoped to the one coin being sent");
    const priceRoute = read("../../routes/api/eth-send-price.ts");
    assert.ok(priceRoute.indexOf("isEthSendPriceAssetId(asset)") < priceRoute.indexOf("await limitPerIp"),
      "unknown asset refused before the per-IP limiter spends state");
    const marketView = read("../../components/vela/market-view.tsx");
    assert.ok(marketView.includes('action.kind === "send-erc20"'), "Market coin Send door routes");
  });
});

describe("ETH send-price allowlist + shared native leg (PR #587 Medium)", () => {
  const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
  const WSOL = "So11111111111111111111111111111111111111112";
  const USD: Record<string, number> = {
    [WETH.toLowerCase()]: 3000, [WSOL]: 60,
    ...Object.fromEntries(ERC20_SEND_ASSETS.map((a, i) => [a.contract.toLowerCase(), 10 + i])),
  };
  const mockUpstream = (calls: string[]) => {
    const prev = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("api.dexscreener.com")) {
        const address = decodeURIComponent(url.split("/").pop()!);
        const price = USD[address] ?? USD[address.toLowerCase()];
        return Response.json([{ baseToken: { address }, priceUsd: String(price), liquidity: { usd: 1_000_000 } }]);
      }
      if (url.includes("api.geckoterminal.com")) {
        const contract = url.split("/").pop()!;
        return Response.json({ data: { attributes: { token_prices: { [contract]: String(USD[contract.toLowerCase()]) } } } });
      }
      if (url.includes("jup.ag")) return Response.json({ [WSOL]: { usdPrice: 60 } });
      return new Response("nope", { status: 500 });
    }) as typeof fetch;
    return () => { globalThis.fetch = prev; };
  };

  it("allowlist is exactly the seven pinned signer asset ids, in order", () => {
    assert.deepEqual([...ETH_SEND_PRICE_ASSET_IDS], ERC20_SEND_ASSETS.map((a) => a.id));
    assert.equal(ETH_SEND_PRICE_ASSET_IDS.length, 7);
    for (const id of ETH_SEND_PRICE_ASSET_IDS) assert.equal(isEthSendPriceAssetId(id), true, id);
    for (const bad of ["eth.cbbtc", "eth.unknown", "eth.link2", "ETH.LINK", "eth.", "", "link", null, undefined, 7])
      assert.equal(isEthSendPriceAssetId(bad), false, String(bad));
  });

  it("unknown asset spends nothing: zero upstream, no state, empty answer, repeatable", async () => {
    resetEthSendPriceStateForTests();
    const calls: string[] = [];
    const restore = mockUpstream(calls);
    try {
      for (let i = 0; i < 50; i++) {
        const r = await loadEthSendPrices(NOW + i, `eth.unknown${i}`);
        assert.deepEqual(r, { quotes: [], stableQuotes: [] });
      }
      assert.deepEqual(await loadEthSendPrices(NOW, "eth.cbbtc"), { quotes: [], stableQuotes: [] });
      assert.deepEqual(await loadEthSendPrices(NOW, ""), { quotes: [], stableQuotes: [] });
      assert.equal(calls.length, 0, "zero upstream calls for unknown ids");
      assert.deepEqual(ethSendPriceStateForTests(), { assetKeys: [], windowCount: 0, nativeCached: false },
        "no cache/window state created");
    } finally { restore(); }
  });

  it("native leg is shared across assets and native-only; one global window counts leg loads", async () => {
    resetEthSendPriceStateForTests();
    const calls: string[] = [];
    const restore = mockUpstream(calls);
    try {
      const link = await loadEthSendPrices(NOW, "eth.link");
      assert.equal(link.quotes.length, 2, "two-source native quotes");
      assert.deepEqual(link.stableQuotes.map((q) => [q.assetId, q.source]),
        [["eth.link", "dexscreener"], ["eth.link", "geckoterminal"]]);
      const afterLink = calls.length;
      const uni = await loadEthSendPrices(NOW + 1_000, "eth.uni");
      assert.deepEqual(uni.stableQuotes.map((q) => q.assetId), ["eth.uni", "eth.uni"]);
      const uniCalls = calls.slice(afterLink);
      assert.ok(!uniCalls.some((u) => u.includes(WETH) || u.includes(WSOL) || u.includes("jup.ag")),
        `native leg served from shared cache, got: ${uniCalls.join(", ")}`);
      assert.equal(uniCalls.length, 2, "only the UNI coin leg spends upstream");
      const nativeOnly = await loadEthSendPrices(NOW + 2_000);
      assert.equal(nativeOnly.quotes.length, 2);
      assert.deepEqual(nativeOnly.stableQuotes, [], "no asset = no coin legs priced");
      assert.equal(calls.length, afterLink + 2, "native-only inside cache window spends nothing");
      assert.deepEqual(ethSendPriceStateForTests().assetKeys, ["eth.link", "eth.uni"]);
      // Cold native (1) + LINK leg (1) + UNI leg (1) on ONE window.
      assert.equal(ethSendPriceStateForTests().windowCount, 3);
      // Unknown after warm state still spends nothing and adds no key.
      const before = calls.length;
      assert.deepEqual(await loadEthSendPrices(NOW + 3_000, "eth.nope"), { quotes: [], stableQuotes: [] });
      assert.equal(calls.length, before);
      assert.deepEqual(ethSendPriceStateForTests().assetKeys, ["eth.link", "eth.uni"]);
    } finally { restore(); resetEthSendPriceStateForTests(); }
  });
});
