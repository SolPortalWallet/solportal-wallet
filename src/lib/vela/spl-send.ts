// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * PR1 Solana SPL / Token-2022 plain send (Joe-approved plan 2026-12-30).
 * Priced/registry-only v1: only pinned TOKENS mints (never symbol,
 * never feed identity) may send, and only when a fresh two-source
 * price lets the signer enforce the dual cap. The signer builds the
 * closed transaction itself and re-derives identity/cap/fee/
 * destination from exact bytes via checkSplSendTx; UI amounts,
 * server quotes and simulation are never authorization.
 * No SolPortal fee on plain sends. Claim links are untouched.
 */
import { Buffer } from "buffer";
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@/lib/vela/spl-lite";
import { TOKENS, type Token } from "@/lib/vela/tokens";
import { checkSendCap, freshSendPrice, sendCapRow, sendRefuse, type PriceQuote, type SendResult } from "@/lib/vela/send-contract";
import { assertPriorityWithinCap, readComputeBudget, SEND_PRIORITY_MAX_LAMPORTS } from "@/lib/vela/priority-fee";

export const SPL_TOKEN_PROGRAM = TOKEN_PROGRAM_ID.toBase58();
export const SPL_TOKEN_2022_PROGRAM = TOKEN_2022_PROGRAM_ID.toBase58();
/** Network-fee ceiling the signer enforces: base 5,000 + priority cap. Shown as maximum. */
export const SPL_SEND_FEE_CEILING_LAMPORTS = 5_000n + BigInt(SEND_PRIORITY_MAX_LAMPORTS);

/**
 * Hard unit ceilings per pinned mint (base units), sized near 1 SOL
 * of value at registry prices so they bind even if prices break.
 * Dual cap: lower of this and 1 SOL-equivalent value (incl. rent).
 */
const UNIT_CEILINGS: Record<string, bigint> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 50_000_000n, // USDC 50
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": 50_000_000n, // PYUSD 50
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 250_000_000n, // JUP 250
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 3_000_000_00000n, // BONK 3,000,000 (5dp)
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 1_000_000_000n, // JitoSOL 1
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 1_000_000_000n,
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: 1_000_000_000n,
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": 1_000_000_000n,
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: 1_000_000_000n,
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: 500_000_000n, // WIF 500
  "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr": 2_500_000_000_000n, // POPCAT 2500 (9dp)
  "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU": 250_000_000_000n, // SAMO 250,000 (9dp)
};

export type SplSendAsset = {
  mint: string; symbol: string; name: string; decimals: number; programId: string; unitCeiling: bigint;
  /**
   * Strict mint admission (batch 5): the signer additionally refuses a
   * live mint/freeze authority, any nonzero transfer fee, a pausable
   * extension and default-frozen accounts — the PUMP claim-link gate
   * (#614) — on top of the extensions every pinned coin refuses.
   */
  strictMint?: boolean;
};

/**
 * Market send groups (Joe, 2026-12-31): ALL actual Market Solana
 * coins — the web ECOSYSTEM board's Jupiter-verified top 30
 * (board=top30 census 2026-12-31) — join Send in pinned batches in
 * code, never runtime auto-enable from a feed, so feed/liquidity
 * manipulation cannot open a signer door. Non-Market Batch-1
 * additions KMNO/JTO/ORCA removed (Joe correction). Eligible =
 * exact mint + Jupiter price + DexScreener pair liquidity >= $10k
 * (the send-price second-source floor) + no signer-refused
 * extension known. Ceilings near 1 SOL of value; signer still
 * enforces fresh two-source price + 1 SOL-equivalent cap incl.
 * ATA rent at sign, lower wins, and re-parses mint extensions —
 * a hook/delegate/paused/confidential/scaled/interest mint
 * refuses there even if pinned. Registry apart from Practice
 * TOKENS so a send door never seeds Practice/Home rows.
 */
export const SPL_SEND_REGISTRY: readonly (SplSendAsset & { batch: number })[] = Object.freeze([
  { batch: 1, mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", symbol: "USDT", name: "Tether USD", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 50_000_000n },
  { batch: 1, mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", symbol: "RAY", name: "Raydium", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 50_000_000n },
  { batch: 1, mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", symbol: "PYTH", name: "Pyth Network", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 1_500_000_000n },
  // Batch 2: Market ranks 4-14 eligible (PUMP hook program unset at
  // census; signer refuses if one is ever attached).
  { batch: 2, mint: "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn", symbol: "PUMP", name: "Pump", decimals: 6, programId: SPL_TOKEN_2022_PROGRAM, unitCeiling: 15_000_000_000n },
  { batch: 2, mint: "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", symbol: "JLP", name: "Jupiter Perps", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 18_000_000n },
  { batch: 2, mint: "2Wu1g2ft7qZHfTpfzP3wLdfPeV1is4EwQ3CXBfRYAciD", symbol: "GOHOME", name: "GOHOME", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 1_000_000n },
  { batch: 2, mint: "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof", symbol: "RENDER", name: "Render Token", decimals: 8, programId: SPL_TOKEN_PROGRAM, unitCeiling: 6_000_000_000n },
  { batch: 2, mint: "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB", symbol: "USD1", name: "World Liberty Financial USD", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 50_000_000n },
  { batch: 2, mint: "59obFNBzyTBGowrkif5uK7ojS58vsuWz3ZCvg6tfZAGw", symbol: "PST", name: "PayFi Strategy Token USDC", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 50_000_000n },
  // Batch 3: Market ranks 16-22 eligible.
  { batch: 3, mint: "Grass7B4RdKfBCjTKgSqnXkqjwiGvQyFbuSCUJr3XXjs", symbol: "GRASS", name: "Grass", decimals: 9, programId: SPL_TOKEN_PROGRAM, unitCeiling: 175_000_000_000n },
  { batch: 3, mint: "DrZ26cKJDksVRWib3DVVsjo9eeXccc7hKhDJviiYEEZY", symbol: "YZY", name: "YZY", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 200_000_000n },
  { batch: 3, mint: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN", symbol: "TRUMP", name: "OFFICIAL TRUMP", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 80_000_000n },
  { batch: 3, mint: "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv", symbol: "PENGU", name: "Pudgy Penguins", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 15_000_000_000n },
  { batch: 3, mint: "DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT", symbol: "USDe", name: "USDe", decimals: 9, programId: SPL_TOKEN_PROGRAM, unitCeiling: 50_000_000_000n },
  // Batch 4: Market ranks 25-28 eligible.
  { batch: 4, mint: "5Y8NV33Vv7WbnLfq3zBcKSdYPrk7g2KoiQoe7M2tcxp5", symbol: "ONyc", name: "OnRe Tokenized Reinsurance", decimals: 9, programId: SPL_TOKEN_PROGRAM, unitCeiling: 50_000_000_000n },
  { batch: 4, mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", symbol: "cbBTC", name: "Coinbase Wrapped BTC", decimals: 8, programId: SPL_TOKEN_PROGRAM, unitCeiling: 120_000n },
  { batch: 4, mint: "6FrrzDk5mQARGc1TDYoyVnSyRdds1t4PbtohCD6p3tgG", symbol: "USX", name: "USX", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 50_000_000n },
  // Batch 5: Joe-pinned memes (2027-01-02), exact mints verified live
  // that day — Jupiter verified, no mint/freeze authority, FARTCOIN/
  // TROLL classic SPL, ANSEM Token-2022 metadata extensions only.
  // Ceilings near 1 SOL of value at 2027-01-02 prices (SOL $57.41):
  // FARTCOIN 900 x $0.0635, TROLL 2,000 x $0.0266, ANSEM 3,500 x
  // $0.0155. Strict mint gate re-proves the admission at sign time.
  { batch: 5, mint: "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump", symbol: "FARTCOIN", name: "Fartcoin", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 900_000_000n, strictMint: true },
  { batch: 5, mint: "5UUH9RTDiSpq6HKS6bp4NdU9PNJpXRXuiw6ShBTBhgH2", symbol: "TROLL", name: "TROLL", decimals: 6, programId: SPL_TOKEN_PROGRAM, unitCeiling: 2_000_000_000n, strictMint: true },
  { batch: 5, mint: "9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump", symbol: "ANSEM", name: "The Black Bull", decimals: 6, programId: SPL_TOKEN_2022_PROGRAM, unitCeiling: 3_500_000_000n, strictMint: true },
]);

/**
 * Actual Market top-30 coins NOT sendable yet, exact mint + plain
 * reason (census 2026-12-31). Picker/coin-detail show these gated
 * with tap-why; they never route to a signer. Re-census before
 * promoting any of them into the registry above.
 */
export const SPL_SEND_GATED: readonly { mint: string; symbol: string; name: string; reason: string }[] = Object.freeze([
  { mint: "72puLt71H93Z9CzHuBRTwFpL4TG3WZUhnoCC7p8gxigu", symbol: "USDGO", name: "USDGO", reason: "Sending USDGO isn't offered yet — no second price source with enough liquidity was found, so the beta cap can't be checked. Receive and Swap work today." },
  { mint: "BNso1VUJnh4zcfpZa6986Ea66P6TCp59hvtNJ8b1X85", symbol: "BNSOL", name: "Binance Staked SOL", reason: "Sending BNSOL isn't offered yet — its second price source is too thin to check the beta cap safely. Receive and Swap work today." },
  { mint: "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", symbol: "USDG", name: "Global Dollar", reason: "Sending USDG isn't offered yet — its mint carries a permanent delegate and confidential-transfer extensions SolPortal sending refuses. Receive and Swap work today." },
  { mint: "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D", symbol: "jlUSDC", name: "Jupiter Lend USDC", reason: "Sending jlUSDC isn't offered yet — its second price source is too thin to check the beta cap safely. Receive and Swap work today." },
  { mint: "ousd2mJsPEckLHcSCDxyKD7NDGARZcfLbDZkKiatYHB", symbol: "OUSD", name: "OpenUSD", reason: "Sending OUSD isn't offered yet — its Token-2022 extensions haven't been verified safe for plain sends. Receive and Swap work today." },
  { mint: "sUSDai6Y3GxysDEtA9BVcEFTaog6UZpYUVxJiMhAKYE", symbol: "sUSDai", name: "Staked USDai", reason: "Sending sUSDai isn't offered yet — its Token-2022 extensions haven't been verified safe for plain sends. Receive and Swap work today." },
]);
export const splSendGatedReason = (mint: string): string | null =>
  SPL_SEND_GATED.find((row) => row.mint === mint)?.reason ?? null;

/** Exact-identity eligibility: pinned registry mint only. Copycats/unpriced get no door. */
export function splSendAsset(mint: string): SplSendAsset | null {
  const pinned = SPL_SEND_REGISTRY.find((row) => row.mint === mint);
  if (pinned) return pinned;
  const token: Token | undefined = TOKENS.find((t) => t.mint === mint);
  if (!token || token.standard === "native" || !(token.priceUsd > 0)) return null;
  const unitCeiling = UNIT_CEILINGS[mint];
  if (!unitCeiling) return null;
  return {
    mint, symbol: token.symbol, name: token.name, decimals: token.decimals,
    programId: token.standard === "token-2022" ? SPL_TOKEN_2022_PROGRAM : SPL_TOKEN_PROGRAM,
    unitCeiling,
  };
}
export const splSendEligible = (mint: string): boolean => splSendAsset(mint) !== null;

/* ---------------- raw account parsing (signing input, never defaults) ---------------- */

export type MintState = {
  decimals: number;
  transferFee: { epoch: bigint; maximumFee: bigint; basisPoints: number; newerEpoch: bigint; newerMaximumFee: bigint; newerBasisPoints: number } | null;
  defaultFrozen: boolean;
};
export type TokenAccountState = { mint: string; owner: string; amount: bigint; state: number };

type Ext = { type: number; value: Buffer };
function parseTlv(data: Buffer, baseLen: number): SendResult<Ext[]> {
  if (data.length === baseLen) return { ok: true, value: [] };
  if (data.length < baseLen + 1) return sendRefuse("bad-identity", "Coin account data is malformed, so sending is paused for it.");
  const exts: Ext[] = [];
  const seen = new Set<number>();
  let at = baseLen + 1; // account-type byte
  while (at < data.length) {
    if (at + 4 > data.length) {
      // Trailing zero padding only.
      if (data.subarray(at).every((b) => b === 0)) break;
      return sendRefuse("bad-identity", "Coin extensions are malformed, so sending is paused for it.");
    }
    const type = data.readUInt16LE(at);
    const len = data.readUInt16LE(at + 2);
    if (type === 0) {
      if (!data.subarray(at).every((b) => b === 0)) return sendRefuse("bad-identity", "Coin extensions are malformed, so sending is paused for it.");
      break;
    }
    if (seen.has(type)) return sendRefuse("bad-identity", "Coin extensions are duplicated, so sending is paused for it.");
    seen.add(type);
    if (at + 4 + len > data.length) return sendRefuse("bad-identity", "Coin extensions are malformed, so sending is paused for it.");
    exts.push({ type, value: data.subarray(at + 4, at + 4 + len) });
    at += 4 + len;
  }
  return { ok: true, value: exts };
}

const zeroKey = (b: Buffer) => b.every((x) => x === 0);

/**
 * Parse + policy-check a mint account from raw bytes. Refuses v1:
 * transfer hook set, permanent delegate, non-transferable,
 * confidential (4/16/24), scaled UI, interest-bearing, paused,
 * unknown/duplicate/malformed TLV. Transfer-fee and default-frozen
 * are returned for exact handling by the caller.
 */
export function parseSplMint(ownerProgram: string, data: Uint8Array, asset: SplSendAsset): SendResult<MintState> {
  if (ownerProgram !== asset.programId)
    return sendRefuse("bad-identity", "This coin's mint is owned by an unexpected program, so sending is paused for it.");
  const buf = Buffer.from(data);
  if (buf.length < 82) return sendRefuse("bad-identity", "Coin mint data is malformed, so sending is paused for it.");
  const decimals = buf[44]!;
  if (decimals !== asset.decimals)
    return sendRefuse("bad-identity", "This coin's decimals don't match the pinned registry, so sending is paused for it.");
  if (buf[45] !== 1) return sendRefuse("bad-identity", "This coin's mint isn't initialized, so sending is paused for it.");
  if (asset.strictMint) {
    // COption tags in the base mint layout (both programs): a live mint
    // authority can inflate supply and a live freeze authority can
    // strand the recipient, so strict coins refuse either at sign time
    // even though admission found none.
    if (buf.readUInt32LE(0) !== 0) return sendRefuse("unsupported", "This coin's issuer can still mint more of it, so SolPortal sending is paused for it.");
    if (buf.readUInt32LE(46) !== 0) return sendRefuse("unsupported", "This coin can be frozen by its issuer, so SolPortal sending is paused for it.");
  }
  if (asset.programId === SPL_TOKEN_PROGRAM) {
    if (buf.length !== 82) return sendRefuse("bad-identity", "Coin mint data is malformed, so sending is paused for it.");
    return { ok: true, value: { decimals, transferFee: null, defaultFrozen: false } };
  }
  if (buf.length > 82 && buf.length <= 165) return sendRefuse("bad-identity", "Coin mint data is malformed, so sending is paused for it.");
  if (buf.length > 165 && buf[165] !== 1) return sendRefuse("bad-identity", "That account isn't a mint, so sending is paused for it.");
  const tlv = parseTlv(buf, 165);
  if (!tlv.ok) return tlv;
  let transferFee: MintState["transferFee"] = null;
  let defaultFrozen = false;
  for (const ext of tlv.value) {
    switch (ext.type) {
      case 1: { // TransferFeeConfig
        if (ext.value.length !== 108) return sendRefuse("bad-identity", "Coin transfer-fee data is malformed, so sending is paused for it.");
        const fee = (at: number) => ({ epoch: ext.value.readBigUInt64LE(at), maximumFee: ext.value.readBigUInt64LE(at + 8), basisPoints: ext.value.readUInt16LE(at + 16) });
        const older = fee(72); const newer = fee(90);
        if (older.basisPoints > 10_000 || newer.basisPoints > 10_000) return sendRefuse("bad-identity", "Coin transfer fee is malformed, so sending is paused for it.");
        if (asset.strictMint && (older.basisPoints !== 0 || newer.basisPoints !== 0 || older.maximumFee !== 0n || newer.maximumFee !== 0n))
          return sendRefuse("unsupported", "This coin takes a fee out of every transfer, so the recipient wouldn't get the full amount. SolPortal sending is paused for it.");
        transferFee = { ...older, newerEpoch: newer.epoch, newerMaximumFee: newer.maximumFee, newerBasisPoints: newer.basisPoints };
        break;
      }
      case 3: case 18: case 19: case 20: case 21: case 22: case 23:
        break; // mint-close / metadata / group: no transfer control
      case 6: // DefaultAccountState
        if (ext.value.length < 1 || ext.value[0]! > 2) return sendRefuse("bad-identity", "Coin account-state data is malformed, so sending is paused for it.");
        defaultFrozen = ext.value[0] === 2;
        if (asset.strictMint && defaultFrozen)
          return sendRefuse("unsupported", "New recipient accounts for this coin start frozen, so SolPortal sending is paused for it.");
        break;
      case 14: // TransferHook: refuse only when a hook program is set
        if (ext.value.length !== 64) return sendRefuse("bad-identity", "Coin transfer-hook data is malformed, so sending is paused for it.");
        if (!zeroKey(ext.value.subarray(32, 64))) return sendRefuse("unsupported", "This coin runs a transfer-hook program on every send, so SolPortal sending is paused for it.");
        break;
      case 26: // PausableConfig
        if (ext.value.length < 33) return sendRefuse("bad-identity", "Coin pause data is malformed, so sending is paused for it.");
        if (asset.strictMint) return sendRefuse("unsupported", "This coin can be paused by its issuer, so SolPortal sending is paused for it.");
        if (ext.value[32] !== 0) return sendRefuse("unsupported", "This coin is paused by its issuer, so it can't be sent right now.");
        break;
      case 12:
        return sendRefuse("unsupported", "This coin has a permanent delegate that can move holder balances, so SolPortal sending is paused for it.");
      case 9:
        return sendRefuse("unsupported", "This coin is non-transferable, so it can't be sent.");
      case 4: case 16: case 24:
        return sendRefuse("unsupported", "This coin uses confidential balances SolPortal can't value exactly, so sending is paused for it.");
      case 25:
        return sendRefuse("unsupported", "This coin rescales displayed amounts, so SolPortal sending is paused for it.");
      case 10:
        return sendRefuse("unsupported", "This coin is interest-bearing, so SolPortal sending is paused for it.");
      default:
        return sendRefuse("unsupported", "This coin has an extension SolPortal doesn't send yet, so sending is paused for it.");
    }
  }
  return { ok: true, value: { decimals, transferFee, defaultFrozen } };
}

/** Parse + policy-check a token account from raw bytes (source or destination ATA). */
export function parseSplTokenAccount(ownerProgram: string, data: Uint8Array, asset: SplSendAsset): SendResult<TokenAccountState> {
  if (ownerProgram !== asset.programId)
    return sendRefuse("bad-identity", "Token account is owned by an unexpected program, so sending is paused.");
  const buf = Buffer.from(data);
  if (buf.length < 165) return sendRefuse("bad-identity", "Token account data is malformed, so sending is paused.");
  const mint = new PublicKey(buf.subarray(0, 32)).toBase58();
  const owner = new PublicKey(buf.subarray(32, 64)).toBase58();
  const amount = buf.readBigUInt64LE(64);
  const state = buf[108]!;
  if (mint !== asset.mint) return sendRefuse("bad-identity", "Token account holds a different coin, so sending is paused.");
  if (state === 2) return sendRefuse("unsupported", "This token account is frozen, so it can't send or receive right now.");
  if (state !== 1) return sendRefuse("bad-identity", "Token account isn't initialized, so sending is paused.");
  if (asset.programId === SPL_TOKEN_2022_PROGRAM && buf.length > 165) {
    if (buf[165] !== 2) return sendRefuse("bad-identity", "That account isn't a token account, so sending is paused.");
    const tlv = parseTlv(buf, 165);
    if (!tlv.ok) return tlv;
    for (const ext of tlv.value) {
      switch (ext.type) {
        case 2: case 7: case 15: break; // withheld fee / immutable owner / hook account (mint hook already refused)
        case 8: // MemoTransfer
          if (ext.value.length >= 1 && ext.value[0] !== 0) return sendRefuse("unsupported", "The recipient account requires a memo SolPortal plain sends don't carry, so sending is paused.");
          break;
        case 5: case 17:
          return sendRefuse("unsupported", "This account uses confidential balances, so sending is paused.");
        case 13:
          return sendRefuse("unsupported", "This account is non-transferable, so it can't be sent.");
        case 27:
          return sendRefuse("unsupported", "This account is pausable, so SolPortal sending is paused for it.");
        default:
          return sendRefuse("unsupported", "This account has an extension SolPortal doesn't send yet, so sending is paused.");
      }
    }
  } else if (buf.length !== 165) {
    return sendRefuse("bad-identity", "Token account data is malformed, so sending is paused.");
  }
  return { ok: true, value: { mint, owner, amount, state } };
}

/** Exact Token-2022 transfer fee for an epoch; newer fee applies from its epoch. */
export function splTransferFee(mint: MintState, amountUnits: bigint, epoch: bigint): bigint {
  if (!mint.transferFee) return 0n;
  const f = epoch >= mint.transferFee.newerEpoch
    ? { maximumFee: mint.transferFee.newerMaximumFee, basisPoints: mint.transferFee.newerBasisPoints }
    : { maximumFee: mint.transferFee.maximumFee, basisPoints: mint.transferFee.basisPoints };
  const raw = (amountUnits * BigInt(f.basisPoints) + 9_999n) / 10_000n;
  return raw < f.maximumFee ? raw : f.maximumFee;
}

/* ---------------- destination + intent ---------------- */

export type SplSendIntent = {
  asset: SplSendAsset;
  from: string;
  /** Destination OWNER address, exactly as reviewed. */
  destination: string;
  amountUnits: bigint;
  /** Bound acknowledgement for an off-curve (PDA) destination owner. */
  offCurveAck?: boolean;
  expiresAtMs: number;
};

/**
 * Destination must be an owner address: never the mint, a token
 * program, the sender, or a token account (checked by caller state
 * read); off-curve owners need the bound acknowledgement.
 */
export function validateSplDestination(intent: SplSendIntent): SendResult<{ owner: PublicKey; ata: PublicKey; offCurve: boolean }> {
  let owner: PublicKey;
  try { owner = new PublicKey(intent.destination); } catch { return sendRefuse("bad-address", "That isn't a valid Solana address."); }
  if (owner.toBase58() !== intent.destination) return sendRefuse("bad-address", "That isn't a valid Solana address.");
  if (intent.destination === intent.from) return sendRefuse("bad-address", "That's this wallet's own address.");
  if (intent.destination === intent.asset.mint) return sendRefuse("bad-address", "That's the coin's mint address, not a wallet. Paste the recipient's wallet address.");
  if ([SPL_TOKEN_PROGRAM, SPL_TOKEN_2022_PROGRAM, ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), SystemProgram.programId.toBase58()].includes(intent.destination))
    return sendRefuse("bad-address", "That's a program address, not a wallet. Paste the recipient's wallet address.");
  const offCurve = !PublicKey.isOnCurve(owner.toBuffer());
  if (offCurve && !intent.offCurveAck)
    return sendRefuse("bad-address", "That address is off-curve (a program-derived address). Confirm it can receive this coin before sending.");
  const ata = getAssociatedTokenAddressSync(new PublicKey(intent.asset.mint), owner, true, new PublicKey(intent.asset.programId));
  if (ata.toBase58() === intent.destination) return sendRefuse("bad-address", "That's a token account, not a wallet. Paste the recipient's wallet address.");
  return { ok: true, value: { owner, ata, offCurve } };
}

export const splSourceAta = (asset: SplSendAsset, from: string): PublicKey =>
  getAssociatedTokenAddressSync(new PublicKey(asset.mint), new PublicKey(from), true, new PublicKey(asset.programId));

/* ---------------- cap (dual, lower wins, rent inside) ---------------- */

export function checkSplSendCap(input: {
  asset: SplSendAsset; amountUnits: bigint; rentLamports: bigint;
  prices: [PriceQuote | null, PriceQuote | null]; nowMs: number;
}): SendResult<{ capSharePct: number; valueSol: number; solPerUnit: number }> {
  const row = sendCapRow("solana.spl");
  if (!row) return sendRefuse("not-yet", "Solana coin sending isn't built yet.");
  if (input.amountUnits > input.asset.unitCeiling)
    return sendRefuse("over-cap", `Beta cap: up to ${formatUnits(input.asset.unitCeiling, input.asset.decimals)} ${input.asset.symbol} per send.`);
  const price = freshSendPrice(input.prices[0], input.prices[1], input.nowMs);
  if (!price.ok) return price;
  const units = Number(input.amountUnits) / 10 ** input.asset.decimals;
  const valueSol = units * price.value + Number(input.rentLamports) / 1e9;
  const cap = checkSendCap({ row, amountUnits: input.amountUnits, valueSol });
  if (!cap.ok) return cap;
  return { ok: true, value: { capSharePct: cap.value.capSharePct, valueSol, solPerUnit: price.value } };
}

/* ---------------- closed transaction build + decode check ---------------- */

export type SplSendPlan = {
  intent: SplSendIntent;
  sourceAta: string; destinationAta: string; createDestinationAta: boolean;
  units: number; microLamports: number;
};

export function buildSplSendTx(plan: SplSendPlan, blockhash: string, lastValidBlockHeight: number): Transaction {
  const payer = new PublicKey(plan.intent.from);
  const mint = new PublicKey(plan.intent.asset.mint);
  const programId = new PublicKey(plan.intent.asset.programId);
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: plan.units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: plan.microLamports }),
  );
  if (plan.createDestinationAta) {
    tx.add(createAssociatedTokenAccountIdempotentInstruction(payer, new PublicKey(plan.destinationAta), new PublicKey(plan.intent.destination), mint, programId));
  }
  tx.add(createTransferCheckedInstruction(new PublicKey(plan.sourceAta), mint, new PublicKey(plan.destinationAta), payer, plan.intent.amountUnits, plan.intent.asset.decimals, [], programId));
  return tx;
}

/**
 * Decode-check exact bytes about to be signed: closed shape
 * [CU limit, CU price, createATAIdempotent?, transferChecked] and
 * nothing else. Approve/delegate/setAuthority/close/burn/extra
 * legs refuse by construction. Throws on any mismatch.
 */
export function checkSplSendTx(tx: Transaction, plan: SplSendPlan): void {
  const fail = (m: string) => { throw new Error(`${m} Nothing was sent.`); };
  if (tx.feePayer?.toBase58() !== plan.intent.from) fail("Fee payer isn't this wallet.");
  const ixs = tx.instructions;
  const expected = plan.createDestinationAta ? 4 : 3;
  if (ixs.length !== expected) fail("Only a plain coin send is allowed in the beta.");
  const cb = readComputeBudget(ixs.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data })));
  assertPriorityWithinCap(cb, SEND_PRIORITY_MAX_LAMPORTS);
  if (cb.unknown || cb.unitLimit !== plan.units || cb.microLamports !== plan.microLamports) fail("Compute budget doesn't match the reviewed send.");
  let at = 0;
  const isCb = (ix: TransactionInstruction, disc: number) => ix.programId.equals(ComputeBudgetProgram.programId) && ix.data[0] === disc;
  if (!isCb(ixs[at++]!, 2) || !isCb(ixs[at++]!, 3)) fail("Only a plain coin send is allowed in the beta.");
  if (plan.createDestinationAta) {
    const ix = ixs[at++]!;
    if (!ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || ix.data.length !== 1 || ix.data[0] !== 1) fail("Only idempotent recipient-account creation is allowed.");
    const keys = ix.keys.map((k) => k.pubkey.toBase58());
    const want = [plan.intent.from, plan.destinationAta, plan.intent.destination, plan.intent.asset.mint, SystemProgram.programId.toBase58(), plan.intent.asset.programId];
    if (JSON.stringify(keys) !== JSON.stringify(want)) fail("Recipient-account creation doesn't match the reviewed send.");
    if (!ix.keys[0]!.isSigner) fail("Recipient-account creation doesn't match the reviewed send.");
  }
  const ix = ixs[at++]!;
  if (ix.programId.toBase58() !== plan.intent.asset.programId) fail("Transfer program doesn't match the reviewed coin.");
  if (ix.data.length !== 10 || ix.data[0] !== 12) fail("Only transferChecked is allowed in the beta.");
  if (ix.data.readBigUInt64LE(1) !== plan.intent.amountUnits) fail("Amount doesn't match the reviewed send.");
  if (ix.data[9] !== plan.intent.asset.decimals) fail("Decimals don't match the reviewed coin.");
  const keys = ix.keys.map((k) => k.pubkey.toBase58());
  const want = [plan.sourceAta, plan.intent.asset.mint, plan.destinationAta, plan.intent.from];
  if (JSON.stringify(keys) !== JSON.stringify(want)) fail("Transfer accounts don't match the reviewed send.");
  if (!ix.keys[3]!.isSigner || ix.keys.slice(0, 3).some((k) => k.isSigner)) fail("Transfer signer doesn't match the reviewed send.");
}

/* ---------------- formatting ---------------- */

export function formatUnits(units: bigint, decimals: number): string {
  const neg = units < 0n; const v = neg ? -units : units;
  const base = 10n ** BigInt(decimals);
  const whole = v / base; const frac = (v % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? `.${frac}` : ""}`;
}

/** Parse a decimal amount string to base units; null on malformed/over-precise. */
export function parseUnits(text: string, decimals: number): bigint | null {
  const t = text.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > decimals) return null;
  const v = BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  return v > 0n ? v : null;
}
