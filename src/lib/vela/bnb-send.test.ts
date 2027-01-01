// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  BEP20_GAS_LIMIT, BEP20_SEND_ASSETS, BEP20_SEND_CAP_UNITS, BNB_GAS_LIMIT,
  BNB_MAX_FEE_PER_GAS_CEILING, BNB_SEND_CAP_WEI, bytesHex, bep20AssetByContract,
  bep20BalanceOfCalldata, bep20EthCallOk, bep20SendAsset, bep20TransferCalldata,
  checkBep20RawTx, checkBep20SendCap, checkBnbRawTx, checkBnbSendCap, ethTxRaw,
  evmNotLandedProof, parseBep20RawTx, parseErc20TransferCalldata, parsePlainBnbRawTx,
  parsePlainEthRawTx, validateBnbDestination, type EthTxFields,
} from "@/lib/vela/eth-send";
import { signBep20TransferFromPhrase, signBnbTransferFromPhrase } from "@/lib/vela/mainnet-multichain";
import { ethRpcParamsOk } from "@/lib/vela/eth-rpc.server";
import { OTHER_ECOSYSTEM_COINS } from "@/lib/vela/other-ecosystem-registry";
import { sendCapRow } from "@/lib/vela/send-contract";

const NOW = 1_800_000_000_000;
const DEST = "0x3535353535353535353535353535353535353535";
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FROM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const TOKEN_PRICES = [{ solPerUnit: 0.01, atMs: NOW }, { solPerUnit: 0.0101, atMs: NOW }] as const;
const BNB_PRICES = [{ solPerUnit: 5, atMs: NOW }, { solPerUnit: 5.05, atMs: NOW }] as const;
const FEE = 50_000_000n; // 0.05 gwei, BSC suggested priority / validator minimum
const USDC = bep20SendAsset("bsc.usdc")!;
const USDT = bep20SendAsset("bsc.usdt")!;

const bnbArgs = {
  destination: DEST, amountWei: 100_000_000_000_000_000n, nonce: 0n,
  maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
  expectedFrom: FROM, prices: BNB_PRICES, nowMs: NOW, expiresAtMs: NOW + 60_000,
};
const bepArgs = {
  assetId: "bsc.usdt" as const, destination: DEST, amountUnits: 1_000_000_000_000_000_000n, nonce: 0n,
  maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
  expectedFrom: FROM, tokenPrices: TOKEN_PRICES, bnbPrices: BNB_PRICES,
  nowMs: NOW, expiresAtMs: NOW + 60_000,
};

describe("PR5 + BNB Market 5 pinned BEP-20 identity (18 decimals)", () => {
  it("exact contracts only; registry + send-contract rows cannot drift", () => {
    assert.equal(USDC.contract, "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d");
    assert.equal(USDT.contract, "0x55d398326f99059fF775485246999027B3197955");
    assert.deepEqual(BEP20_SEND_ASSETS.map((a) => [a.id, a.contract, a.decimals]),
      OTHER_ECOSYSTEM_COINS.filter((c) => c.chain === "bsc").map((c) => [c.id, c.contract, c.decimals]));
    assert.equal(USDC.decimals, 18);
    assert.equal(USDT.decimals, 18);
    const native = sendCapRow("bnb.native")!;
    assert.equal(native.enabled, true);
    assert.equal(native.unitCeiling, BNB_SEND_CAP_WEI);
    const stable = sendCapRow("bnb.bep20-stable")!;
    assert.equal(stable.enabled, true);
    assert.equal(stable.decimals, 18, "BSC stables are 18 decimals, never the 6-decimal placeholder");
    assert.equal(stable.unitCeiling, BEP20_SEND_CAP_UNITS);
    assert.equal(BEP20_SEND_CAP_UNITS, 50n * 10n ** 18n);
    assert.equal(BNB_SEND_CAP_WEI, 200_000_000_000_000_000n);
    assert.equal(BNB_GAS_LIMIT, 21_000n);
    assert.equal(BEP20_GAS_LIMIT, 100_000n);
  });
  it("copycat contract / other BEP-20 / Ethereum ids resolve to nothing", () => {
    assert.equal(bep20SendAsset("bsc.dai"), null);
    assert.equal(bep20SendAsset("USDT"), null);
    assert.equal(bep20SendAsset("eth.usdt"), null);
    assert.equal(bep20AssetByContract("0x1111111111111111111111111111111111111111"), null);
    // Ethereum USDT contract on BSC is a copycat identity here.
    assert.equal(bep20AssetByContract("0xdAC17F958D2ee523a2206206994597C13D831ec7"), null);
    assert.equal(bep20AssetByContract(USDT.contract.toLowerCase())?.id, "bsc.usdt");
    assert.equal(bep20AssetByContract(USDC.contract)?.id, "bsc.usdc");
  });
  it("calldata is exactly transfer(address,uint256) at 18-decimal units", () => {
    const data = bep20TransferCalldata(DEST, 1_000_000_000_000_000_000n);
    assert.equal(data.length, 68);
    assert.equal(bytesHex(data),
      "0xa9059cbb0000000000000000000000003535353535353535353535353535353535353535" +
      "0000000000000000000000000000000000000000000000000de0b6b3a7640000");
    assert.deepEqual(parseErc20TransferCalldata(data), { destination: DEST, amountUnits: 1_000_000_000_000_000_000n });
    assert.throws(() => bep20TransferCalldata(DEST, BEP20_SEND_CAP_UNITS + 1n), /Beta cap/);
    assert.throws(() => bep20TransferCalldata(DEST, 0n), /Beta cap/);
    assert.equal(bep20BalanceOfCalldata(FROM),
      `0x70a08231000000000000000000000000${FROM.slice(2).toLowerCase()}`);
    for (const selector of ["095ea7b3", "23b872dd", "d505accf"]) {
      const forged = Uint8Array.from(data);
      forged.set(Buffer.from(selector, "hex"), 0);
      assert.equal(parseErc20TransferCalldata(forged), null, selector);
    }
  });
  it("destination validation names BNB Chain; zero/system/self refuse", () => {
    assert.equal(validateBnbDestination(DEST, FROM).ok, true);
    assert.equal(validateBnbDestination("0x0000000000000000000000000000000000000000").ok, false);
    assert.equal(validateBnbDestination(FROM, FROM).ok, false);
    const bad = validateBnbDestination("nope");
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.reason, /BNB Chain address/);
  });
});

describe("PR5 dual caps: 0.2 BNB / 50 units + 1 SOL incl gas max, lower wins", () => {
  const bnbCap = {
    amountWei: 100_000_000_000_000_000n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
    gasLimit: BNB_GAS_LIMIT, prices: BNB_PRICES, nowMs: NOW,
  };
  const bepCap = {
    asset: USDT, amountUnits: 1_000_000_000_000_000_000n, maxFeePerGas: FEE,
    maxPriorityFeePerGas: FEE, gasLimit: BEP20_GAS_LIMIT,
    tokenPrices: TOKEN_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
  };
  it("native: cap passes at low value, cap+1 wei refuses, value cap refuses under unit ceiling", () => {
    // 0.2 BNB * 5.05 = 1.01 SOL value: unit cap alone would pass, value cap refuses.
    assert.equal(checkBnbSendCap({ ...bnbCap, amountWei: BNB_SEND_CAP_WEI }).ok, false);
    const cheap = [{ solPerUnit: 4, atMs: NOW }, { solPerUnit: 4, atMs: NOW }] as const;
    assert.equal(checkBnbSendCap({ ...bnbCap, amountWei: BNB_SEND_CAP_WEI, prices: cheap }).ok, true);
    assert.equal(checkBnbSendCap({ ...bnbCap, amountWei: BNB_SEND_CAP_WEI + 1n, prices: cheap }).ok, false);
    assert.equal(checkBnbSendCap({ ...bnbCap, amountWei: 0n }).ok, false);
  });
  it("native: stale/divergent/unpriced and fee/gas ceilings refuse", () => {
    assert.equal(checkBnbSendCap({ ...bnbCap, prices: [null, BNB_PRICES[1]] }).ok, false);
    assert.equal(checkBnbSendCap({ ...bnbCap, prices: [{ solPerUnit: 5, atMs: NOW - 120_001 }, BNB_PRICES[1]] }).ok, false);
    assert.equal(checkBnbSendCap({ ...bnbCap, prices: [{ solPerUnit: 5, atMs: NOW }, { solPerUnit: 6, atMs: NOW }] }).ok, false);
    assert.equal(checkBnbSendCap({ ...bnbCap, gasLimit: 100_000n }).ok, false);
    assert.equal(checkBnbSendCap({ ...bnbCap, maxFeePerGas: BNB_MAX_FEE_PER_GAS_CEILING + 1n }).ok, false);
    assert.equal(checkBnbSendCap({ ...bnbCap, maxPriorityFeePerGas: FEE + 1n }).ok, false, "priority above maxFee refuses");
  });
  it("stable: 50 units (50e18) passes at low value; cap+1 base unit refuses", () => {
    assert.equal(checkBep20SendCap({ ...bepCap, amountUnits: BEP20_SEND_CAP_UNITS }).ok, true);
    const over = checkBep20SendCap({ ...bepCap, amountUnits: BEP20_SEND_CAP_UNITS + 1n });
    assert.equal(over.ok, false);
    if (!over.ok) assert.match(over.reason, /50 USDT/);
    assert.equal(checkBep20SendCap({ ...bepCap, amountUnits: 0n }).ok, false);
    // 6-decimal thinking (50_000_000 units) is dust on BSC, not 50 units.
    const dust = checkBep20SendCap({ ...bepCap, amountUnits: 50_000_000n });
    assert.equal(dust.ok, true);
    if (dust.ok) assert.ok(dust.value.tokenValueSol < 0.000001);
  });
  it("stable: value cap + gas maximum count; either leg stale/divergent refuses", () => {
    const rich = [{ solPerUnit: 0.03, atMs: NOW }, { solPerUnit: 0.03, atMs: NOW }] as const;
    assert.equal(checkBep20SendCap({ ...bepCap, amountUnits: BEP20_SEND_CAP_UNITS, tokenPrices: rich }).ok, false);
    // Gas max at ceiling: 100k * 10 gwei = 0.001 BNB; at 5.05 SOL/BNB that is
    // small, so push BNB price to prove the gas leg is inside the cap.
    const richBnb = [{ solPerUnit: 2000, atMs: NOW }, { solPerUnit: 2000, atMs: NOW }] as const;
    assert.equal(checkBep20SendCap({ ...bepCap, amountUnits: BEP20_SEND_CAP_UNITS, maxFeePerGas: BNB_MAX_FEE_PER_GAS_CEILING, maxPriorityFeePerGas: BNB_MAX_FEE_PER_GAS_CEILING, bnbPrices: richBnb }).ok, false);
    assert.equal(checkBep20SendCap({ ...bepCap, tokenPrices: [null, TOKEN_PRICES[1]] }).ok, false);
    assert.equal(checkBep20SendCap({ ...bepCap, bnbPrices: [BNB_PRICES[0], null] }).ok, false);
    assert.equal(checkBep20SendCap({ ...bepCap, tokenPrices: [{ solPerUnit: 0.01, atMs: NOW - 120_001 }, TOKEN_PRICES[1]] }).ok, false);
    assert.equal(checkBep20SendCap({ ...bepCap, bnbPrices: [{ solPerUnit: 5, atMs: NOW }, { solPerUnit: 6, atMs: NOW }] }).ok, false);
    assert.equal(checkBep20SendCap({ ...bepCap, gasLimit: 21_000n }).ok, false);
    assert.equal(checkBep20SendCap({ ...bepCap, maxFeePerGas: BNB_MAX_FEE_PER_GAS_CEILING + 1n }).ok, false);
  });
});

describe("PR5 signer (keystore)", () => {
  it("golden vectors: native BNB + BEP-20 USDT/USDC, chainId 56 exact raw/hash", () => {
    const bnb = signBnbTransferFromPhrase(PHRASE, bnbArgs);
    assert.equal(bnb.rawTx,
      "0x02f87238808402faf0808402faf08082520894353535353535353535353535353535353535353588016345785d8a000080c080a09fa47f2a31f6c7281558cb400127005e5c82e11d1511ed61d522c19d668b8d3ca031153115ed21c3bad7673bd130143b2dbeea5269967f3125ebdb2bff91aab09d");
    assert.equal(bnb.hash, "0x5e9bacd0a93f82b6a99f673eb739ccdca7dc275ebfc8e26530b7f6f88dc8cbc2");
    assert.deepEqual([bnb.from, bnb.to], [FROM, DEST]);
    assert.deepEqual(parsePlainBnbRawTx(bnb.rawTx), { to: DEST, value: 100_000_000_000_000_000n });
    assert.equal(parsePlainEthRawTx(bnb.rawTx), null, "BNB tx never poses as Ethereum");
    const usdt = signBep20TransferFromPhrase(PHRASE, bepArgs);
    assert.equal(usdt.rawTx,
      "0x02f8b038808402faf0808402faf080830186a09455d398326f99059ff775485246999027b319795580b844a9059cbb00000000000000000000000035353535353535353535353535353535353535350000000000000000000000000000000000000000000000000de0b6b3a7640000c001a073339aed2c638fbd15a7c7e74d648ef712b9fdb8842a29b319cd0fc89b3d3eb7a053e9bbb04d090c6246589948719ffe749df7e5be74cfefb8f63a545b230b7620");
    assert.equal(usdt.hash, "0x00babffe30eb5984ec845cac738474bdca2a8043990696106ed83c614973f057");
    assert.deepEqual(parseBep20RawTx(usdt.rawTx),
      { assetId: "bsc.usdt", contract: USDT.contract, destination: DEST, amountUnits: 1_000_000_000_000_000_000n });
    const usdc = signBep20TransferFromPhrase(PHRASE, { ...bepArgs, assetId: "bsc.usdc" });
    assert.equal(usdc.hash, "0xb1c7ece51a807a28b0ee917e9eb74951ad5d358aa62fd33233bcf2d698e13787");
    assert.equal(usdc.contract, USDC.contract);
  });
  it("cap+1 / stale / divergent / copycat id / self / contract recipient / checksum refuse, zero signatures", () => {
    assert.throws(() => signBnbTransferFromPhrase(PHRASE, { ...bnbArgs, amountWei: BNB_SEND_CAP_WEI + 1n }), /0.2 BNB/);
    assert.throws(() => signBnbTransferFromPhrase(PHRASE, { ...bnbArgs, prices: [null, null] }), /price/i);
    assert.throws(() => signBnbTransferFromPhrase(PHRASE, { ...bnbArgs, prices: [{ solPerUnit: 5, atMs: NOW - 999_999 }, BNB_PRICES[1]] }), /stale/i);
    assert.throws(() => signBnbTransferFromPhrase(PHRASE, { ...bnbArgs, destination: FROM }), /own BNB Chain/);
    assert.throws(() => signBnbTransferFromPhrase(PHRASE, { ...bnbArgs, destination: "0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed" }), /checksum/);
    assert.throws(() => signBnbTransferFromPhrase(PHRASE, { ...bnbArgs, expectedFrom: DEST }), /isn't the BNB Chain sender/);
    assert.throws(() => signBnbTransferFromPhrase(PHRASE, { ...bnbArgs, nowMs: NOW + 61_000 }), /expired/);
    assert.throws(() => signBep20TransferFromPhrase(PHRASE, { ...bepArgs, amountUnits: BEP20_SEND_CAP_UNITS + 1n }), /50 USDT/);
    assert.throws(() => signBep20TransferFromPhrase(PHRASE, { ...bepArgs, tokenPrices: [null, null] }), /price/i);
    assert.throws(() => signBep20TransferFromPhrase(PHRASE,
      { ...bepArgs, assetId: "bsc.dai" as typeof bepArgs.assetId }), /Only the pinned BNB Chain coins/);
    assert.throws(() => signBep20TransferFromPhrase(PHRASE,
      { ...bepArgs, assetId: "eth.usdt" as typeof bepArgs.assetId }), /Only the pinned BNB Chain coins/);
    assert.throws(() => signBep20TransferFromPhrase(PHRASE, { ...bepArgs, destination: USDT.contract }), /contract itself/);
    assert.throws(() => signBep20TransferFromPhrase(PHRASE, { ...bepArgs, maxFeePerGas: BNB_MAX_FEE_PER_GAS_CEILING + 1n }), /ceiling/);
  });
  it("decode-check refuses wrong chain / value / gas / data / access-list tampering", () => {
    const nativeTx: EthTxFields = {
      chainId: 56n, nonce: 0n, maxPriorityFeePerGas: FEE, maxFeePerGas: FEE,
      gasLimit: BNB_GAS_LIMIT, to: DEST, value: 1_000_000_000_000_000n,
      data: new Uint8Array(0), accessList: [],
    };
    const raw = ethTxRaw(nativeTx, 0, 12345n, 6789n);
    assert.doesNotThrow(() => checkBnbRawTx(raw, nativeTx));
    assert.throws(() => checkBnbRawTx(ethTxRaw({ ...nativeTx, chainId: 1n }, 0, 12345n, 6789n), nativeTx), /Wrong BNB Chain/);
    assert.throws(() => checkBnbRawTx(ethTxRaw({ ...nativeTx, data: bep20TransferCalldata(DEST, 1n) }, 0, 12345n, 6789n), nativeTx), /no contract data/);
    assert.throws(() => checkBnbRawTx(ethTxRaw({ ...nativeTx, gasLimit: 100_000n }, 0, 12345n, 6789n), nativeTx), /Gas limit/);
    assert.throws(() => checkBnbRawTx(raw, { ...nativeTx, value: 2n }), /Amount changed/);
    const tokenTx: EthTxFields = {
      chainId: 56n, nonce: 0n, maxPriorityFeePerGas: FEE, maxFeePerGas: FEE,
      gasLimit: BEP20_GAS_LIMIT, to: USDT.contract, value: 0n,
      data: bep20TransferCalldata(DEST, 1_000_000_000_000_000_000n), accessList: [],
    };
    const tokenRaw = ethTxRaw(tokenTx, 1, 12345n, 6789n);
    assert.doesNotThrow(() => checkBep20RawTx(tokenRaw, tokenTx, USDT, DEST, 1_000_000_000_000_000_000n));
    assert.throws(() => checkBep20RawTx(ethTxRaw({ ...tokenTx, chainId: 1n }, 1, 12345n, 6789n), tokenTx, USDT, DEST, 1_000_000_000_000_000_000n), /Wrong BNB Chain/);
    assert.throws(() => checkBep20RawTx(ethTxRaw({ ...tokenTx, value: 1n }, 1, 12345n, 6789n), tokenTx, USDT, DEST, 1_000_000_000_000_000_000n), /no BNB value/);
    assert.throws(() => checkBep20RawTx(tokenRaw, tokenTx, USDC, DEST, 1_000_000_000_000_000_000n), /Contract changed/);
    assert.throws(() => checkBep20RawTx(tokenRaw, tokenTx, USDT, DEST, 2_000_000_000_000_000_000n), /Transfer data changed/);
    // Relay guards: approve selector, copycat contract, over-cap, legacy all null.
    const approve = Uint8Array.from(bep20TransferCalldata(DEST, 1n));
    approve.set(Buffer.from("095ea7b3", "hex"), 0);
    assert.equal(parseBep20RawTx(bytesHex(ethTxRaw({ ...tokenTx, data: approve }, 1, 12345n, 6789n))), null);
    assert.equal(parseBep20RawTx(bytesHex(ethTxRaw({ ...tokenTx, to: "0x1111111111111111111111111111111111111111" }, 1, 12345n, 6789n))), null);
    assert.equal(parsePlainBnbRawTx(bytesHex(ethTxRaw({ ...nativeTx, value: BNB_SEND_CAP_WEI + 1n }, 0, 12345n, 6789n))), null);
    assert.equal(parsePlainBnbRawTx(bytesHex(ethTxRaw({ ...nativeTx, chainId: 97n }, 0, 12345n, 6789n))), null, "testnet chain refused");
  });
});

describe("PR5 server guards + lock proof", () => {
  it("eth_call guard: decimals/balanceOf/transfer-sim only, pinned contract exact form", () => {
    assert.equal(bep20EthCallOk({ to: USDT.contract, data: "0x313ce567" }), true, "decimals read");
    assert.equal(bep20EthCallOk({ to: USDT.contract, data: bep20BalanceOfCalldata(FROM) }), true);
    const sim = bytesHex(bep20TransferCalldata(DEST, 1_000_000_000_000_000_000n));
    assert.equal(bep20EthCallOk({ from: FROM, to: USDT.contract, data: sim, value: "0x0" }), true);
    assert.equal(bep20EthCallOk({ from: FROM, to: USDT.contract, data: sim, value: "0x1" }), false);
    assert.equal(bep20EthCallOk({ to: USDT.contract.toLowerCase(), data: "0x313ce567" }), false, "exact pinned form only");
    assert.equal(bep20EthCallOk({ to: "0xdAC17F958D2ee523a2206206994597C13D831ec7", data: "0x313ce567" }), false, "Ethereum contract refused on BSC guard");
    const approve = `0x095ea7b3${sim.slice(10)}`;
    assert.equal(bep20EthCallOk({ from: FROM, to: USDT.contract, data: approve, value: "0x0" }), false);
    assert.equal(ethRpcParamsOk("eth_call", [{ to: USDT.contract, data: "0x313ce567" }, "latest"]), true);
    assert.equal(ethRpcParamsOk("eth_estimateGas", [{ to: USDT.contract, data: sim }]), false);
  });
  it("not-landed proof needs nonce advance on both reads + absent receipts", () => {
    const base = { reviewedNonce: 3n, latestNonceA: 4n, latestNonceB: 4n, receiptA: "absent" as const, receiptB: "absent" as const };
    assert.equal(evmNotLandedProof(base), true);
    assert.equal(evmNotLandedProof({ ...base, latestNonceA: 3n, latestNonceB: 3n }), false);
    assert.equal(evmNotLandedProof({ ...base, latestNonceB: 5n }), false);
    assert.equal(evmNotLandedProof({ ...base, receiptA: "present" }), false);
    assert.equal(evmNotLandedProof({ ...base, latestNonceA: null }), false);
  });
  it("wiring: chain-scoped lock, two-endpoint reads, decimals check, Practice twin, gated others", () => {
    const mainnet = readFileSync(new URL("./mainnet.ts", import.meta.url), "utf8");
    assert.match(mainnet, /solportal\.bnbSendLock\.v1/, "BNB lock is chain-scoped, separate from Ethereum");
    assert.match(mainnet, /solportal\.ethSendLock\.v1/);
    assert.match(mainnet, /a\.chainId !== 56n \|\| b\.chainId !== 56n/);
    assert.match(mainnet, /ERC20_DECIMALS_SELECTOR/, "decimals() read on both endpoints");
    assert.match(mainnet, /baseFee !== 0n/, "nonzero BSC base fee refuses");
    assert.match(mainnet, /prepareBnbSend/);
    assert.match(mainnet, /prepareBep20Send/);
    const panel = readFileSync(new URL("../../components/vela/spl-send-panel.tsx", import.meta.url), "utf8");
    assert.match(panel, /bnb\.native/);
    assert.match(panel, /OTHER_ECOSYSTEM_COINS\.map/);
    assert.match(panel, /Binance-Peg/);
    const sheets = readFileSync(new URL("../../components/vela/sheets.tsx", import.meta.url), "utf8");
    assert.match(sheets, /bnb\.native/, "Practice BNB twin");
    assert.match(sheets, /Practice only — simulated Binance-Peg/);
    const rpc = readFileSync(new URL("./eth-rpc.server.ts", import.meta.url), "utf8");
    assert.match(rpc, /handleBnbRpc/);
    assert.match(rpc, /bsc-dataseed\.bnbchain\.org/);
    assert.match(rpc, /parseBep20RawTx/);
    const price = readFileSync(new URL("./eth-send-price.server.ts", import.meta.url), "utf8");
    assert.match(price, /loadBnbSendPrices/);
    assert.match(price, /0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c/, "WBNB pinned for BNB price");
  });
});

describe("BNB Market 5: ASTER/CAKE/TWT exact identity + per-coin caps", () => {
  const ASTER = bep20SendAsset("bsc.aster")!;
  const CAKE = bep20SendAsset("bsc.cake")!;
  const TWT = bep20SendAsset("bsc.twt")!;
  const cheap = [{ solPerUnit: 0.001, atMs: NOW }, { solPerUnit: 0.001, atMs: NOW }] as const;
  const capFor = (asset: typeof ASTER, amountUnits: bigint, tokenPrices: readonly [{ solPerUnit: number; atMs: number } | null, { solPerUnit: number; atMs: number } | null] = cheap) =>
    checkBep20SendCap({ asset, amountUnits, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
      gasLimit: BEP20_GAS_LIMIT, tokenPrices, bnbPrices: BNB_PRICES, nowMs: NOW });

  it("exact task contracts, 18 decimals, caps 250/50/400 drift-pinned to registry + send-contract", () => {
    assert.equal(ASTER.contract, "0x000ae314e2a2172a039b26378814c252734f556a");
    assert.equal(CAKE.contract, "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82");
    assert.equal(TWT.contract, "0x4b0f1812e5df2a09796481ff14017e6005508003");
    for (const asset of BEP20_SEND_ASSETS) {
      const reg = OTHER_ECOSYSTEM_COINS.find((c) => c.id === asset.id)!;
      assert.equal(asset.contract, reg.contract, asset.id);
      assert.equal(asset.decimals, 18, asset.id);
      assert.equal(asset.capUnits, BigInt(reg.sendCapWhole) * 10n ** 18n, asset.id);
      const row = sendCapRow(asset.id === "bsc.usdc" || asset.id === "bsc.usdt" ? "bnb.bep20-stable" : `bnb.${asset.symbol.toLowerCase()}`)!;
      assert.equal(row.unitCeiling, asset.capUnits, asset.id);
      assert.equal(row.valueCapSol, 1, asset.id);
      assert.equal(row.enabled, true, asset.id);
    }
    assert.equal(ASTER.capUnits, 250n * 10n ** 18n);
    assert.equal(CAKE.capUnits, 50n * 10n ** 18n);
    assert.equal(TWT.capUnits, 400n * 10n ** 18n);
  });

  it("copycat contracts and symbol ids resolve to nothing", () => {
    assert.equal(bep20SendAsset("bsc.aster2"), null);
    assert.equal(bep20SendAsset("ASTER"), null);
    assert.equal(bep20AssetByContract("0x0000000000000000000000000000000000000001"), null);
    // Same symbol, wrong contract (Ethereum CAKE-lookalike shape) gets nothing.
    assert.equal(bep20AssetByContract("0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce83"), null);
    assert.equal(bep20AssetByContract(ASTER.contract)?.id, "bsc.aster");
    assert.equal(bep20AssetByContract(CAKE.contract.toUpperCase().replace("0X", "0x"))?.id, "bsc.cake");
  });

  it("per-coin unit cap passes at cap, cap+1 base unit refuses with the coin's own cap", () => {
    for (const asset of [ASTER, CAKE, TWT]) {
      assert.equal(capFor(asset, asset.capUnits).ok, true, asset.id);
      const over = capFor(asset, asset.capUnits + 1n);
      assert.equal(over.ok, false, asset.id);
      if (!over.ok) assert.match(over.reason, new RegExp(`${asset.capUnits / 10n ** 18n} ${asset.symbol}`));
      assert.throws(() => bep20TransferCalldata(DEST, asset.capUnits + 1n, asset), /Beta cap/);
      assert.equal(bep20TransferCalldata(DEST, asset.capUnits, asset).length, 68);
    }
    // ASTER/TWT amounts above the old global 50 build calldata only under their own asset.
    assert.throws(() => bep20TransferCalldata(DEST, 100n * 10n ** 18n), /Beta cap: up to 50/);
    assert.equal(bep20TransferCalldata(DEST, 100n * 10n ** 18n, ASTER).length, 68);
  });

  it("value cap lower-wins: under unit cap but over 1 SOL incl. gas maximum refuses; unpriced refuses", () => {
    const rich = [{ solPerUnit: 0.01, atMs: NOW }, { solPerUnit: 0.01, atMs: NOW }] as const;
    // 250 ASTER * 0.01 = 2.5 SOL: unit cap passes, value cap refuses.
    assert.equal(capFor(ASTER, ASTER.capUnits, rich).ok, false);
    assert.equal(capFor(TWT, 100n * 10n ** 18n, rich).ok, false);
    // Gas maximum alone can push it over: rich BNB price at fee ceiling.
    const richBnb = [{ solPerUnit: 2000, atMs: NOW }, { solPerUnit: 2000, atMs: NOW }] as const;
    assert.equal(checkBep20SendCap({ asset: CAKE, amountUnits: 10n ** 18n,
      maxFeePerGas: BNB_MAX_FEE_PER_GAS_CEILING, maxPriorityFeePerGas: BNB_MAX_FEE_PER_GAS_CEILING,
      gasLimit: BEP20_GAS_LIMIT, tokenPrices: cheap, bnbPrices: richBnb, nowMs: NOW }).ok, false);
    assert.equal(capFor(ASTER, 10n ** 18n, [null, cheap[1]]).ok, false, "unpriced token refuses");
    assert.equal(checkBep20SendCap({ asset: TWT, amountUnits: 10n ** 18n, maxFeePerGas: FEE,
      maxPriorityFeePerGas: FEE, gasLimit: BEP20_GAS_LIMIT, tokenPrices: cheap,
      bnbPrices: [null, BNB_PRICES[1]], nowMs: NOW }).ok, false, "unpriced BNB gas leg refuses");
    assert.equal(capFor(CAKE, 10n ** 18n,
      [{ solPerUnit: 0.001, atMs: NOW - 120_001 }, cheap[1]]).ok, false, "stale refuses");
    assert.equal(capFor(CAKE, 10n ** 18n,
      [{ solPerUnit: 0.001, atMs: NOW }, { solPerUnit: 0.002, atMs: NOW }]).ok, false, "divergent refuses");
  });

  it("signer: ASTER/TWT sign chainId 56 exact contract; relay guard per-coin cap + wrong chain + copycat null", () => {
    const aster = signBep20TransferFromPhrase(PHRASE, { ...bepArgs, assetId: "bsc.aster",
      amountUnits: 100n * 10n ** 18n, tokenPrices: cheap });
    assert.equal(aster.contract, ASTER.contract);
    assert.deepEqual(parseBep20RawTx(aster.rawTx),
      { assetId: "bsc.aster", contract: ASTER.contract, destination: DEST, amountUnits: 100n * 10n ** 18n });
    const twt = signBep20TransferFromPhrase(PHRASE, { ...bepArgs, assetId: "bsc.twt",
      amountUnits: 399n * 10n ** 18n, tokenPrices: cheap });
    assert.equal(parseBep20RawTx(twt.rawTx)?.assetId, "bsc.twt");
    assert.throws(() => signBep20TransferFromPhrase(PHRASE, { ...bepArgs, assetId: "bsc.cake",
      amountUnits: CAKE.capUnits + 1n, tokenPrices: cheap }), /50 CAKE/);
    assert.throws(() => signBep20TransferFromPhrase(PHRASE, { ...bepArgs, assetId: "bsc.aster",
      amountUnits: ASTER.capUnits, tokenPrices: [{ solPerUnit: 0.01, atMs: NOW }, { solPerUnit: 0.01, atMs: NOW }] }), /1 SOL of value/);
    // Relay guard: forged raw txs.
    const tx: EthTxFields = { chainId: 56n, nonce: 0n, maxPriorityFeePerGas: FEE, maxFeePerGas: FEE,
      gasLimit: BEP20_GAS_LIMIT, to: ASTER.contract, value: 0n,
      data: bep20TransferCalldata(DEST, ASTER.capUnits, ASTER), accessList: [] };
    assert.equal(parseBep20RawTx(bytesHex(ethTxRaw(tx, 0, 12345n, 6789n)))?.amountUnits, ASTER.capUnits);
    const overData = Uint8Array.from(tx.data);
    overData[67] = overData[67]! + 1; // cap + 1 base unit
    assert.equal(parseBep20RawTx(bytesHex(ethTxRaw({ ...tx, data: overData }, 0, 12345n, 6789n))), null, "over per-coin cap");
    assert.equal(parseBep20RawTx(bytesHex(ethTxRaw({ ...tx, chainId: 1n }, 0, 12345n, 6789n))), null, "wrong chain");
    assert.equal(parseBep20RawTx(bytesHex(ethTxRaw({ ...tx, chainId: 97n }, 0, 12345n, 6789n))), null, "testnet");
    assert.equal(parseBep20RawTx(bytesHex(ethTxRaw({ ...tx, to: "0x1111111111111111111111111111111111111111" }, 0, 12345n, 6789n))), null, "copycat contract");
    assert.equal(parseBep20RawTx(bytesHex(ethTxRaw({ ...tx, value: 1n }, 0, 12345n, 6789n))), null, "nonzero BNB value");
  });

  it("eth_call guard enforces each contract's own cap; copycat/decimals shapes refuse", () => {
    const simAster = bytesHex(bep20TransferCalldata(DEST, 100n * 10n ** 18n, ASTER));
    assert.equal(bep20EthCallOk({ from: FROM, to: ASTER.contract, data: simAster, value: "0x0" }), true);
    assert.equal(bep20EthCallOk({ to: ASTER.contract, data: "0x313ce567" }), true, "decimals read");
    assert.equal(bep20EthCallOk({ to: CAKE.contract, data: bep20BalanceOfCalldata(FROM) }), true);
    // 100 units against the 50-cap CAKE contract refuses even though ASTER allows it.
    assert.equal(bep20EthCallOk({ from: FROM, to: CAKE.contract, data: simAster, value: "0x0" }), false);
    assert.equal(bep20EthCallOk({ from: FROM, to: "0x1111111111111111111111111111111111111111", data: simAster, value: "0x0" }), false, "copycat");
    assert.equal(bep20EthCallOk({ from: FROM, to: TWT.contract, data: simAster, value: "0x1" }), false, "value must be 0");
  });
});
