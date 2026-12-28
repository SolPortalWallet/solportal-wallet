// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEVNET_GENESIS_HASH, MAINNET_GENESIS_HASH, assertClaimEscrowDevnet, submitClaimEscrow } from "./claim-escrow.ts";

describe("claim escrow client gate", () => {
  it("refuses every cluster and genesis that is not devnet", () => {
    assert.doesNotThrow(() => assertClaimEscrowDevnet("devnet", DEVNET_GENESIS_HASH));
    assert.throws(() => assertClaimEscrowDevnet("mainnet-beta", DEVNET_GENESIS_HASH), /cluster "mainnet-beta"/);
    assert.throws(() => assertClaimEscrowDevnet("devnet", MAINNET_GENESIS_HASH), /mainnet-beta RPC/);
    assert.throws(() => assertClaimEscrowDevnet("devnet", "localnet"), /unknown RPC genesis/);
    assert.throws(() => assertClaimEscrowDevnet("testnet", MAINNET_GENESIS_HASH), /cluster "testnet"/);
  });

  it("does not submit even after the devnet gate passes", () => {
    assert.throws(() => submitClaimEscrow("mainnet-beta", MAINNET_GENESIS_HASH), /devnet only/);
    assert.throws(() => submitClaimEscrow("devnet", DEVNET_GENESIS_HASH), /not deployable/);
  });
});
