// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Transaction and message risk checks shared by the extension and the web app's in-app browser.
 *
 * - signMessage guard: a "message" that is really a serialized Solana transaction or message must
 *   never be signed. An ed25519 signature over message bytes IS a valid transaction signature, so
 *   signing one would let a site drain the wallet without any preview, simulation or beta cap.
 * - Instruction risks: decodes SPL Token / Token-2022 and System instructions the signer authorises
 *   and flags the ones that hand over control of funds (SetAuthority, Approve, CloseAccount to
 *   someone else, System Assign, durable-nonce transactions) or move tokens out.
 * - Stake program (audit H3): Withdraw to someone else, Authorize* / SetLockup* handing a stake
 *   account's authority or custody to someone else, and funding a stake account someone else
 *   controls are `danger`; Deactivate, Split, Merge, Delegate and moves between stake accounts the
 *   user already controls are shown as warnings.
 *
 * Pure functions over bytes and keys: no RPC, so they also work when simulation fails.
 */
import { Buffer } from "buffer";
import { PublicKey, SystemProgram, VersionedMessage, VersionedTransaction, type MessageAccountKeys } from "@solana/web3.js";

export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const STAKE_PROGRAM_ID = "Stake11111111111111111111111111111111111111";
export const VOTE_PROGRAM_ID = "Vote111111111111111111111111111111111111111";
const SYSTEM_PROGRAM_ID = SystemProgram.programId.toBase58();

/* ---------------- signMessage guard ---------------- */

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * True when the bytes are a serialized Solana transaction message (legacy or v0) or a full wire
 * transaction. Uses an exact round trip, so ordinary text that merely starts with a plausible
 * header byte is not flagged: only bytes a validator would accept as that message count.
 */
export function looksLikeSolanaTransaction(bytes: Uint8Array): boolean {
  if (bytes.length < 3) return false;
  try {
    const msg = VersionedMessage.deserialize(bytes);
    if (sameBytes(msg.serialize(), bytes)) return true;
  } catch {
    /* not a bare message */
  }
  try {
    const tx = VersionedTransaction.deserialize(bytes);
    if (sameBytes(tx.serialize(), bytes)) return true;
  } catch {
    /* not a wire transaction */
  }
  return false;
}

export const TX_AS_MESSAGE_ERROR =
  "Refused: this \"message\" is actually a Solana transaction. Signing it would let the site move your funds without a preview. Nothing was signed.";

export type MessageCheck =
  | { ok: true; utf8: boolean; text: string; warning: string | null }
  | { ok: false; error: string };

/** Readable text for a message: UTF-8 when printable, else hex. */
export function readableMessage(bytes: Uint8Array): { text: string; utf8: boolean } {
  let text = "";
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = "";
  }
  // eslint-disable-next-line no-control-regex
  if (text && !/[\u0000-\u0008\u000e-\u001f\u007f]/.test(text)) return { text, utf8: true };
  return { text: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""), utf8: false };
}

export const NON_UTF8_WARNING =
  "This message is not readable text. Sites almost never need you to sign raw bytes. Only sign if you know exactly what it is.";

/** Everything the approval screen and the signer need to decide about a signMessage request. */
export function checkMessageToSign(bytes: Uint8Array): MessageCheck {
  if (looksLikeSolanaTransaction(bytes)) return { ok: false, error: TX_AS_MESSAGE_ERROR };
  const { text, utf8 } = readableMessage(bytes);
  return { ok: true, utf8, text, warning: utf8 ? null : NON_UTF8_WARNING };
}

/** Throws instead of signing a transaction-shaped message. Call right before ed25519.sign. */
export function assertSafeMessage(bytes: Uint8Array): void {
  if (looksLikeSolanaTransaction(bytes)) throw new Error(TX_AS_MESSAGE_ERROR);
}

/* ---------------- instruction risks ---------------- */

export type RiskLevel = "danger" | "warning";
export type RiskKind =
  | "set-authority"
  | "approve"
  | "close-foreign"
  | "token-outflow"
  | "owner-change"
  | "delegate-change"
  | "close-authority-change"
  | "system-assign"
  | "durable-nonce"
  | "nonce-authority"
  | "unverifiable"
  | "unpriced"
  | "stake-withdraw"
  | "stake-authority"
  | "stake-lockup"
  | "stake-change"
  | "nonce-withdraw"
  | "vote-withdraw"
  | "vote-authority"
  | "priority-fee"
  | "unmodeled-outflow";

export type TxRisk = {
  level: RiskLevel;
  kind: RiskKind;
  message: string;
  account?: string;
  mint?: string;
  /** Raw token amount, when the instruction carries one. */
  amount?: string;
  /** Where control or funds go. */
  to?: string;
};

const AUTHORITY_TYPES = ["mint tokens", "freeze accounts", "own this token account", "close this token account"];

function short(a: string): string {
  return `${a.slice(0, 4)}…${a.slice(-4)}`;
}

function u64(data: Uint8Array, offset: number): bigint | null {
  if (data.length < offset + 8) return null;
  return Buffer.from(data).readBigUInt64LE(offset);
}

type Ix = { programId: string; accounts: string[]; data: Uint8Array };

/** Instructions with resolved account keys (static + lookup tables). */
export function instructionsOf(tx: VersionedTransaction, keys?: MessageAccountKeys): Ix[] {
  const all = keys
    ? keys.staticAccountKeys.concat(keys.accountKeysFromLookups?.writable ?? [], keys.accountKeysFromLookups?.readonly ?? [])
    : tx.message.staticAccountKeys;
  return tx.message.compiledInstructions.map((ix) => ({
    programId: all[ix.programIdIndex]?.toBase58() ?? "",
    accounts: ix.accountKeyIndexes.map((i) => all[i]?.toBase58() ?? ""),
    data: ix.data,
  }));
}

function pubkeyAt(d: Uint8Array, offset: number): string | null {
  if (d.length < offset + 32) return null;
  return new PublicKey(d.slice(offset, offset + 32)).toBase58();
}

/** Reads a bincode Option<T> tag at `offset`; returns the offset after it, and whether it is Some. */
function option(d: Uint8Array, offset: number, size: number): { some: boolean; next: number } | null {
  if (d.length < offset + 1) return null;
  if (d[offset] === 0) return { some: false, next: offset + 1 };
  if (d[offset] === 1 && d.length >= offset + 1 + size) return { some: true, next: offset + 1 + size };
  return null;
}

/** Accounts that receive SOL from the signer in this transaction (CreateAccount, CreateAccountWithSeed, Transfer). */
function fundedBy(ixs: Ix[], me: string): Set<string> {
  const out = new Set<string>();
  for (const ix of ixs) {
    if (ix.programId !== SYSTEM_PROGRAM_ID || ix.data.length < 4) continue;
    const type = Buffer.from(ix.data).readUInt32LE(0);
    // CreateAccount (0), Transfer (2), CreateAccountWithSeed (3): [from, to, ...]
    if ((type === 0 || type === 2 || type === 3) && ix.accounts[0] === me && ix.accounts[1]) out.add(ix.accounts[1]);
  }
  return out;
}

/** Stake program instructions the signer authorises (audit H3). */
function stakeRisks(ix: Ix, me: string, funded: Set<string>): TxRisk[] {
  const d = ix.data;
  const a = ix.accounts;
  if (d.length < 4) return [];
  const tag = Buffer.from(d).readUInt32LE(0);
  const stake = a[0] ?? "";
  const authorityRisk = (next: string | null, kindIdx: number | null): TxRisk[] =>
    next === me
      ? []
      : [
          {
            level: "danger",
            kind: "stake-authority",
            message: next
              ? `Gives ${short(next)} the right to ${kindIdx === 1 ? "withdraw" : kindIdx === 0 ? "manage" : "control"} your stake account ${short(stake)}. This hands over control of the staked SOL.`
              : `Changes who controls your stake account ${short(stake)}.`,
            account: stake,
            to: next ?? undefined,
          },
        ];
  switch (tag) {
    case 0: {
      // Initialize(Authorized { staker, withdrawer }, Lockup { unix_timestamp, epoch, custodian }): [stake, rent]
      // A foreign withdrawer is danger even when this transaction does not fund the account: it may
      // already hold SOL from an earlier transaction (audit H3 residual, pre-funded stake account).
      const staker = pubkeyAt(d, 4);
      const withdrawer = pubkeyAt(d, 36);
      if (withdrawer !== me) {
        return [{ level: "danger", kind: "stake-authority", message: funded.has(stake) ? `Puts SOL from your wallet into stake account ${short(stake)} that ${short(withdrawer ?? "")} can withdraw, not you.` : `Sets up stake account ${short(stake)} so ${short(withdrawer ?? "")} can withdraw it, not you. Any SOL already in it would be theirs.`, account: stake, to: withdrawer ?? undefined }];
      }
      if (!funded.has(stake)) return [];
      const ts = d.length >= 76 ? Buffer.from(d).readBigInt64LE(68) : 0n;
      const epoch = d.length >= 84 ? Buffer.from(d).readBigUInt64LE(76) : 0n;
      const custodian = pubkeyAt(d, 84);
      if ((ts > 0n || epoch > 0n) && custodian && custodian !== me && custodian !== SYSTEM_PROGRAM_ID) {
        return [{ level: "danger", kind: "stake-lockup", message: `Locks SOL from your wallet in stake account ${short(stake)} with ${short(custodian)} as custodian.`, account: stake, to: custodian }];
      }
      if (staker !== me) {
        return [{ level: "warning", kind: "stake-change", message: `Lets ${short(staker ?? "")} delegate or unstake stake account ${short(stake)} (you keep the right to withdraw).`, account: stake, to: staker ?? undefined }];
      }
      return [];
    }
    case 9: {
      // InitializeChecked: [stake, rent, staker, withdrawer]; foreign withdrawer is danger funded or not.
      if (a[3] !== me) {
        return [{ level: "danger", kind: "stake-authority", message: funded.has(stake) ? `Puts SOL from your wallet into stake account ${short(stake)} that ${short(a[3] ?? "")} can withdraw, not you.` : `Sets up stake account ${short(stake)} so ${short(a[3] ?? "")} can withdraw it, not you. Any SOL already in it would be theirs.`, account: stake, to: a[3] }];
      }
      return [];
    }
    case 1: {
      // Authorize(new_authorized: Pubkey, StakeAuthorize u32): [stake, clock, authority, custodian?]
      if (a[2] !== me) return [];
      const kindIdx = d.length >= 40 ? Buffer.from(d).readUInt32LE(36) : null;
      return authorityRisk(pubkeyAt(d, 4), kindIdx);
    }
    case 10: {
      // AuthorizeChecked(StakeAuthorize): [stake, clock, authority, new_authority, custodian?]
      if (a[2] !== me) return [];
      const kindIdx = d.length >= 8 ? Buffer.from(d).readUInt32LE(4) : null;
      return authorityRisk(a[3] ?? null, kindIdx);
    }
    case 8: {
      // AuthorizeWithSeed { new_authorized, stake_authorize, seed, owner }: [stake, base, clock, custodian?]
      if (a[1] !== me) return [];
      const kindIdx = d.length >= 40 ? Buffer.from(d).readUInt32LE(36) : null;
      return authorityRisk(pubkeyAt(d, 4), kindIdx);
    }
    case 11: {
      // AuthorizeCheckedWithSeed { stake_authorize, seed, owner }: [stake, base, clock, new_authority, custodian?]
      if (a[1] !== me) return [];
      const kindIdx = d.length >= 8 ? Buffer.from(d).readUInt32LE(4) : null;
      return authorityRisk(a[3] ?? null, kindIdx);
    }
    case 4: {
      // Withdraw(u64): [stake, recipient, clock, stake_history, withdraw_authority, custodian?]
      if (a[4] !== me) return [];
      const amount = u64(d, 4);
      if (a[1] === me) return [];
      return [
        {
          level: "danger",
          kind: "stake-withdraw",
          message: `Withdraws ${amount !== null ? `${Number(amount) / 1e9} SOL` : "SOL"} from your stake account ${short(stake)} to ${short(a[1] ?? "")}.`,
          account: stake,
          amount: amount?.toString(),
          to: a[1],
        },
      ];
    }
    case 6: {
      // SetLockup(LockupArgs { Option<i64>, Option<u64>, Option<Pubkey> }): [stake, lockup_or_withdraw_authority]
      if (a[1] !== me) return [];
      const ts = option(d, 4, 8);
      const ep = ts && option(d, ts.next, 8);
      const cu = ep && option(d, ep.next, 32);
      const custodian = cu?.some ? pubkeyAt(d, ep!.next + 1) : null;
      if (!cu || (custodian && custodian !== me)) {
        return [{ level: "danger", kind: "stake-lockup", message: custodian ? `Makes ${short(custodian)} the custodian of your stake account ${short(stake)}; it could keep your SOL locked.` : `Changes the lockup of your stake account ${short(stake)} in a way SolPortal can't read.`, account: stake, to: custodian ?? undefined }];
      }
      return [{ level: "warning", kind: "stake-lockup", message: `Changes the lockup of your stake account ${short(stake)}.`, account: stake }];
    }
    case 12: {
      // SetLockupChecked(Option<i64>, Option<u64>): [stake, lockup_or_withdraw_authority, new_custodian?]
      if (a[1] !== me) return [];
      if (a[2] !== undefined && a[2] !== me) {
        return [{ level: "danger", kind: "stake-lockup", message: `Makes ${short(a[2])} the custodian of your stake account ${short(stake)}; it could keep your SOL locked.`, account: stake, to: a[2] }];
      }
      return [{ level: "warning", kind: "stake-lockup", message: `Changes the lockup of your stake account ${short(stake)}.`, account: stake }];
    }
    case 5:
      // Deactivate: [stake, clock, stake_authority]
      if (a[2] !== me) return [];
      return [{ level: "warning", kind: "stake-change", message: `Starts unstaking stake account ${short(stake)}.`, account: stake }];
    case 2:
      // DelegateStake: [stake, vote, clock, stake_history, config, stake_authority]
      if (a[5] !== me) return [];
      return [{ level: "warning", kind: "stake-change", message: `Delegates stake account ${short(stake)} to validator ${short(a[1] ?? "")}.`, account: stake, to: a[1] }];
    case 3:
      // Split(u64): [stake, split_stake, stake_authority]; the new account keeps the same authorities.
      if (a[2] !== me) return [];
      return [{ level: "warning", kind: "stake-change", message: `Splits stake account ${short(stake)} into ${short(a[1] ?? "")} (same authorities).`, account: stake, to: a[1] }];
    case 7:
      // Merge: [destination, source, clock, stake_history, stake_authority]; both must share authorities.
      if (a[4] !== me) return [];
      return [{ level: "warning", kind: "stake-change", message: `Merges stake account ${short(a[1] ?? "")} into ${short(stake)}.`, account: a[1], to: stake }];
    case 15:
    case 16:
    case 17: {
      // Redelegate: [stake, uninitialized, vote, config, auth]; MoveStake / MoveLamports(u64): [source, dest, auth]
      const auth = tag === 15 ? a[4] : a[2];
      if (auth !== me) return [];
      return [{ level: "warning", kind: "stake-change", message: `Moves stake from ${short(stake)} to ${short(a[1] ?? "")} (same authorities).`, account: stake, to: a[1] }];
    }
    default:
      return [];
  }
}

/** Vote program instructions the signer authorises (audit H3 residual): withdrawals and authority hand-offs. */
function voteRisks(ix: Ix, me: string): TxRisk[] {
  const d = ix.data;
  const a = ix.accounts;
  if (d.length < 4) return [];
  const tag = Buffer.from(d).readUInt32LE(0);
  const vote = a[0] ?? "";
  const handOff = (next: string | null): TxRisk[] =>
    next === me
      ? []
      : [{ level: "danger", kind: "vote-authority", message: next ? `Gives ${short(next)} control of vote account ${short(vote)}.` : `Changes who controls vote account ${short(vote)}.`, account: vote, to: next ?? undefined }];
  switch (tag) {
    case 3: {
      // Withdraw(u64): [vote, recipient, withdraw_authority]
      if (a[2] !== me || a[1] === me) return [];
      const amount = u64(d, 4);
      return [{ level: "danger", kind: "vote-withdraw", message: `Withdraws ${amount !== null ? `${Number(amount) / 1e9} SOL` : "SOL"} from vote account ${short(vote)} to ${short(a[1] ?? "")}.`, account: vote, amount: amount?.toString(), to: a[1] }];
    }
    case 1:
      // Authorize(Pubkey, VoteAuthorize): [vote, clock, authority]
      return a[2] === me ? handOff(pubkeyAt(d, 4)) : [];
    case 7:
      // AuthorizeChecked(VoteAuthorize): [vote, clock, authority, new_authority]
      return a[2] === me ? handOff(a[3] ?? null) : [];
    case 10:
    case 11:
      // AuthorizeWithSeed / AuthorizeCheckedWithSeed: [vote, clock, base, new_authority?]; layout varies, so be strict.
      return a[2] === me ? handOff(tag === 11 ? (a[3] ?? null) : null) : [];
    default:
      return [];
  }
}

/** Nonce account authority (System nonce layout: version u32, state u32 = 1 initialized, authority). */
export function parseNonceAuthority(data: Uint8Array): string | null {
  if (data.length !== 80) return null;
  if (Buffer.from(data).readUInt32LE(4) !== 1) return null;
  return new PublicKey(data.slice(8, 40)).toBase58();
}

/** True when this is an uninitialized System nonce account (80 bytes, state 0): it has no authority yet. */
export function isUninitializedNonce(data: Uint8Array): boolean {
  return data.length === 80 && Buffer.from(data).readUInt32LE(4) === 0;
}

/**
 * Authorized withdrawer of a vote account, or null when the layout can't be read. VoteStateVersions
 * 1 (V1_14_11), 2 (Current) and 3 (V4) start with node_pubkey then authorized_withdrawer; the old
 * V0_23_5 layout (0) is not parsed, so callers must treat null as "could be yours".
 */
export function parseVoteWithdrawer(data: Uint8Array): string | null {
  if (data.length < 68) return null;
  const tag = Buffer.from(data).readUInt32LE(0);
  if (tag !== 1 && tag !== 2 && tag !== 3) return null;
  return new PublicKey(data.slice(36, 68)).toBase58();
}

/** Pubkey::default(): an unset lockup custodian. */
export const DEFAULT_PUBKEY_B58 = "11111111111111111111111111111111";

/** True when this pre-state is an uninitialized stake account (StakeStateV2::Uninitialized). */
export function isUninitializedStake(data: Uint8Array): boolean {
  return data.length >= 4 && Buffer.from(data).readUInt32LE(0) === 0;
}

/** Stake account meta (StakeStateV2 Initialized / Stake): authorities and lockup custodian. */
export type StakeMeta = { staker: string; withdrawer: string; custodian: string };

export function parseStakeMeta(data: Uint8Array): StakeMeta | null {
  if (data.length < 124) return null;
  const tag = Buffer.from(data).readUInt32LE(0);
  if (tag !== 1 && tag !== 2) return null;
  return {
    staker: new PublicKey(data.slice(12, 44)).toBase58(),
    withdrawer: new PublicKey(data.slice(44, 76)).toBase58(),
    custodian: new PublicKey(data.slice(92, 124)).toBase58(),
  };
}

/** True when the signer holds either authority of this stake account. */
export function stakeIsMine(meta: StakeMeta | null, me: string): boolean {
  return !!meta && (meta.staker === me || meta.withdrawer === me);
}

/**
 * True when the signer alone controls this stake account: staker and withdrawer are the signer and
 * there is no foreign lockup custodian. Only such accounts may offset SOL leaving other stake or
 * nonce accounts in the cap (audit Dec 11, stake netting).
 */
export function stakeFullyMine(meta: StakeMeta | null, me: string): boolean {
  return !!meta && meta.staker === me && meta.withdrawer === me && (meta.custodian === me || meta.custodian === DEFAULT_PUBKEY_B58);
}

/** Authority / custody changes to a stake account the signer controlled, seen in the simulated post-state (catches CPI). */
export function stakeStateRisks(account: string, before: StakeMeta | null, after: StakeMeta | null, me: string): TxRisk[] {
  // Audit Dec 11: a stake account that is new to the signer (no initialized state before) set up with a
  // foreign lockup custodian could keep the SOL put in it locked: danger, like SetLockup to someone else.
  if (!before && after && stakeIsMine(after, me) && after.custodian !== me && after.custodian !== DEFAULT_PUBKEY_B58) {
    return [{ level: "danger", kind: "stake-lockup", message: `After this transaction ${short(after.custodian)} would be the lockup custodian of stake account ${short(account)}; it could keep the SOL in it locked.`, account, to: after.custodian }];
  }
  if (!before || !after || !stakeIsMine(before, me)) return [];
  const out: TxRisk[] = [];
  if (before.withdrawer === me && after.withdrawer !== me) {
    out.push({ level: "danger", kind: "stake-authority", message: `After this transaction ${short(after.withdrawer)} could withdraw your stake account ${short(account)}.`, account, to: after.withdrawer });
  }
  if (before.staker === me && after.staker !== me) {
    out.push({ level: "danger", kind: "stake-authority", message: `After this transaction ${short(after.staker)} would manage your stake account ${short(account)}.`, account, to: after.staker });
  }
  if (after.custodian !== before.custodian && after.custodian !== me) {
    out.push({ level: "danger", kind: "stake-lockup", message: `After this transaction ${short(after.custodian)} would be the custodian of your stake account ${short(account)}.`, account, to: after.custodian });
  }
  return out;
}

/**
 * Decodes what the signer authorises in this transaction. `keys` resolves v0 lookup-table accounts;
 * without it, accounts loaded from tables show as "" and are treated as foreign (stricter).
 */
export function decodeTxRisks(tx: VersionedTransaction, signer: PublicKey | string, keys?: MessageAccountKeys): TxRisk[] {
  const me = typeof signer === "string" ? signer : signer.toBase58();
  const risks: TxRisk[] = [];
  const ixs = instructionsOf(tx, keys);
  const funded = fundedBy(ixs, me);
  ixs.forEach((ix, index) => {
    const d = ix.data;
    const a = ix.accounts;
    if (ix.programId === STAKE_PROGRAM_ID) {
      risks.push(...stakeRisks(ix, me, funded));
      return;
    }
    if (ix.programId === VOTE_PROGRAM_ID) {
      risks.push(...voteRisks(ix, me));
      return;
    }
    if (ix.programId === SYSTEM_PROGRAM_ID) {
      const type = d.length >= 4 ? Buffer.from(d).readUInt32LE(0) : -1;
      if (type === 4 && index === 0) {
        risks.push({
          level: "danger",
          kind: "durable-nonce",
          message: "Durable-nonce transaction: once signed it never expires, so the site could submit it at any time later.",
          account: a[0],
        });
      }
      if (type === 1 && a[0] === me) {
        risks.push({ level: "danger", kind: "system-assign", message: "Reassigns your wallet account to another program. You could lose control of it.", account: me });
      }
      if (type === 10 && a[0] === me) {
        risks.push({ level: "danger", kind: "system-assign", message: "Assigns your wallet account to another program (AssignWithSeed).", account: me });
      }
      if (type === 5 && a[4] === me && a[1] !== me) {
        // WithdrawNonceAccount(u64): [nonce, recipient, recent_blockhashes, rent, authority]
        const amount = u64(d, 4);
        risks.push({ level: "danger", kind: "nonce-withdraw", message: `Withdraws ${amount !== null ? `${Number(amount) / 1e9} SOL` : "SOL"} from a nonce account you control (${short(a[0] ?? "")}) to ${short(a[1] ?? "")}.`, account: a[0], amount: amount?.toString(), to: a[1] });
      }
      if (type === 6 && funded.has(a[0] ?? "")) {
        // InitializeNonceAccount(authority): [nonce, recent_blockhashes, rent]
        const auth = pubkeyAt(d, 4);
        if (auth !== me) risks.push({ level: "danger", kind: "nonce-authority", message: `Puts SOL from your wallet into a nonce account (${short(a[0] ?? "")}) that ${short(auth ?? "")} controls.`, account: a[0], to: auth ?? undefined });
      }
      if (type === 11 && a[1] === me && a[2] !== me) {
        // TransferWithSeed { lamports, from_seed, from_owner }: [from (derived from base), base, to].
        // SOL leaving an account derived from this wallet is not counted by the cap: refuse it.
        const amount = u64(d, 4);
        risks.push({ level: "danger", kind: "unmodeled-outflow", message: `Moves ${amount !== null ? `${Number(amount) / 1e9} SOL` : "SOL"} out of an account derived from your wallet (${short(a[0] ?? "")}) to ${short(a[2] ?? "")}.`, account: a[0], amount: amount?.toString(), to: a[2] });
      }
      if (type === 7 && a[1] === me) {
        // AuthorizeNonceAccount by this wallet
        risks.push({ level: "danger", kind: "nonce-authority", message: "Hands a durable-nonce account you control to someone else.", account: a[0] });
      }
      return;
    }
    if (ix.programId !== TOKEN_PROGRAM_ID && ix.programId !== TOKEN_2022_PROGRAM_ID) return;
    const op = d[0];
    switch (op) {
      case 3: {
        // Transfer: source, destination, owner
        if (a[2] !== me) return;
        const amount = u64(d, 1);
        risks.push({ level: "warning", kind: "token-outflow", message: `Sends ${amount ?? "?"} raw units of a token from ${short(a[0] ?? "")} to ${short(a[1] ?? "")}.`, account: a[0], amount: amount?.toString(), to: a[1] });
        return;
      }
      case 12: {
        // TransferChecked: source, mint, destination, owner
        if (a[3] !== me) return;
        const amount = u64(d, 1);
        risks.push({ level: "warning", kind: "token-outflow", message: `Sends ${amount ?? "?"} raw units of ${short(a[1] ?? "")} to ${short(a[2] ?? "")}.`, account: a[0], mint: a[1], amount: amount?.toString(), to: a[2] });
        return;
      }
      case 4:
      case 13: {
        // Approve: source, delegate, owner | ApproveChecked: source, mint, delegate, owner
        const checked = op === 13;
        const owner = checked ? a[3] : a[2];
        if (owner !== me) return;
        const delegate = checked ? a[2] : a[1];
        const amount = u64(d, 1);
        risks.push({
          level: "danger",
          kind: "approve",
          message: `Lets ${short(delegate ?? "")} spend up to ${amount ?? "?"} raw units of your tokens at any time, without asking you again.`,
          account: a[0],
          mint: checked ? a[1] : undefined,
          amount: amount?.toString(),
          to: delegate,
        });
        return;
      }
      case 6: {
        // SetAuthority: account, current authority; data: [6, authorityType, option, newAuthority(32)?]
        if (a[1] !== me) return;
        const type = d[1] ?? 0;
        const hasNew = d[2] === 1 && d.length >= 35;
        const next = hasNew ? new PublicKey(d.slice(3, 35)).toBase58() : null;
        if (next === me) return;
        const what = AUTHORITY_TYPES[type] ?? "control this account";
        risks.push({
          level: "danger",
          kind: "set-authority",
          message: next
            ? `Gives ${short(next)} the right to ${what} (${short(a[0] ?? "")}). This hands over control of your tokens.`
            : `Removes your right to ${what} (${short(a[0] ?? "")}).`,
          account: a[0],
          to: next ?? undefined,
        });
        return;
      }
      case 9: {
        // CloseAccount: account, destination, owner
        if (a[2] !== me) return;
        if (a[1] === me) return;
        risks.push({ level: "danger", kind: "close-foreign", message: `Closes your token account ${short(a[0] ?? "")} and sends its SOL to ${short(a[1] ?? "")}.`, account: a[0], to: a[1] });
        return;
      }
      default:
        return;
    }
  });
  return risks;
}

export function blockingRisks(risks: TxRisk[]): TxRisk[] {
  return risks.filter((r) => r.level === "danger");
}

/* ---------------- token account state (for simulated owner / delegate changes) ---------------- */

export type TokenAccountState = {
  mint: string;
  owner: string;
  amount: bigint;
  delegate: string | null;
  delegatedAmount: bigint;
  closeAuthority: string | null;
};

/** SPL token account layout (shared by Token-2022's base): mint, owner, amount, delegate, state, isNative, delegatedAmount, closeAuthority. */
export function parseTokenAccountState(data: Uint8Array): TokenAccountState | null {
  if (data.length < 72) return null;
  const buf = Buffer.from(data);
  const mint = new PublicKey(buf.subarray(0, 32)).toBase58();
  const owner = new PublicKey(buf.subarray(32, 64)).toBase58();
  const amount = buf.readBigUInt64LE(64);
  if (buf.length < 165) return { mint, owner, amount, delegate: null, delegatedAmount: 0n, closeAuthority: null };
  const delegate = buf.readUInt32LE(72) === 1 ? new PublicKey(buf.subarray(76, 108)).toBase58() : null;
  const delegatedAmount = buf.readBigUInt64LE(121);
  const closeAuthority = buf.readUInt32LE(129) === 1 ? new PublicKey(buf.subarray(133, 165)).toBase58() : null;
  return { mint, owner, amount, delegate, delegatedAmount, closeAuthority };
}

/** Risks visible only in the simulated post-state (e.g. a program changing authority through CPI). */
export function stateChangeRisks(account: string, before: TokenAccountState | null, after: TokenAccountState | null, me: string): TxRisk[] {
  if (!before || before.owner !== me) return [];
  if (!after) return [];
  const out: TxRisk[] = [];
  if (after.owner !== me) {
    out.push({ level: "danger", kind: "owner-change", message: `After this transaction your token account ${short(account)} would belong to ${short(after.owner)}.`, account, mint: before.mint, to: after.owner });
  }
  if (after.delegate && after.delegate !== me && (after.delegate !== before.delegate || after.delegatedAmount > before.delegatedAmount)) {
    out.push({ level: "danger", kind: "delegate-change", message: `After this transaction ${short(after.delegate)} could spend ${after.delegatedAmount} raw units from ${short(account)}.`, account, mint: before.mint, to: after.delegate, amount: after.delegatedAmount.toString() });
  }
  if (after.closeAuthority && after.closeAuthority !== me && after.closeAuthority !== before.closeAuthority) {
    out.push({ level: "danger", kind: "close-authority-change", message: `After this transaction ${short(after.closeAuthority)} could close ${short(account)}.`, account, mint: before.mint, to: after.closeAuthority });
  }
  return out;
}

/** De-duplicates risks that the instruction decode and the simulated state both report. */
export function mergeRisks(...lists: TxRisk[][]): TxRisk[] {
  const seen = new Set<string>();
  const out: TxRisk[] = [];
  for (const r of lists.flat()) {
    const key = `${r.kind}|${r.account ?? ""}|${r.to ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out.sort((x, y) => (x.level === y.level ? 0 : x.level === "danger" ? -1 : 1));
}
