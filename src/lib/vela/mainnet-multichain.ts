// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Multichain receive addresses (phase 1): the Ethereum / BNB Smart Chain, Bitcoin and TON addresses
 * that belong to the SAME BIP39 recovery phrase as the Solana wallet. Key-handling code: it lives in
 * the separately loaded keystore chunk (scripts/key-bundle.mjs) and runs only on this device.
 *
 * Only PUBLIC addresses (and, for TON, one signed public message) leave this module. Every private
 * key is derived, used once, and wiped; nothing secret is stored or sent anywhere.
 *
 * Paths (all from the standard BIP39 seed, empty passphrase, same as the Solana wallet):
 * - EVM  m/44'/60'/0'/0/0  BIP32 secp256k1, keccak-256 address, EIP-55 checksum. One address serves
 *        Ethereum, BNB Smart Chain and Base (same as MetaMask / Trust Wallet / Phantom).
 * - BTC  m/84'/0'/0'/0/0   BIP84 native segwit P2WPKH (bc1q…), same as Trust Wallet / Phantom / Electrum BIP84.
 * - TON  m/44'/607'/0'     SLIP-0010 ed25519 (Trust Wallet / MyTonWallet / TON "multichain mnemonic",
 *        TEP-0003 §3.1), wallet v4R2, workchain 0, subwallet 698983191, user-friendly non-bounceable (UQ…).
 *
 * Test vectors (BIP39 "abandon ×11 about"): see mainnet-multichain.test.ts.
 */
import { HDKey as Bip32 } from "@scure/bip32";
import { bech32 } from "@scure/base";
import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { HDKey as Slip10 } from "micro-ed25519-hdkey";
import { Buffer } from "buffer";
import { normalizePhrase } from "../../../extension/src/shared/phrase.ts";
import { assertJettonSendCap, assertTonSendCap, checkTonComment, JETTON_SEND_VALUE_CAP_GRAM, TON_COMMENT_MAX_BYTES, TON_SEND_CAP_NANO, TON_SEND_CAP_TON, USDT_GAS_NANO, USDT_SEND_CAP, USDT_SEND_CAP_UNITS } from "./mainnet-core.ts";
export type JettonPriceQuote = { solPerUnit: number; atMs: number };
import { derivePinnedJettonWallet, deriveTsTonJettonWallet, deriveUsdtJettonWallet } from "./ton-usdt-wallet.ts";
import {
  BEP20_GAS_LIMIT, BNB_CHAIN_ID, BNB_GAS_LIMIT, ERC20_GAS_LIMIT, ETH_CHAIN_ID, ETH_GAS_LIMIT,
  bep20SendAsset, bep20TransferCalldata, bytesHex, checkBep20RawTx, checkBep20SendCap,
  checkBnbRawTx, checkBnbSendCap, checkErc20RawTx, checkErc20SendCap,
  checkBnbClaimFund, checkEthClaimFund, checkEthRawTx, checkEthSendCap, erc20SendAsset, erc20TransferCalldata, ethTxRaw,
  ethTxSigningPayload, validateBnbDestination, validateEthDestination,
  type Bep20SendAssetId, type BnbClaimFundIntent, type BnbClaimFundPlan, type Erc20SendAssetId, type EthClaimFundIntent, type EthClaimFundPlan, type EthTxFields,
  bnbClaimSweep, ethClaimSweep, isBnbClaimKey, isEthClaimKey, BNB_CLAIM_FEE_WALLET,
  ETH_SWAP_APPROVE_GAS_LIMIT, ETH_SWAP_FEE_WALLET, ETH_SWAP_GAS_LIMIT, UNISWAP_SWAP_ROUTER02,
  checkEthSwapApproveRawTx, checkEthSwapPlan, checkEthSwapRawTx,
  ethSwapApproveCalldata, ethSwapMulticallCalldata,
  type EthSwapIntent, type EthSwapPlan,
} from "./eth-send.ts";
import {
  BTC_DUST_SATS, BTC_MAX_FEE_RATE_SAT_VB, BTC_MAX_INPUTS, BTC_MIN_INPUT_SATS,
  btcSighashPreimage, btcTxVsize, bytesToHex, checkBtcRawTx, checkBtcSendCap,
  parseBtcClaimFundingRawTx, parseBtcClaimSweepRawTx, parseBtcRawTx,
  planBtcClaimFunding, planBtcClaimSweep, p2wpkhScript, p2wpkhScriptCode,
  selectBtcUtxos, serializeBtcTx, validateBtcDestination,
  type BtcClaimFundIntent, type BtcClaimFundingPlan, type BtcClaimSweepPlan,
  type BtcTxPlan, type BtcUtxo,
} from "./btc-send.ts";
import { isBtcClaimKey } from "./btc-claim-link.ts";
import {
  PANCAKE_SMART_ROUTER, bnbSwapApproveCalldata, bnbSwapCalldata, checkBnbSwap,
  checkBnbSwapApproveRawTx, checkBnbSwapFeeRawTx, checkBnbSwapRawTx,
  type BnbSwapIntent, type BnbSwapPlan,
} from "./bnb-swap.ts";
import type { PriceQuote } from "./send-contract.ts";
import { TON_V4_SUBWALLET, V4R2_CODE_BOC, tonFriendlyAddress, tonV4R2AccountId } from "./ton-v4r2.ts";
import { parseTonFriendlyAddress, tonAccountRawKey, tonClaimFeeWallet, tonClaimFundingDestRefused, tonClaimSenderSubwallet, TON_CLAIM_FEE_BPS, TON_CLAIM_FEE_RESERVE_NANO, TON_CLAIM_MIN_AMOUNT_NANO, type TonClaimNetwork } from "./ton-address-codec.ts";

export { TON_V4_SUBWALLET, tonFriendlyAddress, tonV4R2AccountId };
import {
  DEDUST_JETTON_ATTACH_NANO, DEDUST_JETTON_FORWARD_NANO, DEDUST_NATIVE_GAS_NANO, DEDUST_NATIVE_VAULT,
  STONFI_BUY_GAS_NANO, STONFI_FEE_ADDRESS, STONFI_JETTON_ATTACH_NANO, STONFI_JETTON_FORWARD_NANO, STONFI_REF_FEE_BPS,
  assertDedustTradeCap, assertMarketSellCap, dedustJetton, dedustMinimumOut, stonfiJetton, type DedustDirection, type DedustJetton, type StonfiJetton, type TradableJettonId,
  GRAM_STAKE_RESERVE_NANO, GRAM_UNSTAKE_ATTACH_NANO, TONSTAKERS_POOL, assertGramStakeCap, assertGramUnstakeCap,
} from "./mainnet-core.ts";

export const EVM_PATH = "m/44'/60'/0'/0/0";
export const BTC_PATH = "m/84'/0'/0'/0/0";
export const BTC_CHANGE_PATH = "m/84'/0'/0'/1/0";
export const TON_PATH = "m/44'/607'/0'";

/** Public receive addresses for one recovery phrase. */
export type MultichainAddresses = {
  /** EIP-55 checksummed 0x address: Ethereum, BNB Smart Chain and Base. */
  evm: string;
  /** Native segwit bc1q… address. */
  btc: string;
  /** Own BTC change bc1q… (m/84'/0'/0'/1/0); PR6 change returns here only. */
  btcChange: string;
  /** TON wallet v4R2, user-friendly non-bounceable (UQ…), mainnet. */
  ton: string;
};

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/* ---------------- EVM ---------------- */

/** EIP-55 mixed-case checksum of a 40-hex-character address body. */
export function toChecksumAddress(addressHex: string): string {
  const lower = addressHex.toLowerCase().replace(/^0x/, "");
  const h = hex(keccak_256(new TextEncoder().encode(lower)));
  let out = "0x";
  for (let i = 0; i < 40; i++) out += parseInt(h[i]!, 16) >= 8 ? lower[i]!.toUpperCase() : lower[i]!;
  return out;
}

/** 0x address of a secp256k1 public key (33-byte compressed or 65-byte uncompressed). */
export function evmAddressFromPublicKey(pub: Uint8Array): string {
  const full = pub.length === 65 ? pub : secp256k1.Point.fromBytes(pub).toBytes(false);
  return toChecksumAddress(hex(keccak_256(full.subarray(1)).subarray(12)));
}

/* ---------------- BTC ---------------- */

/** bc1q… P2WPKH address of a 33-byte compressed secp256k1 public key. */
export function btcP2wpkhAddress(pub: Uint8Array): string {
  if (pub.length !== 33) throw new Error("P2WPKH needs a compressed public key.");
  const h160 = ripemd160(sha256(pub));
  return bech32.encode("bc", [0, ...bech32.toWords(h160)]);
}

/* ---------------- TON (wallet v4R2) ---------------- */

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const part of parts) {
    out.set(part, o);
    o += part.length;
  }
  return out;
}

/* ---------------- from a recovery phrase ---------------- */

/**
 * Every receive address for a BIP39 phrase. Throws on an invalid phrase. Private keys and the seed
 * are wiped before returning (best effort: JS can't guarantee no copy is left in memory).
 */
export function deriveMultichainAddresses(phrase: string): MultichainAddresses {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  const root = Bip32.fromMasterSeed(seed);
  try {
    const evmNode = root.derive(EVM_PATH);
    const btcNode = root.derive(BTC_PATH);
    const btcChangeNode = root.derive(BTC_CHANGE_PATH);
    const evm = evmAddressFromPublicKey(evmNode.publicKey!);
    const btc = btcP2wpkhAddress(btcNode.publicKey!);
    const btcChange = btcP2wpkhAddress(btcChangeNode.publicKey!);
    evmNode.wipePrivateData();
    btcNode.wipePrivateData();
    btcChangeNode.wipePrivateData();

    const tonNode = Slip10.fromMasterSeed(hex(seed)).derive(TON_PATH);
    const tonPriv = tonNode.privateKey;
    const tonPub = ed25519.getPublicKey(tonPriv);
    tonPriv.fill(0);
    const ton = tonFriendlyAddress(tonV4R2AccountId(tonPub));
    return { evm, btc, btcChange, ton };
  } finally {
    root.wipePrivateData();
    seed.fill(0);
  }
}

/* ---------------- TON sending (v4R2, PR B) ---------------- */

/**
 * Cells/messages come from @ton/core (MIT, ton-org/ton), loaded lazily here so it stays in
 * the keystore chunk and Buffer exists before it evaluates. Signing is the noble ed25519
 * already used for derivation — no new crypto, and @ton/ton itself (HTTP client, axios/zod)
 * is deliberately not a dependency. The v4R2 code cell lives in ton-v4r2.ts, shared with
 * claim links; a test pins the signed BoC byte-for-byte to @ton/ton 16.3.0 output.
 */
export type TonTransferArgs = {
  /** Friendly mainnet workchain-0 address (EQ…/UQ…); raw form is refused for sending. */
  destination: string;
  amountNano: bigint;
  bounce: boolean;
  comment: string | null;
  seqno: number;
  validUntil: number;
  /** Include StateInit (account uninitialized). Decided by account state, never seqno alone. */
  deploy: boolean;
};
/**
 * `estimateBody` is the same wallet body with a 64-byte ZERO signature, for fee estimation
 * only (Toncenter ignore_chksig) — the signed body never leaves the device before broadcast,
 * so an estimator/server cannot broadcast an approved-but-aborted send. `bodyHash` is the hex
 * cell hash of the real signed body, used to bind confirmation to this exact message
 * (Toncenter in_msg.body_hash); a hash alone cannot be broadcast.
 */
export type SignedTonTransfer = { boc: string; estimateBody: string; bodyHash: string; initCode: string | null; initData: string | null; from: string };

/**
 * Signed-message expiry must sit near DEVICE time, whatever an RPC claimed the time was:
 * a far-future sync_utime must not mint a long-lived signed message that can be withheld
 * and broadcast later, and a past one is refused instead of signing a dead message.
 * In-app window now-30 .. now+300; clients ask for about now+120. (TON Connect has its
 * own >now+15 .. now+900 bound in signTonConnectWithKey.)
 */
function assertTonExpiry(validUntil: number): void {
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(validUntil) || validUntil <= now - 30 || validUntil > now + 300)
    throw new Error("Bad message expiry. Nothing was sent — check the device clock and try again.");
}

/** Sign one native transfer with a raw 32-byte TON key. Exported for vectors; app code uses the phrase path. */
export async function signTonTransferWithKey(privateKey: Uint8Array, args: TonTransferArgs): Promise<SignedTonTransfer> {
  assertTonSendCap(args.amountNano); // exact nanotons being signed, not UI state
  const c = checkTonComment(args.comment);
  if (!c.ok) throw new Error(c.error);
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff) throw new Error("Bad wallet seqno.");
  assertTonExpiry(args.validUntil);
  if (args.destination.trim().length !== 48) throw new Error("Use the full TON wallet address (EQ… or UQ…), not the raw form.");
  const g = globalThis as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = Buffer;
  const ton = await import("@ton/core");
  let dest;
  try {
    const f = ton.Address.parseFriendly(args.destination.trim());
    if (f.isTestOnly) throw new Error("That's a TON testnet address.");
    dest = f.address;
  } catch (e) {
    throw e instanceof Error && e.message.includes("testnet") ? e : new Error("That isn't a valid TON address.");
  }
  if (dest.workChain !== 0) throw new Error("Use a regular TON wallet address (workchain 0).");
  const pub = ed25519.getPublicKey(privateKey);
  const from = tonFriendlyAddress(tonV4R2AccountId(pub));
  // Identity, not string: workchain + account hash, so EQ/UQ (any alphabet) of this wallet refuse.
  if (dest.equals(ton.Address.parse(from))) throw new Error("That's this wallet's own TON address.");
  const code = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
  const data = ton.beginCell().storeUint(0, 32).storeUint(TON_V4_SUBWALLET, 32).storeBuffer(Buffer.from(pub)).storeBit(0).endCell();
  const init = args.deploy ? { code, data } : undefined;
  // v4 external body: signature, wallet_id, valid_until, seqno, opcode 0, send mode, one internal message.
  // Mode 3 = PAY_GAS_SEPARATELY | IGNORE_ERRORS: recipient gets exactly the amount; the caller
  // must verify the landed out message (ton-send.ts), since action errors are ignored on-chain.
  const signing = ton.beginCell()
    .storeUint(TON_V4_SUBWALLET, 32)
    .storeUint(args.validUntil, 32)
    .storeUint(args.seqno, 32)
    .storeUint(0, 8)
    .storeUint(3, 8)
    .storeRef(ton.beginCell().store(ton.storeMessageRelaxed(ton.internal({
      to: dest, value: args.amountNano, bounce: args.bounce,
      body: c.comment ? ton.comment(c.comment) : undefined,
    }))));
  const signature = ed25519.sign(signing.endCell().hash(), privateKey);
  const body = ton.beginCell().storeBuffer(Buffer.from(signature)).storeBuilder(signing).endCell();
  const estimateBody = ton.beginCell().storeBuffer(Buffer.alloc(64)).storeBuilder(signing).endCell(); // zero signature: fee estimate only
  const msg = ton.beginCell().store(ton.storeMessage(ton.external({ to: ton.Address.parse(from), init, body }))).endCell();
  return {
    boc: msg.toBoc().toString("base64"), estimateBody: estimateBody.toBoc().toString("base64"), bodyHash: body.hash().toString("hex"),
    initCode: init ? code.toBoc().toString("base64") : null,
    initData: init ? data.toBoc().toString("base64") : null, from,
  };
}

/** Derive the TON key from the phrase, sign once, wipe. Only the signed public message leaves. */
export async function signTonTransferFromPhrase(phrase: string, args: TonTransferArgs): Promise<SignedTonTransfer> {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  try {
    const node = Slip10.fromMasterSeed(hex(seed)).derive(TON_PATH);
    try { return await signTonTransferWithKey(node.privateKey, args); }
    finally { node.privateKey.fill(0); }
  } finally { seed.fill(0); }
}

/* ---------------- GRAM claim funding (dedicated sender per network) ---------------- */

/** One funding leg as guarded by ton-claim-link.ts before it reaches the signer. */
export type TonClaimFundingLegArg = { to: string; valueNano: bigint; bounce: boolean };
export type TonClaimFundingArgs = {
  /** Defaults to testnet for legacy callers; mainnet must be named explicitly. */
  network?: TonClaimNetwork;
  legs: TonClaimFundingLegArg[];
  seqno: number;
  validUntil: number;
  deploy: boolean;
};

/**
 * Sign the exact GRAM claim funding legs (claim + fee) as one v4
 * message, mode 1 per leg (pay gas separately, NO ignore-errors bit, so an
 * action failure is not silently swallowed). Every leg must carry the named
 * network's flag (mainnet legs unflagged, testnet legs testnet-flagged —
 * never converted), bounce=false, 2-3 legs, total within the 10 GRAM placed
 * cap plus its 0.5% fee. The caller guards legs against the reviewed plan
 * (guardTonClaimFundingLegs); this signer re-checks shape/cap/network so a
 * mutated caller cannot widen it. Sender is the dedicated per-network
 * subwallet account (never the main wallet account): TON bodies carry no
 * chain id, so distinct sender accounts per network keep a signed body from
 * being replayable across networks at equal seqno. The fee leg is bound to the pinned fee wallet's raw account
 * (tonClaimFundingDestRefused): claim/partner legs may pay neither the fee
 * account nor this key's main wallet account, no leg may fund the sender,
 * and the fee leg is the one exact exemption from the main-account refusal
 * (the pin may be Joe's main TON account). Friendly-form flags stay strict:
 * every leg testnet-flagged and non-bounceable, so EQ/UQ/kQ forms of the
 * pin refuse on flag even though the raw account matches.
 */
export async function signTonClaimFundingWithKey(privateKey: Uint8Array, args: TonClaimFundingArgs): Promise<SignedTonTransfer> {
  // Exactly 2 legs while the partner map is empty/inert: a third leg could
  // only divert value to an arbitrary address. Partner activation must move
  // the pin into the light codec and teach this signer dest+share in the
  // same reviewed PR — until then a 3-leg seal fails closed, nothing sent.
  if (!Array.isArray(args.legs) || args.legs.length !== 2)
    throw new Error("The GRAM claim funding changed since review. Nothing was sent.");
  let total = 0n;
  for (const leg of args.legs) {
    if (leg.bounce !== false || typeof leg.valueNano !== "bigint" || leg.valueNano <= 0n)
      throw new Error("The GRAM claim funding changed since review. Nothing was sent.");
    total += leg.valueNano;
  }
  const network: TonClaimNetwork = args.network ?? "testnet";
  // 10 GRAM placed cap + 0.5% fee on at most 9.95 GRAM, rounded up.
  if (total > 10_000_000_000n + 49_750_000n) throw new Error("Over the beta limit for claim links (10 GRAM per link).");
  // Leg split bound too, not just total: claim leg at most 10 placed, fee
  // legs together at most the max 0.5% fee.
  if (args.legs[0]!.valueNano > 10_000_000_000n ||
      args.legs.slice(1).reduce((a, l) => a + l.valueNano, 0n) > 49_750_000n)
    throw new Error("Over the beta limit for claim links (10 GRAM per link).");
  // Exact split, not just bounds (2026-12-19 Medium): leg0 is amount + the
  // 0.05 reserve, amount at least the 0.1 minimum, and the fee leg is
  // exactly ceil(0.5% of amount) — a mutated caller cannot shave the fee
  // to 1 nano or inflate the placed amount past what review showed.
  const amountNano = args.legs[0]!.valueNano - TON_CLAIM_FEE_RESERVE_NANO;
  const exactFeeNano = (amountNano * BigInt(TON_CLAIM_FEE_BPS) + 9_999n) / 10_000n;
  if (amountNano < TON_CLAIM_MIN_AMOUNT_NANO || args.legs[1]!.valueNano !== exactFeeNano)
    throw new Error("The GRAM claim funding changed since review. Nothing was sent.");
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff) throw new Error("Bad wallet seqno.");
  assertTonExpiry(args.validUntil);
  const g = globalThis as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = Buffer;
  const ton = await import("@ton/core");
  const dests = args.legs.map((leg) => {
    let f;
    try { f = ton.Address.parseFriendly(leg.to.trim()); } catch { throw new Error("The GRAM claim funding changed since review. Nothing was sent."); }
    if (f.isTestOnly !== (network === "testnet") || f.isBounceable || f.address.workChain !== 0)
      throw new Error("The GRAM claim funding changed since review. Nothing was sent.");
    return f.address;
  });
  const pub = ed25519.getPublicKey(privateKey);
  const senderSubwallet = tonClaimSenderSubwallet(network);
  const accountId = tonV4R2AccountId(pub, senderSubwallet);
  const feeParsed = parseTonFriendlyAddress(tonClaimFeeWallet(network));
  if (!feeParsed) throw new Error("The GRAM claim funding changed since review. Nothing was sent.");
  if (tonClaimFundingDestRefused(
    dests.map((d) => tonAccountRawKey(new Uint8Array(d.hash))),
    tonAccountRawKey(feeParsed.accountId),
    tonAccountRawKey(accountId),
    tonAccountRawKey(tonV4R2AccountId(pub, TON_V4_SUBWALLET)),
  )) throw new Error("The GRAM claim funding changed since review. Nothing was sent.");
  const from = tonFriendlyAddress(accountId, { testOnly: network === "testnet" });
  const code = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
  const data = ton.beginCell().storeUint(0, 32).storeUint(senderSubwallet, 32).storeBuffer(Buffer.from(pub)).storeBit(0).endCell();
  const init = args.deploy ? { code, data } : undefined;
  const signing = ton.beginCell()
    .storeUint(senderSubwallet, 32)
    .storeUint(args.validUntil, 32)
    .storeUint(args.seqno, 32)
    .storeUint(0, 8);
  args.legs.forEach((leg, i) => {
    signing.storeUint(1, 8).storeRef(ton.beginCell().store(ton.storeMessageRelaxed(ton.internal({
      to: dests[i]!, value: leg.valueNano, bounce: false,
    }))));
  });
  const signature = ed25519.sign(signing.endCell().hash(), privateKey);
  const body = ton.beginCell().storeBuffer(Buffer.from(signature)).storeBuilder(signing).endCell();
  const estimateBody = ton.beginCell().storeBuffer(Buffer.alloc(64)).storeBuilder(signing).endCell();
  const msg = ton.beginCell().store(ton.storeMessage(ton.external({ to: ton.Address.parse(from), init, body }))).endCell();
  return {
    boc: msg.toBoc().toString("base64"), estimateBody: estimateBody.toBoc().toString("base64"), bodyHash: body.hash().toString("hex"),
    initCode: init ? code.toBoc().toString("base64") : null,
    initData: init ? data.toBoc().toString("base64") : null, from,
  };
}

/** Derive the TON key from the phrase, sign claim funding once, wipe. */
export async function signTonClaimFundingFromPhrase(phrase: string, args: TonClaimFundingArgs): Promise<SignedTonTransfer> {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  try {
    const node = Slip10.fromMasterSeed(hex(seed)).derive(TON_PATH);
    try { return await signTonClaimFundingWithKey(node.privateKey, args); }
    finally { node.privateKey.fill(0); }
  } finally { seed.fill(0); }
}

/* ---------------- USDT jetton sending (TEP-74, jettons PR A) ---------------- */

/** Dedicated claim sender address for a phrase on `network` (funding target). */
export function tonClaimSenderAddressFromPhrase(phrase: string, network: TonClaimNetwork): string {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  try {
    const node = Slip10.fromMasterSeed(hex(seed)).derive(TON_PATH);
    try {
      const pub = ed25519.getPublicKey(node.privateKey);
      return tonFriendlyAddress(tonV4R2AccountId(pub, tonClaimSenderSubwallet(network)), { testOnly: network === "testnet" });
    } finally { node.privateKey.fill(0); }
  } finally { seed.fill(0); }
}

/** Dedicated testnet claim sender address for a phrase (faucet target). */
export function tonClaimTestnetSenderAddressFromPhrase(phrase: string): string {
  return tonClaimSenderAddressFromPhrase(phrase, "testnet");
}

export type TonJettonArgs = {
  /** Pinned registry id only. Absent = USDT (the original plain-send path). */
  jettonId?: TradableJettonId;
  /** Two fresh GRAM-per-whole-coin quotes; signer refuses stale/divergent/unpriced
   *  and enforces the 25 GRAM-equivalent value cap on the exact units signed. */
  prices: readonly [JettonPriceQuote | null, JettonPriceQuote | null];
  nowMs: number;
  /** Sender's own jetton wallet (friendly form) as read by the server proxy. Not trusted:
   *  the signer re-derives it locally from the pinned code/master and refuses any other. */
  jettonWallet: string;
  /** Recipient OWNER wallet, friendly mainnet workchain-0. Their jetton wallet is derived on-chain. */
  destination: string;
  /** Elementary units at the pinned decimals. Dual cap asserted here. */
  amountUnits: bigint;
  queryId: bigint;
  comment: string | null;
  seqno: number;
  validUntil: number;
  deploy: boolean;
};

/**
 * Sign one TEP-74 jetton transfer for a pinned registry jetton. The signer
 * fixes what callers must not raise: per-jetton unit ceiling + 25
 * GRAM-equivalent value cap (two fresh prices, higher wins), 0.1 GRAM
 * attached gas, bounce=true, 1 nanoton forward, excesses back to this
 * wallet, no custom payload. Native sending above is untouched.
 */
export async function signTonJettonWithKey(privateKey: Uint8Array, args: TonJettonArgs): Promise<SignedTonTransfer> {
  const entry = assertJettonSendCap(args.jettonId ?? "usdt", args.amountUnits);
  // Fresh two-source price, inline: keystore chunk loads no app modules.
  const [qa, qb] = [args.prices?.[0] ?? null, args.prices?.[1] ?? null];
  if (!qa || !qb || !Number.isFinite(args.nowMs)) throw new Error("No fresh price for this coin, so the beta cap can't be checked. Sending is paused for it.");
  for (const q of [qa, qb]) {
    if (!Number.isFinite(q.solPerUnit) || q.solPerUnit <= 0) throw new Error("Price for this coin isn't usable, so the beta cap can't be checked.");
    if (!Number.isFinite(q.atMs) || args.nowMs - q.atMs > 120_000 || q.atMs > args.nowMs) throw new Error("Price is stale. Refresh and review again before sending.");
  }
  const hi = Math.max(qa.solPerUnit, qb.solPerUnit);
  const lo = Math.min(qa.solPerUnit, qb.solPerUnit);
  if ((hi - lo) / lo > 0.05) throw new Error("Price sources disagree, so the beta cap can't be checked safely.");
  const scale = 10n ** BigInt(entry.decimals);
  const valueGram = (Number(args.amountUnits / scale) + Number(args.amountUnits % scale) / Number(scale)) * hi;
  if (!Number.isFinite(valueGram) || valueGram > JETTON_SEND_VALUE_CAP_GRAM)
    throw new Error(`Beta cap: up to ${JETTON_SEND_VALUE_CAP_GRAM} GRAM of value per ${entry.symbol} send. Nothing was sent.`);
  const c = checkTonComment(args.comment);
  if (!c.ok) throw new Error(c.error);
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff) throw new Error("Bad wallet seqno.");
  assertTonExpiry(args.validUntil);
  if (args.queryId < 0n || args.queryId >= 2n ** 64n) throw new Error("Bad query id.");
  const g = globalThis as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = Buffer;
  const ton = await import("@ton/core");
  const parse = (value: string) => {
    if (value.trim().length !== 48) throw new Error("Use the full TON wallet address (EQ… or UQ…), not the raw form.");
    let a;
    try {
      const f = ton.Address.parseFriendly(value.trim());
      if (f.isTestOnly) throw new Error("That's a TON testnet address.");
      a = f.address;
    } catch (e) {
      throw e instanceof Error && e.message.includes("testnet") ? e : new Error("That isn't a valid TON address.");
    }
    if (a.workChain !== 0) throw new Error("Use a regular TON wallet address (workchain 0).");
    return a;
  };
  const jettonWallet = parse(args.jettonWallet);
  const dest = parse(args.destination);
  const pub = ed25519.getPublicKey(privateKey);
  const from = tonFriendlyAddress(tonV4R2AccountId(pub));
  const own = ton.Address.parse(from);
  if (dest.equals(own)) throw new Error("That's this wallet's own TON address.");
  // Identity is proven here, on the device, from the pinned wallet code,
  // master and layout for this exact registry entry (ton-usdt-wallet.ts).
  // Whatever the server or Toncenter named, only this wallet's own locally
  // derived jetton wallet for that master can be signed to.
  if (!jettonWallet.equals(derivePinnedJettonWallet(ton, entry, own))) throw new Error("Jetton wallet mismatch. Nothing was sent.");
  if (jettonWallet.equals(own) || jettonWallet.equals(dest)) throw new Error("Jetton wallet mismatch. Nothing was sent.");
  // Paste-the-contract guard: master/pool/vault/router are not wallets.
  for (const pinned of [entry.master, entry.pool, "jettonVault" in entry ? entry.jettonVault : entry.router]) {
    try { if (dest.equals(ton.Address.parse(pinned))) throw new Error(`That's the ${entry.symbol} contract, not a wallet address. Nothing was sent.`); } catch (e) {
      if (e instanceof Error && e.message.includes("contract, not a wallet")) throw e;
    }
  }
  // transfer#0f8a7ea5 query_id amount destination response_destination
  // custom_payload:(Maybe ^Cell)=none forward_ton_amount=1 forward_payload:(Either Cell ^Cell)
  const transfer = ton.beginCell()
    .storeUint(0x0f8a7ea5, 32)
    .storeUint(args.queryId, 64)
    .storeCoins(args.amountUnits)
    .storeAddress(dest)
    .storeAddress(own)
    .storeBit(0)
    .storeCoins(1n);
  if (c.comment) transfer.storeBit(1).storeRef(ton.comment(c.comment));
  else transfer.storeBit(0);
  const code = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
  const data = ton.beginCell().storeUint(0, 32).storeUint(TON_V4_SUBWALLET, 32).storeBuffer(Buffer.from(pub)).storeBit(0).endCell();
  const init = args.deploy ? { code, data } : undefined;
  const signing = ton.beginCell()
    .storeUint(TON_V4_SUBWALLET, 32)
    .storeUint(args.validUntil, 32)
    .storeUint(args.seqno, 32)
    .storeUint(0, 8)
    .storeUint(3, 8)
    .storeRef(ton.beginCell().store(ton.storeMessageRelaxed(ton.internal({
      to: jettonWallet, value: USDT_GAS_NANO, bounce: true, body: transfer.endCell(),
    }))));
  const signature = ed25519.sign(signing.endCell().hash(), privateKey);
  const body = ton.beginCell().storeBuffer(Buffer.from(signature)).storeBuilder(signing).endCell();
  const estimateBody = ton.beginCell().storeBuffer(Buffer.alloc(64)).storeBuilder(signing).endCell(); // zero signature: fee estimate only
  const msg = ton.beginCell().store(ton.storeMessage(ton.external({ to: own, init, body }))).endCell();
  return {
    boc: msg.toBoc().toString("base64"), estimateBody: estimateBody.toBoc().toString("base64"), bodyHash: body.hash().toString("hex"),
    initCode: init ? code.toBoc().toString("base64") : null,
    initData: init ? data.toBoc().toString("base64") : null, from,
  };
}

/** Derive the TON key from the phrase, sign one jetton transfer, wipe. */
export async function signTonJettonFromPhrase(phrase: string, args: TonJettonArgs): Promise<SignedTonTransfer> {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  try {
    const node = Slip10.fromMasterSeed(hex(seed)).derive(TON_PATH);
    try { return await signTonJettonWithKey(node.privateKey, args); }
    finally { node.privateKey.fill(0); }
  } finally { seed.fill(0); }
}

/* ---------------- DeDust TON <-> pinned jettons (first-party, Telegram) ---------------- */

/**
 * The ONE first-party DEX signer, deliberately not TON Connect: apps still get
 * DEX opcodes refused below. The caller names only a table id, direction, exact
 * input, the reviewed estimate and slippage — never a BoC, master, pool, vault,
 * recipient, gas or minimum. Identity comes from mainnet-core.ts, the recipient is always this
 * wallet, gas is the official guide's fixed amounts, and the minimum is
 * recomputed here from estimate + slippage. Payloads are byte-identical to
 * @dedust/sdk 0.8.7 output for fixed vectors (ton-trade-signer.test.ts):
 * native vault swap#ea06185d, jetton forward swap#e3a0d482 inside a TEP-74
 * transfer, params = deadline, own recipient, no referral/fulfill/reject.
 */
export type DedustTradeArgs = {
  /** Table id only (mainnet-core.ts); an address or symbol here refuses. */
  jettonId: TradableJettonId;
  direction: DedustDirection;
  /** Nanotons for TON_TO_JETTON, the entry's elementary units for JETTON_TO_TON. Cap asserted here. */
  amountIn: bigint;
  /** Reviewed estimate in the output asset's units; the limit is recomputed from it. */
  estimatedOut: bigint;
  slippageBps: number;
  queryId: bigint;
  seqno: number;
  validUntil: number;
  /** Pool deadline (unix seconds), signer-bounded near device time. */
  deadline: number;
  deploy: boolean;
};
export type SignedDedustTrade = SignedTonTransfer & {
  /** Exact internal destination/value signed, so the client can refuse a mismatch before broadcast. */
  destination: string;
  valueNano: string;
  minimumOut: string;
};

/** Swap params cell: deadline:uint32 recipient referral:(addr_none) fulfill:none reject:none. */
function dedustParams(ton: typeof import("@ton/core"), own: InstanceType<TonCore["Address"]>, deadline: number) {
  return ton.beginCell().storeUint(deadline, 32).storeAddress(own).storeAddress(null).storeBit(0).storeBit(0).endCell();
}

/**
 * The swap body cells, exported for SDK byte vectors. Pins only: there is no
 * parameter for pool or vault, only the table entry the signer resolved from
 * an id; the signer passes only its own address. Returns the body to sign and, for
 * the jetton direction, the forward cell inside it.
 */
export function dedustSwapBody(ton: typeof import("@ton/core"), own: InstanceType<TonCore["Address"]>, entry: DedustJetton, args: {
  direction: DedustDirection; amountIn: bigint; minimumOut: bigint; queryId: bigint; deadline: number;
}) {
  const pool = ton.Address.parse(entry.pool);
  const params = dedustParams(ton, own, args.deadline);
  if (args.direction === "TON_TO_JETTON") {
    // swap#ea06185d query_id amount pool given_in(0):1bit limit next:none params
    const body = ton.beginCell()
      .storeUint(0xea06185d, 32).storeUint(args.queryId, 64).storeCoins(args.amountIn)
      .storeAddress(pool).storeUint(0, 1).storeCoins(args.minimumOut).storeBit(0).storeRef(params).endCell();
    return { body, forward: null };
  }
  // swap#e3a0d482 pool given_in(0):1bit limit next:none params, forwarded by TEP-74
  const forward = ton.beginCell()
    .storeUint(0xe3a0d482, 32).storeAddress(pool).storeUint(0, 1)
    .storeCoins(args.minimumOut).storeBit(0).storeRef(params).endCell();
  const body = ton.beginCell()
    .storeUint(0x0f8a7ea5, 32).storeUint(args.queryId, 64).storeCoins(args.amountIn)
    .storeAddress(ton.Address.parse(entry.jettonVault)).storeAddress(own)
    .storeBit(0).storeCoins(DEDUST_JETTON_FORWARD_NANO).storeBit(1).storeRef(forward).endCell();
  return { body, forward };
}

/** Sign one DeDust trade with a raw TON key. Exported for vectors; app code uses the phrase path. */
export async function signDedustTradeWithKey(privateKey: Uint8Array, args: DedustTradeArgs): Promise<SignedDedustTrade> {
  const entry = dedustJetton(args.jettonId);
  if (!entry || (args.direction !== "TON_TO_JETTON" && args.direction !== "JETTON_TO_TON"))
    throw new Error("Only GRAM with a coin SolPortal trades is available. Nothing was sent.");
  assertDedustTradeCap(entry, args.direction, args.amountIn);
  if (args.estimatedOut <= 0n || args.estimatedOut >= 2n ** 64n) throw new Error("Bad quote. Nothing was sent.");
  const minimumOut = dedustMinimumOut(args.estimatedOut, args.slippageBps);
  if (minimumOut === null) throw new Error("Bad quote or slippage. Nothing was sent.");
  assertMarketSellCap(entry, args.direction, args.estimatedOut, minimumOut);
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff) throw new Error("Bad wallet seqno.");
  assertTonExpiry(args.validUntil);
  // Deadline near device time whatever an RPC claimed: at/after the wallet
  // expiry (the pool may settle after the outer message lands), never more
  // than 5 minutes out, never already dead.
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(args.deadline) || args.deadline <= now || args.deadline < args.validUntil || args.deadline > now + 300)
    throw new Error("Bad trade deadline. Nothing was sent — check the device clock and try again.");
  if (args.queryId < 0n || args.queryId >= 2n ** 64n) throw new Error("Bad query id.");
  const ton = await loadTonCore();
  const pub = ed25519.getPublicKey(privateKey);
  const from = tonFriendlyAddress(tonV4R2AccountId(pub));
  const own = ton.Address.parse(from);
  const { body } = dedustSwapBody(ton, own, entry, { ...args, minimumOut });
  // Native: amount + fixed gas to the pinned native vault. Jetton: fixed attach
  // to this wallet's OWN locally derived jetton wallet (the entry's pinned layout and code), bounceable contracts.
  const destination = args.direction === "TON_TO_JETTON" ? ton.Address.parse(DEDUST_NATIVE_VAULT) : derivePinnedJettonWallet(ton, entry, own);
  const value = args.direction === "TON_TO_JETTON" ? args.amountIn + DEDUST_NATIVE_GAS_NANO : DEDUST_JETTON_ATTACH_NANO;
  return signTradeInternal(ton, privateKey, pub, own, from, args, destination, value, body, minimumOut);
}

/** Shared v4R2 one-message signing tail for both first-party DEX signers. */
function signTradeInternal(ton: TonCore, privateKey: Uint8Array, pub: Uint8Array, own: InstanceType<TonCore["Address"]>, from: string,
  args: { seqno: number; validUntil: number; deploy: boolean }, destination: InstanceType<TonCore["Address"]>, value: bigint,
  body: ReturnType<TonCore["beginCell"]> extends { endCell(): infer C } ? C : never, minimumOut: bigint): SignedDedustTrade {
  const { code, data } = v4Cells(ton, pub);
  const init = args.deploy ? { code, data } : undefined;
  const signing = ton.beginCell()
    .storeUint(TON_V4_SUBWALLET, 32)
    .storeUint(args.validUntil, 32)
    .storeUint(args.seqno, 32)
    .storeUint(0, 8)
    .storeUint(3, 8) // PAY_GAS_SEPARATELY | IGNORE_ERRORS, as every TON send here
    .storeRef(ton.beginCell().store(ton.storeMessageRelaxed(ton.internal({
      to: destination, value, bounce: true, body,
    }))));
  const signature = ed25519.sign(signing.endCell().hash(), privateKey);
  const signedBody = ton.beginCell().storeBuffer(Buffer.from(signature)).storeBuilder(signing).endCell();
  const estimateBody = ton.beginCell().storeBuffer(Buffer.alloc(64)).storeBuilder(signing).endCell();
  const msg = ton.beginCell().store(ton.storeMessage(ton.external({ to: own, init, body: signedBody }))).endCell();
  return {
    boc: msg.toBoc().toString("base64"), estimateBody: estimateBody.toBoc().toString("base64"),
    bodyHash: signedBody.hash().toString("hex"),
    initCode: init ? code.toBoc().toString("base64") : null,
    initData: init ? data.toBoc().toString("base64") : null, from,
    destination: destination.toString(), valueNano: value.toString(), minimumOut: minimumOut.toString(),
  };
}

/* ---------------- STON.fi pinned CP (first-party, Telegram) ---------------- */

/**
 * Hand-built cells (no @ston-fi/sdk in key code), byte-identical to official
 * SDK inline snapshots A-C in stonfi.test.ts before any 50 bps vector is
 * trusted. The cell builders are exported only for those vectors; the signer
 * below is the only production caller and supplies pins exclusively —
 * recipient/refund/excesses are always this wallet, referral is always the
 * pinned 50 bps + fee address, caps/minimum/gas are recomputed here.
 */
export function stonfiSwapPayloadCell(ton: typeof import("@ton/core"), a: {
  tokenWallet1: InstanceType<TonCore["Address"]>; refund: InstanceType<TonCore["Address"]>;
  excesses: InstanceType<TonCore["Address"]>; deadline: number; minimumOut: bigint;
  receiver: InstanceType<TonCore["Address"]>; refFeeBps: number; refAddress: InstanceType<TonCore["Address"]>;
}) {
  return ton.beginCell()
    .storeUint(0x6664de2a, 32).storeAddress(a.tokenWallet1).storeAddress(a.refund)
    .storeAddress(a.excesses).storeUint(a.deadline, 64)
    .storeRef(ton.beginCell().storeCoins(a.minimumOut).storeAddress(a.receiver)
      .storeCoins(0).storeBit(0).storeCoins(0).storeBit(0)
      .storeUint(a.refFeeBps, 16).storeAddress(a.refAddress).endCell())
    .endCell();
}
export function stonfiPtonBodyCell(ton: typeof import("@ton/core"), a: { queryId: bigint; amountIn: bigint; refund: InstanceType<TonCore["Address"]>; payload: ReturnType<typeof stonfiSwapPayloadCell> }) {
  return ton.beginCell().storeUint(0x01f3835d, 32).storeUint(a.queryId, 64).storeCoins(a.amountIn)
    .storeAddress(a.refund).storeBit(1).storeRef(a.payload).endCell();
}
export function stonfiJettonBodyCell(ton: typeof import("@ton/core"), a: { queryId: bigint; amountIn: bigint; router: InstanceType<TonCore["Address"]>; own: InstanceType<TonCore["Address"]>; payload: ReturnType<typeof stonfiSwapPayloadCell> }) {
  return ton.beginCell().storeUint(0x0f8a7ea5, 32).storeUint(a.queryId, 64).storeCoins(a.amountIn)
    .storeAddress(a.router).storeAddress(a.own).storeBit(0)
    .storeCoins(STONFI_JETTON_FORWARD_NANO).storeBit(1).storeRef(a.payload).endCell();
}

/** Production body from pins only. */
export function stonfiSwapBody(ton: typeof import("@ton/core"), own: InstanceType<TonCore["Address"]>, entry: StonfiJetton, args: {
  direction: DedustDirection; amountIn: bigint; minimumOut: bigint; queryId: bigint; deadline: number;
}) {
  const buy = args.direction === "TON_TO_JETTON";
  const payload = stonfiSwapPayloadCell(ton, {
    tokenWallet1: ton.Address.parse(buy ? entry.routerJettonWallet : entry.routerPtonWallet),
    refund: own, excesses: own, deadline: args.deadline, minimumOut: args.minimumOut,
    receiver: own, refFeeBps: STONFI_REF_FEE_BPS, refAddress: ton.Address.parse(STONFI_FEE_ADDRESS),
  });
  return buy
    ? stonfiPtonBodyCell(ton, { queryId: args.queryId, amountIn: args.amountIn, refund: own, payload })
    : stonfiJettonBodyCell(ton, { queryId: args.queryId, amountIn: args.amountIn, router: ton.Address.parse(entry.router), own, payload });
}

export async function signStonfiTradeWithKey(privateKey: Uint8Array, args: DedustTradeArgs): Promise<SignedDedustTrade> {
  const entry = stonfiJetton(args.jettonId);
  if (!entry || (args.direction !== "TON_TO_JETTON" && args.direction !== "JETTON_TO_TON"))
    throw new Error("Only GRAM with a coin SolPortal trades on STON.fi is available. Nothing was sent.");
  assertDedustTradeCap(entry, args.direction, args.amountIn);
  if (args.estimatedOut <= 0n || args.estimatedOut >= 2n ** 64n) throw new Error("Bad quote. Nothing was sent.");
  const minimumOut = dedustMinimumOut(args.estimatedOut, args.slippageBps);
  if (minimumOut === null) throw new Error("Bad quote or slippage. Nothing was sent.");
  assertMarketSellCap(entry, args.direction, args.estimatedOut, minimumOut);
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff) throw new Error("Bad wallet seqno.");
  assertTonExpiry(args.validUntil);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(args.deadline) || args.deadline <= now || args.deadline < args.validUntil || args.deadline > now + 300)
    throw new Error("Bad trade deadline. Nothing was sent — check the device clock and try again.");
  if (args.queryId <= 0n || args.queryId >= 2n ** 63n) throw new Error("Bad query id.");
  const ton = await loadTonCore();
  const pub = ed25519.getPublicKey(privateKey);
  const from = tonFriendlyAddress(tonV4R2AccountId(pub));
  const own = ton.Address.parse(from);
  const body = stonfiSwapBody(ton, own, entry, { ...args, minimumOut });
  const buy = args.direction === "TON_TO_JETTON";
  const destination = buy ? ton.Address.parse(entry.routerPtonWallet) : derivePinnedJettonWallet(ton, entry, own);
  const value = buy ? args.amountIn + STONFI_BUY_GAS_NANO : STONFI_JETTON_ATTACH_NANO;
  return signTradeInternal(ton, privateKey, pub, own, from, args, destination, value, body, minimumOut);
}

/* ---------------- GRAM liquid staking (Tonstakers tsTON, Telegram v1) ---------------- */

/**
 * Hand-built cells from the 2026-12-13 mainnet vectors; no Tonstakers SDK.
 * Stake body is exactly uint32 0x47d54391 + uint64 query_id — the pool has no
 * partner-code field, so nothing trails it and SolPortal earns $0. Best-rate
 * unstake is a TEP-74 burn whose custom payload is hard-coded (1,0) here:
 * instant (0,1), standard (0,0) and the always-re-mint (1,1) cannot be built
 * by any caller. Destination/value are fixed in the signer (pool + stake+1
 * GRAM reserve; signer-derived own tsTON wallet + 1.05 GRAM), bounceable, mode 3 so
 * the contract receives the exact value. Caps run on the exact units signed.
 */
export type GramStakingArgs =
  | { side: "stake"; amountNano: bigint; queryId: bigint; seqno: number; validUntil: number; deploy: boolean }
  | { side: "unstake"; units: bigint; jettonWallet: string; totalBalanceNano: bigint; supplyUnits: bigint; queryId: bigint; seqno: number; validUntil: number; deploy: boolean };
export type SignedGramStaking = SignedTonTransfer & { destination: string; valueNano: string };

export function tonstakersStakeBody(ton: typeof import("@ton/core"), queryId: bigint) {
  return ton.beginCell().storeUint(0x47d54391, 32).storeUint(queryId, 64).endCell();
}
export function tonstakersBestRatePayload(ton: typeof import("@ton/core")) {
  return ton.beginCell().storeUint(1, 1).storeUint(0, 1).endCell(); // waitTillRoundEnd=1, fillOrKill=0
}
export function tonstakersUnstakeBody(ton: typeof import("@ton/core"), own: InstanceType<TonCore["Address"]>, units: bigint, queryId: bigint) {
  return ton.beginCell().storeUint(0x595f07bc, 32).storeUint(queryId, 64).storeCoins(units)
    .storeAddress(own).storeBit(1).storeRef(tonstakersBestRatePayload(ton)).endCell();
}

export async function signGramStakingWithKey(privateKey: Uint8Array, args: GramStakingArgs): Promise<SignedGramStaking> {
  if (args.side === "stake") assertGramStakeCap(args.amountNano);
  else if (args.side === "unstake") assertGramUnstakeCap(args.units, args.totalBalanceNano, args.supplyUnits);
  else throw new Error("Only GRAM staking is available. Nothing was sent.");
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff) throw new Error("Bad wallet seqno.");
  assertTonExpiry(args.validUntil);
  if (args.queryId <= 0n || args.queryId >= 2n ** 64n) throw new Error("Bad query id.");
  const ton = await loadTonCore();
  const pub = ed25519.getPublicKey(privateKey);
  const from = tonFriendlyAddress(tonV4R2AccountId(pub));
  const own = ton.Address.parse(from);
  let destination, value, body;
  if (args.side === "stake") {
    destination = ton.Address.parse(TONSTAKERS_POOL); // pinned here, never caller-named
    value = args.amountNano + GRAM_STAKE_RESERVE_NANO;
    body = tonstakersStakeBody(ton, args.queryId);
  } else {
    // The destination is DERIVED HERE from the signer's own address and the
    // pinned tsTON code/master (ton-usdt-wallet.ts, six mainnet vectors),
    // never taken from the caller: 0x595f07bc is the standard TEP-74 burn,
    // so a server-named destination could have been the user's USDT or
    // other jetton wallet. The caller's server-read wallet is only an
    // expectation to fail closed against — any disagreement refuses.
    destination = deriveTsTonJettonWallet(ton, own);
    if (args.jettonWallet.trim().length !== 48) throw new Error("tsTON wallet mismatch. Nothing was sent.");
    let expected;
    try {
      const f = ton.Address.parseFriendly(args.jettonWallet.trim());
      if (f.isTestOnly) throw new Error("testnet");
      expected = f.address;
    } catch { throw new Error("tsTON wallet mismatch. Nothing was sent."); }
    if (!expected.equals(destination))
      throw new Error("tsTON wallet mismatch. Nothing was sent.");
    value = GRAM_UNSTAKE_ATTACH_NANO;
    body = tonstakersUnstakeBody(ton, own, args.units, args.queryId);
  }
  const signed = signTradeInternal(ton, privateKey, pub, own, from, args, destination, value, body, 0n);
  const { minimumOut: _unused, ...rest } = signed;
  return rest;
}

/* ---------------- TON Connect (wallet side, Telegram beta) ---------------- */

/**
 * The keystore half of TON Connect: the public account a connect reply carries, ton_proof,
 * and the ONE payload policy. The approval sheet decodes through decodeTonConnectMessages
 * (reached via mainnet.ts) and the signer runs the same function again on the exact values
 * it signs, so what was shown and what is enforced can never be two implementations.
 * Policy refusals carry the TON Connect error code (1 malformed, wrong network or money cap; 400 unsupported shape).
 */
export function tonConnectPolicyError(code: 1 | 400, message: string): Error & { code: number } {
  return Object.assign(new Error(message), { code });
}

async function loadTonCore() {
  const g = globalThis as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = Buffer;
  return import("@ton/core");
}
type TonCore = Awaited<ReturnType<typeof loadTonCore>>;

function v4Cells(ton: TonCore, pub: Uint8Array) {
  const code = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
  const data = ton.beginCell().storeUint(0, 32).storeUint(TON_V4_SUBWALLET, 32).storeBuffer(Buffer.from(pub)).storeBit(0).endCell();
  return { code, data };
}

export type TonConnectAccountInfo = { address: string; publicKey: string; walletStateInit: string; friendly: string };

/** Public connect identity for a raw TON key: raw address, public key, StateInit BoC. No secret leaves. */
export async function tonConnectAccountWithKey(privateKey: Uint8Array): Promise<TonConnectAccountInfo> {
  const ton = await loadTonCore();
  const pub = ed25519.getPublicKey(privateKey);
  const accountId = tonV4R2AccountId(pub);
  const stateInit = ton.beginCell().store(ton.storeStateInit(v4Cells(ton, pub))).endCell();
  return {
    address: `0:${hex(accountId)}`,
    publicKey: hex(pub),
    walletStateInit: stateInit.toBoc().toString("base64"),
    friendly: tonFriendlyAddress(accountId),
  };
}

/* ton_proof: utf8("ton-proof-item-v2/") ++ int32BE(workchain) ++ 32B hash ++
 * uint32LE(domain bytes) ++ domain ++ uint64LE(unix seconds) ++ payload, then
 * sha256(0xFF 0xFF ++ utf8("ton-connect") ++ sha256(message)), ed25519-signed. */
export function tonProofMessageBytes(args: { workchain: number; accountId: Uint8Array; domain: string; timestamp: number; payload: string }): Uint8Array {
  const enc = new TextEncoder();
  const domain = enc.encode(args.domain);
  const head = new Uint8Array(4 + 4);
  const view = new DataView(head.buffer);
  view.setInt32(0, args.workchain, false);
  view.setUint32(4, domain.length, true);
  const time = new Uint8Array(8);
  new DataView(time.buffer).setBigUint64(0, BigInt(args.timestamp), true);
  // head is workchain ++ domain length, but the account hash sits between them on the wire.
  return concat(enc.encode("ton-proof-item-v2/"), head.subarray(0, 4), args.accountId, head.subarray(4), domain, time, enc.encode(args.payload));
}
export function tonProofDigest(message: Uint8Array): Uint8Array {
  return sha256(concat(Uint8Array.of(0xff, 0xff), new TextEncoder().encode("ton-connect"), sha256(message)));
}

export type TonProofReply = { timestamp: number; domain: { lengthBytes: number; value: string }; signature: string; payload: string };

/** A plain https hostname, at most 128 bytes: the only domain ton_proof / SignData bind. */
function checkTonConnectDomain(domain: string): number {
  const bytes = new TextEncoder().encode(domain).length;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain) || /^[\d.]+$/.test(domain) || bytes > 128)
    throw tonConnectPolicyError(1, "That app's domain can't be used for signing.");
  return bytes;
}
const b64 = (bytes: Uint8Array) => { let bin = ""; for (const b of bytes) bin += String.fromCharCode(b); return btoa(bin); };

/**
 * Sign one ton_proof. Bounds are enforced here, in the keystore, not only in the parser:
 * a plain https hostname (the caller derived it from manifest.url), at most 128 bytes of
 * domain and 128 of payload. The signed bytes are the protocol's own prefixed message,
 * never anything a dApp supplied verbatim, so this cannot sign a transaction.
 */
export function signTonProofWithKey(privateKey: Uint8Array, args: { domain: string; payload: string; timestamp: number }): TonProofReply {
  const enc = new TextEncoder();
  const domainBytes = checkTonConnectDomain(args.domain);
  if (enc.encode(args.payload).length > 128) throw tonConnectPolicyError(1, "That app's proof payload is too long.");
  if (!Number.isSafeInteger(args.timestamp) || args.timestamp <= 0) throw tonConnectPolicyError(1, "Bad proof time.");
  const accountId = tonV4R2AccountId(ed25519.getPublicKey(privateKey));
  const message = tonProofMessageBytes({ workchain: 0, accountId, domain: args.domain, timestamp: args.timestamp, payload: args.payload });
  const signature = ed25519.sign(tonProofDigest(message), privateKey);
  // Timestamp is a NUMBER: the spec text says string, the SDK and verifiers use a number
  // (TON_PROOF_TIMESTAMP_IS_NUMBER in ton-connect.ts is where that conflict is decided).
  return { timestamp: args.timestamp, domain: { lengthBytes: domainBytes, value: args.domain }, signature: b64(signature), payload: args.payload };
}

/* SignData text (docs.ton.org/applications/ton-connect/how-to/sign-data, checked 2026-12-11):
 * 0xFF 0xFF ++ utf8("ton-connect/sign-data/") ++ int32BE(workchain) ++ 32B hash ++
 * uint32BE(domain bytes) ++ domain ++ uint64BE(unix seconds) ++ utf8("txt") ++
 * uint32BE(text bytes) ++ text, sha256, ed25519-signed. Note every integer is BIG-endian
 * here, unlike ton_proof's little-endian domain length and timestamp above. */
export function tonSignDataTextMessageBytes(args: { workchain: number; accountId: Uint8Array; domain: string; timestamp: number; text: string }): Uint8Array {
  const enc = new TextEncoder();
  const domain = enc.encode(args.domain);
  const text = enc.encode(args.text);
  const wc = new Uint8Array(4); new DataView(wc.buffer).setInt32(0, args.workchain, false);
  const domLen = new Uint8Array(4); new DataView(domLen.buffer).setUint32(0, domain.length, false);
  const time = new Uint8Array(8); new DataView(time.buffer).setBigUint64(0, BigInt(args.timestamp), false);
  const textLen = new Uint8Array(4); new DataView(textLen.buffer).setUint32(0, text.length, false);
  return concat(Uint8Array.of(0xff, 0xff), enc.encode("ton-connect/sign-data/"), wc, args.accountId, domLen, domain, time, enc.encode("txt"), textLen, text);
}
export const tonSignDataTextDigest = (message: Uint8Array): Uint8Array => sha256(message);

export type TonSignDataTextReply = { signature: string; address: string; timestamp: number; domain: string };

/**
 * Sign one SignData TEXT request. The keystore builds the digest itself — the UI never
 * supplies bytes to sign — and repeats every parser bound: plain domain (from the session
 * manifest, never the request), the session's own wallet, a timestamp at signing time
 * (no back- or future-dating), at most 1,024 UTF-8 bytes, no hidden/bidi characters, no
 * unpaired surrogates. Binary and cell have no code path here at all.
 */
export function signTonConnectTextWithKey(
  privateKey: Uint8Array,
  args: { domain: string; text: string; timestamp: number; expectedAddress: string },
): TonSignDataTextReply {
  checkTonConnectDomain(args.domain);
  if (typeof args.text !== "string" || args.text.length === 0) throw tonConnectPolicyError(1, "That sign request has no text.");
  if (new TextEncoder().encode(args.text).length > 1024)
    throw tonConnectPolicyError(400, "SolPortal beta signs at most 1024 bytes of text, and never truncates it.");
  // Keep in step with checkSignDataText in ton-connect.ts (the parser's early refusal).
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/.test(args.text))
    throw tonConnectPolicyError(400, "That text has hidden or direction-changing characters, so SolPortal won't sign it.");
  if (/(?:^|[^\ud800-\udbff])[\udc00-\udfff]|[\ud800-\udbff](?![\udc00-\udfff])/.test(args.text))
    throw tonConnectPolicyError(1, "That sign request isn't valid text.");
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(args.timestamp) || Math.abs(args.timestamp - now) > 300)
    throw tonConnectPolicyError(1, "That sign request's time isn't now. Ask the app for a new one.");
  const accountId = tonV4R2AccountId(ed25519.getPublicKey(privateKey));
  if (tonFriendlyAddress(accountId) !== args.expectedAddress)
    throw tonConnectPolicyError(1, "That sign request is for a different wallet.");
  const message = tonSignDataTextMessageBytes({ workchain: 0, accountId, domain: args.domain, timestamp: args.timestamp, text: args.text });
  return {
    signature: b64(ed25519.sign(tonSignDataTextDigest(message), privateKey)),
    address: `0:${hex(accountId)}`,
    timestamp: args.timestamp,
    domain: args.domain,
  };
}

export type TonConnectSignerMessage = { address: string; amountNano: bigint; payload: string | null; stateInit?: string | null };
export type DecodedTonConnectMessage = {
  /** Friendly address exactly as requested (its tag decides bounce). */
  address: string;
  amountNano: bigint;
  bounce: boolean;
  kind: "plain" | "comment" | "usdt";
  comment: string | null;
  /** Address-bound stateInit on a native plain/comment message; sheet must warn. */
  deploysContract: boolean;
  usdt: { units: bigint; recipient: string; forwardNano: bigint; response: string } | null;
};

/**
 * Connect USDT TON caps, per message, on top of the 75 GRAM / 50 USDT batch caps. A plain
 * TEP-74 transfer attaches about 0.1 GRAM (the official example; this wallet's own USDT
 * send fixes 0.1) and forwards a notification amount around 0.02 GRAM or less to the
 * recipient. Without these, "1 USDT" could carry 75 GRAM with nearly all of it forwarded
 * to the recipient as a payment dressed as gas. 1 GRAM attached / 0.2 GRAM forwarded is
 * generous headroom for a comment-only transfer (DEX and custom payloads are refused
 * outright); an app that needs more is not asking for a plain USDT transfer.
 */
export const TON_CONNECT_USDT_ATTACHED_CAP_NANO = 1_000_000_000n; // 1 GRAM per USDT message
export const TON_CONNECT_USDT_FORWARD_CAP_NANO = 200_000_000n; // 0.2 GRAM forwarded to the recipient

function parseFriendlyWc0(ton: TonCore, value: string) {
  if (typeof value !== "string" || value.trim().length !== 48)
    throw tonConnectPolicyError(1, "SolPortal beta signs full TON addresses (EQ… or UQ…) only, not the raw form.");
  let f;
  try { f = ton.Address.parseFriendly(value.trim()); }
  catch { throw tonConnectPolicyError(1, "That transaction has a bad TON address."); }
  if (f.isTestOnly) throw tonConnectPolicyError(1, "That's a TON testnet address. SolPortal connects to mainnet only.");
  if (f.address.workChain !== 0) throw tonConnectPolicyError(400, "SolPortal beta signs regular TON addresses (workchain 0) only.");
  return f;
}

type TonSlice = ReturnType<InstanceType<TonCore["Cell"]>["beginParse"]>;

/**
 * Known DEX swap opcodes, identified only to refuse them plainly — an opcode proves
 * nothing about the contract on the other end, and none of these is ever signed:
 * DeDust native-vault swap#ea06185d and jetton forward swap#e3a0d482
 * (hub.dedust.io/contracts/v2/reference/core/common), STON.fi v2 swap 0x6664de2a and
 * legacy v1 0x25938561 (docs.ston.fi router reference), checked 2026-12-11.
 */
const DEX_SWAP_OPS = new Set([0xea06185d, 0xe3a0d482, 0x6664de2a, 0x25938561]);
const dexRefusal = () => tonConnectPolicyError(400, "SolPortal beta doesn't sign DEX swaps for apps. Plain GRAM, comments and USDT transfers only.");

/**
 * A BoC must be exactly the bytes its own header declares. @ton/core silently ignores
 * trailing bytes when there is no CRC; they would not be signed, but a payload that is
 * not exactly one well-formed BoC is refused rather than tidied. Standard and legacy
 * magics, with or without index/CRC, are all measured, never re-serialised.
 */
function checkExactBoc(bytes: Uint8Array, what = "payload"): void {
  const bad = () => { throw tonConnectPolicyError(1, `That transaction ${what} couldn't be read.`); };
  if (bytes.length < 10) bad();
  let at = 0;
  const read = (n: number) => { if (n < 1 || n > 4 || at + n > bytes.length) bad(); let v = 0; for (let i = 0; i < n; i++) v = v * 256 + bytes[at++]!; return v; };
  const magic = read(4);
  let hasIdx: boolean, hasCrc: boolean, size: number, offBytes: number, standard = false;
  if (magic === 0xb5ee9c72) {
    standard = true;
    const flags = read(1);
    if (flags & 0x18) bad(); // the two reserved flag bits must be zero
    hasIdx = !!(flags & 0x80); hasCrc = !!(flags & 0x40); size = flags & 7; offBytes = read(1);
  } else if (magic === 0x68ff65f3 || magic === 0xacc3a728) {
    hasIdx = true; hasCrc = magic === 0xacc3a728; size = read(1); offBytes = read(1);
  } else bad();
  const cells = read(size!), roots = read(size!), absent = read(size!), totalCellSize = read(offBytes!);
  if (cells < 1 || roots !== 1 || absent !== 0) bad();
  const expected = at + (standard ? roots * size! : 0) + (hasIdx! ? cells * offBytes! : 0) + totalCellSize + (hasCrc! ? 4 : 0);
  if (expected !== bytes.length) bad();
}

/** Bounded cell tree: no exotic cells anywhere, at most 16 cells, depth at most 8. */
function checkBoundedCell(root: InstanceType<TonCore["Cell"]>): void {
  const stack: [InstanceType<TonCore["Cell"]>, number][] = [[root, 0]];
  let count = 0;
  while (stack.length) {
    const [cell, depth] = stack.pop()!;
    if (cell.isExotic || depth > 8 || ++count > 16) throw tonConnectPolicyError(400, "SolPortal beta doesn't sign that payload.");
    for (const ref of cell.refs) stack.push([ref, depth + 1]);
  }
}

/**
 * A dApp stateInit, narrowly. TON derives a new contract's address from the StateInit
 * cell hash, so SolPortal accepts one only when that hash is exactly the recipient shown
 * on the sheet (no split depth, which would let leading address bits differ). Code and
 * data must both be present; tick/tock and a library dictionary stay refused. This does
 * not make the contract known or safe — the sheet says so — but it cannot redirect the
 * capped native amount to another address, and callers below allow it only beside no
 * payload or a decoded comment, never a contract-call or USDT payload. An already-active
 * account ignores a matching init on chain; an uninitialized one is deployed by it.
 */
function parseTonConnectStateInit(ton: TonCore, value: string, recipient: InstanceType<TonCore["Address"]>) {
  const bad = () => tonConnectPolicyError(1, "That transaction stateInit couldn't be read.");
  if (typeof value !== "string" || value.length === 0 || value.length > 16384 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw bad();
  const boc = Buffer.from(value, "base64");
  if (boc.toString("base64") !== value) throw bad(); // canonical base64 only
  checkExactBoc(boc, "stateInit");
  let cells;
  try { cells = ton.Cell.fromBoc(boc); } catch { throw bad(); }
  if (cells.length !== 1) throw bad();
  const cell = cells[0]!;
  // Bounded contract tree. A library-reference exotic cell is legitimate contract code;
  // pruned branches and Merkle proofs/updates are not a deployable plain StateInit here.
  const stack: [InstanceType<TonCore["Cell"]>, number][] = [[cell, 0]];
  let count = 0;
  while (stack.length) {
    const [c, depth] = stack.pop()!;
    if (depth > 64 || ++count > 512 || (c.type !== ton.CellType.Ordinary && c.type !== ton.CellType.Library))
      throw tonConnectPolicyError(400, "SolPortal beta doesn't sign that stateInit.");
    for (const ref of c.refs) stack.push([ref, depth + 1]);
  }
  if (cell.type !== ton.CellType.Ordinary) throw bad();
  let init;
  try {
    const slice = cell.beginParse();
    init = ton.loadStateInit(slice);
    if (slice.remainingBits !== 0 || slice.remainingRefs !== 0) throw new Error("trailing");
  } catch { throw bad(); }
  if (init.splitDepth != null || init.special != null || init.libraries != null)
    throw tonConnectPolicyError(400, "SolPortal beta doesn't sign split, tick-tock or library-dictionary stateInit.");
  if (!init.code || !init.data) throw bad();
  if (!ton.beginCell().store(ton.storeStateInit(init)).endCell().hash().equals(cell.hash())) throw bad(); // signed init is exactly the approved cell
  if (!cell.hash().equals(recipient.hash))
    throw tonConnectPolicyError(1, "That stateInit doesn't belong to the address shown, so SolPortal won't sign it.");
  return init;
}

/**
 * One addr_std with NO anycast: @ton/core rewrites an anycast prefix into the hash it
 * returns, so the sheet would show a different address from the cell being signed.
 */
function loadStdAddress(slice: TonSlice, allowNone = false) {
  if (slice.remainingBits < 3) throw new Error("short address");
  const type = slice.preloadUint(2);
  if (type === 0 && allowNone) { slice.loadUint(2); return null; }
  if (type !== 2) throw tonConnectPolicyError(400, "SolPortal beta signs regular TON addresses only.");
  if (slice.preloadUint(3) !== 4) throw tonConnectPolicyError(400, "SolPortal beta doesn't sign anycast addresses.");
  return slice.loadAddress();
}

/** VarUInteger 16, canonical: a leading zero byte is refused, not normalised. */
function loadStrictCoins(slice: TonSlice): bigint {
  const len = slice.loadUint(4);
  if (len === 0) return 0n;
  if (slice.remainingBits < len * 8 || slice.preloadUint(8) === 0) throw tonConnectPolicyError(1, "That transaction payload couldn't be read.");
  return slice.loadUintBig(len * 8);
}

/** Snake-format bytes, fully consumed: byte-aligned bits, at most one tail ref per cell. */
function readSnake(slice: TonSlice): Uint8Array {
  if (slice.remainingBits % 8 !== 0 || slice.remainingRefs > 1) throw tonConnectPolicyError(400, "SolPortal beta doesn't sign that payload.");
  const here = slice.remainingBits ? new Uint8Array(slice.loadBuffer(slice.remainingBits / 8)) : new Uint8Array();
  return slice.remainingRefs === 1 ? concat(here, readSnake(slice.loadRef().beginParse())) : here;
}

/** A text comment body (op 0 + UTF-8 snake), or a refusal. Empty text reads as no comment. */
function decodeComment(slice: TonSlice): string | null {
  if (slice.remainingBits < 32 || slice.loadUint(32) !== 0) throw tonConnectPolicyError(400, "SolPortal beta doesn't sign that payload.");
  const bytes = readSnake(slice);
  if (bytes.length > TON_COMMENT_MAX_BYTES) throw tonConnectPolicyError(400, "That comment is too long for SolPortal beta.");
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw tonConnectPolicyError(1, "That comment isn't valid text."); }
  if (!text) return null;
  const c = checkTonComment(text);
  // The sheet must show exactly what is signed, so text the plain-send check would trim
  // or refuse (control characters, over-long) is refused here rather than tidied.
  if (!c.ok || c.comment !== text) throw tonConnectPolicyError(400, c.ok ? "SolPortal beta doesn't sign that comment." : c.error);
  return text;
}

/** A jetton forward payload: empty or a text comment, nothing else. DEX ops say so. */
function decodeForwardComment(slice: TonSlice): string | null {
  if (slice.remainingBits === 0 && slice.remainingRefs === 0) return null;
  if (slice.remainingBits >= 32) {
    const op = slice.preloadUint(32);
    if (DEX_SWAP_OPS.has(op)) throw dexRefusal();
    if (op !== 0) throw tonConnectPolicyError(400, "SolPortal beta doesn't sign jetton forward payloads beyond a comment.");
  }
  return decodeComment(slice);
}

/**
 * TEP-62 NFT transfer, decoded exactly and then refused either way:
 * transfer#5fcc3d14 query_id new_owner response_destination custom_payload:(Maybe ^Cell)
 * forward_amount forward_payload:(Either Cell ^Cell). Decoding proves no collection,
 * ownership or value — an NFT can exceed every beta cap — so signing stays refused;
 * the exact parse only separates "an NFT transfer" from "unreadable".
 */
function refuseNftTransfer(slice: TonSlice): never {
  try {
    slice.loadUint(32);
    slice.loadUintBig(64); // query_id
    loadStdAddress(slice); // new_owner
    loadStdAddress(slice, true); // response_destination may be none
    if (slice.loadBit()) slice.loadRef(); // custom_payload
    loadStrictCoins(slice); // forward_amount
    if (slice.loadBit()) {
      slice.loadRef();
      if (slice.remainingBits !== 0 || slice.remainingRefs !== 0) throw new Error("trailing");
    } // inline: the rest of the cell IS the forward payload, by definition
  } catch {
    throw tonConnectPolicyError(1, "That NFT transfer couldn't be read.");
  }
  throw tonConnectPolicyError(400, "SolPortal beta doesn't sign NFT transfers. Plain GRAM, comments and USDT transfers only.");
}

async function decodeMessages(
  messages: TonConnectSignerMessage[],
  ctx: { ownAddress: string; usdtJettonWallet: string | null },
): Promise<(DecodedTonConnectMessage & { cell: InstanceType<TonCore["Cell"]> | null; init: ReturnType<TonCore["loadStateInit"]> | null })[]> {
  const ton = await loadTonCore();
  if (!Array.isArray(messages) || messages.length < 1) throw tonConnectPolicyError(1, "That transaction has no messages.");
  if (messages.length > 4) throw tonConnectPolicyError(400, "SolPortal beta signs at most 4 messages at once.");
  const own = parseFriendlyWc0(ton, ctx.ownAddress).address;
  // Audit B-M2: a supplied USDT wallet is only a claim that the balance was read.
  // The address enforced below is derived locally from the pinned Tether code and
  // master; a supplied address that disagrees refuses the whole transaction, and
  // null (balance unread) still refuses USDT exactly as before.
  const claimed = ctx.usdtJettonWallet ? parseFriendlyWc0(ton, ctx.usdtJettonWallet).address : null;
  const jettonWallet = claimed ? deriveUsdtJettonWallet(ton, own) : null;
  if (claimed && jettonWallet && !claimed.equals(jettonWallet))
    throw tonConnectPolicyError(400, "The USDT wallet read didn't match this wallet's own USDT wallet, so SolPortal won't sign it.");
  let totalNano = 0n;
  let totalUsdt = 0n;
  const out = messages.map((m) => {
    if (typeof m.amountNano !== "bigint" || m.amountNano <= 0n) throw tonConnectPolicyError(1, "That transaction has a bad amount.");
    totalNano += m.amountNano;
    const f = parseFriendlyWc0(ton, m.address);
    const init = m.stateInit != null ? parseTonConnectStateInit(ton, m.stateInit, f.address) : null;
    const base = { address: m.address.trim(), amountNano: m.amountNano, bounce: f.isBounceable, deploysContract: init !== null };
    // Plain and comment sends to this wallet itself are allowed (the demo game found #166
    // refusing them): the money comes back here, the same caps and approval sheet apply,
    // and the sheet says "your own wallet". A USDT transfer to self stays refused below.
    if (!m.payload) return { ...base, kind: "plain" as const, comment: null, usdt: null, cell: null, init };
    // The signer bounds the payload itself, whatever the parser already checked.
    if (typeof m.payload !== "string" || m.payload.length > 8192 || !/^[A-Za-z0-9+/]+={0,2}$/.test(m.payload))
      throw tonConnectPolicyError(1, "That transaction payload couldn't be read.");
    const boc = Buffer.from(m.payload, "base64");
    checkExactBoc(boc);
    let cells;
    try { cells = ton.Cell.fromBoc(boc); }
    catch { throw tonConnectPolicyError(1, "That transaction payload couldn't be read."); }
    if (cells.length !== 1) throw tonConnectPolicyError(1, "That transaction payload couldn't be read.");
    const cell = cells[0]!;
    checkBoundedCell(cell);
    const slice = cell.beginParse();
    if (slice.remainingBits < 32) throw tonConnectPolicyError(400, "SolPortal beta doesn't sign contract calls or unknown payloads.");
    const op = slice.preloadUint(32);
    if (op === 0) return { ...base, kind: "comment" as const, comment: decodeComment(slice), usdt: null, cell, init };
    if (init) throw tonConnectPolicyError(400, "SolPortal beta signs stateInit only with plain GRAM or a comment, never a contract call or USDT transfer.");
    if (DEX_SWAP_OPS.has(op)) throw dexRefusal();
    if (op === 0x5fcc3d14) refuseNftTransfer(slice);
    if (op !== 0x0f8a7ea5)
      throw tonConnectPolicyError(400, "SolPortal beta doesn't sign contract calls or unknown payloads. Plain GRAM, comments and USDT transfers only.");
    // TEP-74 transfer, and only to THIS wallet's locally derived USDT jetton wallet
    // (above). The amounts, recipient, response address and caps below are all still
    // checked here too.
    if (!jettonWallet || !f.address.equals(jettonWallet))
      throw tonConnectPolicyError(400, "SolPortal beta only signs USDT transfers from your own USDT wallet, no other jettons.");
    if (!f.isBounceable) throw tonConnectPolicyError(400, "A USDT transfer must use the bounceable (EQ…) jetton wallet address.");
    let units: bigint, recipient, response, forwardNano: bigint, comment: string | null;
    try {
      slice.loadUint(32);
      slice.loadUintBig(64); // query_id: the app's own, any value
      units = loadStrictCoins(slice);
      recipient = loadStdAddress(slice)!;
      response = loadStdAddress(slice)!;
      if (slice.loadBit()) throw tonConnectPolicyError(400, "SolPortal beta doesn't sign custom jetton payloads.");
      forwardNano = loadStrictCoins(slice);
      if (slice.loadBit()) {
        const ref = slice.loadRef();
        if (slice.remainingBits !== 0 || slice.remainingRefs !== 0) throw tonConnectPolicyError(400, "SolPortal beta doesn't sign that payload.");
        comment = decodeForwardComment(ref.beginParse());
      } else {
        comment = decodeForwardComment(slice);
      }
    } catch (e) {
      if (e instanceof Error && "code" in e) throw e;
      throw tonConnectPolicyError(1, "That USDT transfer couldn't be read.");
    }
    if (units <= 0n) throw tonConnectPolicyError(1, "That USDT transfer has a bad amount.");
    totalUsdt += units;
    if (recipient.workChain !== 0) throw tonConnectPolicyError(400, "SolPortal beta signs regular TON addresses (workchain 0) only.");
    if (recipient.equals(own)) throw tonConnectPolicyError(1, "That USDT transfer sends to this wallet itself.");
    if (!response.equals(own)) throw tonConnectPolicyError(400, "That USDT transfer sends the leftover gas somewhere else, so SolPortal won't sign it.");
    if (forwardNano > m.amountNano) throw tonConnectPolicyError(1, "That USDT transfer forwards more GRAM than it carries.");
    if (m.amountNano > TON_CONNECT_USDT_ATTACHED_CAP_NANO)
      throw tonConnectPolicyError(1, "Beta cap: up to 1 GRAM attached to one USDT transfer. A plain USDT transfer needs about 0.1.");
    if (forwardNano > TON_CONNECT_USDT_FORWARD_CAP_NANO)
      throw tonConnectPolicyError(1, "Beta cap: up to 0.2 GRAM forwarded to the USDT recipient. Forwarded GRAM is a payment to them, not refundable gas.");
    return {
      ...base, kind: "usdt" as const, comment,
      usdt: { units, recipient: recipient.toString({ bounceable: false, testOnly: false }), forwardNano, response: ctx.ownAddress },
      cell, init: null,
    };
  });
  // Batch caps on the SUMS, so splitting a send across messages buys nothing. Fees are on
  // top of the TON total, exactly as in a plain send.
  if (totalNano > TON_SEND_CAP_NANO) throw tonConnectPolicyError(1, `Beta cap: up to ${TON_SEND_CAP_TON} GRAM in total per transaction.`);
  if (totalUsdt > USDT_SEND_CAP_UNITS) throw tonConnectPolicyError(1, `Beta cap: up to ${USDT_SEND_CAP} USDT in total per transaction.`);
  return out;
}

/** What the approval sheet shows. Same code the signer enforces; cells stay in the keystore. */
export async function decodeTonConnectMessages(
  messages: TonConnectSignerMessage[],
  ctx: { ownAddress: string; usdtJettonWallet: string | null },
): Promise<DecodedTonConnectMessage[]> {
  return (await decodeMessages(messages, ctx)).map(({ cell: _cell, init: _init, ...rest }) => rest);
}

export type TonConnectSignArgs = {
  messages: TonConnectSignerMessage[];
  /** Sender's verified USDT jetton wallet, or null when it couldn't be read (USDT then refuses). */
  usdtJettonWallet: string | null;
  seqno: number;
  validUntil: number;
  deploy: boolean;
};

/**
 * Sign one TON Connect transaction: wallet v4R2, opcode 0, then per message a send-mode
 * byte and a ref to the internal message (the v4 layout @ton/ton's WalletContractV4
 * builds; a test pins the one-message case to the plain-send signer byte for byte).
 * Mode 3 like every SolPortal TON send. Bounce is the requested address tag, exactly.
 */
export async function signTonConnectWithKey(privateKey: Uint8Array, args: TonConnectSignArgs): Promise<SignedTonTransfer> {
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff) throw new Error("Bad wallet seqno.");
  const now = Math.floor(Date.now() / 1000);
  // No clock-skew grace here: the caller already requires 15 seconds of life, and the
  // signer itself must never sign an expired (or about-to-expire) Connect request.
  // Upper bound is TON_CONNECT_MAX_VALID_UNTIL_SECONDS (ton-connect.ts): official
  // +600s requests sign exactly, a far-future signature never leaves the keystore.
  // In-app sends/trades keep their own tighter assertTonExpiry bound.
  if (!Number.isSafeInteger(args.validUntil) || args.validUntil <= now + 15 || args.validUntil > now + 900)
    throw tonConnectPolicyError(1, "That transaction request has expired. Ask the app for a new one.");
  const ton = await loadTonCore();
  const pub = ed25519.getPublicKey(privateKey);
  const from = tonFriendlyAddress(tonV4R2AccountId(pub));
  const decoded = await decodeMessages(args.messages, { ownAddress: from, usdtJettonWallet: args.usdtJettonWallet });
  const { code, data } = v4Cells(ton, pub);
  const init = args.deploy ? { code, data } : undefined;
  const signing = ton.beginCell()
    .storeUint(TON_V4_SUBWALLET, 32)
    .storeUint(args.validUntil, 32)
    .storeUint(args.seqno, 32)
    .storeUint(0, 8);
  for (const m of decoded) {
    signing.storeUint(3, 8).storeRef(ton.beginCell().store(ton.storeMessageRelaxed(ton.internal({
      to: ton.Address.parse(m.address), value: m.amountNano, bounce: m.bounce,
      init: m.init ?? undefined, body: m.cell ?? undefined,
    }))));
  }
  const signature = ed25519.sign(signing.endCell().hash(), privateKey);
  const body = ton.beginCell().storeBuffer(Buffer.from(signature)).storeBuilder(signing).endCell();
  const estimateBody = ton.beginCell().storeBuffer(Buffer.alloc(64)).storeBuilder(signing).endCell(); // zero signature: fee estimate only
  const msg = ton.beginCell().store(ton.storeMessage(ton.external({ to: ton.Address.parse(from), init, body }))).endCell();
  return {
    boc: msg.toBoc().toString("base64"), estimateBody: estimateBody.toBoc().toString("base64"), bodyHash: body.hash().toString("hex"),
    initCode: init ? code.toBoc().toString("base64") : null,
    initData: init ? data.toBoc().toString("base64") : null, from,
  };
}

async function withTonKey<T>(phrase: string, fn: (key: Uint8Array) => Promise<T> | T): Promise<T> {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  try {
    const node = Slip10.fromMasterSeed(hex(seed)).derive(TON_PATH);
    try { return await fn(node.privateKey); }
    finally { node.privateKey.fill(0); }
  } finally { seed.fill(0); }
}
export const tonConnectAccountFromPhrase = (phrase: string) => withTonKey(phrase, tonConnectAccountWithKey);
export const signTonProofFromPhrase = (phrase: string, args: { domain: string; payload: string; timestamp: number }) =>
  withTonKey(phrase, (key) => signTonProofWithKey(key, args));
export const signTonConnectTextFromPhrase = (phrase: string, args: { domain: string; text: string; timestamp: number; expectedAddress: string }) =>
  withTonKey(phrase, (key) => signTonConnectTextWithKey(key, args));
export const signTonConnectFromPhrase = (phrase: string, args: TonConnectSignArgs) =>
  withTonKey(phrase, (key) => signTonConnectWithKey(key, args));
export const signDedustTradeFromPhrase = (phrase: string, args: DedustTradeArgs) =>
  withTonKey(phrase, (key) => signDedustTradeWithKey(key, args));
export const signGramStakingFromPhrase = (phrase: string, args: GramStakingArgs) =>
  withTonKey(phrase, (key) => signGramStakingWithKey(key, args));
export const signStonfiTradeFromPhrase = (phrase: string, args: DedustTradeArgs) =>
  withTonKey(phrase, (key) => signStonfiTradeWithKey(key, args));

/* ---------------- Ethereum native ETH sending (PR3) ---------------- */

/**
 * Structured intent only: the signer builds the exact type-2 bytes
 * itself (chainId 1, empty data, empty access list, gas 21000) and
 * enforces dual cap + fee ceilings on those fields with fresh
 * two-source prices fetched by the caller at sign time. ERC-20
 * calldata is impossible in this shape (PR4 below). Prices are quotes,
 * never authorization: stale/divergent/unpriced refuses, zero
 * signatures. Only the signed public transaction leaves.
 */
export type EthSendArgs = {
  /** Full recipient as reviewed; mixed case must pass EIP-55 here. */
  destination: string;
  amountWei: bigint;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  /** Expected sender (companion/phrase EVM address); mismatch refuses. */
  expectedFrom: string;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
  expiresAtMs: number;
};
export type SignedEthTransfer = { rawTx: string; hash: string; from: string; to: string };

type NativeEvmSignConfig = {
  chainId: number;
  gasLimit: bigint;
  network: string;
  validate: typeof validateEthDestination;
  checkCap: (args: EthSendArgs) => { ok: true } | { ok: false; reason: string };
  checkRaw: (raw: Uint8Array, tx: EthTxFields) => void;
};

function signNativeEvmTransferWithKey(privateKey: Uint8Array, args: EthSendArgs, cfg: NativeEvmSignConfig): SignedEthTransfer {
  if (privateKey.length !== 32) throw new Error(`Bad ${cfg.network} key. Nothing was sent.`);
  if (!Number.isFinite(args.nowMs) || !Number.isFinite(args.expiresAtMs) || args.nowMs > args.expiresAtMs)
    throw new Error("This send review expired. Review again before sending. Nothing was sent.");
  if (args.nonce < 0n || args.nonce > 0xffffffffffffffffn) throw new Error(`Bad ${cfg.network} nonce. Nothing was sent.`);
  const from = evmAddressFromPublicKey(secp256k1.getPublicKey(privateKey));
  if (from.toLowerCase() !== args.expectedFrom.toLowerCase())
    throw new Error(`This wallet isn't the ${cfg.network} sender. Nothing was sent.`);
  const dest = cfg.validate(args.destination, from);
  if (!dest.ok) throw new Error(dest.reason);
  // EIP-55: mixed case carries a checksum; verify it exactly here.
  const to = toChecksumAddress(dest.value.address);
  if (dest.value.mixedCase && to !== dest.value.address)
    throw new Error(`That ${cfg.network} address checksum doesn't match — a character may be mistyped. Copy it again. Nothing was sent.`);
  const cap = cfg.checkCap(args);
  if (!cap.ok) throw new Error(cap.reason);
  const tx: EthTxFields = {
    chainId: BigInt(cfg.chainId),
    nonce: args.nonce,
    maxPriorityFeePerGas: args.maxPriorityFeePerGas,
    maxFeePerGas: args.maxFeePerGas,
    gasLimit: cfg.gasLimit,
    to,
    value: args.amountWei,
    data: new Uint8Array(0),
    accessList: [],
  };
  const digest = keccak_256(ethTxSigningPayload(tx));
  const sig = secp256k1.sign(digest, privateKey, { prehash: false, format: "recovered" });
  const yParity = sig[0]!;
  const r = BigInt(bytesHex(sig.subarray(1, 33)));
  const s = BigInt(bytesHex(sig.subarray(33, 65)));
  const raw = ethTxRaw(tx, yParity, r, s);
  cfg.checkRaw(raw, tx); // decode-check exact bytes before they can broadcast
  return { rawTx: bytesHex(raw), hash: bytesHex(keccak_256(raw)), from, to };
}

/** Sign one native ETH transfer with a raw 32-byte secp256k1 key. Exported for vectors. */
export function signEthTransferWithKey(privateKey: Uint8Array, args: EthSendArgs): SignedEthTransfer {
  return signNativeEvmTransferWithKey(privateKey, args, {
    chainId: ETH_CHAIN_ID, gasLimit: ETH_GAS_LIMIT, network: "Ethereum",
    validate: validateEthDestination,
    checkCap: (a) => checkEthSendCap({
      amountWei: a.amountWei, maxFeePerGas: a.maxFeePerGas,
      maxPriorityFeePerGas: a.maxPriorityFeePerGas, gasLimit: ETH_GAS_LIMIT,
      prices: a.prices, nowMs: a.nowMs,
    }),
    checkRaw: checkEthRawTx,
  });
}

/* ---------------- ETH claim link funding + sweep (PR2) ---------------- */

/**
 * Two-leg funding, one reviewed intent: fee leg at nonce N to the
 * PINNED fee wallet, envelope leg at nonce N+1 (amount + gas
 * reserve). Nonce order means the fee can never mine after the
 * envelope. checkEthClaimFund binds caps/fee/reserve/total debit
 * and refuses any non-pinned fee destination before a signature
 * exists. Both legs decode-checked exact bytes.
 */
export type EthClaimFundingArgs = {
  intent: EthClaimFundIntent;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  expectedFrom: string;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
};
export type SignedEthClaimFunding = {
  fee: SignedEthTransfer;
  envelope: SignedEthTransfer;
  plan: EthClaimFundPlan;
  from: string;
};

function signPlainEthTx(privateKey: Uint8Array, tx: EthTxFields): SignedEthTransfer {
  const digest = keccak_256(ethTxSigningPayload(tx));
  const sig = secp256k1.sign(digest, privateKey, { prehash: false, format: "recovered" });
  const raw = ethTxRaw(tx, sig[0]!, BigInt(bytesHex(sig.subarray(1, 33))), BigInt(bytesHex(sig.subarray(33, 65))));
  checkEthRawTx(raw, tx);
  const from = evmAddressFromPublicKey(secp256k1.getPublicKey(privateKey));
  return { rawTx: bytesHex(raw), hash: bytesHex(keccak_256(raw)), from, to: tx.to };
}

function checkedEthAddress(address: string, from: string): string {
  const dest = validateEthDestination(address, from);
  if (!dest.ok) throw new Error(dest.reason);
  const to = toChecksumAddress(dest.value.address);
  if (dest.value.mixedCase && to !== dest.value.address)
    throw new Error("That Ethereum address checksum doesn't match — a character may be mistyped. Copy it again. Nothing was sent.");
  return to;
}

export function signEthClaimFundingWithKey(privateKey: Uint8Array, args: EthClaimFundingArgs): SignedEthClaimFunding {
  if (privateKey.length !== 32) throw new Error("Bad Ethereum key. Nothing was sent.");
  if (args.nonce < 0n || args.nonce > 0xfffffffffffffffen) throw new Error("Bad Ethereum nonce. Nothing was sent.");
  const from = evmAddressFromPublicKey(secp256k1.getPublicKey(privateKey));
  if (from.toLowerCase() !== args.expectedFrom.toLowerCase())
    throw new Error("This wallet isn't the Ethereum sender. Nothing was sent.");
  const checked = checkEthClaimFund({
    intent: args.intent, senderAddress: from,
    maxFeePerGas: args.maxFeePerGas, maxPriorityFeePerGas: args.maxPriorityFeePerGas,
    prices: args.prices, nowMs: args.nowMs,
  });
  if (!checked.ok) throw new Error(checked.reason);
  const plan = checked.value;
  const envelopeTo = checkedEthAddress(plan.envelopeAddress, from);
  const feeTo = checkedEthAddress(plan.feeDestination, from);
  const leg = (nonce: bigint, to: string, value: bigint): EthTxFields => ({
    chainId: BigInt(ETH_CHAIN_ID), nonce,
    maxPriorityFeePerGas: args.maxPriorityFeePerGas, maxFeePerGas: args.maxFeePerGas,
    gasLimit: ETH_GAS_LIMIT, to, value, data: new Uint8Array(0), accessList: [],
  });
  const fee = signPlainEthTx(privateKey, leg(args.nonce, feeTo, plan.feeWei));
  const envelope = signPlainEthTx(privateKey, leg(args.nonce + 1n, envelopeTo, plan.envelopeValueWei));
  return { fee, envelope, plan: { ...plan, envelopeAddress: envelopeTo, feeDestination: feeTo }, from };
}

export function signEthClaimFundingFromPhrase(phrase: string, args: EthClaimFundingArgs): SignedEthClaimFunding {
  return signWithEvmPhrase(phrase, (key) => signEthClaimFundingWithKey(key, args));
}

/** Envelope public address for a claim key. Key bytes stay with the caller to wipe. */
export function ethClaimEnvelopeAddress(key: Uint8Array): string {
  if (!isEthClaimKey(key)) throw new Error("That claim link is damaged.");
  return evmAddressFromPublicKey(secp256k1.getPublicKey(key));
}

export type EthClaimSweepArgs = {
  destination: string;
  balanceWei: bigint;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  nowMs: number;
  expiresAtMs: number;
};
export type SignedEthClaimSweep = SignedEthTransfer & { valueWei: bigint; remainderWei: bigint; gasMaxWei: bigint };

/**
 * Claim/take-back sweep signed by the envelope key itself. Value is
 * balance minus claim-gas maximum, chunked at the relay cap
 * (ethClaimSweep); destination EIP-55 checked; chainId 1. The
 * plain-send value cap does not apply here — the envelope was
 * capped at funding, and a top-up chunk must stay sweepable.
 */
export function signEthClaimSweepWithKey(key: Uint8Array, args: EthClaimSweepArgs): SignedEthClaimSweep {
  if (!isEthClaimKey(key)) throw new Error("That claim link is damaged. Nothing was sent.");
  if (!Number.isFinite(args.nowMs) || !Number.isFinite(args.expiresAtMs) || args.nowMs > args.expiresAtMs)
    throw new Error("This claim review expired. Review again. Nothing was sent.");
  if (args.nonce < 0n || args.nonce > 0xffffffffffffffffn) throw new Error("Bad Ethereum nonce. Nothing was sent.");
  const envelopeAddress = ethClaimEnvelopeAddress(key);
  const sweep = ethClaimSweep({
    balanceWei: args.balanceWei, destination: args.destination, envelopeAddress,
    maxFeePerGas: args.maxFeePerGas, maxPriorityFeePerGas: args.maxPriorityFeePerGas,
  });
  if (!sweep.ok) throw new Error(sweep.reason);
  const to = checkedEthAddress(sweep.value.destination, envelopeAddress);
  const signed = signPlainEthTx(key, {
    chainId: BigInt(ETH_CHAIN_ID), nonce: args.nonce,
    maxPriorityFeePerGas: args.maxPriorityFeePerGas, maxFeePerGas: args.maxFeePerGas,
    gasLimit: ETH_GAS_LIMIT, to, value: sweep.value.valueWei,
    data: new Uint8Array(0), accessList: [],
  });
  return { ...signed, valueWei: sweep.value.valueWei, remainderWei: sweep.value.remainderWei, gasMaxWei: sweep.value.gasMaxWei };
}

/* ---------------- BNB claim link funding + sweep (PR2) ---------------- */

/**
 * BNB twin of the ETH claim signer above, chainId 56 with BNB
 * constants — deliberately NOT a shared abstraction, so the live
 * ETH path cannot regress. Two-leg funding, one reviewed intent:
 * fee leg at nonce N to the PINNED BNB fee wallet (same address Joe
 * confirmed for Ethereum, confirmed for BNB Chain 2026-12-31),
 * envelope leg at nonce N+1 (amount + gas reserve).
 * checkBnbClaimFund binds caps/fee/reserve/total debit and the BSC
 * fee model (priority == maxFee, 0.05 gwei floor) before a
 * signature exists. Both legs decode-checked exact bytes.
 */
export type BnbClaimFundingArgs = {
  intent: BnbClaimFundIntent;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  expectedFrom: string;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
};
export type SignedBnbClaimFunding = {
  fee: SignedEthTransfer;
  envelope: SignedEthTransfer;
  plan: BnbClaimFundPlan;
  from: string;
};

function signPlainBnbTx(privateKey: Uint8Array, tx: EthTxFields): SignedEthTransfer {
  const digest = keccak_256(ethTxSigningPayload(tx));
  const sig = secp256k1.sign(digest, privateKey, { prehash: false, format: "recovered" });
  const raw = ethTxRaw(tx, sig[0]!, BigInt(bytesHex(sig.subarray(1, 33))), BigInt(bytesHex(sig.subarray(33, 65))));
  checkBnbRawTx(raw, tx);
  const from = evmAddressFromPublicKey(secp256k1.getPublicKey(privateKey));
  return { rawTx: bytesHex(raw), hash: bytesHex(keccak_256(raw)), from, to: tx.to };
}

function checkedBnbAddress(address: string, from: string, allowSelf = false): string {
  // Fee-owner exemption: the pinned fee wallet is Joe's own Receive
  // address, so funding FROM it pays the fee leg to himself. Only
  // the exact pinned wallet gets this; every other self-send refuses.
  const self = allowSelf && address === BNB_CLAIM_FEE_WALLET &&
    from.toLowerCase() === BNB_CLAIM_FEE_WALLET.toLowerCase();
  const dest = validateBnbDestination(address, self ? undefined : from);
  if (!dest.ok) throw new Error(dest.reason);
  const to = toChecksumAddress(dest.value.address);
  if (dest.value.mixedCase && to !== dest.value.address)
    throw new Error("That BNB Chain address checksum doesn't match — a character may be mistyped. Copy it again. Nothing was sent.");
  return to;
}

export function signBnbClaimFundingWithKey(privateKey: Uint8Array, args: BnbClaimFundingArgs): SignedBnbClaimFunding {
  if (privateKey.length !== 32) throw new Error("Bad BNB Chain key. Nothing was sent.");
  if (args.nonce < 0n || args.nonce > 0xfffffffffffffffen) throw new Error("Bad BNB Chain nonce. Nothing was sent.");
  const from = evmAddressFromPublicKey(secp256k1.getPublicKey(privateKey));
  if (from.toLowerCase() !== args.expectedFrom.toLowerCase())
    throw new Error("This wallet isn't the BNB Chain sender. Nothing was sent.");
  const checked = checkBnbClaimFund({
    intent: args.intent, senderAddress: from,
    maxFeePerGas: args.maxFeePerGas, maxPriorityFeePerGas: args.maxPriorityFeePerGas,
    prices: args.prices, nowMs: args.nowMs,
  });
  if (!checked.ok) throw new Error(checked.reason);
  const plan = checked.value;
  const envelopeTo = checkedBnbAddress(plan.envelopeAddress, from);
  const feeTo = checkedBnbAddress(plan.feeDestination, from, true);
  const leg = (nonce: bigint, to: string, value: bigint): EthTxFields => ({
    chainId: BigInt(BNB_CHAIN_ID), nonce,
    maxPriorityFeePerGas: args.maxPriorityFeePerGas, maxFeePerGas: args.maxFeePerGas,
    gasLimit: BNB_GAS_LIMIT, to, value, data: new Uint8Array(0), accessList: [],
  });
  const fee = signPlainBnbTx(privateKey, leg(args.nonce, feeTo, plan.feeWei));
  const envelope = signPlainBnbTx(privateKey, leg(args.nonce + 1n, envelopeTo, plan.envelopeValueWei));
  return { fee, envelope, plan: { ...plan, envelopeAddress: envelopeTo, feeDestination: feeTo }, from };
}

export function signBnbClaimFundingFromPhrase(phrase: string, args: BnbClaimFundingArgs): SignedBnbClaimFunding {
  return signWithEvmPhrase(phrase, (key) => signBnbClaimFundingWithKey(key, args));
}

/** Envelope public address for a BNB claim key. Key bytes stay with the caller to wipe. */
export function bnbClaimEnvelopeAddress(key: Uint8Array): string {
  if (!isBnbClaimKey(key)) throw new Error("That claim link is damaged.");
  return evmAddressFromPublicKey(secp256k1.getPublicKey(key));
}

export type BnbClaimSweepArgs = {
  destination: string;
  balanceWei: bigint;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  nowMs: number;
  expiresAtMs: number;
};
export type SignedBnbClaimSweep = SignedEthTransfer & { valueWei: bigint; remainderWei: bigint; gasMaxWei: bigint };

/**
 * Claim/take-back sweep signed by the envelope key itself. Value is
 * balance minus claim-gas maximum, chunked at the 0.2 BNB relay cap
 * (bnbClaimSweep); destination EIP-55 checked; chainId 56 — an
 * Ethereum-chain sweep can never be signed here.
 */
export function signBnbClaimSweepWithKey(key: Uint8Array, args: BnbClaimSweepArgs): SignedBnbClaimSweep {
  if (!isBnbClaimKey(key)) throw new Error("That claim link is damaged. Nothing was sent.");
  if (!Number.isFinite(args.nowMs) || !Number.isFinite(args.expiresAtMs) || args.nowMs > args.expiresAtMs)
    throw new Error("This claim review expired. Review again. Nothing was sent.");
  if (args.nonce < 0n || args.nonce > 0xffffffffffffffffn) throw new Error("Bad BNB Chain nonce. Nothing was sent.");
  const envelopeAddress = bnbClaimEnvelopeAddress(key);
  const sweep = bnbClaimSweep({
    balanceWei: args.balanceWei, destination: args.destination, envelopeAddress,
    maxFeePerGas: args.maxFeePerGas, maxPriorityFeePerGas: args.maxPriorityFeePerGas,
  });
  if (!sweep.ok) throw new Error(sweep.reason);
  const to = checkedBnbAddress(sweep.value.destination, envelopeAddress);
  const signed = signPlainBnbTx(key, {
    chainId: BigInt(BNB_CHAIN_ID), nonce: args.nonce,
    maxPriorityFeePerGas: args.maxPriorityFeePerGas, maxFeePerGas: args.maxFeePerGas,
    gasLimit: BNB_GAS_LIMIT, to, value: sweep.value.valueWei,
    data: new Uint8Array(0), accessList: [],
  });
  return { ...signed, valueWei: sweep.value.valueWei, remainderWei: sweep.value.remainderWei, gasMaxWei: sweep.value.gasMaxWei };
}

/** Derive the EVM key from the phrase (m/44'/60'/0'/0/0), sign once, wipe. */
function signWithEvmPhrase<T>(phrase: string, fn: (privateKey: Uint8Array) => T): T {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  const root = Bip32.fromMasterSeed(seed);
  try {
    const node = root.derive(EVM_PATH);
    try {
      if (!node.privateKey) throw new Error("Bad Ethereum key. Nothing was sent.");
      return fn(node.privateKey);
    } finally { node.wipePrivateData(); }
  } finally {
    root.wipePrivateData();
    seed.fill(0);
  }
}

export function signEthTransferFromPhrase(phrase: string, args: EthSendArgs): SignedEthTransfer {
  return signWithEvmPhrase(phrase, (key) => signEthTransferWithKey(key, args));
}

/* ---------------- Ethereum ERC-20 stable sending (PR4) ---------------- */

/**
 * Structured intent only: the caller names a pinned asset id
 * (eth.usdc / eth.usdt), never a contract or calldata. The signer
 * builds exact transfer(address,uint256) calldata itself, sets
 * to = pinned contract, value 0, chainId 1, type-2, fixed gas
 * limit, and enforces dual cap (50 units AND 1 SOL-equivalent on
 * token value + gas fee maximum) with fresh two-source prices for
 * both legs fetched by the caller at sign time. approve/permit/
 * transferFrom/copycat contracts cannot be expressed here; stale,
 * divergent or unpriced quotes refuse with zero signatures. Only
 * the signed public transaction leaves.
 */
export type Erc20SendArgs = {
  assetId: Erc20SendAssetId;
  /** Full recipient as reviewed; mixed case must pass EIP-55 here. */
  destination: string;
  amountUnits: bigint;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  /** Expected sender (companion/phrase EVM address); mismatch refuses. */
  expectedFrom: string;
  tokenPrices: readonly [PriceQuote | null, PriceQuote | null];
  ethPrices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
  expiresAtMs: number;
};
export type SignedErc20Transfer = { rawTx: string; hash: string; from: string; to: string; contract: string; assetId: Erc20SendAssetId };

type TokenEvmSignConfig<A extends { id: string; symbol: string; contract: string }> = {
  chainId: number;
  gasLimit: bigint;
  network: string;
  onlyMessage: string;
  asset: A | null;
  validate: typeof validateEthDestination;
  checkCap: () => { ok: true } | { ok: false; reason: string };
  calldata: (destination: string, amountUnits: bigint) => Uint8Array;
  checkRaw: (raw: Uint8Array, tx: EthTxFields, asset: A, destination: string, amountUnits: bigint) => void;
};

function signTokenEvmTransferWithKey<A extends { id: string; symbol: string; contract: string }>(
  privateKey: Uint8Array,
  args: { destination: string; amountUnits: bigint; nonce: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; expectedFrom: string; nowMs: number; expiresAtMs: number },
  cfg: TokenEvmSignConfig<A>,
): { rawTx: string; hash: string; from: string; to: string; contract: string; assetId: A["id"] } {
  if (privateKey.length !== 32) throw new Error(`Bad ${cfg.network} key. Nothing was sent.`);
  const asset = cfg.asset;
  if (!asset) throw new Error(cfg.onlyMessage);
  if (!Number.isFinite(args.nowMs) || !Number.isFinite(args.expiresAtMs) || args.nowMs > args.expiresAtMs)
    throw new Error("This send review expired. Review again before sending. Nothing was sent.");
  if (args.nonce < 0n || args.nonce > 0xffffffffffffffffn) throw new Error(`Bad ${cfg.network} nonce. Nothing was sent.`);
  const from = evmAddressFromPublicKey(secp256k1.getPublicKey(privateKey));
  if (from.toLowerCase() !== args.expectedFrom.toLowerCase())
    throw new Error(`This wallet isn't the ${cfg.network} sender. Nothing was sent.`);
  const dest = cfg.validate(args.destination, from);
  if (!dest.ok) throw new Error(dest.reason);
  if (dest.value.address.toLowerCase() === asset.contract.toLowerCase())
    throw new Error(`That's the ${asset.symbol} contract itself, not a wallet. Nothing was sent.`);
  const to = toChecksumAddress(dest.value.address);
  if (dest.value.mixedCase && to !== dest.value.address)
    throw new Error(`That ${cfg.network} address checksum doesn't match — a character may be mistyped. Copy it again. Nothing was sent.`);
  const cap = cfg.checkCap();
  if (!cap.ok) throw new Error(cap.reason);
  const tx: EthTxFields = {
    chainId: BigInt(cfg.chainId),
    nonce: args.nonce,
    maxPriorityFeePerGas: args.maxPriorityFeePerGas,
    maxFeePerGas: args.maxFeePerGas,
    gasLimit: cfg.gasLimit,
    to: asset.contract,
    value: 0n,
    data: cfg.calldata(to, args.amountUnits),
    accessList: [],
  };
  const digest = keccak_256(ethTxSigningPayload(tx));
  const sig = secp256k1.sign(digest, privateKey, { prehash: false, format: "recovered" });
  const yParity = sig[0]!;
  const r = BigInt(bytesHex(sig.subarray(1, 33)));
  const s = BigInt(bytesHex(sig.subarray(33, 65)));
  const raw = ethTxRaw(tx, yParity, r, s);
  cfg.checkRaw(raw, tx, asset, to, args.amountUnits); // decode-check exact bytes before broadcast
  return { rawTx: bytesHex(raw), hash: bytesHex(keccak_256(raw)), from, to, contract: asset.contract, assetId: asset.id };
}

/** Sign one pinned ERC-20 transfer with a raw 32-byte secp256k1 key. Exported for vectors. */
export function signErc20TransferWithKey(privateKey: Uint8Array, args: Erc20SendArgs): SignedErc20Transfer {
  const asset = erc20SendAsset(args.assetId);
  return signTokenEvmTransferWithKey(privateKey, args, {
    chainId: ETH_CHAIN_ID, gasLimit: ERC20_GAS_LIMIT, network: "Ethereum",
    onlyMessage: "Only pinned coins on Ethereum can be sent here. Nothing was sent.",
    asset, validate: validateEthDestination,
    checkCap: () => asset ? checkErc20SendCap({
      asset, amountUnits: args.amountUnits, maxFeePerGas: args.maxFeePerGas,
      maxPriorityFeePerGas: args.maxPriorityFeePerGas, gasLimit: ERC20_GAS_LIMIT,
      tokenPrices: args.tokenPrices, ethPrices: args.ethPrices, nowMs: args.nowMs,
    }) : { ok: false as const, reason: "Only pinned coins on Ethereum can be sent here. Nothing was sent." },
    calldata: (to, units) => erc20TransferCalldata(to, units, asset ?? undefined), checkRaw: checkErc20RawTx,
  });
}

/** Derive the EVM key from the phrase (m/44'/60'/0'/0/0), sign once, wipe. */
export function signErc20TransferFromPhrase(phrase: string, args: Erc20SendArgs): SignedErc20Transfer {
  return signWithEvmPhrase(phrase, (key) => signErc20TransferWithKey(key, args));
}

/* ---------------- ETH Uniswap V3 swap (ETH <-> ETH Market 5) ---------------- */

/**
 * Structured intent only: the caller names a pinned asset id +
 * direction + amount + quote, never a contract, pool, router, or
 * calldata. The signer re-derives the whole plan itself
 * (checkEthSwapPlan: dual caps, 0.85% fee leg to the pinned fee
 * wallet, 1% min-out bound, deadline, stale-quote refusal) with
 * fresh two-source prices fetched by the caller at sign time, then
 * builds the exact bytes: [exact-amount approve to the pinned
 * router (sells only, only when allowance < amountIn)] + swap
 * multicall to SwapRouter02 + plain-ETH fee leg. Nonce order is
 * approve, swap, fee; the caller broadcasts the fee leg only after
 * the swap receipt succeeds, so a reverted swap never pays it.
 * Every leg is decode-checked exact bytes before it can broadcast.
 * Recipient is always the sender — output cannot be redirected.
 */
export type EthSwapArgs = {
  intent: EthSwapIntent;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  /** Expected sender (companion/phrase EVM address); mismatch refuses. */
  expectedFrom: string;
  /** Current router allowance read by the caller (sells); signer
   *  approves exact-amount only when this is below amountIn. The
   *  cap counts approve gas worst-case either way. */
  allowanceUnits: bigint;
  tokenPrices: readonly [PriceQuote | null, PriceQuote | null];
  ethPrices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
};
export type SignedEthSwapLeg = { rawTx: string; hash: string; nonce: bigint };
export type SignedEthSwap = {
  approve: SignedEthSwapLeg | null;
  swap: SignedEthSwapLeg;
  fee: SignedEthSwapLeg;
  plan: EthSwapPlan;
  from: string;
};

function signEthSwapTx(privateKey: Uint8Array, tx: EthTxFields, checkRaw: (raw: Uint8Array) => void): SignedEthSwapLeg {
  const digest = keccak_256(ethTxSigningPayload(tx));
  const sig = secp256k1.sign(digest, privateKey, { prehash: false, format: "recovered" });
  const raw = ethTxRaw(tx, sig[0]!, BigInt(bytesHex(sig.subarray(1, 33))), BigInt(bytesHex(sig.subarray(33, 65))));
  checkRaw(raw); // decode-check exact bytes before they can broadcast
  return { rawTx: bytesHex(raw), hash: bytesHex(keccak_256(raw)), nonce: tx.nonce };
}

export function signEthSwapWithKey(privateKey: Uint8Array, args: EthSwapArgs): SignedEthSwap {
  if (privateKey.length !== 32) throw new Error("Bad Ethereum key. Nothing was sent.");
  if (args.nonce < 0n || args.nonce > 0xfffffffffffffffcn) throw new Error("Bad Ethereum nonce. Nothing was sent.");
  const from = evmAddressFromPublicKey(secp256k1.getPublicKey(privateKey));
  if (from.toLowerCase() !== args.expectedFrom.toLowerCase())
    throw new Error("This wallet isn't the Ethereum sender. Nothing was sent.");
  const checked = checkEthSwapPlan({
    intent: args.intent, senderAddress: from,
    maxFeePerGas: args.maxFeePerGas, maxPriorityFeePerGas: args.maxPriorityFeePerGas,
    tokenPrices: args.tokenPrices, ethPrices: args.ethPrices, nowMs: args.nowMs,
  });
  if (!checked.ok) throw new Error(checked.reason);
  const plan = checked.value;
  const base = {
    chainId: BigInt(ETH_CHAIN_ID),
    maxPriorityFeePerGas: args.maxPriorityFeePerGas,
    maxFeePerGas: args.maxFeePerGas,
    accessList: [] as const,
  };
  let nonce = args.nonce;
  let approve: SignedEthSwapLeg | null = null;
  if (plan.direction === "sell" && args.allowanceUnits < plan.amountIn) {
    const tx: EthTxFields = {
      ...base, nonce, gasLimit: ETH_SWAP_APPROVE_GAS_LIMIT,
      to: plan.asset.contract, value: 0n,
      data: ethSwapApproveCalldata(plan.asset, plan.amountIn),
    };
    approve = signEthSwapTx(privateKey, tx, (raw) => checkEthSwapApproveRawTx(raw, tx, plan.asset, plan.amountIn));
    nonce += 1n;
  }
  const swapTx: EthTxFields = {
    ...base, nonce, gasLimit: ETH_SWAP_GAS_LIMIT,
    to: UNISWAP_SWAP_ROUTER02,
    value: plan.direction === "buy" ? plan.amountIn : 0n,
    data: ethSwapMulticallCalldata(plan, from),
  };
  const swap = signEthSwapTx(privateKey, swapTx, (raw) => checkEthSwapRawTx(raw, swapTx, plan, from));
  nonce += 1n;
  // Fee leg: plain ETH to the pinned fee wallet. Fee-owner
  // exemption: when the sender IS the pinned fee wallet the leg
  // pays himself; checkEthRawTx binds the exact bytes either way.
  const feeTx: EthTxFields = {
    ...base, nonce, gasLimit: ETH_GAS_LIMIT,
    to: ETH_SWAP_FEE_WALLET, value: plan.feeWei, data: new Uint8Array(0),
  };
  const fee = signEthSwapTx(privateKey, feeTx, (raw) => checkEthRawTx(raw, feeTx));
  return { approve, swap, fee, plan, from };
}

/** Derive the EVM key from the phrase (m/44'/60'/0'/0/0), sign once, wipe. */
export function signEthSwapFromPhrase(phrase: string, args: EthSwapArgs): SignedEthSwap {
  return signWithEvmPhrase(phrase, (key) => signEthSwapWithKey(key, args));
}

/* ---------------- BNB Chain native + BEP-20 stable sending (PR5) ---------------- */

/**
 * Same structured-intent signer shape as PR3/PR4 on chainId 56:
 * the signer builds the exact type-2 bytes itself (empty data
 * native / signer-built transfer calldata for pinned BEP-20,
 * value 0 for tokens, empty access list, fixed gas) and enforces
 * dual caps (0.2 BNB / per-coin BEP-20 unit ceiling AND 1 SOL-equivalent including the
 * gas maximum) with fresh two-source prices fetched by the caller
 * at sign time. BSC base fee is pinned at 0 (BEP-226), so the
 * reader sets maxFee == maxPriority; the signer ceilings here are
 * the hard bound either way. Only the signed public tx leaves.
 */
export type BnbSendArgs = EthSendArgs;
export type SignedBnbTransfer = SignedEthTransfer;

export function signBnbTransferWithKey(privateKey: Uint8Array, args: BnbSendArgs): SignedBnbTransfer {
  return signNativeEvmTransferWithKey(privateKey, args, {
    chainId: BNB_CHAIN_ID, gasLimit: BNB_GAS_LIMIT, network: "BNB Chain",
    validate: validateBnbDestination,
    checkCap: (a) => checkBnbSendCap({
      amountWei: a.amountWei, maxFeePerGas: a.maxFeePerGas,
      maxPriorityFeePerGas: a.maxPriorityFeePerGas, gasLimit: BNB_GAS_LIMIT,
      prices: a.prices, nowMs: a.nowMs,
    }),
    checkRaw: checkBnbRawTx,
  });
}

export function signBnbTransferFromPhrase(phrase: string, args: BnbSendArgs): SignedBnbTransfer {
  return signWithEvmPhrase(phrase, (key) => signBnbTransferWithKey(key, args));
}

export type Bep20SendArgs = {
  assetId: Bep20SendAssetId;
  destination: string;
  amountUnits: bigint;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  expectedFrom: string;
  tokenPrices: readonly [PriceQuote | null, PriceQuote | null];
  bnbPrices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
  expiresAtMs: number;
};
export type SignedBep20Transfer = { rawTx: string; hash: string; from: string; to: string; contract: string; assetId: Bep20SendAssetId };

export function signBep20TransferWithKey(privateKey: Uint8Array, args: Bep20SendArgs): SignedBep20Transfer {
  const asset = bep20SendAsset(args.assetId);
  return signTokenEvmTransferWithKey(privateKey, args, {
    chainId: BNB_CHAIN_ID, gasLimit: BEP20_GAS_LIMIT, network: "BNB Chain",
    onlyMessage: "Only the pinned BNB Chain coins (USDT, USDC, ASTER, CAKE, TWT) can be sent here. Nothing was sent.",
    asset, validate: validateBnbDestination,
    checkCap: () => asset ? checkBep20SendCap({
      asset, amountUnits: args.amountUnits, maxFeePerGas: args.maxFeePerGas,
      maxPriorityFeePerGas: args.maxPriorityFeePerGas, gasLimit: BEP20_GAS_LIMIT,
      tokenPrices: args.tokenPrices, bnbPrices: args.bnbPrices, nowMs: args.nowMs,
    }) : { ok: false as const, reason: "Only the pinned BNB Chain coins (USDT, USDC, ASTER, CAKE, TWT) can be sent here. Nothing was sent." },
    calldata: (destination, amountUnits) => bep20TransferCalldata(destination, amountUnits, asset ?? undefined), checkRaw: checkBep20RawTx,
  });
}

export function signBep20TransferFromPhrase(phrase: string, args: Bep20SendArgs): SignedBep20Transfer {
  return signWithEvmPhrase(phrase, (key) => signBep20TransferWithKey(key, args));
}

/* ---------------- BNB PancakeSwap direct swap (Joe, 2027-01-01) ---------------- */

/**
 * Structured intent only: caller names asset id, direction, exact
 * input, quoted/min-out and deadline. Signer re-checks caps, the
 * 0.85% fee, worst-case market ratio and fresh two-source prices
 * (bnb-swap.ts checkBnbSwap), builds approve (coin-in only, exact
 * amount to the pinned SmartRouter, only when the current allowance
 * is below the input — review M3 skip-approve) + swap multicall +
 * fee leg itself, decode-checks every signed byte. Nonce order is
 * approve (if signed), swap, fee — the fee leg is signed here but
 * the caller broadcasts it only after the swap receipt succeeds on two endpoints, with
 * the public fee bytes persisted in the send lock before the swap
 * broadcast so a closed tab can resume it. No third leg exists.
 */
export type BnbSwapArgs = {
  intent: BnbSwapIntent;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  expectedFrom: string;
  /** Current SmartRouter allowance read by the caller (coin-in);
   *  signer approves exact-amount only when this is below the
   *  input. The cap counts approve gas worst-case either way. */
  allowanceUnits: bigint;
  tokenPrices: readonly [PriceQuote | null, PriceQuote | null];
  bnbPrices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
};
export type SignedBnbSwapLeg = { rawTx: string; hash: string; nonce: bigint };
export type SignedBnbSwap = {
  from: string;
  plan: BnbSwapPlan;
  approve: SignedBnbSwapLeg | null;
  swap: SignedBnbSwapLeg;
  fee: SignedBnbSwapLeg;
};

function signBnbSwapLeg(privateKey: Uint8Array, tx: EthTxFields, check: (raw: Uint8Array, tx: EthTxFields) => void): SignedBnbSwapLeg {
  const digest = keccak_256(ethTxSigningPayload(tx));
  const sig = secp256k1.sign(digest, privateKey, { prehash: false, format: "recovered" });
  const raw = ethTxRaw(tx, sig[0]!, BigInt(bytesHex(sig.subarray(1, 33))), BigInt(bytesHex(sig.subarray(33, 65))));
  check(raw, tx); // decode-check exact bytes before anything broadcasts
  return { rawTx: bytesHex(raw), hash: bytesHex(keccak_256(raw)), nonce: tx.nonce };
}

export function signBnbSwapWithKey(privateKey: Uint8Array, args: BnbSwapArgs): SignedBnbSwap {
  if (privateKey.length !== 32) throw new Error("Bad BNB Chain key. Nothing was sent.");
  if (args.nonce < 0n || args.nonce > 0xfffffffffffffffcn) throw new Error("Bad BNB Chain nonce. Nothing was sent.");
  const from = evmAddressFromPublicKey(secp256k1.getPublicKey(privateKey));
  if (from.toLowerCase() !== args.expectedFrom.toLowerCase())
    throw new Error("This wallet isn't the BNB Chain sender. Nothing was sent.");
  const checked = checkBnbSwap({
    intent: args.intent, from, maxFeePerGas: args.maxFeePerGas,
    maxPriorityFeePerGas: args.maxPriorityFeePerGas,
    tokenPrices: args.tokenPrices, bnbPrices: args.bnbPrices, nowMs: args.nowMs,
  });
  if (!checked.ok) throw new Error(checked.reason);
  const plan = checked.value;
  const buy = plan.direction === "bnb-to-coin";
  let nonce = args.nonce;
  const base = {
    chainId: BigInt(BNB_CHAIN_ID),
    maxPriorityFeePerGas: args.maxPriorityFeePerGas,
    maxFeePerGas: args.maxFeePerGas,
    accessList: [] as const,
  };
  const approve = buy || args.allowanceUnits >= plan.amountInUnits ? null : signBnbSwapLeg(privateKey, {
    ...base, nonce: nonce++, gasLimit: plan.approveGasLimit,
    to: plan.asset.contract, value: 0n, data: bnbSwapApproveCalldata(plan.approveUnits),
  }, checkBnbSwapApproveRawTx);
  const swap = signBnbSwapLeg(privateKey, {
    ...base, nonce: nonce++, gasLimit: plan.swapGasLimit,
    to: PANCAKE_SMART_ROUTER, value: buy ? plan.amountInUnits : 0n,
    data: bnbSwapCalldata(plan, from, args.intent.deadlineSec),
  }, checkBnbSwapRawTx);
  // Fee leg: 0.85% of input to the pinned fee wallet. Fee-owner
  // exemption mirrors claim links: when the sender IS the pinned
  // fee wallet the leg pays himself; the destination never moves.
  const fee = signBnbSwapLeg(privateKey, buy ? {
    ...base, nonce: nonce++, gasLimit: plan.feeGasLimit,
    to: plan.feeDestination, value: plan.feeUnits, data: new Uint8Array(0),
  } : {
    ...base, nonce: nonce++, gasLimit: plan.feeGasLimit,
    to: plan.asset.contract, value: 0n,
    data: bep20TransferCalldata(plan.feeDestination, plan.feeUnits, plan.asset),
  }, checkBnbSwapFeeRawTx);
  return { from, plan, approve, swap, fee };
}

export function signBnbSwapFromPhrase(phrase: string, args: BnbSwapArgs): SignedBnbSwap {
  return signWithEvmPhrase(phrase, (key) => signBnbSwapWithKey(key, args));
}

/* ---------------- Bitcoin native BTC sending (PR6) ---------------- */

/**
 * Structured intent only: caller names destination, amount, the
 * reviewed own-UTXO selection, exact fee/change and fee rate.
 * Signer re-derives from/change identity from the keys, re-checks
 * selection arithmetic, dual cap + fee ceilings with fresh
 * two-source prices, builds outputs [destination, change?] itself,
 * signs BIP143 SIGHASH_ALL per input, decode-checks exact bytes.
 * OP_RETURN/extra outputs/other sighash are impossible in shape.
 */
export type BtcSendArgs = {
  destination: string;
  amountSats: bigint;
  inputs: BtcUtxo[];
  feeSats: bigint;
  changeSats: bigint;
  feeRateSatVb: number;
  expectedFrom: string;
  expectedChange: string;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
  expiresAtMs: number;
};
export type SignedBtcTransfer = { rawTx: string; txid: string; from: string; to: string; change: string };

function derEcdsa(compact: Uint8Array): Uint8Array {
  const enc = (b: Uint8Array) => {
    let v = b;
    while (v.length > 1 && v[0] === 0 && !(v[1]! & 0x80)) v = v.subarray(1);
    return v[0]! & 0x80 ? concat(new Uint8Array([0]), v) : v;
  };
  const r = enc(compact.subarray(0, 32));
  const s = enc(compact.subarray(32, 64));
  return concat(new Uint8Array([0x30, 4 + r.length + s.length, 0x02, r.length]), r,
    new Uint8Array([0x02, s.length]), s);
}

/** Sign one native BTC transfer with raw external+change keys. Exported for vectors. */
export function signBtcTransferWithKeys(
  keys: { external: Uint8Array; change: Uint8Array },
  args: BtcSendArgs,
): SignedBtcTransfer {
  if (keys.external.length !== 32 || keys.change.length !== 32)
    throw new Error("Bad Bitcoin key. Nothing was sent.");
  if (!Number.isFinite(args.nowMs) || !Number.isFinite(args.expiresAtMs) || args.nowMs > args.expiresAtMs)
    throw new Error("This send review expired. Review again before sending. Nothing was sent.");
  const fromPub = secp256k1.getPublicKey(keys.external);
  const changePub = secp256k1.getPublicKey(keys.change);
  const from = btcP2wpkhAddress(fromPub);
  const change = btcP2wpkhAddress(changePub);
  if (from !== args.expectedFrom || change !== args.expectedChange)
    throw new Error("This wallet isn't the Bitcoin sender. Nothing was sent.");
  const dest = validateBtcDestination(args.destination, { from, change });
  if (!dest.ok) throw new Error(dest.reason);
  if (!Array.isArray(args.inputs) || args.inputs.length === 0 || args.inputs.length > BTC_MAX_INPUTS)
    throw new Error("Bitcoin inputs changed since review. Nothing was sent.");
  const seen = new Set<string>();
  let totalIn = 0n;
  for (const u of args.inputs) {
    const key = `${u.txid}:${u.vout}`;
    if (!u.confirmed || u.valueSats <= BTC_MIN_INPUT_SATS || seen.has(key) ||
        !/^[0-9a-f]{64}$/.test(u.txid) || !Number.isSafeInteger(u.vout) || u.vout < 0)
      throw new Error("Bitcoin inputs changed since review. Nothing was sent.");
    seen.add(key);
    totalIn += u.valueSats;
  }
  if (args.changeSats !== 0n && args.changeSats < BTC_DUST_SATS)
    throw new Error("Bitcoin change is below dust. Review again. Nothing was sent.");
  if (totalIn !== args.amountSats + args.feeSats + args.changeSats)
    throw new Error("Bitcoin amounts changed since review. Nothing was sent.");
  // Selection must be exactly what the deterministic rule picks from
  // these inputs at the reviewed rate — a mutated caller cannot
  // substitute inputs or inflate the fee beyond the reviewed shape.
  const reselected = selectBtcUtxos(args.inputs, args.amountSats, dest.value.script.length, args.feeRateSatVb);
  if (!reselected.ok) throw new Error(reselected.reason);
  if (reselected.value.inputs.length !== args.inputs.length ||
      reselected.value.feeSats !== args.feeSats || reselected.value.changeSats !== args.changeSats)
    throw new Error("Bitcoin fee or inputs changed since review. Review again. Nothing was sent.");
  const cap = checkBtcSendCap({
    amountSats: args.amountSats, feeSats: args.feeSats,
    feeRateSatVb: args.feeRateSatVb, prices: args.prices, nowMs: args.nowMs,
  });
  if (!cap.ok) throw new Error(cap.reason);
  const changeScript = p2wpkhScript(change);
  if (!changeScript) throw new Error("Bad Bitcoin change address. Nothing was sent.");
  const plan: BtcTxPlan = {
    inputs: args.inputs,
    outputs: [
      { valueSats: args.amountSats, script: dest.value.script },
      ...(args.changeSats > 0n ? [{ valueSats: args.changeSats, script: changeScript }] : []),
    ],
  };
  const witnesses = args.inputs.map((u, i) => {
    const ownerChange = u.owner === "change";
    const pub = ownerChange ? changePub : fromPub;
    const scriptCode = p2wpkhScriptCode(p2wpkhScript(ownerChange ? change : from)!);
    const digest = sha256(sha256(btcSighashPreimage(plan, i, scriptCode)));
    const compact = secp256k1.sign(digest, ownerChange ? keys.change : keys.external, { prehash: false });
    const sig = concat(derEcdsa(compact), new Uint8Array([0x01])); // SIGHASH_ALL
    return [sig, pub] as const;
  });
  const raw = serializeBtcTx(plan, witnesses);
  checkBtcRawTx(raw, plan); // decode-check exact bytes before broadcast
  // txid = reversed double-SHA256 of the stripped (non-witness) tx.
  const stripped = concat(
    raw.subarray(0, 4),
    raw.subarray(6, raw.length - witnesses.reduce((n, [s, p]) => n + 1 + 1 + s.length + 1 + p.length, 0) - 4),
    raw.subarray(raw.length - 4),
  );
  const txid = bytesToHex(new Uint8Array(sha256(sha256(stripped))).reverse());
  return { rawTx: bytesToHex(raw), txid, from, to: dest.value.address, change };
}


/** Derive BTC external+change keys from the phrase, sign once, wipe. */
export function signBtcTransferFromPhrase(phrase: string, args: BtcSendArgs): SignedBtcTransfer {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  const root = Bip32.fromMasterSeed(seed);
  try {
    const external = root.derive(BTC_PATH);
    const change = root.derive(BTC_CHANGE_PATH);
    try {
      if (!external.privateKey || !change.privateKey) throw new Error("Bad Bitcoin key. Nothing was sent.");
      return signBtcTransferWithKeys({ external: external.privateKey, change: change.privateKey }, args);
    } finally {
      external.wipePrivateData();
      change.wipePrivateData();
    }
  } finally {
    root.wipePrivateData();
    seed.fill(0);
  }
}


/* ---------------- BTC claim link funding + sweep (PR2) ---------------- */

/**
 * Fee-free v1 (Joe-approved): ONE funding transaction, sender bc1q
 * inputs (external + change, each signed by its own key) -> envelope
 * (amount + miner-fee reserve) + optional change. No fee output.
 * Signer re-derives the whole plan from the reviewed inputs
 * (planBtcClaimFunding: deterministic selection, reserve, dual cap
 * 0.002 BTC envelope ceiling + 0.5 SOL-equivalent total debit, fresh
 * two-source price) and then re-checks the SIGNED BYTES: exact
 * funding relay shape, inputs/outputs identical to the plan, and
 * inputs - outputs == the exact miner fee at a rate under the
 * ceiling. A caller-supplied fee is never trusted on its own
 * (PR1 review Low: checkBtcClaimFund alone accepts a mismatched
 * fee/rate pair; only the byte recheck binds them).
 */
export type BtcClaimFundingArgs = {
  intent: BtcClaimFundIntent;
  inputs: BtcUtxo[];
  feeSats: bigint;
  changeSats: bigint;
  feeRateSatVb: number;
  expectedFrom: string;
  expectedChange: string;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
};
export type SignedBtcClaimFunding = {
  rawTx: string; txid: string; from: string; change: string;
  envelopeAddress: string; plan: BtcClaimFundingPlan;
};

function btcTxidOf(raw: Uint8Array, witnessCount: number, witnesses: ReadonlyArray<readonly [Uint8Array, Uint8Array]>): string {
  const stripped = concat(
    raw.subarray(0, 4),
    raw.subarray(6, raw.length - witnesses.reduce((n, [s, p]) => n + 1 + 1 + s.length + 1 + p.length, 0) - 4),
    raw.subarray(raw.length - 4),
  );
  void witnessCount;
  return bytesToHex(new Uint8Array(sha256(sha256(stripped))).reverse());
}

export function signBtcClaimFundingWithKeys(
  keys: { external: Uint8Array; change: Uint8Array },
  args: BtcClaimFundingArgs,
): SignedBtcClaimFunding {
  if (keys.external.length !== 32 || keys.change.length !== 32)
    throw new Error("Bad Bitcoin key. Nothing was sent.");
  const fromPub = secp256k1.getPublicKey(keys.external);
  const changePub = secp256k1.getPublicKey(keys.change);
  const from = btcP2wpkhAddress(fromPub);
  const change = btcP2wpkhAddress(changePub);
  if (from !== args.expectedFrom || change !== args.expectedChange)
    throw new Error("This wallet isn't the Bitcoin sender. Nothing was sent.");
  if (!Array.isArray(args.inputs) || args.inputs.length === 0 || args.inputs.length > BTC_MAX_INPUTS ||
      args.inputs.some((u) => u.owner !== "external" && u.owner !== "change"))
    throw new Error("Bitcoin inputs changed since review. Nothing was sent.");
  const planned = planBtcClaimFunding({
    intent: args.intent, senderAddress: from, changeAddress: change,
    utxos: args.inputs, feeRateSatVb: args.feeRateSatVb,
    prices: args.prices, nowMs: args.nowMs,
  });
  if (!planned.ok) throw new Error(planned.reason);
  const plan = planned.value;
  const sameInputs = plan.selection.inputs.length === args.inputs.length &&
    plan.selection.inputs.every((u, i) => u.txid === args.inputs[i]!.txid &&
      u.vout === args.inputs[i]!.vout && u.valueSats === args.inputs[i]!.valueSats &&
      u.owner === args.inputs[i]!.owner);
  if (!sameInputs || plan.selection.feeSats !== args.feeSats ||
      plan.selection.changeSats !== args.changeSats || plan.minerFeeSats !== args.feeSats)
    throw new Error("Bitcoin fee or inputs changed since review. Review again. Nothing was sent.");
  const txPlan: BtcTxPlan = { inputs: plan.selection.inputs, outputs: plan.outputs };
  const witnesses = txPlan.inputs.map((u, i) => {
    const ownerChange = u.owner === "change";
    const pub = ownerChange ? changePub : fromPub;
    const scriptCode = p2wpkhScriptCode(p2wpkhScript(ownerChange ? change : from)!);
    const digest = sha256(sha256(btcSighashPreimage(txPlan, i, scriptCode)));
    const compact = secp256k1.sign(digest, ownerChange ? keys.change : keys.external, { prehash: false });
    return [concat(derEcdsa(compact), new Uint8Array([0x01])), pub] as const;
  });
  const raw = serializeBtcTx(txPlan, witnesses);
  // Exact-byte recheck: relay shape, plan identity, fee arithmetic.
  if (!parseBtcClaimFundingRawTx(bytesToHex(raw)))
    throw new Error("Signed Bitcoin transaction shape changed. Nothing was sent.");
  checkBtcRawTx(raw, txPlan);
  const parsed = parseBtcRawTx(raw)!;
  const totalIn = txPlan.inputs.reduce((n, u) => n + u.valueSats, 0n);
  const totalOut = parsed.outputs.reduce((n, o) => n + o.valueSats, 0n);
  if (totalIn - totalOut !== args.feeSats)
    throw new Error("Signed Bitcoin fee changed since review. Nothing was sent.");
  const vsize = btcTxVsize(txPlan.inputs.length, 22, parsed.outputs.length > 1);
  if (Number(args.feeSats) / vsize > BTC_MAX_FEE_RATE_SAT_VB)
    throw new Error("Miner fee is above the beta ceiling. Nothing was sent.");
  if (parsed.outputs[0]!.valueSats !== plan.envelopeValueSats ||
      bytesToHex(parsed.outputs[0]!.script) !== bytesToHex(p2wpkhScript(plan.envelopeAddress)!))
    throw new Error("Signed Bitcoin envelope changed since review. Nothing was sent.");
  parsed.witnesses.forEach(([, pub], i) => {
    const want = txPlan.inputs[i]!.owner === "change" ? changePub : fromPub;
    if (bytesToHex(pub) !== bytesToHex(want))
      throw new Error("Signed Bitcoin inputs changed since review. Nothing was sent.");
  });
  return {
    rawTx: bytesToHex(raw), txid: btcTxidOf(raw, witnesses.length, witnesses),
    from, change, envelopeAddress: plan.envelopeAddress, plan,
  };
}

/** Derive BTC external+change keys from the phrase, sign claim funding once, wipe. */
export function signBtcClaimFundingFromPhrase(phrase: string, args: BtcClaimFundingArgs): SignedBtcClaimFunding {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  const root = Bip32.fromMasterSeed(seed);
  try {
    const external = root.derive(BTC_PATH);
    const change = root.derive(BTC_CHANGE_PATH);
    try {
      if (!external.privateKey || !change.privateKey) throw new Error("Bad Bitcoin key. Nothing was sent.");
      return signBtcClaimFundingWithKeys({ external: external.privateKey, change: change.privateKey }, args);
    } finally {
      external.wipePrivateData();
      change.wipePrivateData();
    }
  } finally {
    root.wipePrivateData();
    seed.fill(0);
  }
}

/** Envelope bc1q address for a BTC claim key. Key bytes stay with the caller to wipe. */
export function btcClaimEnvelopeAddress(key: Uint8Array): string {
  if (!isBtcClaimKey(key)) throw new Error("That claim link is damaged.");
  return btcP2wpkhAddress(secp256k1.getPublicKey(key));
}

export type BtcClaimSweepArgs = {
  destination: string;
  utxos: BtcUtxo[];
  feeRateSatVb: number;
  nowMs: number;
  expiresAtMs: number;
};
export type SignedBtcClaimSweep = {
  rawTx: string; txid: string; from: string; to: string; plan: BtcClaimSweepPlan;
};

/**
 * Claim/take-back sweep signed by the envelope key itself.
 * planBtcClaimSweep binds confirmed-only inputs (1 confirmation;
 * unconfirmed refused), marginal-cost dust rule, single output at
 * or under the 0.002 BTC ceiling; the signed bytes are then
 * re-checked exact (sweep relay shape, destination script/value,
 * inputs - output == fee, rate under ceiling). Claim vs take-back
 * are double-spends: first to confirm lands.
 */
export function signBtcClaimSweepWithKey(key: Uint8Array, args: BtcClaimSweepArgs): SignedBtcClaimSweep {
  if (!isBtcClaimKey(key)) throw new Error("That claim link is damaged. Nothing was sent.");
  if (!Number.isFinite(args.nowMs) || !Number.isFinite(args.expiresAtMs) || args.nowMs > args.expiresAtMs)
    throw new Error("This claim review expired. Review again. Nothing was sent.");
  const pub = secp256k1.getPublicKey(key);
  const envelopeAddress = btcP2wpkhAddress(pub);
  const planned = planBtcClaimSweep({
    envelopeAddress, destination: args.destination,
    utxos: args.utxos, feeRateSatVb: args.feeRateSatVb,
  });
  if (!planned.ok) throw new Error(planned.reason);
  const plan = planned.value;
  const dest = validateBtcDestination(plan.destination, { from: envelopeAddress });
  if (!dest.ok) throw new Error(dest.reason);
  const txPlan: BtcTxPlan = {
    inputs: plan.inputs,
    outputs: [{ valueSats: plan.outputSats, script: dest.value.script }],
  };
  const scriptCode = p2wpkhScriptCode(p2wpkhScript(envelopeAddress)!);
  const witnesses = txPlan.inputs.map((_, i) => {
    const digest = sha256(sha256(btcSighashPreimage(txPlan, i, scriptCode)));
    const compact = secp256k1.sign(digest, key, { prehash: false });
    return [concat(derEcdsa(compact), new Uint8Array([0x01])), pub] as const;
  });
  const raw = serializeBtcTx(txPlan, witnesses);
  if (!parseBtcClaimSweepRawTx(bytesToHex(raw)))
    throw new Error("Signed Bitcoin transaction shape changed. Nothing was sent.");
  checkBtcRawTx(raw, txPlan);
  const parsed = parseBtcRawTx(raw)!;
  if (plan.totalInSats - parsed.outputs[0]!.valueSats !== plan.feeSats ||
      parsed.outputs[0]!.valueSats !== plan.outputSats ||
      bytesToHex(parsed.outputs[0]!.script) !== bytesToHex(dest.value.script))
    throw new Error("Signed Bitcoin sweep changed since review. Nothing was sent.");
  if (Number(plan.feeSats) / plan.vsize > BTC_MAX_FEE_RATE_SAT_VB)
    throw new Error("Miner fee is above the beta ceiling. Nothing was sent.");
  parsed.witnesses.forEach(([, witnessPub]) => {
    if (bytesToHex(witnessPub) !== bytesToHex(pub))
      throw new Error("Signed Bitcoin inputs changed since review. Nothing was sent.");
  });
  return {
    rawTx: bytesToHex(raw), txid: btcTxidOf(raw, witnesses.length, witnesses),
    from: envelopeAddress, to: dest.value.address, plan,
  };
}

/** Own BTC change address for a phrase (public; review identity). */
export function btcChangeAddressFromPhrase(phrase: string): string {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  const root = Bip32.fromMasterSeed(seed);
  try {
    const node = root.derive(BTC_CHANGE_PATH);
    try { return btcP2wpkhAddress(node.publicKey!); }
    finally { node.wipePrivateData(); }
  } finally {
    root.wipePrivateData();
    seed.fill(0);
  }
}
