// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The pinned Tether USD master and local jetton-wallet derivation, in a module with
 * NO imports: the keystore signer, the server read and the lazy TON panel all use it,
 * and a keystore import of panel-reached modules created a chunk cycle before
 * (scripts/keystore-chunk.test.mjs).
 */
export const USDT_MASTER = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";

/**
 * Local USDT jetton-wallet derivation (audit 2026-12-12 B-M2: identity used to trust
 * the server/Toncenter answer). The wallet code is Tether's library-reference cell,
 * pinned here by BoC and hash; initial data is status:uint4=0, balance:Coins=0,
 * owner, master. Provenance, checked 2026-12-12 — not taken on faith from any doc:
 * TON docs publish this code cell but a different data layout (owner, master,
 * varuint) that matches NO live wallet; the Tact cookbook's USDT layout above was
 * verified empirically against the pinned master's own get_wallet_address for six
 * public owners (four deployed wallets, two undeployed), a deployed wallet's
 * on-chain code cell (same hash) and data cell (exactly this layout, no trailing
 * bits/refs), and an independent indexer (tonapi) naming the same wallet. The six
 * vectors are pinned in ton-jetton.test.ts. If Tether ever changes the wallet code,
 * the server read still calls get_wallet_address and fails closed on disagreement
 * instead of silently using a stale derivation.
 */
export const USDT_WALLET_CODE_HEX =
  "b5ee9c72010101010023000842028f452d7a4dfd74066b682365177259ed05734435be76b5fd4bd5d8af2b7c3d68";
export const USDT_WALLET_CODE_HASH =
  "89468f02c78e570802e39979c8516fc38df07ea76a48357e0536f2ba7b3ee37b";

type TonCore = typeof import("@ton/core");

/**
 * The only jetton-wallet initial-data layouts SolPortal has proven, each
 * named per entry in the pinned table (mainnet-core.ts) and nowhere else:
 * no request, feed, RPC answer or caller input may choose one. "status4"
 * is USDT/NOT/DOGS (`status:uint4=0, balance:Coins=0, owner, master`);
 * "standard-code-ref" is the 2026-12-13 next-jettons variant
 * (`balance:Coins=0, owner, master, ^wallet_code`). Anything else throws.
 */
export type JettonWalletLayout = "status4" | "standard-code-ref" | "coins-owner-master-bit0";

/**
 * The one USDT jetton wallet for an owner, computed locally from the pinned code
 * and master — no network, no indexer, no server answer. @ton/core is passed in so
 * this pure module never pulls it into a bundle that did not already load it.
 * Throws on a non-workchain-0 owner or if the pinned code stops hashing to its pin.
 */
export function deriveUsdtJettonWallet(ton: TonCore, owner: InstanceType<TonCore["Address"]>) {
  return derivePinnedJettonWallet(ton, { symbol: "USDT", master: USDT_MASTER, walletCodeHex: USDT_WALLET_CODE_HEX, walletCodeHash: USDT_WALLET_CODE_HASH, walletLayout: "status4" }, owner);
}

/**
 * Local derivation for one pinned tradable entry (mainnet-core.ts table
 * only — callers resolve an id through that table and pass the entry; no
 * request, feed or RPC answer may supply these pins or the layout).
 * USDT/NOT/DOGS keep the status4 layout byte-identically (verified
 * 2026-12-12/13). FISH/UTYA/DUREV/Mittens/Yoda failed status4 on every
 * vector and matched standard-code-ref on all four owners each
 * (2026-12-13, vectors in ton-liquid-jettons.test.ts); the code cell in the
 * data reference is the same pinned, hash-checked cell, never a second
 * caller-supplied one. An unknown layout throws rather than guessing —
 * a jetton with a third layout needs its own proven variant first. The
 * server read still fails closed on any get_wallet_address disagreement,
 * so a master that changes wallet code stops reads instead of using a
 * stale derivation.
 */
export function derivePinnedJettonWallet(
  ton: TonCore,
  pins: { symbol: string; master: string; walletCodeHex: string; walletCodeHash: string; walletLayout: JettonWalletLayout },
  owner: InstanceType<TonCore["Address"]>,
) {
  if (owner.workChain !== 0) throw new Error("Use a regular TON wallet address (workchain 0).");
  const code = ton.Cell.fromHex(pins.walletCodeHex);
  if (code.hash().toString("hex") !== pins.walletCodeHash)
    throw new Error(`Pinned ${pins.symbol} wallet code mismatch. Nothing was sent.`);
  const master = ton.Address.parse(pins.master);
  let data;
  if (pins.walletLayout === "status4") {
    data = ton.beginCell()
      .storeUint(0, 4) // status
      .storeCoins(0) // initial balance
      .storeAddress(owner)
      .storeAddress(master)
      .endCell();
  } else if (pins.walletLayout === "standard-code-ref") {
    data = ton.beginCell()
      .storeCoins(0) // initial balance
      .storeAddress(owner)
      .storeAddress(master)
      .storeRef(code) // ^wallet_code: the pinned cell above, hash-checked
      .endCell();
  } else if (pins.walletLayout === "coins-owner-master-bit0") {
    data = ton.beginCell().storeCoins(0).storeAddress(owner).storeAddress(master).storeBit(0).endCell();
  } else {
    throw new Error(`Unknown pinned ${pins.symbol} wallet layout. Nothing was sent.`);
  }
  return ton.contractAddress(0, { code, data });
}

/**
 * The pinned tsTON master and LOCAL tsTON jetton-wallet derivation, in this
 * same import-free module (a separate module cycled the keystore chunk:
 * only the signer reaches it client-side, so the bundler folded it into
 * the mainnet chunk the keystore then imported back). The unstake destination is never server-named: the
 * 0x595f07bc burn opcode is the STANDARD TEP-74 burn, so a lying server
 * naming the user's USDT or other jetton wallet could have burned that
 * jetton instead. The signer derives the wallet from its own address and
 * fails closed on any disagreement with the server read.
 *
 * Provenance, 2026-12-13, checked against public mainnet data (read-only,
 * paced, no key): the wallet code is the exotic library-reference cell the
 * master's get_jetton_data names (cell hash 089621dd…, library code hash
 * 12bebb0d…, vectors file); initial data is `Coins 0 + owner + master +
 * 52 zero bits + ^wallet_code` (the 52 DAO/locked-balance bits a real
 * first-time StateInit carries). That derivation reproduces SIX deployed
 * mainnet tsTON wallets exactly (owner→wallet pairs pinned in
 * gram-staking.test.ts, TonAPI holders), the pinned master's own Toncenter
 * get_wallet_address independently named the same wallet for the first
 * pair, and that wallet's get_wallet_data returns this owner, this master
 * and a code cell hashing to the pin below. If the master ever changes the
 * wallet code, the server read still calls get_wallet_address and fails
 * closed on disagreement instead of using a stale derivation.
 */
export const TSTON_MASTER = "EQC98_qAmNEptUtPc7W6xdHh_ZHrBUFpw5Ft_IzNU20QAJav";
export const TSTON_WALLET_CODE_HEX =
  "b5ee9c720101010100230008420212bebb0dc8e202b7e26f721e2547e16bb9ebaec934f657d19f22e76d62bec878";
export const TSTON_WALLET_CODE_HASH =
  "089621dd77e0a9a4ae44279e592f13d6ab5c55decd60cc9ec36b7c2ae40d1595";



/**
 * The one tsTON jetton wallet for an owner, computed locally from the pinned
 * code and master — no network, no indexer, no server answer. @ton/core is
 * passed in so this pure module never pulls it into a bundle that did not
 * already load it. Throws on a non-workchain-0 owner or if the pinned code
 * stops hashing to its pin.
 */
export function deriveTsTonJettonWallet(ton: TonCore, owner: InstanceType<TonCore["Address"]>) {
  if (owner.workChain !== 0) throw new Error("Use a regular TON wallet address (workchain 0).");
  const code = ton.Cell.fromHex(TSTON_WALLET_CODE_HEX);
  if (code.hash().toString("hex") !== TSTON_WALLET_CODE_HASH)
    throw new Error("Pinned tsTON wallet code mismatch. Nothing was sent.");
  const data = ton.beginCell()
    .storeCoins(0) // initial balance
    .storeAddress(owner)
    .storeAddress(ton.Address.parse(TSTON_MASTER))
    .storeUint(0, 52) // DAO/locked-balance fields, zero in every proven StateInit
    .storeRef(code) // ^wallet_code: the pinned cell above, hash-checked
    .endCell();
  return ton.contractAddress(0, { code, data });
}
