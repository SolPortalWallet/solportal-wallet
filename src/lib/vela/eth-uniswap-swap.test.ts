// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ETH_SWAP_ASSETS, ETH_SWAP_FEE_WALLET, UNISWAP_QUOTER_V2,
  UNISWAP_SWAP_ROUTER02, UNISWAP_V3_FACTORY, WETH_CONTRACT,
  bytesHex, checkEthSwapPlan, checkEthSwapRawTx, ethSwapAllowanceCalldata,
  ethSwapApproveCalldata, ethSwapAsset, ethSwapEthCallOk, ethSwapFeeWei,
  ethSwapGetPoolCalldata, ethSwapMinOut, ethSwapMulticallCalldata,
  ethSwapQuoteCalldata, hexBytes, parseEthSwapApproveCalldata, parseEthSwapApproveRawTx,
  parseEthSwapMulticall, parseEthSwapRawTx, parsePlainEthRawTx, type EthSwapIntent,
} from "@/lib/vela/eth-send";
import { signEthSwapFromPhrase, toChecksumAddress } from "@/lib/vela/mainnet-multichain";
import { isEthMarketCoinId, otherEcosystemCoin } from "@/lib/vela/other-ecosystem-registry";
import { ethRpcParamsOk } from "@/lib/vela/eth-rpc.server";

const NOW = 1_800_000_000_000;
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FROM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
// 50 SOL per ETH, 0.25 SOL per LINK: 0.01 ETH quotes 2 LINK at par.
const ETH_PRICES = [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 50.5, atMs: NOW }] as const;
const LINK_PRICES = [{ solPerUnit: 0.25, atMs: NOW }, { solPerUnit: 0.2525, atMs: NOW }] as const;
const E18 = 10n ** 18n;

const buyIntent = (over: Partial<EthSwapIntent> = {}): EthSwapIntent => ({
  assetId: "eth.link", direction: "buy",
  amountIn: 10_000_000_000_000_000n, // 0.01 ETH
  quotedOut: 2n * E18, quoteAtMs: NOW, reviewExpiresAtMs: NOW + 5 * 60_000,
  ...over,
});
const sellIntent = (over: Partial<EthSwapIntent> = {}): EthSwapIntent => ({
  assetId: "eth.link", direction: "sell",
  amountIn: 2n * E18, quotedOut: 10_000_000_000_000_000n,
  quoteAtMs: NOW, reviewExpiresAtMs: NOW + 5 * 60_000,
  ...over,
});
const plan = (intent: EthSwapIntent, over = {}) => checkEthSwapPlan({
  intent, senderAddress: FROM,
  maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n,
  tokenPrices: LINK_PRICES, ethPrices: ETH_PRICES, nowMs: NOW, ...over,
});

describe("ETH Uniswap swap pins", () => {
  it("five exact assets drift-pinned to the registry, checksummed pools", () => {
    assert.equal(ETH_SWAP_ASSETS.length, 5);
    for (const asset of ETH_SWAP_ASSETS) {
      const registry = otherEcosystemCoin(asset.id);
      assert.ok(registry, asset.id);
      assert.equal(isEthMarketCoinId(asset.id), true);
      assert.equal(asset.contract, registry.contract);
      assert.equal(asset.decimals, registry.decimals);
      assert.equal(asset.capUnits, BigInt(Math.round(registry.unitCap * 1e6)) * 10n ** 12n);
      assert.equal(toChecksumAddress(asset.pool.toLowerCase()), asset.pool, `${asset.symbol} pool checksum`);
      assert.equal(toChecksumAddress(asset.contract.toLowerCase()), asset.contract);
      assert.ok([100, 500, 3000, 10000].includes(asset.poolFee));
    }
    assert.equal(UNISWAP_SWAP_ROUTER02, "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45");
    assert.equal(UNISWAP_QUOTER_V2, "0x61fFE014bA17989E743c5F6cB21bF9697530B21e");
    assert.equal(UNISWAP_V3_FACTORY, "0x1F98431c8aD98523631AE4a59f267346ea31F984");
    assert.equal(WETH_CONTRACT, "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2");
    // Fee destination is the existing approved ETH fee wallet, not invented.
    assert.equal(ETH_SWAP_FEE_WALLET, "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995");
    assert.equal(ethSwapAsset("eth.cbbtc" as never), null);
    assert.equal(ethSwapAsset("eth.usdc" as never), null);
  });

  it("fee math: 0.85% both directions, rounds up, never zero", () => {
    // Buy: fee is 0.85% of total debit: ceil(0.01 ETH * 85/9915).
    assert.equal(ethSwapFeeWei("buy", 10_000_000_000_000_000n, 0n), 85_728_693_898_135n);
    // Sell: 0.85% of quoted ETH out.
    assert.equal(ethSwapFeeWei("sell", 0n, 10_000_000_000_000_000n), 85_000_000_000_000n);
    assert.equal(ethSwapFeeWei("sell", 0n, 1n), 1n);
    assert.equal(ethSwapMinOut(2n * E18), 1_980_000_000_000_000_000n);
  });
});

describe("ETH Uniswap swap plan caps and refusals", () => {
  it("buy and sell happy paths bind fee, min-out, deadline, gas max", () => {
    const buy = plan(buyIntent());
    assert.equal(buy.ok, true);
    if (buy.ok) {
      assert.equal(buy.value.feeWei, 85_728_693_898_135n);
      assert.equal(buy.value.minOut, 1_980_000_000_000_000_000n);
      assert.equal(buy.value.deadlineSec, (NOW + 5 * 60_000) / 1000);
      assert.equal(buy.value.gasMaxWei, 241_000n * 2_000_000_000n);
      assert.ok(buy.value.capSharePct > 0 && buy.value.capSharePct <= 100);
    }
    const sell = plan(sellIntent());
    assert.equal(sell.ok, true);
    if (sell.ok) {
      assert.equal(sell.value.feeWei, 85_000_000_000_000n);
      assert.equal(sell.value.gasMaxWei, 301_000n * 2_000_000_000n); // approve counted worst-case
    }
  });

  it("cap bypass refuses: ETH leg, coin leg, value incl fee+gas, gas ceiling", () => {
    assert.equal(plan(buyIntent({ amountIn: 40_000_000_000_000_001n, quotedOut: 8n * E18 })).ok, false);
    assert.equal(plan(buyIntent({ amountIn: 39_000_000_000_000_000n, quotedOut: 16n * E18 })).ok, false); // >15 LINK
    assert.equal(plan(sellIntent({ amountIn: 15n * E18 + 1n, quotedOut: 75_000_000_000_000_000n })).ok, false);
    assert.equal(plan(sellIntent({ amountIn: 10n * E18, quotedOut: 40_000_000_000_000_001n })).ok, false);
    // 0.02 ETH at 50.5 SOL/ETH = 1.01 SOL value before fee/gas.
    assert.equal(plan(buyIntent({ amountIn: 20_000_000_000_000_000n, quotedOut: 4n * E18 })).ok, false);
    // Gas maximum pushes value over 1 SOL even when amount alone fits.
    assert.equal(plan(buyIntent({ amountIn: 19_000_000_000_000_000n, quotedOut: 38n * E18 / 10n }),
      { maxFeePerGas: 250_000_000_000n }).ok, false);
    assert.equal(plan(buyIntent(), { maxFeePerGas: 250_000_000_001n }).ok, false);
    assert.equal(plan(buyIntent({ amountIn: 99_999_999_999_999n, quotedOut: 2n * E18 / 100n })).ok, false); // below min
  });

  it("stale/expired/future quote and unpriced/stale/divergent prices refuse", () => {
    assert.equal(plan(buyIntent({ quoteAtMs: NOW - 300_001, reviewExpiresAtMs: NOW + 60_000 })).ok, false);
    assert.equal(plan(buyIntent({ reviewExpiresAtMs: NOW - 1 })).ok, false);
    assert.equal(plan(buyIntent({ quoteAtMs: NOW + 60_000, reviewExpiresAtMs: NOW + 120_000 })).ok, false);
    assert.equal(plan(buyIntent(), { tokenPrices: [{ solPerUnit: 0, atMs: NOW }, { solPerUnit: 0.25, atMs: NOW }] }).ok, false);
    assert.equal(plan(buyIntent(), { tokenPrices: [{ solPerUnit: 0.25, atMs: NOW - 121_000 }, { solPerUnit: 0.25, atMs: NOW }] }).ok, false);
    assert.equal(plan(buyIntent(), { tokenPrices: [{ solPerUnit: 0.25, atMs: NOW }, { solPerUnit: 0.30, atMs: NOW }] }).ok, false);
    assert.equal(plan(buyIntent(), { ethPrices: [{ solPerUnit: 50, atMs: NOW }] }).ok, false);
  });

  it("worst-case source pairing + 4% band (M2): hi/hi pass still refuses", () => {
    // Sources diverge 4% (inside the 5% price gate). Valuing both
    // legs at the high source, 1.95 LINK for 0.01 ETH looks like
    // 97.5% of market; worst-case (in high, out low) it is 93.75%.
    const ethWide = [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 52, atMs: NOW }] as const;
    const linkWide = [{ solPerUnit: 0.25, atMs: NOW }, { solPerUnit: 0.26, atMs: NOW }] as const;
    assert.equal(plan(buyIntent({ quotedOut: 1_950_000_000_000_000_000n }),
      { ethPrices: ethWide, tokenPrices: linkWide }).ok, false);
    assert.equal(plan(sellIntent({ quotedOut: 9_400_000_000_000_000n }),
      { ethPrices: ethWide, tokenPrices: linkWide }).ok, false);
    // Tighter band even with agreeing sources: 5% below market
    // refused (the old 8% band allowed it).
    const flatEth = [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 50, atMs: NOW }] as const;
    const flatLink = [{ solPerUnit: 0.25, atMs: NOW }, { solPerUnit: 0.25, atMs: NOW }] as const;
    assert.equal(plan(buyIntent({ quotedOut: 1_900_000_000_000_000_000n }),
      { ethPrices: flatEth, tokenPrices: flatLink }).ok, false);
    assert.equal(plan(buyIntent({ quotedOut: 1_930_000_000_000_000_000n }),
      { ethPrices: flatEth, tokenPrices: flatLink }).ok, true);
    // Market values ride the plan for the review ledger: input at
    // the high source, quoted output at the low source.
    const happy = plan(buyIntent());
    assert.equal(happy.ok, true);
    if (happy.ok) {
      assert.equal(happy.value.marketInValueSol, 0.505);
      assert.equal(happy.value.marketOutValueSol, 0.5);
    }
  });

  it("off-market quote refuses both directions (thin-pool guard)", () => {
    // Quote worth half the input value, and quote worth double.
    assert.equal(plan(buyIntent({ quotedOut: 1n * E18 })).ok, false);
    assert.equal(plan(buyIntent({ quotedOut: 4n * E18 })).ok, false);
    assert.equal(plan(sellIntent({ quotedOut: 5_000_000_000_000_000n })).ok, false);
    assert.equal(plan(buyIntent({ assetId: "eth.cbbtc" as never })).ok, false);
    assert.equal(plan(buyIntent({ direction: "sideways" as never })).ok, false);
  });
});

describe("ETH Uniswap swap calldata binding", () => {
  const asset = ethSwapAsset("eth.link")!;
  const buyPlan = plan(buyIntent());
  const sellPlan = plan(sellIntent());
  assert.equal(buyPlan.ok && sellPlan.ok, true);

  it("multicall round-trips exact pair/tier/recipient/min-out/deadline", () => {
    if (!buyPlan.ok || !sellPlan.ok) return;
    const buyData = ethSwapMulticallCalldata(buyPlan.value, FROM);
    const parsedBuy = parseEthSwapMulticall(buyData);
    assert.equal(parsedBuy?.asset.id, "eth.link");
    assert.equal(parsedBuy?.direction, "buy");
    assert.equal(parsedBuy?.deadlineSec, BigInt(buyPlan.value.deadlineSec));
    assert.equal(parsedBuy?.recipient, FROM.toLowerCase());
    assert.equal(parsedBuy?.amountIn, buyPlan.value.amountIn);
    assert.equal(parsedBuy?.minOut, buyPlan.value.minOut);
    const sellData = ethSwapMulticallCalldata(sellPlan.value, FROM);
    const parsedSell = parseEthSwapMulticall(sellData);
    assert.equal(parsedSell?.direction, "sell");
    assert.equal(parsedSell?.recipient, FROM.toLowerCase()); // unwrapWETH9(0, self) pays self
  });

  it("tampered bytes refuse: min-out, tier, pair, trailing, padding, leg swap", () => {
    if (!buyPlan.ok) return;
    const data = ethSwapMulticallCalldata(buyPlan.value, FROM);
    const tamperWord = (wordIndex: number, value: bigint) => {
      const copy = new Uint8Array(data);
      copy.set(Buffer.from(value.toString(16).padStart(64, "0"), "hex"), 4 + wordIndex * 32);
      return copy;
    };
    // Inner exactInputSingle starts after multicall header; min-out word
    // tamper changes parse value (signer decode-check compares plan).
    const minOutCopy = new Uint8Array(data);
    minOutCopy.set(Buffer.from((1n).toString(16).padStart(64, "0"), "hex"), 4 + 11 * 32 + 4);
    const minOutTampered = parseEthSwapMulticall(minOutCopy);
    assert.notEqual(minOutTampered?.minOut, buyPlan.value.minOut);
    assert.equal(parseEthSwapMulticall(tamperWord(2, 3n)), null); // leg count
    assert.equal(parseEthSwapMulticall(new Uint8Array([...data, 0])), null); // trailing
    const padded = new Uint8Array(data);
    padded[padded.length - 1] = 1; // nonzero padding in last word
    assert.equal(parseEthSwapMulticall(padded), null);
    const wrongSelector = new Uint8Array(data);
    wrongSelector[0] = 0xff;
    assert.equal(parseEthSwapMulticall(wrongSelector), null);
  });

  it("approve calldata is exact amount to pinned router only", () => {
    const data = ethSwapApproveCalldata(asset, 2n * E18);
    assert.deepEqual(parseEthSwapApproveCalldata(data), { amountUnits: 2n * E18 });
    assert.throws(() => ethSwapApproveCalldata(asset, 2n ** 256n - 1n)); // unlimited builder refuses
    assert.throws(() => ethSwapApproveCalldata(asset, 16n * E18)); // over cap builder refuses
    // Relay-side parse refuses hand-built unlimited / wrong-spender bytes.
    const hand = (spender: string, amount: bigint) => hexBytes(
      `0x095ea7b3${spender.slice(2).toLowerCase().padStart(64, "0")}${amount.toString(16).padStart(64, "0")}`);
    assert.equal(parseEthSwapApproveCalldata(hand(UNISWAP_SWAP_ROUTER02, 2n ** 256n - 1n))?.amountUnits, 2n ** 256n - 1n); // cap enforced per-asset in the raw-tx relay guard
    assert.equal(parseEthSwapApproveCalldata(hand("0x3535353535353535353535353535353535353535", 2n * E18)), null);
  });

  it("quote/getPool/allowance calldata pin exact contracts and tier", () => {
    assert.ok(ethSwapQuoteCalldata(asset, "buy", 10_000_000_000_000_000n).startsWith("0xc6a5026a"));
    assert.ok(ethSwapGetPoolCalldata(asset).startsWith("0x1698ee82"));
    assert.ok(ethSwapAllowanceCalldata(FROM).startsWith("0xdd62ed3e"));
    assert.equal(ethSwapEthCallOk({ to: UNISWAP_V3_FACTORY, data: ethSwapGetPoolCalldata(asset) }, NOW), true);
    assert.equal(ethSwapEthCallOk({ to: asset.contract, data: ethSwapAllowanceCalldata(FROM) }, NOW), true);
    assert.equal(ethSwapEthCallOk({ to: UNISWAP_QUOTER_V2, data: ethSwapQuoteCalldata(asset, "buy", 10_000_000_000_000_000n) }, NOW), true);
    // Copycat contract / arbitrary call / over-cap quote refuse.
    assert.equal(ethSwapEthCallOk({ to: "0x1111111111111111111111111111111111111111", data: ethSwapAllowanceCalldata(FROM) }, NOW), false);
    assert.equal(ethSwapEthCallOk({ to: asset.contract, data: "0xdeadbeef" }, NOW), false);
    assert.equal(ethSwapEthCallOk({ to: UNISWAP_QUOTER_V2, data: ethSwapQuoteCalldata(asset, "sell", 16n * E18) }, NOW), false);
    assert.equal(ethSwapEthCallOk({ to: UNISWAP_QUOTER_V2, data: ethSwapQuoteCalldata(asset, "buy", 41_000_000_000_000_000n) }, NOW), false);
  });
});

describe("ETH Uniswap swap signer legs", () => {
  const sign = (intent: EthSwapIntent, over = {}) => signEthSwapFromPhrase(PHRASE, {
    intent, nonce: 7n, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n,
    expectedFrom: FROM, allowanceUnits: 0n,
    tokenPrices: LINK_PRICES, ethPrices: ETH_PRICES, nowMs: NOW, ...over,
  });

  it("buy signs swap then fee leg, recipient self, fee exact", () => {
    const signed = sign(buyIntent());
    assert.equal(signed.approve, null);
    assert.equal(signed.swap.nonce, 7n);
    assert.equal(signed.fee.nonce, 8n);
    const feeParsed = parsePlainEthRawTx(signed.fee.rawTx);
    assert.equal(feeParsed?.to, ETH_SWAP_FEE_WALLET.toLowerCase());
    assert.equal(feeParsed?.value, 85_728_693_898_135n);
    assert.equal(parseEthSwapRawTx(signed.swap.rawTx, NOW)?.amountIn, 10_000_000_000_000_000n);
    const relay = parseEthSwapRawTx(signed.swap.rawTx, NOW);
    assert.equal(relay?.recipient, FROM.toLowerCase());
    assert.equal(relay?.minOut, signed.plan.minOut);
    const fields = {
      chainId: 1n, nonce: 7n, maxPriorityFeePerGas: 100_000_000n,
      maxFeePerGas: 2_000_000_000n, gasLimit: 220_000n,
      to: UNISWAP_SWAP_ROUTER02, value: 10_000_000_000_000_000n, data: new Uint8Array(), accessList: [],
    };
    assert.doesNotThrow(() => checkEthSwapRawTx(hexBytes(signed.swap.rawTx), fields, signed.plan, FROM));
    assert.throws(() => checkEthSwapRawTx(hexBytes(signed.swap.rawTx), { ...fields, nonce: 8n }, signed.plan, FROM));
  });

  it("sell signs exact approve, swap, fee in nonce order; allowance skips approve", () => {
    const signed = sign(sellIntent());
    assert.equal(signed.approve?.nonce, 7n);
    assert.equal(parseEthSwapApproveRawTx(signed.approve!.rawTx)?.assetId, "eth.link");
    assert.equal(signed.swap.nonce, 8n);
    assert.equal(signed.fee.nonce, 9n);
    assert.equal(parseEthSwapRawTx(signed.swap.rawTx, NOW)?.direction, "sell");
    assert.equal(parseEthSwapApproveRawTx(signed.approve!.rawTx)?.amountUnits, 2n * E18);
    const covered = sign(sellIntent(), { allowanceUnits: 2n * E18 });
    assert.equal(covered.approve, null);
    assert.equal(covered.swap.nonce, 7n);
    assert.equal(covered.fee.nonce, 8n);
  });

  it("wrong sender, stale prices, expired review refuse with zero signatures", () => {
    assert.throws(() => sign(buyIntent(), { expectedFrom: "0x3535353535353535353535353535353535353535" }));
    assert.throws(() => sign(buyIntent(), { tokenPrices: [{ solPerUnit: 0.25, atMs: NOW - 121_000 }, { solPerUnit: 0.25, atMs: NOW }] }));
    assert.throws(() => sign(buyIntent({ reviewExpiresAtMs: NOW - 1 })));
    assert.throws(() => sign(buyIntent({ amountIn: 41_000_000_000_000_000n, quotedOut: 8n * E18 })));
  });

  it("relay guard refuses wrong router/value/deadline and burn-trap recipient", () => {
    const signed = sign(buyIntent());
    // Deadline far in the past relative to server clock.
    assert.equal(parseEthSwapRawTx(signed.swap.rawTx, NOW + 60 * 60_000), null);
    // RPC structural bounds: exact swap shapes pass, junk refuses.
    assert.equal(ethRpcParamsOk("eth_sendRawTransaction", [signed.swap.rawTx]), true);
    assert.equal(ethRpcParamsOk("eth_sendRawTransaction", [signed.fee.rawTx]), true);
    const sell = sign(sellIntent());
    assert.equal(ethRpcParamsOk("eth_sendRawTransaction", [sell.approve!.rawTx]), true);
    assert.equal(ethSwapEthCallOk({ to: UNISWAP_SWAP_ROUTER02, data: bytesHex(ethSwapMulticallCalldata(sell.plan, FROM)), from: FROM, value: "0x0" }, NOW), true);
    // Simulation with recipient != sender refuses at the relay.
    assert.equal(ethSwapEthCallOk({ to: UNISWAP_SWAP_ROUTER02, data: bytesHex(ethSwapMulticallCalldata(sell.plan, "0x3535353535353535353535353535353535353535")), from: FROM, value: "0x0" }, NOW), false);
  });
});
