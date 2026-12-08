// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BTC_PATH,
  EVM_PATH,
  TON_PATH,
  btcP2wpkhAddress,
  deriveMultichainAddresses,
  evmAddressFromPublicKey,
  toChecksumAddress,
  tonFriendlyAddress,
  tonV4R2AccountId,
} from "./mainnet-multichain.ts";
import { validateBtcAddress, validateEvmAddress } from "./chain-address.ts";
import { validateTonAddress } from "./xchain.ts";
import { keypairFromMnemonic } from "../../../extension/src/shared/keys.ts";

/** The standard public BIP39 test vector (all-zero entropy). Never holds real funds. */
const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const fromHex = (h: string) => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)));

describe("multichain receive addresses from the recovery phrase", () => {
  it("uses the standard paths", () => {
    assert.equal(EVM_PATH, "m/44'/60'/0'/0/0");
    assert.equal(BTC_PATH, "m/84'/0'/0'/0/0");
    assert.equal(TON_PATH, "m/44'/607'/0'");
  });

  it("matches the published vectors for the 'abandon … about' phrase", () => {
    const a = deriveMultichainAddresses(ABANDON);
    // Ethereum m/44'/60'/0'/0/0: MetaMask / ethers / iancoleman BIP39 tool.
    assert.equal(a.evm, "0x9858EfFD232B4033E47d90003D41EC34EcaEda94");
    // BIP84 reference test vector (bips/bip-0084.mediawiki, first receive address).
    assert.equal(a.btc, "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
    // TON m/44'/607'/0' v4R2: bip_utils test_bip44.py (Bip44Coins.TON default_address) and @ton/ton
    // WalletContractV4 + @ton/crypto deriveEd25519Path computed independently.
    assert.equal(a.ton, "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY");
  });

  it("is the same wallet whatever the spacing or case of the phrase, and leaves the Solana address alone", () => {
    const a = deriveMultichainAddresses(`  ${ABANDON.toUpperCase().replace(/ /g, "   ")} `);
    assert.equal(a.evm, "0x9858EfFD232B4033E47d90003D41EC34EcaEda94");
    assert.equal(keypairFromMnemonic(ABANDON).publicKey.toBase58(), "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk");
  });

  it("TON v4R2 address matches @ton/ton for other public BIP39 vectors", () => {
    // Public keys and addresses from @ton/crypto deriveEd25519Path(seed, [44, 607, 0]) + WalletContractV4 (workchain 0).
    const cases = [
      ["434908c4c092113fcced4eec061b09c02b7b8934a9ca555e2032505aab7558ea", "UQAT3OD7z1oIW9VfKvYxjBe5FHytgET5pnlf88Ed-bCnVflu", "EQAT3OD7z1oIW9VfKvYxjBe5FHytgET5pnlf88Ed-bCnVaSr"],
      ["5d6320a0546c2df0908f0477e1ade79226faf854d041548f846b58872de5213e", "UQAEumNikj21IkDvgbqy-BOEmtzF-_FSdifbjqso1feSUMMa", "EQAEumNikj21IkDvgbqy-BOEmtzF-_FSdifbjqso1feSUJ7f"],
      ["7952e94118f34607c75e23258dd9220d66ccac5a3ee074125c25068e8107bfbf", "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY", "EQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-U9d"],
    ] as const;
    for (const [pub, uq, eq] of cases) {
      const id = tonV4R2AccountId(fromHex(pub));
      assert.equal(tonFriendlyAddress(id), uq);
      assert.equal(tonFriendlyAddress(id, { bounceable: true }), eq);
    }
    assert.equal(deriveMultichainAddresses("legal winner thank year wave sausage worth useful legal winner thank yellow").ton, cases[0][1]);
    assert.equal(deriveMultichainAddresses("zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong").ton, cases[1][1]);
  });

  it("EIP-55 checksums the EVM address (EIP-55 spec examples)", () => {
    for (const a of ["0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359", "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB", "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb"])
      assert.equal(toChecksumAddress(a.toLowerCase()), a);
    // secp256k1 generator point G as the public key (well-known: 0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf, private key 1).
    const G = fromHex("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
    assert.equal(evmAddressFromPublicKey(G), "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf");
    assert.equal(btcP2wpkhAddress(G), "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", "BIP173 P2WPKH example (key = G)");
  });

  it("derives addresses that pass the app's own format checks", () => {
    const a = deriveMultichainAddresses(ABANDON);
    assert.ok(validateEvmAddress(a.evm).ok);
    const b = validateBtcAddress(a.btc);
    assert.ok(b.ok && b.type === "p2wpkh");
    const t = validateTonAddress(a.ton);
    assert.ok(t.ok && t.bounceable === false);
  });

  it("refuses an invalid phrase", () => {
    assert.throws(() => deriveMultichainAddresses("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon"), /Invalid recovery phrase/);
    assert.throws(() => deriveMultichainAddresses(""), /Invalid recovery phrase/);
  });
});
