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
 *
 * Pure functions over bytes and keys: no RPC, so they also work when simulation fails.
 */
import { Buffer } from "buffer";
import { PublicKey, SystemProgram, VersionedMessage, VersionedTransaction, type MessageAccountKeys } from "@solana/web3.js";

export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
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
  | "unpriced";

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

/**
 * Decodes what the signer authorises in this transaction. `keys` resolves v0 lookup-table accounts;
 * without it, accounts loaded from tables show as "" and are treated as foreign (stricter).
 */
export function decodeTxRisks(tx: VersionedTransaction, signer: PublicKey | string, keys?: MessageAccountKeys): TxRisk[] {
  const me = typeof signer === "string" ? signer : signer.toBase58();
  const risks: TxRisk[] = [];
  const ixs = instructionsOf(tx, keys);
  ixs.forEach((ix, index) => {
    const d = ix.data;
    const a = ix.accounts;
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
