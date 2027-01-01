// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import {
  ETH_FEE_MAX_CEILING_WEI, ETH_GAS_LIMIT, ETH_MAX_FEE_PER_GAS_CEILING,
  bytesHex, checkEthRawTx, checkEthSendCap, ethTxRaw, ethTxSigningPayload,
  formatEth, parseEth, validateEthDestination, type EthTxFields,
} from "@/lib/vela/eth-send";
import { deriveMultichainAddresses, signEthTransferFromPhrase, signEthTransferWithKey } from "@/lib/vela/mainnet-multichain";
import { ethRpcParamsOk } from "@/lib/vela/eth-rpc.server";
import { sendCapRow } from "@/lib/vela/send-contract";
import { ETH_SEND_CAP_WEI, ETH_VALUE_CAP_SOL, ethNotLandedProof, parsePlainEthRawTx } from "@/lib/vela/eth-send";

const NOW = 1_800_000_000_000;
const PRICES = [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 50.5, atMs: NOW }] as const;
const DEST = "0x3535353535353535353535353535353535353535";
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FROM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94"; // BIP39 abandon vector, m/44'/60'/0'/0/0

const baseArgs = {
  destination: DEST, amountWei: 500_000_000_000_000n, nonce: 0n,
  maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n,
  expectedFrom: FROM, prices: PRICES, nowMs: NOW, expiresAtMs: NOW + 60_000,
};

describe("PR3 ETH pure rules", () => {
  it("parse/format wei exact, junk refuses", () => {
    assert.equal(parseEth("0.0005"), 500_000_000_000_000n);
    assert.equal(parseEth("0.04"), 40_000_000_000_000_000n);
    assert.equal(parseEth("1"), 10n ** 18n);
    assert.equal(parseEth("0.0000000000000000001"), null);
    assert.equal(parseEth("-1"), null);
    assert.equal(parseEth("1e-3"), null);
    assert.equal(formatEth(500_000_000_000_000n), "0.0005");
    assert.equal(formatEth(0n), "0");
  });

  it("destination: zero/self/junk refuse, mixed case flagged for signer checksum", () => {
    assert.equal(validateEthDestination("0x0000000000000000000000000000000000000000").ok, false);
    assert.equal(validateEthDestination(FROM, FROM).ok, false);
    assert.equal(validateEthDestination(FROM.toLowerCase(), FROM).ok, false);
    assert.equal(validateEthDestination("3535353535353535353535353535353535353535").ok, false);
    const mixed = validateEthDestination(FROM);
    assert.equal(mixed.ok && mixed.value.mixedCase, true);
  });

  it("dual cap: 0.04 unit ceiling and 1 SOL value incl fee max, lower wins", () => {
    const ok = checkEthSendCap({ amountWei: 40_000_000_000_000_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n, gasLimit: ETH_GAS_LIMIT, prices: [{ solPerUnit: 10, atMs: NOW }, { solPerUnit: 10, atMs: NOW }], nowMs: NOW });
    assert.equal(ok.ok, true);
    const overUnit = checkEthSendCap({ amountWei: 40_000_000_000_000_001n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n, gasLimit: ETH_GAS_LIMIT, prices: PRICES, nowMs: NOW });
    assert.equal(overUnit.ok, false);
    // 0.02 ETH at 50.5 SOL/ETH = 1.01 SOL value: value cap refuses under unit ceiling.
    const overValue = checkEthSendCap({ amountWei: 20_000_000_000_000_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n, gasLimit: ETH_GAS_LIMIT, prices: PRICES, nowMs: NOW });
    assert.equal(overValue.ok, false);
    // Fee maximum counts toward value: amount alone under, amount+feeMax over.
    const feePushes = checkEthSendCap({ amountWei: 19_000_000_000_000_000n, maxFeePerGas: ETH_MAX_FEE_PER_GAS_CEILING, maxPriorityFeePerGas: 0n, gasLimit: ETH_GAS_LIMIT, prices: PRICES, nowMs: NOW });
    assert.equal(feePushes.ok, false);
  });

  it("fee ceilings + gas exact + stale/divergent/unpriced refuse", () => {
    const base = { amountWei: 1_000_000_000_000_000n, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n, gasLimit: ETH_GAS_LIMIT, prices: PRICES, nowMs: NOW };
    assert.equal(checkEthSendCap(base).ok, true);
    assert.equal(checkEthSendCap({ ...base, gasLimit: 21_001n }).ok, false);
    assert.equal(checkEthSendCap({ ...base, gasLimit: 100_000n }).ok, false);
    assert.equal(checkEthSendCap({ ...base, maxFeePerGas: ETH_MAX_FEE_PER_GAS_CEILING + 1n }).ok, false);
    assert.equal(checkEthSendCap({ ...base, maxPriorityFeePerGas: 26_000_000_000n }).ok, false);
    assert.equal(checkEthSendCap({ ...base, maxPriorityFeePerGas: 3_000_000_000n }).ok, false);
    assert.equal(checkEthSendCap({ ...base, prices: [null, PRICES[1]] }).ok, false);
    assert.equal(checkEthSendCap({ ...base, prices: [{ solPerUnit: 50, atMs: NOW - 120_001 }, PRICES[1]] }).ok, false);
    assert.equal(checkEthSendCap({ ...base, prices: [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 60, atMs: NOW }] }).ok, false);
    assert.equal(ETH_FEE_MAX_CEILING_WEI, 5_250_000_000_000_000n);
  });

  it("decode-check refuses tampered chain/data/access-list/value/recipient/gas", () => {
    const tx: EthTxFields = {
      chainId: 1n, nonce: 0n, maxPriorityFeePerGas: 100_000_000n, maxFeePerGas: 2_000_000_000n,
      gasLimit: ETH_GAS_LIMIT, to: DEST, value: 500_000_000_000_000n, data: new Uint8Array(0), accessList: [],
    };
    const raw = ethTxRaw(tx, 0, 12345n, 6789n);
    assert.doesNotThrow(() => checkEthRawTx(raw, tx));
    const tamper = (patch: Partial<EthTxFields>) => ethTxRaw({ ...tx, ...patch }, 0, 12345n, 6789n);
    assert.throws(() => checkEthRawTx(tamper({ chainId: 56n }), tx), /Wrong Ethereum chain/);
    assert.throws(() => checkEthRawTx(tamper({ data: Uint8Array.of(0xa9, 0x05, 0x9c, 0xbb) }), tx), /no contract data/);
    assert.throws(() => checkEthRawTx(tamper({ accessList: [[DEST, []]] }), tx), /no access list/);
    assert.throws(() => checkEthRawTx(tamper({ value: tx.value + 1n }), tx), /Amount changed/);
    assert.throws(() => checkEthRawTx(tamper({ to: FROM }), tx), /Recipient changed/);
    assert.throws(() => checkEthRawTx(tamper({ gasLimit: 100_000n }), tx), /Gas limit/);
    assert.throws(() => checkEthRawTx(tamper({ nonce: 1n }), tx), /Nonce changed/);
    assert.throws(() => checkEthRawTx(Uint8Array.of(0x00, ...raw.subarray(1)), tx), /type-2/);
    assert.throws(() => checkEthRawTx(Uint8Array.of(...raw, 0x00), tx), /shape/);
  });
});

describe("PR3 ETH signer (keystore)", () => {
  it("golden vector: abandon phrase, 0.0005 ETH, exact raw + hash + recovered sender", () => {
    assert.equal(deriveMultichainAddresses(PHRASE).evm, FROM);
    const signed = signEthTransferFromPhrase(PHRASE, baseArgs);
    assert.equal(signed.from, FROM);
    assert.equal(signed.to, DEST);
    assert.equal(signed.rawTx,
      "0x02f87101808405f5e10084773594008252089435353535353535353535353535353535353535358701c6bf5263400080c001a0e301ff2434a72386884e703d666f129f5d7b923f94ad9bd5fe8de60a4c42a361a03e3d1f31a77a6b1ac292b73eeb542155a9ac7c0024c19e84668b72098985335a");
    assert.equal(signed.hash, "0x305f18603025b43c303afb07fe2cb5fbe2c629bf2522c03b460d8eaa26f21271");
    // Independently recover the signer from the signature + payload.
    const tx: EthTxFields = {
      chainId: 1n, nonce: 0n, maxPriorityFeePerGas: 100_000_000n, maxFeePerGas: 2_000_000_000n,
      gasLimit: ETH_GAS_LIMIT, to: DEST, value: 500_000_000_000_000n, data: new Uint8Array(0), accessList: [],
    };
    const digest = keccak_256(ethTxSigningPayload(tx));
    const raw = Buffer.from(signed.rawTx.slice(2), "hex");
    const r = raw.subarray(raw.length - 65, raw.length - 33); // 01 a0 <r32> a0 <s32>
    const s = raw.subarray(raw.length - 32);
    const recovered = secp256k1.Point.fromBytes(
      secp256k1.recoverPublicKey(Uint8Array.of(1, ...r, ...s), digest, { prehash: false }),
    ).toBytes(false);
    assert.equal(bytesHex(keccak_256(recovered.subarray(1)).subarray(12)), FROM.toLowerCase());
  });

  it("cap+1 / value-over / stale / bad checksum / self / wrong sender refuse, zero signatures", () => {
    assert.throws(() => signEthTransferFromPhrase(PHRASE, { ...baseArgs, amountWei: 40_000_000_000_000_001n }), /0\.04 ETH/);
    assert.throws(() => signEthTransferFromPhrase(PHRASE, { ...baseArgs, amountWei: 20_000_000_000_000_000n }), /1 SOL of value/);
    assert.throws(() => signEthTransferFromPhrase(PHRASE, { ...baseArgs, prices: [null, null] }), /price/i);
    assert.throws(() => signEthTransferFromPhrase(PHRASE, { ...baseArgs, nowMs: NOW + 61_000 }), /expired/);
    // Flip one checksum letter case: EIP-55 must refuse.
    assert.throws(() => signEthTransferFromPhrase(PHRASE, { ...baseArgs, destination: "0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed" }), /checksum/);
    assert.throws(() => signEthTransferFromPhrase(PHRASE, { ...baseArgs, destination: FROM }), /own Ethereum/);
    assert.throws(() => signEthTransferFromPhrase(PHRASE, { ...baseArgs, expectedFrom: DEST }), /isn't the Ethereum sender/);
    assert.throws(() => signEthTransferFromPhrase(PHRASE, { ...baseArgs, maxFeePerGas: ETH_MAX_FEE_PER_GAS_CEILING + 1n }), /ceiling/);
    assert.throws(() => signEthTransferWithKey(new Uint8Array(31), baseArgs), /Bad Ethereum key/);
  });

  it("all-lowercase destination signs and normalizes to checksum form", () => {
    const signed = signEthTransferFromPhrase(PHRASE, { ...baseArgs, destination: DEST.toLowerCase() });
    assert.equal(signed.to, DEST);
  });
});

describe("PR3 ETH RPC proxy allowlist", () => {
  it("only allowlisted methods/shapes; no eth_call, no arbitrary RPC", () => {
    assert.equal(ethRpcParamsOk("eth_chainId", []), true);
    assert.equal(ethRpcParamsOk("eth_getBalance", [DEST, "latest"]), true);
    assert.equal(ethRpcParamsOk("eth_getTransactionCount", [DEST, "pending"]), true);
    assert.equal(ethRpcParamsOk("eth_getCode", [DEST, "latest"]), true);
    assert.equal(ethRpcParamsOk("eth_sendRawTransaction", ["0x02f871"]), true);
    // eth_call paramsOk is structural only; handler exact-pins via erc20EthCallOk (erc20-send.test).
    assert.equal(ethRpcParamsOk("eth_call", [{ to: DEST, data: "0x70a08231" }, "latest"]), true);
    assert.equal(ethRpcParamsOk("eth_call", [{ to: DEST, data: "0x70a08231" }, "pending"]), false);
    assert.equal(ethRpcParamsOk("eth_call", [{ to: "0x1234", data: "0x70a08231" }, "latest"]), false);
    assert.equal(ethRpcParamsOk("eth_estimateGas", [{ to: DEST }]), false);
    assert.equal(ethRpcParamsOk("eth_sendTransaction", [{ to: DEST }]), false);
    assert.equal(ethRpcParamsOk("personal_sign", ["0x00", DEST]), false);
    assert.equal(ethRpcParamsOk("eth_getBalance", [DEST, "0x1234"]), false);
    assert.equal(ethRpcParamsOk("eth_getBalance", ["0x1234", "latest"]), false);
    assert.equal(ethRpcParamsOk("eth_sendRawTransaction", ["0xf871"]), false); // legacy type refused
    assert.equal(ethRpcParamsOk("eth_sendRawTransaction", [`0x02${"ab".repeat(1100)}`]), false); // >1024-byte bound (swap raw ~700)
    assert.equal(ethRpcParamsOk("eth_getTransactionReceipt", ["0x1234"]), false);
  });
});

describe("PR3 registry drift + relay guard", () => {
  it("cap constants mirror the send-contract registry row", () => {
    const row = sendCapRow("ethereum.native");
    assert.equal(row?.enabled, true);
    assert.equal(row?.unitCeiling, ETH_SEND_CAP_WEI);
    assert.equal(row?.valueCapSol, ETH_VALUE_CAP_SOL);
  });
  it("relay guard accepts only plain-send shape", () => {
    const signed = signEthTransferFromPhrase(PHRASE, baseArgs);
    assert.deepEqual(parsePlainEthRawTx(signed.rawTx), { to: DEST, value: baseArgs.amountWei });
    assert.equal(parsePlainEthRawTx("0x02dead"), null);
    const withData = bytesHex(ethTxRaw({ chainId: 1n, nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 2n, gasLimit: ETH_GAS_LIMIT, to: DEST, value: 1n, data: Uint8Array.of(0xa9, 0x05, 0x9c, 0xbb), accessList: [] }, 0, 1n, 1n));
    assert.equal(parsePlainEthRawTx(withData), null); // ERC-20 calldata never relays
  });
  it("precompile destination refuses", () => {
    assert.equal(validateEthDestination("0x0000000000000000000000000000000000000001").ok, false);
  });
});

describe("PR3 lock-clear proof", () => {
  const base = { reviewedNonce: 5n, receiptA: "absent" as const, receiptB: "absent" as const };
  it("pending mempool state (equal nonce, no receipt) must NOT clear", () => {
    assert.equal(ethNotLandedProof({ ...base, latestNonceA: 5n, latestNonceB: 5n }), false);
  });
  it("strict nonce advance both sides + explicit absence clears", () => {
    assert.equal(ethNotLandedProof({ ...base, latestNonceA: 6n, latestNonceB: 6n }), true);
  });
  it("present/unreadable receipt or disagreeing/unreadable nonce never clears", () => {
    assert.equal(ethNotLandedProof({ ...base, latestNonceA: 6n, latestNonceB: 6n, receiptA: "present" }), false);
    assert.equal(ethNotLandedProof({ ...base, latestNonceA: 6n, latestNonceB: 6n, receiptB: "unreadable" }), false);
    assert.equal(ethNotLandedProof({ ...base, latestNonceA: 6n, latestNonceB: 7n }), false);
    assert.equal(ethNotLandedProof({ ...base, latestNonceA: null, latestNonceB: 6n }), false);
  });
});
