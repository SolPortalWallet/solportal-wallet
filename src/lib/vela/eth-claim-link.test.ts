// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ETH_CLAIM_EXPIRY_COPY, decodeEthClaimFragment, encodeEthClaimFragment,
  ethClaimAlreadySettled, ethClaimExpiryMs, isEthClaimKey,
} from "@/lib/vela/eth-claim-link";
import {
  ETH_CLAIM_CAP_WEI, ETH_CLAIM_MIN_WEI, ETH_GAS_LIMIT, ETH_MAX_FEE_PER_GAS_CEILING,
  checkEthClaimFund, checkEthRawTx, ethClaimFeeWei, ethClaimGasReserveWei, ethClaimSweep,
  ethTxRaw, type EthClaimFundIntent, type EthTxFields,
} from "@/lib/vela/eth-send";
import { decodeClaimFragment } from "@/lib/vela/claim-link";

const NOW = 1_800_000_000_000;
const PRICES = [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 50.5, atMs: NOW }] as const;
const SENDER = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const ENVELOPE = "0x3535353535353535353535353535353535353535";
const FEE_DEST = "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995"; // pinned ETH_CLAIM_FEE_WALLET
const intent = (over: Partial<EthClaimFundIntent> = {}): EthClaimFundIntent => ({
  envelopeAddress: ENVELOPE, feeDestination: FEE_DEST,
  amountWei: 1_000_000_000_000_000n, reviewExpiresAtMs: NOW + 60_000, ...over,
});
const fund = (over: Partial<Parameters<typeof checkEthClaimFund>[0]> = {}) => checkEthClaimFund({
  intent: intent(), senderAddress: SENDER,
  maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n,
  prices: PRICES, nowMs: NOW, ...over,
});

describe("ETH claim PR1 pure rules", () => {
  it("fragment round-trips e1m and refuses Solana/wrong-prefix/junk", () => {
    const key = new Uint8Array(32).fill(7);
    const fragment = encodeEthClaimFragment(key);
    assert.match(fragment, /^e1m[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(decodeEthClaimFragment(fragment), key);
    assert.deepEqual(decodeEthClaimFragment(`#${fragment}`), key);
    // Cross-chain confusion refuses both ways.
    assert.equal(decodeEthClaimFragment(fragment.replace("e1m", "c1m")), null);
    assert.equal(decodeEthClaimFragment(fragment.replace("e1m", "e1d")), null);
    assert.equal(decodeClaimFragment(fragment), null);
    assert.equal(decodeEthClaimFragment("e1m"), null);
    assert.equal(decodeEthClaimFragment(`${fragment}=`), null);
    assert.equal(decodeEthClaimFragment(null), null);
    assert.equal(decodeEthClaimFragment(undefined), null);
    // Zero key and curve-order key are not usable envelope keys.
    assert.equal(isEthClaimKey(new Uint8Array(32)), false);
    assert.throws(() => encodeEthClaimFragment(new Uint8Array(32)));
    assert.throws(() => encodeEthClaimFragment(new Uint8Array(31).fill(1)));
  });

  it("fee is 0.5% rounded up; reserve is 2x headroom capped at ceiling", () => {
    assert.equal(ethClaimFeeWei(1_000_000_000_000_000n), 5_000_000_000_000n);
    assert.equal(ethClaimFeeWei(1n), 1n);
    assert.equal(ethClaimFeeWei(0n), 0n);
    assert.equal(ethClaimGasReserveWei(2_000_000_000n), ETH_GAS_LIMIT * 2_000_000_000n * 2n);
    assert.equal(ethClaimGasReserveWei(ETH_MAX_FEE_PER_GAS_CEILING), ETH_GAS_LIMIT * ETH_MAX_FEE_PER_GAS_CEILING);
    assert.equal(ethClaimGasReserveWei(0n), 0n);
  });

  it("funding plan binds envelope+fee+reserve+gas in total debit", () => {
    const r = fund();
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.reserveWei, 84_000_000_000_000n);
    assert.equal(r.value.envelopeValueWei, 1_084_000_000_000_000n);
    assert.equal(r.value.feeWei, 5_000_000_000_000n);
    assert.equal(r.value.fundingGasMaxWei, 84_000_000_000_000n);
    assert.equal(r.value.totalDebitWei, 1_173_000_000_000_000n);
  });

  it("cap bypass refuses: minimum, unit cap, value cap incl reserve/fee/gas, envelope leg", () => {
    assert.equal(fund({ intent: intent({ amountWei: ETH_CLAIM_MIN_WEI - 1n }) }).ok, false);
    assert.equal(fund({ intent: intent({ amountWei: ETH_CLAIM_CAP_WEI + 1n }) }).ok, false);
    // 0.01 ETH at 50.5 SOL/ETH = 0.505 SOL before fee/reserve/gas: value cap refuses.
    assert.equal(fund({ intent: intent({ amountWei: 10_000_000_000_000_000n }) }).ok, false);
    // Amount at unit cap + reserve breaks the plain-send envelope leg.
    assert.equal(fund({
      intent: intent({ amountWei: ETH_CLAIM_CAP_WEI }),
      prices: [{ solPerUnit: 1, atMs: NOW }, { solPerUnit: 1, atMs: NOW }],
    }).ok, false);
    // Gas ceilings and stale/divergent/unpriced refuse.
    assert.equal(fund({ maxFeePerGas: ETH_MAX_FEE_PER_GAS_CEILING + 1n }).ok, false);
    assert.equal(fund({ maxPriorityFeePerGas: 3_000_000_000n }).ok, false);
    assert.equal(fund({ prices: [null, PRICES[1]] }).ok, false);
    assert.equal(fund({ prices: [{ solPerUnit: 50, atMs: NOW - 120_001 }, PRICES[1]] }).ok, false);
    assert.equal(fund({ prices: [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 60, atMs: NOW }] }).ok, false);
    assert.equal(fund({ intent: intent({ reviewExpiresAtMs: NOW }) }).ok, false);
    assert.equal(fund({ intent: intent({ reviewExpiresAtMs: NOW + 600_001 }) }).ok, false);
  });

  it("fee-skip refuses: fee to sender, fee to envelope, envelope is sender, junk destinations", () => {
    assert.equal(fund({ intent: intent({ feeDestination: SENDER }) }).ok, false);
    assert.equal(fund({ intent: intent({ feeDestination: SENDER.toLowerCase() }) }).ok, false);
    assert.equal(fund({ intent: intent({ feeDestination: ENVELOPE }) }).ok, false);
    assert.equal(fund({ intent: intent({ envelopeAddress: SENDER }) }).ok, false);
    assert.equal(fund({ intent: intent({ feeDestination: "0x0000000000000000000000000000000000000000" }) }).ok, false);
    assert.equal(fund({ intent: intent({ envelopeAddress: "not-an-address" }) }).ok, false);
  });

  it("sweep pays balance minus gas incl unused reserve and top-up; gas-eats-all refuses", () => {
    const base = {
      destination: SENDER, envelopeAddress: ENVELOPE,
      maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n,
    };
    const r = ethClaimSweep({ ...base, balanceWei: 1_084_000_000_000_000n });
    assert.equal(r.ok && r.value.valueWei, 1_042_000_000_000_000n);
    // Top-up past relay cap sweeps chunked at 0.04 ETH, remainder next nonce.
    const topped = ethClaimSweep({ ...base, balanceWei: 100_000_000_000_000_000n });
    assert.equal(topped.ok && topped.value.valueWei, ETH_CLAIM_CAP_WEI);
    assert.equal(topped.ok && topped.value.remainderWei, 100_000_000_000_000_000n - 42_000_000_000_000n - ETH_CLAIM_CAP_WEI);
    assert.equal(ethClaimSweep({ ...base, balanceWei: 42_000_000_000_000n }).ok, false);
    assert.equal(ethClaimSweep({ ...base, balanceWei: 1n }).ok, false);
    assert.equal(ethClaimSweep({ ...base, balanceWei: 1_000_000_000_000_000n, destination: ENVELOPE }).ok, false);
    assert.equal(ethClaimSweep({ ...base, balanceWei: 1_000_000_000_000_000n, maxFeePerGas: ETH_MAX_FEE_PER_GAS_CEILING + 1n }).ok, false);
  });

  it("replay: sweep raw tx decode-check refuses wrong chain; nonce race settles once", () => {
    const tx: EthTxFields = {
      chainId: 1n, nonce: 0n, maxPriorityFeePerGas: 100_000_000n, maxFeePerGas: 2_000_000_000n,
      gasLimit: ETH_GAS_LIMIT, to: SENDER, value: 1_042_000_000_000_000n,
      data: new Uint8Array(0), accessList: [],
    };
    const raw = ethTxRaw(tx, 0, 1n, 1n);
    checkEthRawTx(raw, tx);
    assert.throws(() => checkEthRawTx(ethTxRaw({ ...tx, chainId: 56n }, 0, 1n, 1n), tx));
    assert.throws(() => checkEthRawTx(raw, { ...tx, nonce: 1n }));
    assert.equal(ethClaimAlreadySettled(0n, 0n), false);
    assert.equal(ethClaimAlreadySettled(0n, 1n), true);
  });

  it("expiry is 1/7/30 reminder only, copy never promises auto-return", () => {
    assert.equal(ethClaimExpiryMs(NOW, 7), NOW + 7 * 24 * 60 * 60 * 1000);
    assert.equal(ethClaimExpiryMs(NOW, 2), null);
    assert.match(ETH_CLAIM_EXPIRY_COPY, /never returns by itself/);
    assert.doesNotMatch(ETH_CLAIM_EXPIRY_COPY, /automatically returns|auto-return(s|ed)? to you/);
  });
});
