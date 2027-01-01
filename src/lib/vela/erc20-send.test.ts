// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  ERC20_GAS_LIMIT, ERC20_SEND_ASSETS, ERC20_SEND_CAP_UNITS, ERC20_VALUE_CAP_SOL,
  ETH_MAX_FEE_PER_GAS_CEILING, bytesHex, checkErc20RawTx, checkErc20SendCap,
  erc20AssetByContract, erc20BalanceOfCalldata, erc20EthCallOk, erc20SendAsset,
  erc20TransferCalldata, ethTxRaw, parseErc20RawTx, parseErc20TransferCalldata,
  parsePlainEthRawTx, type EthTxFields,
} from "@/lib/vela/eth-send";
import { signErc20TransferFromPhrase } from "@/lib/vela/mainnet-multichain";
import { ethRpcParamsOk } from "@/lib/vela/eth-rpc.server";
import { OTHER_ECOSYSTEM_COINS } from "@/lib/vela/other-ecosystem-registry";
import { sendCapRow } from "@/lib/vela/send-contract";

const NOW = 1_800_000_000_000;
const DEST = "0x3535353535353535353535353535353535353535";
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FROM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const TOKEN_PRICES = [{ solPerUnit: 0.01, atMs: NOW }, { solPerUnit: 0.0101, atMs: NOW }] as const;
const ETH_PRICES = [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 50.5, atMs: NOW }] as const;
const USDC = erc20SendAsset("eth.usdc")!;
const USDT = erc20SendAsset("eth.usdt")!;

const baseArgs = {
  assetId: "eth.usdc" as const, destination: DEST, amountUnits: 1_000_000n, nonce: 0n,
  maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n,
  expectedFrom: FROM, tokenPrices: TOKEN_PRICES, ethPrices: ETH_PRICES,
  nowMs: NOW, expiresAtMs: NOW + 60_000,
};
const capBase = {
  asset: USDC, amountUnits: 1_000_000n, maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 100_000_000n, gasLimit: ERC20_GAS_LIMIT,
  tokenPrices: TOKEN_PRICES, ethPrices: ETH_PRICES, nowMs: NOW,
};

describe("PR4 pinned ERC-20 identity", () => {
  it("exact contracts only; registry + send-contract rows cannot drift", () => {
    assert.equal(USDC.contract, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
    assert.equal(USDT.contract, "0xdAC17F958D2ee523a2206206994597C13D831ec7");
    assert.deepEqual(ERC20_SEND_ASSETS.map((a) => [a.id, a.contract, a.decimals]),
      OTHER_ECOSYSTEM_COINS.filter((c) => c.chain === "eth").map((c) => [c.id, c.contract, c.decimals]));
    const row = sendCapRow("ethereum.erc20-stable")!;
    assert.equal(row.enabled, true);
    assert.equal(row.unitCeiling, ERC20_SEND_CAP_UNITS);
    assert.equal(row.valueCapSol, ERC20_VALUE_CAP_SOL);
    assert.equal(ERC20_GAS_LIMIT, 100_000n);
  });
  it("copycat contract / other ERC-20 / symbol ids resolve to nothing", () => {
    assert.equal(erc20SendAsset("eth.dai"), null);
    assert.equal(erc20SendAsset("USDC"), null);
    assert.equal(erc20SendAsset("bsc.usdc"), null);
    assert.equal(erc20AssetByContract("0x1111111111111111111111111111111111111111"), null);
    assert.equal(erc20AssetByContract(USDC.contract.toLowerCase())?.id, "eth.usdc");
    assert.equal(erc20AssetByContract(USDT.contract)?.id, "eth.usdt");
  });
  it("calldata is exactly transfer(address,uint256), signer-built", () => {
    const data = erc20TransferCalldata(DEST, 1_000_000n);
    assert.equal(data.length, 68);
    assert.equal(bytesHex(data),
      "0xa9059cbb0000000000000000000000003535353535353535353535353535353535353535" +
      "00000000000000000000000000000000000000000000000000000000000f4240");
    assert.deepEqual(parseErc20TransferCalldata(data), { destination: DEST, amountUnits: 1_000_000n });
    assert.throws(() => erc20TransferCalldata(DEST, 50_000_001n), /Beta cap/);
    assert.throws(() => erc20TransferCalldata(DEST, 0n), /Beta cap/);
    assert.equal(erc20BalanceOfCalldata(FROM),
      `0x70a08231000000000000000000000000${FROM.slice(2).toLowerCase()}`);
    // approve / transferFrom selectors never parse as transfer.
    for (const selector of ["095ea7b3", "23b872dd", "d505accf"]) {
      const forged = Uint8Array.from(data);
      forged.set(Buffer.from(selector, "hex"), 0);
      assert.equal(parseErc20TransferCalldata(forged), null, selector);
    }
  });
});

describe("PR4 dual cap: 50 units + 1 SOL incl gas max, lower wins", () => {
  it("50 units at low value passes; cap+1 refuses", () => {
    assert.equal(checkErc20SendCap({ ...capBase, amountUnits: 50_000_000n }).ok, true);
    const over = checkErc20SendCap({ ...capBase, amountUnits: 50_000_001n });
    assert.equal(over.ok, false);
    if (!over.ok) assert.match(over.reason, /50 USDC/);
    assert.equal(checkErc20SendCap({ ...capBase, amountUnits: 0n }).ok, false);
  });
  it("value cap refuses under unit ceiling; gas maximum counts", () => {
    // 50 units * 0.03 SOL = 1.5 SOL value.
    const rich = [{ solPerUnit: 0.03, atMs: NOW }, { solPerUnit: 0.03, atMs: NOW }] as const;
    assert.equal(checkErc20SendCap({ ...capBase, amountUnits: 50_000_000n, tokenPrices: rich }).ok, false);
    // Token alone 0.505 SOL; gas max at ceiling 0.025 ETH * 50.5 = 1.26 SOL pushes over.
    assert.equal(checkErc20SendCap({ ...capBase, amountUnits: 50_000_000n, maxFeePerGas: ETH_MAX_FEE_PER_GAS_CEILING }).ok, false);
  });
  it("stale/divergent/unpriced on EITHER leg refuses; fee/gas ceilings refuse", () => {
    assert.equal(checkErc20SendCap({ ...capBase, tokenPrices: [null, TOKEN_PRICES[1]] }).ok, false);
    assert.equal(checkErc20SendCap({ ...capBase, ethPrices: [ETH_PRICES[0], null] }).ok, false);
    assert.equal(checkErc20SendCap({ ...capBase, tokenPrices: [{ solPerUnit: 0.01, atMs: NOW - 120_001 }, TOKEN_PRICES[1]] }).ok, false);
    assert.equal(checkErc20SendCap({ ...capBase, ethPrices: [{ solPerUnit: 50, atMs: NOW - 120_001 }, ETH_PRICES[1]] }).ok, false);
    assert.equal(checkErc20SendCap({ ...capBase, tokenPrices: [{ solPerUnit: 0.01, atMs: NOW }, { solPerUnit: 0.02, atMs: NOW }] }).ok, false);
    assert.equal(checkErc20SendCap({ ...capBase, ethPrices: [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 60, atMs: NOW }] }).ok, false);
    assert.equal(checkErc20SendCap({ ...capBase, gasLimit: 21_000n }).ok, false);
    assert.equal(checkErc20SendCap({ ...capBase, gasLimit: 100_001n }).ok, false);
    assert.equal(checkErc20SendCap({ ...capBase, maxFeePerGas: ETH_MAX_FEE_PER_GAS_CEILING + 1n }).ok, false);
    assert.equal(checkErc20SendCap({ ...capBase, maxPriorityFeePerGas: 3_000_000_000n }).ok, false);
  });
});

describe("PR4 signer (keystore)", () => {
  it("golden vectors: USDC + USDT, exact raw/hash/contract/value-0 shape", () => {
    const usdc = signErc20TransferFromPhrase(PHRASE, baseArgs);
    assert.equal(usdc.rawTx,
      "0x02f8b001808405f5e1008477359400830186a094a0b86991c6218b36c1d19d4a2e9eb0ce3606eb4880b844a9059cbb000000000000000000000000353535353535353535353535353535353535353500000000000000000000000000000000000000000000000000000000000f4240c080a0a819292f6f48037c6de9eed393ae8cff06f6fd33083a3c9c86b7691b513b629aa0482fbd2e30bd8307d8761bec08d9dcc526c61a3ff3ebf382a3a6bce6402d1ce0");
    assert.equal(usdc.hash, "0x37ad4496ecfb5bcf3d3185bdc4b63cd72307faf283d24a28c4b54396b05dc0cb");
    assert.deepEqual([usdc.from, usdc.to, usdc.contract], [FROM, DEST, USDC.contract]);
    const usdt = signErc20TransferFromPhrase(PHRASE, { ...baseArgs, assetId: "eth.usdt" });
    assert.equal(usdt.hash, "0x315f17451de1689ed3f661c00591175da6a359716d268dd556bfc23be15dc53b");
    assert.equal(usdt.contract, USDT.contract);
    assert.deepEqual(parseErc20RawTx(usdc.rawTx),
      { assetId: "eth.usdc", contract: USDC.contract, destination: DEST, amountUnits: 1_000_000n });
    assert.equal(parsePlainEthRawTx(usdc.rawTx), null, "ERC-20 never poses as plain ETH");
  });
  it("cap+1 / stale / copycat id / self / contract-as-recipient / bad checksum refuse, zero signatures", () => {
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...baseArgs, amountUnits: 50_000_001n }), /50 USDC/);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...baseArgs, tokenPrices: [null, null] }), /price/i);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...baseArgs, ethPrices: [{ solPerUnit: 50, atMs: NOW - 999_999 }, ETH_PRICES[1]] }), /stale/i);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE,
      { ...baseArgs, assetId: "eth.dai" as typeof baseArgs.assetId }), /Only USDC and USDT/);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...baseArgs, destination: FROM }), /own Ethereum/);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...baseArgs, destination: USDC.contract }), /contract itself/);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...baseArgs, destination: "0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed" }), /checksum/);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...baseArgs, expectedFrom: DEST }), /isn't the Ethereum sender/);
    assert.throws(() => signErc20TransferFromPhrase(PHRASE, { ...baseArgs, nowMs: NOW + 61_000 }), /expired/);
  });
  it("decode-check refuses approve/permit/copycat/wrong-chain/value/gas tampering", () => {
    const tx: EthTxFields = {
      chainId: 1n, nonce: 0n, maxPriorityFeePerGas: 100_000_000n, maxFeePerGas: 2_000_000_000n,
      gasLimit: ERC20_GAS_LIMIT, to: USDC.contract, value: 0n,
      data: erc20TransferCalldata(DEST, 1_000_000n), accessList: [],
    };
    const raw = ethTxRaw(tx, 0, 12345n, 6789n);
    assert.doesNotThrow(() => checkErc20RawTx(raw, tx, USDC, DEST, 1_000_000n));
    const withSelector = (hex: string) => {
      const data = Uint8Array.from(tx.data);
      data.set(Buffer.from(hex, "hex"), 0);
      return ethTxRaw({ ...tx, data }, 0, 12345n, 6789n);
    };
    assert.throws(() => checkErc20RawTx(withSelector("095ea7b3"), tx, USDC, DEST, 1_000_000n), /Transfer data changed/); // approve
    assert.throws(() => checkErc20RawTx(withSelector("d505accf"), tx, USDC, DEST, 1_000_000n), /Transfer data changed/); // permit
    assert.throws(() => checkErc20RawTx(withSelector("23b872dd"), tx, USDC, DEST, 1_000_000n), /Transfer data changed/); // transferFrom
    const tamper = (patch: Partial<EthTxFields>) => ethTxRaw({ ...tx, ...patch }, 0, 12345n, 6789n);
    assert.throws(() => checkErc20RawTx(tamper({ chainId: 56n }), tx, USDC, DEST, 1_000_000n), /Wrong Ethereum chain/);
    assert.throws(() => checkErc20RawTx(tamper({ to: "0x1111111111111111111111111111111111111111" }), tx, USDC, DEST, 1_000_000n), /Contract changed/);
    assert.throws(() => checkErc20RawTx(tamper({ to: USDT.contract }), tx, USDC, DEST, 1_000_000n), /Contract changed/);
    assert.throws(() => checkErc20RawTx(tamper({ value: 1n }), tx, USDC, DEST, 1_000_000n), /no ETH value/);
    assert.throws(() => checkErc20RawTx(tamper({ gasLimit: 21_000n }), tx, USDC, DEST, 1_000_000n), /Gas limit/);
    assert.throws(() => checkErc20RawTx(tamper({ accessList: [[DEST, []]] }), tx, USDC, DEST, 1_000_000n), /access list/);
    assert.throws(() => checkErc20RawTx(raw, tx, USDC, FROM, 1_000_000n), /Transfer data changed/);
    assert.throws(() => checkErc20RawTx(raw, tx, USDC, DEST, 2_000_000n), /Transfer data changed/);
  });
});

describe("PR4 relay + eth_call guards", () => {
  const tx: EthTxFields = {
    chainId: 1n, nonce: 0n, maxPriorityFeePerGas: 100_000_000n, maxFeePerGas: 2_000_000_000n,
    gasLimit: ERC20_GAS_LIMIT, to: USDC.contract, value: 0n,
    data: erc20TransferCalldata(DEST, 1_000_000n), accessList: [],
  };
  const rawHex = (patch: Partial<EthTxFields>) => bytesHex(ethTxRaw({ ...tx, ...patch }, 0, 12345n, 6789n));
  it("relay accepts only pinned transfer shape", () => {
    assert.equal(parseErc20RawTx(rawHex({}))?.assetId, "eth.usdc");
    assert.equal(parseErc20RawTx(rawHex({ chainId: 56n })), null);
    assert.equal(parseErc20RawTx(rawHex({ to: "0x1111111111111111111111111111111111111111" })), null);
    assert.equal(parseErc20RawTx(rawHex({ value: 1n })), null);
    assert.equal(parseErc20RawTx(rawHex({ gasLimit: 200_000n })), null);
    assert.equal(parseErc20RawTx(rawHex({ maxFeePerGas: ETH_MAX_FEE_PER_GAS_CEILING + 1n })), null);
    const approve = Uint8Array.from(tx.data);
    approve.set(Buffer.from("095ea7b3", "hex"), 0);
    assert.equal(parseErc20RawTx(rawHex({ data: approve })), null);
    // cap+1 amount in calldata (built raw, bypassing the builder cap)
    const over = Uint8Array.from(tx.data);
    over.set(Buffer.from((50_000_001n).toString(16).padStart(64, "0"), "hex"), 36);
    assert.equal(parseErc20RawTx(rawHex({ data: over })), null);
  });
  it("eth_call forwards only pinned balanceOf / transfer simulation", () => {
    const transfer = bytesHex(erc20TransferCalldata(DEST, 1_000_000n));
    assert.equal(erc20EthCallOk({ to: USDC.contract, data: erc20BalanceOfCalldata(FROM) }), true);
    assert.equal(erc20EthCallOk({ from: FROM, to: USDT.contract, data: transfer, value: "0x0" }), true);
    assert.equal(ethRpcParamsOk("eth_call", [{ to: USDC.contract, data: erc20BalanceOfCalldata(FROM) }, "latest"]), true);
    assert.equal(ethRpcParamsOk("eth_estimateGas", [{ to: USDC.contract, data: transfer }]), false);
    // approve, copycat, extra keys, nonzero value, wrong-case contract pin
    const approve = `0x095ea7b3${transfer.slice(10)}`;
    assert.equal(erc20EthCallOk({ from: FROM, to: USDC.contract, data: approve, value: "0x0" }), false);
    assert.equal(erc20EthCallOk({ to: "0x1111111111111111111111111111111111111111", data: erc20BalanceOfCalldata(FROM) }), false);
    assert.equal(erc20EthCallOk({ to: USDC.contract, data: erc20BalanceOfCalldata(FROM), gas: "0x5208" }), false);
    assert.equal(erc20EthCallOk({ from: FROM, to: USDC.contract, data: transfer, value: "0x1" }), false);
    assert.equal(erc20EthCallOk({ to: USDC.contract.toLowerCase(), data: erc20BalanceOfCalldata(FROM) }), false);
    assert.equal(erc20EthCallOk({ from: FROM, to: USDC.contract, data: bytesHex(erc20TransferCalldata(FROM, 1n)) }), false);
  });
});

describe("PR4 surfaces wiring (source guards)", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  it("picker live rows, coin doors, Practice simulated, other ERC-20 gated", () => {
    const panel = read("../../components/vela/spl-send-panel.tsx");
    assert.ok(panel.includes("prepareErc20Send") && panel.includes("signAndSendErc20"));
    assert.ok(panel.includes("OTHER_ECOSYSTEM_COINS.map"), "picker registry rows");
    assert.ok(!panel.includes("ERC-20 needs its own proof"), "stale gated copy gone");
    const sheets = read("../../components/vela/sheets.tsx");
    assert.ok(sheets.includes("Mainnet beta cap: ${erc20.sendCapWhole}"), "Practice names per-coin mainnet cap");
    assert.ok(sheets.includes("Practice simulated — nothing broadcasts"));
    assert.ok(!sheets.includes("ERC-20 needs its own proof"));
    const mainnet = read("./mainnet.ts");
    assert.ok(mainnet.includes("readErc20SendState") && mainnet.includes("ethProofNotLanded(p, hash)"));
    assert.ok(mainnet.includes("assetIdentity: asset.contract"), "full contract on review ledger");
  });
});
