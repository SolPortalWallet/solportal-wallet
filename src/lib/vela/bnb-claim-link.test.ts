// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BNB_CLAIM_EXPIRY_COPY, decodeBnbClaimFragment, encodeBnbClaimFragment,
  bnbClaimAlreadySettled, bnbClaimExpiryMs, isBnbClaimKey,
} from "@/lib/vela/bnb-claim-link";
import {
  BNB_CLAIM_CAP_WEI, BNB_CLAIM_FEE_WALLET, BNB_CLAIM_MIN_WEI, BNB_GAS_LIMIT,
  BNB_MAX_FEE_PER_GAS_CEILING, ETH_CLAIM_FEE_WALLET,
  bnbClaimFeeWei, bnbClaimGasReserveWei, bnbClaimSweep,
  checkBnbClaimFund, checkBnbRawTx, ethTxRaw,
  type BnbClaimFundIntent, type EthTxFields,
} from "@/lib/vela/eth-send";
import { decodeClaimFragment } from "@/lib/vela/claim-link";
import { decodeEthClaimFragment } from "@/lib/vela/eth-claim-link";

const NOW = 1_800_000_000_000;
const PRICES = [{ solPerUnit: 10, atMs: NOW }, { solPerUnit: 10.1, atMs: NOW }] as const;
const SENDER = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const ENVELOPE = "0x3535353535353535353535353535353535353535";
const intent = (over: Partial<BnbClaimFundIntent> = {}): BnbClaimFundIntent => ({
  envelopeAddress: ENVELOPE, feeDestination: BNB_CLAIM_FEE_WALLET,
  amountWei: 1_000_000_000_000_000n, reviewExpiresAtMs: NOW + 60_000, ...over,
});
const fund = (over: Partial<Parameters<typeof checkBnbClaimFund>[0]> = {}) => checkBnbClaimFund({
  intent: intent(), senderAddress: SENDER,
  maxFeePerGas: 50_000_000n, maxPriorityFeePerGas: 50_000_000n,
  prices: PRICES, nowMs: NOW, ...over,
});

describe("BNB claim PR1 pure rules", () => {
  it("fee pin equals Joe-confirmed ETH address", () => {
    assert.equal(BNB_CLAIM_FEE_WALLET, ETH_CLAIM_FEE_WALLET);
  });

  it("fragment round-trips b1m and refuses Solana/ETH/wrong-prefix/junk", () => {
    const key = new Uint8Array(32).fill(7);
    const fragment = encodeBnbClaimFragment(key);
    assert.match(fragment, /^b1m[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(decodeBnbClaimFragment(fragment), key);
    assert.deepEqual(decodeBnbClaimFragment(`#${fragment}`), key);
    assert.equal(decodeBnbClaimFragment(fragment.replace("b1m", "c1m")), null);
    assert.equal(decodeBnbClaimFragment(fragment.replace("b1m", "e1m")), null);
    assert.equal(decodeBnbClaimFragment(fragment.replace("b1m", "b1d")), null);
    assert.equal(decodeClaimFragment(fragment), null);
    assert.equal(decodeEthClaimFragment(fragment), null);
    assert.equal(decodeBnbClaimFragment("b1m"), null);
    assert.equal(decodeBnbClaimFragment(`${fragment}=`), null);
    assert.equal(decodeBnbClaimFragment(null), null);
    assert.equal(isBnbClaimKey(new Uint8Array(32)), false);
    assert.throws(() => encodeBnbClaimFragment(new Uint8Array(32)));
    assert.throws(() => encodeBnbClaimFragment(new Uint8Array(31).fill(1)));
  });

  it("fee 0.5% rounded up; reserve 2x headroom capped 0.00042 BNB", () => {
    assert.equal(bnbClaimFeeWei(1_000_000_000_000_000n), 5_000_000_000_000n);
    assert.equal(bnbClaimFeeWei(1n), 1n);
    assert.equal(bnbClaimGasReserveWei(50_000_000n), BNB_GAS_LIMIT * 50_000_000n * 2n);
    assert.equal(bnbClaimGasReserveWei(BNB_MAX_FEE_PER_GAS_CEILING), 420_000_000_000_000n);
    assert.equal(bnbClaimGasReserveWei(0n), 0n);
  });

  it("funding plan binds envelope+fee+reserve+gas in total debit", () => {
    const r = fund();
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.reserveWei, 2_100_000_000_000n);
    assert.equal(r.value.envelopeValueWei, 1_002_100_000_000_000n);
    assert.equal(r.value.feeWei, 5_000_000_000_000n);
    assert.equal(r.value.fundingGasMaxWei, 2_100_000_000_000n);
    assert.equal(r.value.totalDebitWei, 1_009_200_000_000_000n);
  });

  it("fee-owner self-pay allowed only for pinned wallet sender", () => {
    assert.equal(fund({ senderAddress: BNB_CLAIM_FEE_WALLET }).ok, true);
    assert.equal(fund({ intent: intent({ feeDestination: SENDER }) }).ok, false);
    assert.equal(fund({ intent: intent({ feeDestination: ENVELOPE }) }).ok, false);
    assert.equal(fund({ intent: intent({ envelopeAddress: BNB_CLAIM_FEE_WALLET }) }).ok, false);
  });

  it("cap bypass refuses min/unit/value/envelope/gas/price/expiry", () => {
    assert.equal(fund({ intent: intent({ amountWei: BNB_CLAIM_MIN_WEI - 1n }) }).ok, false);
    assert.equal(fund({ intent: intent({ amountWei: BNB_CLAIM_CAP_WEI + 1n }) }).ok, false);
    assert.equal(fund({ intent: intent({ amountWei: 60_000_000_000_000_000n }) }).ok, false);
    assert.equal(fund({
      intent: intent({ amountWei: BNB_CLAIM_CAP_WEI }),
      prices: [{ solPerUnit: 1, atMs: NOW }, { solPerUnit: 1, atMs: NOW }],
    }).ok, false);
    assert.equal(fund({ maxFeePerGas: BNB_MAX_FEE_PER_GAS_CEILING + 1n }).ok, false);
    assert.equal(fund({ maxPriorityFeePerGas: 60_000_000n }).ok, false);
    assert.equal(fund({ prices: [null, PRICES[1]] }).ok, false);
    assert.equal(fund({ prices: [{ solPerUnit: 10, atMs: NOW - 120_001 }, PRICES[1]] }).ok, false);
    assert.equal(fund({ prices: [{ solPerUnit: 10, atMs: NOW }, { solPerUnit: 12, atMs: NOW }] }).ok, false);
    assert.equal(fund({ intent: intent({ reviewExpiresAtMs: NOW }) }).ok, false);
    assert.equal(fund({ intent: intent({ envelopeAddress: SENDER }) }).ok, false);
    assert.equal(fund({ intent: intent({ envelopeAddress: "not-an-address" }) }).ok, false);
    assert.equal(fund({ senderAddress: "junk" }).ok, false);
    assert.equal(fund({ intent: intent({ feeDestination: BNB_CLAIM_FEE_WALLET.toLowerCase() }) }).ok, false);
    // BSC base fee pinned 0: priority is whole price, floor + equality bound.
    assert.equal(fund({ maxPriorityFeePerGas: 0n }).ok, false);
    assert.equal(fund({ maxFeePerGas: 100_000_000n }).ok, false);
    assert.equal(fund({ maxFeePerGas: 1n, maxPriorityFeePerGas: 1n }).ok, false);
  });

  it("sweep chunked 0.2, gas-eats-all refuses", () => {
    const base = { destination: SENDER, envelopeAddress: ENVELOPE, maxFeePerGas: 50_000_000n, maxPriorityFeePerGas: 50_000_000n };
    const r = bnbClaimSweep({ ...base, balanceWei: 1_002_100_000_000_000n });
    assert.equal(r.ok && r.value.valueWei, 1_001_050_000_000_000n);
    const topped = bnbClaimSweep({ ...base, balanceWei: 500_000_000_000_000_000n });
    assert.equal(topped.ok && topped.value.valueWei, BNB_CLAIM_CAP_WEI);
    assert.equal(topped.ok && topped.value.remainderWei, 500_000_000_000_000_000n - 1_050_000_000_000n - BNB_CLAIM_CAP_WEI);
    assert.equal(bnbClaimSweep({ ...base, balanceWei: 1_050_000_000_000n }).ok, false);
    assert.equal(bnbClaimSweep({ ...base, balanceWei: 1_000_000_000_000_000n, destination: ENVELOPE }).ok, false);
    assert.equal(bnbClaimSweep({ ...base, balanceWei: 1_000_000_000_000_000n, maxFeePerGas: BNB_MAX_FEE_PER_GAS_CEILING + 1n }).ok, false);
    assert.equal(bnbClaimSweep({ ...base, balanceWei: 1_000_000_000_000_000n, maxPriorityFeePerGas: 0n }).ok, false);
  });

  it("replay chain56 only; nonce race settles once; expiry reminder", () => {
    const tx: EthTxFields = {
      chainId: 56n, nonce: 0n, maxPriorityFeePerGas: 50_000_000n, maxFeePerGas: 50_000_000n,
      gasLimit: BNB_GAS_LIMIT, to: SENDER, value: 1_001_050_000_000_000n,
      data: new Uint8Array(0), accessList: [],
    };
    const raw = ethTxRaw(tx, 0, 1n, 1n);
    checkBnbRawTx(raw, tx);
    assert.throws(() => checkBnbRawTx(ethTxRaw({ ...tx, chainId: 1n }, 0, 1n, 1n), tx));
    assert.equal(bnbClaimAlreadySettled(0n, 0n), false);
    assert.equal(bnbClaimAlreadySettled(0n, 1n), true);
    assert.equal(bnbClaimExpiryMs(NOW, 7), NOW + 7 * 24 * 60 * 60 * 1000);
    assert.equal(bnbClaimExpiryMs(NOW, 2), null);
    assert.match(BNB_CLAIM_EXPIRY_COPY, /never returns by itself/);
  });
});
