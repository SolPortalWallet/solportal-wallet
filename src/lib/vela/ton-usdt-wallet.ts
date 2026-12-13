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
 * The one USDT jetton wallet for an owner, computed locally from the pinned code
 * and master — no network, no indexer, no server answer. @ton/core is passed in so
 * this pure module never pulls it into a bundle that did not already load it.
 * Throws on a non-workchain-0 owner or if the pinned code stops hashing to its pin.
 */
export function deriveUsdtJettonWallet(ton: TonCore, owner: InstanceType<TonCore["Address"]>) {
  return derivePinnedJettonWallet(ton, { symbol: "USDT", master: USDT_MASTER, walletCodeHex: USDT_WALLET_CODE_HEX, walletCodeHash: USDT_WALLET_CODE_HASH }, owner);
}

/**
 * The same proven layout for one pinned tradable entry (mainnet-core.ts table
 * only — callers resolve an id through that table and pass the entry; no
 * request, feed or RPC answer may supply these pins). NOT and DOGS share one
 * library-reference wallet code cell and exactly this layout, verified
 * 2026-12-13 against each master's own get_jetton_data code cell and
 * get_wallet_address for four owners each (vectors in ton-jetton.test.ts).
 * A jetton with a different layout (DUST, for one) must NOT be added through
 * this function; it needs its own proven variant. The server read still
 * fails closed on any get_wallet_address disagreement, so a master that
 * changes wallet code stops reads instead of using a stale derivation.
 */
export function derivePinnedJettonWallet(
  ton: TonCore,
  pins: { symbol: string; master: string; walletCodeHex: string; walletCodeHash: string },
  owner: InstanceType<TonCore["Address"]>,
) {
  if (owner.workChain !== 0) throw new Error("Use a regular TON wallet address (workchain 0).");
  const code = ton.Cell.fromHex(pins.walletCodeHex);
  if (code.hash().toString("hex") !== pins.walletCodeHash)
    throw new Error(`Pinned ${pins.symbol} wallet code mismatch. Nothing was sent.`);
  const data = ton.beginCell()
    .storeUint(0, 4) // status
    .storeCoins(0) // initial balance
    .storeAddress(owner)
    .storeAddress(ton.Address.parse(pins.master))
    .endCell();
  return ton.contractAddress(0, { code, data });
}
