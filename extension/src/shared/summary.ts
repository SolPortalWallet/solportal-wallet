// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Human-readable preview of a transaction: decode legacy or v0 (resolving address
 * lookup tables), simulate on the selected network, and report SOL / SPL token balance changes for
 * the signer plus where SOL is going.
 */
import { Buffer } from "buffer";
import {
  Connection,
  PublicKey,
  SystemInstruction,
  SystemProgram,
  VersionedTransaction,
  type AddressLookupTableAccount,
  type MessageAccountKeys,
} from "@solana/web3.js";
import { friendlyRpcError, KNOWN_PROGRAMS, NETWORKS, type Network } from "./networks.ts";
import {
  decodeTxRisks,
  instructionsOf,
  mergeRisks,
  parseStakeMeta,
  parseNonceAuthority,
  isUninitializedStake,
  isUninitializedNonce,
  parseTokenAccountState,
  parseVoteWithdrawer,
  stakeFullyMine,
  stakeIsMine,
  stakeStateRisks,
  STAKE_PROGRAM_ID,
  UNVALUED_MESSAGE,
  UNVALUED_PROGRAMS,
  dataNamesSigner,
  hasConfidentialExtension,
  isMintAccount,
  mintStateRisks,
  parseMintState,
  stateChangeRisks,
  VOTE_PROGRAM_ID,
  type StakeMeta,
  type TokenAccountState,
  type TxRisk,
} from "./tx-risk.ts";
import { readComputeBudget, type ComputeBudgetRead } from "../../../src/lib/vela/priority-fee.ts";

const SYSTEM_PROGRAM_B58 = "11111111111111111111111111111111";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
export const MEMO_PROGRAMS = new Set(["MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo"]);
/** Accounts one simulateTransaction call reports (the RPC proxy allows 64; 40 keeps headroom). */
export const SIM_WATCH_CHUNK = 40;
/** Most simulations one preview runs to watch the signer's accounts (4 x 40 covers any real transaction). */
export const MAX_SIM_RUNS = 4;
/**
 * Audit Dec 11 (fail closed): the simulation did not report the signer's balance after the
 * transaction, so the SOL leaving the wallet can't be measured. Mainnet refuses to sign.
 */
export const SIGNER_POST_MISSING_MESSAGE =
  "the simulation did not return your wallet's balance after this transaction (or it would empty your wallet), so SolPortal can't check what leaves it";
/** The RPC returned fewer simulated accounts than were asked for. */
export const SIM_ACCOUNTS_MISSING_MESSAGE = "the simulation did not return every account SolPortal asked to check";
/**
 * Audit Dec 11 (CPI vote / TransferWithSeed / uninitialized nonce): SOL left accounts this wallet
 * signs for or may control in ways SolPortal does not model, and did not all come back to the wallet.
 */
export const UNMODELED_OUTFLOW_MESSAGE =
  "SOL leaves an account your wallet controls or signs for (a vote account, an account derived from your wallet, or an unused nonce account) in a way SolPortal can't follow";
/** getMultipleAccounts limit per call (RPC proxy RPC_MAX_ACCOUNT_KEYS). */
const MULTIPLE_ACCOUNTS_CHUNK = 100;

export type TokenChange = {
  mint: string;
  account: string;
  before: string;
  after: string;
  delta: string;
  /** Mint decimals when known (read for outflows so the beta cap can value them). */
  decimals?: number;
};
/**
 * Audit H4: an account the caller asked to watch explicitly (summarizeTx `alsoWatch`), reported
 * whoever owns it and whether or not it exists yet, so a swap can prove what it received and what
 * fee was taken. Token fields are null when the account is not a token account at that point.
 */
export type WatchedAccount = {
  account: string;
  existedBefore: boolean;
  existsAfter: boolean;
  preLamports: number;
  postLamports: number;
  mintBefore: string | null;
  mintAfter: string | null;
  ownerBefore: string | null;
  ownerAfter: string | null;
  amountBefore: string | null;
  amountAfter: string | null;
};

export type TxSummary = {
  version: "legacy" | 0;
  feePayer: string;
  signerIsFeePayer: boolean;
  programs: string[];
  solTransfers: Array<{ from: string; to: string; sol: number }>;
  /** Native SOL the decoded System transfers send out of the signer's account (to someone else). */
  decodedOutSol: number;
  /**
   * True when every instruction is a decoded System Transfer, a Compute Budget instruction or a
   * Memo, so decodedOutSol accounts for everything that can leave the wallet even without a
   * simulation. Anything else (another program, CreateAccount, TransferWithSeed...) makes it false.
   */
  onlyDecodedTransfers?: boolean;
  lookupTables: string[];
  simulation:
    | {
        ok: true;
        solDelta: number;
        feeSol: number;
        tokenChanges: TokenChange[];
        logs: string[];
        unitsConsumed?: number;
        /** Net SOL that left stake accounts the signer controls to somewhere other than the signer (audit H3). */
        stakeOutSol?: number;
        /** Accounts passed in `alsoWatch`, with their simulated before/after state (audit H4). */
        watched?: WatchedAccount[];
      }
    | { ok: false; error: string; logs: string[]; unavailable?: boolean };
  /** Compute unit limit / price read from the transaction's own instructions (audit H1). */
  computeBudget: ComputeBudgetRead;
  /** Signatures the transaction needs (each pays the 5,000 lamport base fee). */
  numSignatures: number;
  /**
   * Audit H2: true when a writable account could not be resolved, so the simulation may not see
   * every token account of the signer. Mainnet refuses to sign.
   */
  watchIncomplete?: boolean;
  warnings: string[];
  /**
   * What the signer authorises that can hand over funds or control: decoded from the instructions
   * (works without simulation) plus owner / delegate changes seen in the simulated post-state.
   * Any `danger` entry blocks approval on mainnet.
   */
  risks: TxRisk[];
};

/**
 * Compute budget (unit limit / unit price) of a transaction (audit H1). Program ids are always
 * static keys, so no lookup-table resolution is needed. Kept here, not in tx-risk.ts, so the
 * key-handling modules (sign.ts -> tx-risk.ts) stay free of app modules.
 */
export function computeBudgetOf(tx: VersionedTransaction): ComputeBudgetRead {
  return readComputeBudget(instructionsOf(tx).map((ix) => ({ programId: ix.programId, data: ix.data })));
}

export function decodeTx(bytes: Uint8Array): VersionedTransaction {
  // VersionedTransaction.deserialize handles both legacy and v0 wire formats.
  return VersionedTransaction.deserialize(bytes);
}

export async function resolveKeys(
  connection: Connection,
  tx: VersionedTransaction,
  network: Network = "devnet",
): Promise<{ keys: MessageAccountKeys; tables: AddressLookupTableAccount[] }> {
  const tables: AddressLookupTableAccount[] = [];
  for (const lookup of tx.message.addressTableLookups) {
    let res;
    try {
      res = await connection.getAddressLookupTable(lookup.accountKey);
    } catch (err) {
      throw new Error(`Could not load the transaction's address lookup tables: ${friendlyRpcError(err, network)}`);
    }
    if (!res.value) throw new Error(`Address lookup table ${lookup.accountKey.toBase58()} not found on ${NETWORKS[network].label}`);
    tables.push(res.value);
  }
  return { keys: tx.message.getAccountKeys({ addressLookupTableAccounts: tables }), tables };
}

/** Parse an SPL token account (classic or Token-2022 base layout). */
export function parseTokenAccount(data: Uint8Array): { mint: string; owner: string; amount: bigint } | null {
  if (data.length < 72) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    mint: new PublicKey(data.slice(0, 32)).toBase58(),
    owner: new PublicKey(data.slice(32, 64)).toBase58(),
    amount: view.getBigUint64(64, true),
  };
}

export async function summarizeTx(
  connection: Connection,
  bytes: Uint8Array,
  signer: PublicKey,
  network: Network = "devnet",
  opts: { alsoWatch?: string[]; exactBlockhash?: boolean } = {},
): Promise<TxSummary> {
  const tx = decodeTx(bytes);
  const warnings: string[] = [];
  const label = NETWORKS[network].label;
  const { keys } = await resolveKeys(connection, tx, network);
  const msg = tx.message;
  const all = keys.staticAccountKeys.concat(keys.accountKeysFromLookups?.writable ?? [], keys.accountKeysFromLookups?.readonly ?? []);
  const feePayer = all[0]!.toBase58();
  const decodedRisks = decodeTxRisks(tx, signer, keys);
  const signerB58 = signer.toBase58();
  const signerIsFeePayer = feePayer === signerB58;
  const signerIndex = all.findIndex((k) => k.equals(signer));
  if (signerIndex < 0 || signerIndex >= msg.header.numRequiredSignatures) {
    warnings.push("This transaction does not ask your wallet to sign.");
  }

  const programs = new Set<string>();
  const solTransfers: TxSummary["solTransfers"] = [];
  let onlyDecodedTransfers = true;
  for (const ix of msg.compiledInstructions) {
    const programId = all[ix.programIdIndex];
    if (!programId) {
      onlyDecodedTransfers = false;
      continue;
    }
    const pid = programId.toBase58();
    programs.add(pid);
    if (pid !== COMPUTE_BUDGET_PROGRAM && !MEMO_PROGRAMS.has(pid) && !programId.equals(SystemProgram.programId)) {
      onlyDecodedTransfers = false;
    }
    if (programId.equals(SystemProgram.programId)) {
      let decoded = false;
      try {
        const keysForIx = ix.accountKeyIndexes.map((i) => ({
          pubkey: all[i]!,
          isSigner: msg.isAccountSigner(i),
          isWritable: msg.isAccountWritable(i),
        }));
        const instruction = { programId, keys: keysForIx, data: Buffer.from(ix.data) };
        if (SystemInstruction.decodeInstructionType(instruction) === "Transfer") {
          const t = SystemInstruction.decodeTransfer(instruction);
          solTransfers.push({ from: t.fromPubkey.toBase58(), to: t.toPubkey.toBase58(), sol: Number(t.lamports) / 1e9 });
          decoded = true;
        }
      } catch {
        /* not a decodable system ix */
      }
      if (!decoded) onlyDecodedTransfers = false;
    }
  }

  const decodedOutSol = solTransfers
    .filter((t) => t.from === signerB58 && t.to !== signerB58)
    .reduce((n, t) => n + t.sol, 0);

  const computeBudget = computeBudgetOf(tx);
  const numSignatures = msg.header.numRequiredSignatures;

  // Audit H2: every writable account, static or loaded from a lookup table (`all` includes both).
  const writableIdxs = all.map((_, i) => i).filter((i) => msg.isAccountWritable(i) && !all[i]!.equals(signer));
  const writable = writableIdxs.map((i) => all[i]!);
  // Writable accounts that sign this transaction (other than the wallet): a System account that
  // signs can be debited by its own signer, which is not this wallet.
  const writableSigns = writableIdxs.map((i) => msg.isAccountSigner(i));
  const unavailable = (err: unknown): TxSummary => {
    warnings.push(`Simulation unavailable: the ${label} RPC returned an error.`);
    return {
      version: tx.version === "legacy" ? "legacy" : 0,
      feePayer,
      signerIsFeePayer,
      programs: [...programs],
      solTransfers,
      decodedOutSol,
      onlyDecodedTransfers,
      lookupTables: msg.addressTableLookups.map((l) => l.accountKey.toBase58()),
      simulation: { ok: false, unavailable: true, error: friendlyRpcError(err, network), logs: [] },
      computeBudget,
      numSignatures,
      warnings,
      risks: mergeRisks(decodedRisks),
    };
  };

  // Resolve the pre-state of the signer and every writable account first (chunked), so the
  // signer's own token and stake accounts are always watched, however many padding accounts a
  // site puts in front of them.
  const toResolve = [signer, ...writable];
  const preAll: Awaited<ReturnType<Connection["getMultipleAccountsInfo"]>> = [];
  try {
    for (let i = 0; i < toResolve.length; i += MULTIPLE_ACCOUNTS_CHUNK) {
      const part = toResolve.slice(i, i + MULTIPLE_ACCOUNTS_CHUNK);
      const got = await connection.getMultipleAccountsInfo(part);
      preAll.push(...part.map((_, j) => got?.[j] ?? null));
      if (!Array.isArray(got) || got.length !== part.length) throw new Error("incomplete account read");
    }
  } catch (err) {
    return unavailable(err);
  }
  // Audit H4: extra accounts the caller must see (e.g. a swap's output account, even one the
  // transaction creates, and the fee account), always watched and reported in `watched`.
  const extraKeys = [...new Set(opts.alsoWatch ?? [])].filter((a) => a !== signerB58).map((a) => new PublicKey(a));
  let extraPre: typeof preAll = [];
  if (extraKeys.length) {
    try {
      const got = await connection.getMultipleAccountsInfo(extraKeys);
      if (!Array.isArray(got) || got.length !== extraKeys.length) throw new Error("incomplete account read");
      extraPre = got.map((g) => g ?? null);
    } catch (err) {
      return unavailable(err);
    }
  }
  const ownerPrograms = [TOKEN_PROGRAM, TOKEN_2022_PROGRAM];
  const preTokenOf = (i: number): TokenAccountState | null => {
    const info = preAll[i];
    return info && ownerPrograms.includes(info.owner.toBase58()) ? parseTokenAccountState(new Uint8Array(info.data)) : null;
  };
  const preStakeOf = (i: number): StakeMeta | null => {
    const info = preAll[i];
    return info && info.owner.toBase58() === STAKE_PROGRAM_ID ? parseStakeMeta(new Uint8Array(info.data)) : null;
  };
  // Indexes into toResolve: signer-controlled accounts first, then the rest (shown, not needed for the cap).
  const mineIdx: number[] = [];
  const otherIdx: number[] = [];
  for (let i = 1; i < toResolve.length; i++) {
    const tok = preTokenOf(i);
    const info = preAll[i];
    const owner = info?.owner.toBase58();
    const data = info ? new Uint8Array(info.data) : null;
    // Signer-controlled accounts are watched first: token and stake accounts, nonce accounts it
    // controls, and uninitialized stake accounts (they may hold SOL the user put there earlier).
    const nonceMine = owner === SYSTEM_PROGRAM_B58 && data ? parseNonceAuthority(data) === signerB58 : false;
    const uninitStake = owner === STAKE_PROGRAM_ID && data ? isUninitializedStake(data) : false;
    // Audit Dec 11: accounts SOL can leave through the wallet's signature without a decoded
    // instruction (via CPI): vote accounts it may withdraw from, unused nonce accounts, and plain
    // System accounts that don't sign (only an address derived from a signer, or a program PDA, can lose SOL).
    const voteMaybeMine = owner === VOTE_PROGRAM_ID && data ? (parseVoteWithdrawer(data) ?? signerB58) === signerB58 : false;
    const uninitNonce = owner === SYSTEM_PROGRAM_B58 && data ? isUninitializedNonce(data) : false;
    const plainSystem = owner === SYSTEM_PROGRAM_B58 && data !== null && data.length === 0 && (info?.lamports ?? 0) > 0 && !writableSigns[i - 1];
    // Audit M1: accounts whose value the cap cannot see must be watched first, or the
    // simulation verdict is blind to them: unvalued-asset program accounts (cNFT trees,
    // MPL Core assets), mints the signer controls, the signer's confidential token
    // accounts, and program escrows/PDA state naming the signer as authority.
    const mint = owner && data && isMintAccount(owner, data) ? parseMintState(data) : null;
    const myMint = !!mint && (mint.mintAuthority === signerB58 || mint.freezeAuthority === signerB58);
    const confidentialMine = !!tok && tok.owner === signerB58 && !!data && hasConfidentialExtension(data);
    const unvaluedOwned = !!owner && UNVALUED_PROGRAMS.has(owner);
    const escrowMine =
      !!owner && !!data && data.length >= 32 && !KNOWN_PROGRAMS.has(owner) && owner !== VOTE_PROGRAM_ID &&
      dataNamesSigner(data, signer);
    if ((tok && tok.owner === signerB58) || stakeIsMine(preStakeOf(i), signerB58) || nonceMine || uninitStake || voteMaybeMine || uninitNonce || plainSystem || myMint || confidentialMine || unvaluedOwned || escrowMine) mineIdx.push(i);
    else otherIdx.push(i);
  }
  // Fill the first simulation with other writable accounts while there is room (inflows, new
  // accounts); every signer-controlled account is watched even when that takes more simulations.
  const room = Math.max(0, SIM_WATCH_CHUNK - 1 - mineIdx.length);
  const watchIdx = [0, ...mineIdx, ...otherIdx.slice(0, room)].slice(0, SIM_WATCH_CHUNK * MAX_SIM_RUNS);
  const watch = watchIdx.map((i) => toResolve[i]!);
  const pre = watchIdx.map((i) => preAll[i] ?? null);
  const preStake = watchIdx.map((i) => preStakeOf(i));
  extraKeys.forEach((key, j) => {
    if (watch.some((w) => w.equals(key))) return;
    watch.push(key);
    pre.push(extraPre[j] ?? null);
    preStake.push(null);
  });
  // Unwatched accounts were resolved and are not the signer's token/stake accounts, so they can't
  // carry an outflow from the wallet. Anything unresolved already returned "unavailable" above;
  // a signer account left out of the watch list (over MAX_SIM_RUNS) makes mainnet refuse.
  const watchIncomplete = mineIdx.some((i) => !watchIdx.includes(i));

  let feeSol = 0;
  try {
    const fee = await connection.getFeeForMessage(msg);
    feeSol = (fee.value ?? 0) / 1e9;
  } catch {
    feeSol = 0;
  }

  let simulation: TxSummary["simulation"];
  const simRisks: TxRisk[] = [];
  try {
    type SimValue = Awaited<ReturnType<Connection["simulateTransaction"]>>["value"];
    const runs: SimValue[] = [];
    for (let i = 0; i < watch.length; i += SIM_WATCH_CHUNK) {
      const sim = await connection.simulateTransaction(tx, {
        sigVerify: false,
        // Audit M4: sign-only verdicts simulate the exact blockhash that would be signed,
        // never a fresh replacement the signed bytes will not carry.
        replaceRecentBlockhash: !opts.exactBlockhash,
        commitment: "confirmed",
        accounts: { encoding: "base64", addresses: watch.slice(i, i + SIM_WATCH_CHUNK).map((k) => k.toBase58()) },
      });
      runs.push(sim.value);
      if (sim.value.err) break;
    }
    const v = runs[0]!;
    const failed = runs.find((r) => r.err);
    if (failed) {
      simulation = { ok: false, error: JSON.stringify(failed.err), logs: failed.logs ?? [] };
      warnings.push(`Simulation failed: this transaction would probably fail on ${label}.`);
    } else {
      // Audit Dec 11 (fail closed): an RPC answer missing accounts is not read as "no change".
      let accountsMissing = runs.length * SIM_WATCH_CHUNK < watch.length;
      const postAccounts = runs.flatMap((r, ri) => {
        const want = Math.min(SIM_WATCH_CHUNK, watch.length - ri * SIM_WATCH_CHUNK);
        const got = r.accounts;
        if (!Array.isArray(got) || got.length < want) accountsMissing = true;
        return Array.from({ length: want }, (_, j) => got?.[j] ?? null);
      });
      const preLamports = pre[0]?.lamports ?? 0;
      // The signer's post-state must be there. A null post-state means the RPC left it out or the
      // wallet would be emptied; either way the outflow can't be read, so refuse (was: no change).
      const signerPostMissing = !postAccounts[0] && !!pre[0];
      const postLamports = postAccounts[0]?.lamports ?? 0;
      if (accountsMissing) simRisks.push({ level: "danger", kind: "unverifiable", message: SIM_ACCOUNTS_MISSING_MESSAGE });
      if (signerPostMissing) simRisks.push({ level: "danger", kind: "unverifiable", message: SIGNER_POST_MISSING_MESSAGE, account: signerB58 });
      const signerSigns = (i: number) => {
        const at = all.findIndex((k) => k.equals(watch[i]!));
        return at >= 0 && msg.isAccountSigner(at);
      };
      // SOL that left accounts the wallet may control in ways not decoded here (vote, derived, unused nonce).
      let unmodeledDown = 0;
      const tokenChanges: TokenChange[] = [];
      let stakeDown = 0;
      let stakeUp = 0;
      watch.forEach((key, i) => {
        if (i === 0) return;
        const before = pre[i];
        const after = postAccounts[i];
        const afterBytes = after && Array.isArray(after.data) ? Uint8Array.from(atob(after.data[0] as string), (c) => c.charCodeAt(0)) : null;
        // Stake accounts the signer controls (audit H3): authority changes and SOL leaving them.
        const beforeStake = preStake[i] ?? null;
        const afterStake = after && after.owner === STAKE_PROGRAM_ID && afterBytes ? parseStakeMeta(afterBytes) : null;
        // Pre-funded uninitialized stake account initialized for someone else (audit H3 residual).
        const beforeData = before ? new Uint8Array(before.data) : null;
        const beforeOwner = before?.owner.toBase58();
        const dataChanged =
          (beforeData?.length ?? 0) !== (afterBytes?.length ?? 0) ||
          (!!beforeData && !!afterBytes && beforeData.some((b, j) => b !== afterBytes[j])) ||
          (!!before && !after);
        const lamportsChanged = (before?.lamports ?? 0) !== (after?.lamports ?? 0);
        // Audit M1 (CPI side): an unvalued-asset account changed under some other program.
        if (beforeOwner && UNVALUED_PROGRAMS.has(beforeOwner) && (dataChanged || lamportsChanged)) {
          simRisks.push({ level: "danger", kind: "unvalued", message: `${UNVALUED_MESSAGE}: ${UNVALUED_PROGRAMS.get(beforeOwner)}.`, account: key.toBase58() });
          return;
        }
        // Audit M1: mint/freeze authority the signer held changed in post-state (CPI).
        if (beforeOwner && beforeData && isMintAccount(beforeOwner, beforeData)) {
          const beforeMint = parseMintState(beforeData);
          const afterMint = after && afterBytes && isMintAccount(after.owner, afterBytes) ? parseMintState(afterBytes) : null;
          const risks = mintStateRisks(key.toBase58(), beforeMint, afterMint, signerB58);
          if (risks.length) { simRisks.push(...risks); return; }
          if (beforeMint && (beforeMint.mintAuthority === signerB58 || beforeMint.freezeAuthority === signerB58) &&
              hasConfidentialExtension(beforeData) && (dataChanged || lamportsChanged)) {
            simRisks.push({ level: "danger", kind: "unvalued", message: `${UNVALUED_MESSAGE}: a confidential mint you control changed.`, account: key.toBase58() });
            return;
          }
        }
        // Audit M1: the signer's confidential token account changed; its real balance is hidden.
        if (beforeOwner === TOKEN_2022_PROGRAM && beforeData && hasConfidentialExtension(beforeData)) {
          const tokBefore = parseTokenAccountState(beforeData);
          if (tokBefore?.owner === signerB58 && (dataChanged || lamportsChanged)) {
            simRisks.push({ level: "danger", kind: "unvalued", message: `${UNVALUED_MESSAGE}: your confidential token account ${key.toBase58().slice(0, 4)}…${key.toBase58().slice(-4)} changed.`, account: key.toBase58() });
            return;
          }
        }
        // Audit M1: program escrow/PDA state naming the signer lost SOL or changed state.
        // Known swap/native programs are exempt (their pool state changes every trade and
        // the SOL/token deltas already price it); an unknown program's escrow is not priced.
        if (beforeOwner && beforeData && beforeData.length >= 32 && !KNOWN_PROGRAMS.has(beforeOwner) &&
            beforeOwner !== VOTE_PROGRAM_ID && dataNamesSigner(beforeData, signer) &&
            ((after?.lamports ?? 0) < (before?.lamports ?? 0) ||
              (dataChanged && (!afterBytes || !dataNamesSigner(afterBytes, signer))))) {
          simRisks.push({ level: "danger", kind: "unvalued", message: `${UNVALUED_MESSAGE}: a program account naming your wallet changed or lost SOL (${key.toBase58().slice(0, 4)}…${key.toBase58().slice(-4)}).`, account: key.toBase58() });
          return;
        }
        // Vote accounts the wallet may withdraw from (or whose layout can't be read).
        if (before && beforeOwner === VOTE_PROGRAM_ID && beforeData && (parseVoteWithdrawer(beforeData) ?? signerB58) === signerB58) {
          const afterWithdrawer = after && after.owner === VOTE_PROGRAM_ID && afterBytes ? parseVoteWithdrawer(afterBytes) : null;
          if (after && parseVoteWithdrawer(beforeData) === signerB58 && afterWithdrawer !== signerB58) {
            simRisks.push({ level: "danger", kind: "vote-authority", message: `After this transaction you would no longer control vote account ${key.toBase58().slice(0, 4)}…${key.toBase58().slice(-4)}.`, account: key.toBase58(), to: afterWithdrawer ?? undefined });
          }
          const a = after?.lamports ?? 0;
          if (a < before.lamports) unmodeledDown += before.lamports - a;
          return;
        }
        // Unused (uninitialized) nonce accounts: no authority yet, so SOL in them is presumed the wallet's.
        if (before && beforeOwner === SYSTEM_PROGRAM_B58 && beforeData && isUninitializedNonce(beforeData)) {
          const authAfter = after && after.owner === SYSTEM_PROGRAM_B58 && afterBytes ? parseNonceAuthority(afterBytes) : null;
          if (authAfter && authAfter !== signerB58) {
            simRisks.push({ level: "danger", kind: "nonce-authority", message: `After this transaction ${authAfter.slice(0, 4)}…${authAfter.slice(-4)} would control nonce account ${key.toBase58().slice(0, 4)}…${key.toBase58().slice(-4)} and the SOL in it.`, account: key.toBase58(), to: authAfter });
          }
          const a = after?.lamports ?? 0;
          if (a < before.lamports) unmodeledDown += before.lamports - a;
          return;
        }
        // Plain System accounts that don't sign can only lose SOL through a signer's seed
        // (TransferWithSeed) or a program's PDA signature.
        if (before && beforeOwner === SYSTEM_PROGRAM_B58 && beforeData && beforeData.length === 0 && !signerSigns(i)) {
          const a = after?.lamports ?? 0;
          if (a < before.lamports) unmodeledDown += before.lamports - a;
          return;
        }
        if (before && before.owner.toBase58() === STAKE_PROGRAM_ID && beforeData && isUninitializedStake(beforeData) && afterStake && afterStake.withdrawer !== signerB58) {
          simRisks.push({ level: "danger", kind: "stake-authority", message: `After this transaction ${afterStake.withdrawer.slice(0, 4)}…${afterStake.withdrawer.slice(-4)} could withdraw stake account ${key.toBase58().slice(0, 4)}…${key.toBase58().slice(-4)} and the SOL already in it.`, account: key.toBase58(), to: afterStake.withdrawer });
          stakeDown += before.lamports;
          return;
        }
        // Nonce accounts the signer controls: SOL leaving them counts toward the cap; handing them over is danger.
        const nonceBefore = before && before.owner.toBase58() === SYSTEM_PROGRAM_B58 && beforeData ? parseNonceAuthority(beforeData) : null;
        if (nonceBefore === signerB58) {
          const nonceAfter = after && after.owner === SYSTEM_PROGRAM_B58 && afterBytes ? parseNonceAuthority(afterBytes) : null;
          const b = before?.lamports ?? 0;
          const a = nonceAfter === signerB58 ? (after?.lamports ?? 0) : 0;
          if (after && nonceAfter !== signerB58) {
            simRisks.push({ level: "danger", kind: "nonce-authority", message: `After this transaction you would no longer control nonce account ${key.toBase58().slice(0, 4)}…${key.toBase58().slice(-4)}.`, account: key.toBase58(), to: nonceAfter ?? undefined });
          }
          if (a < b) stakeDown += b - a;
          else stakeUp += a - b;
          return;
        }
        if (stakeIsMine(beforeStake, signerB58) || stakeIsMine(afterStake, signerB58)) {
          simRisks.push(...stakeStateRisks(key.toBase58(), beforeStake, afterStake, signerB58));
          // A pre-funded uninitialized stake account already counted as the wallet's SOL: initializing
          // it is not new value, so it can't offset SOL leaving other accounts.
          const preUninit = before && before.owner.toBase58() === STAKE_PROGRAM_ID && beforeData && isUninitializedStake(beforeData);
          const b = beforeStake?.withdrawer === signerB58 || preUninit ? (before?.lamports ?? 0) : 0;
          const a = afterStake?.withdrawer === signerB58 ? (after?.lamports ?? 0) : 0;
          if (a < b) stakeDown += b - a;
          // Audit Dec 11 (stake netting): SOL arriving in a stake account only offsets outflows when
          // the wallet alone controls it (staker + withdrawer, no foreign lockup custodian).
          else if (stakeFullyMine(afterStake, signerB58)) stakeUp += a - b;
          return;
        }
        const beforeTok: TokenAccountState | null =
          before && ownerPrograms.includes(before.owner.toBase58()) ? parseTokenAccountState(new Uint8Array(before.data)) : null;
        const afterTok: TokenAccountState | null = after && ownerPrograms.includes(after.owner) && afterBytes ? parseTokenAccountState(afterBytes) : null;
        // An account that was ours before counts even if the transaction hands it to someone else.
        const mine = beforeTok?.owner === signerB58 || afterTok?.owner === signerB58;
        const tok = beforeTok ?? afterTok;
        if (!tok || !mine) return;
        simRisks.push(...stateChangeRisks(key.toBase58(), beforeTok, afterTok, signerB58));
        const b = beforeTok?.owner === signerB58 ? beforeTok.amount : 0n;
        // Tokens that end up in an account someone else now owns have left the wallet.
        const a = afterTok && afterTok.owner === signerB58 ? afterTok.amount : 0n;
        if (a !== b)
          tokenChanges.push({ mint: tok.mint, account: key.toBase58(), before: b.toString(), after: a.toString(), delta: (a - b).toString() });
      });
      await addDecimals(connection, tokenChanges);
      // The simulated post-state already has the network fee deducted (verified on devnet).
      // A missing signer post-state reads as the wallet emptied (worst case), on top of the danger above.
      const solDelta = (postLamports - preLamports) / 1e9;
      // Audit Dec 11 (CPI vote / TransferWithSeed / unused nonce): SOL leaving those accounts must
      // all come back to the wallet itself (net of what left its stake / nonce accounts); otherwise
      // SolPortal can't tell where it went, so it refuses (fail closed).
      if (unmodeledDown > 0) {
        const feeLamports = signerIsFeePayer ? Math.round(feeSol * 1e9) : 0;
        const walletGain = postLamports - preLamports + feeLamports;
        if (walletGain < unmodeledDown + Math.max(0, stakeDown - stakeUp)) {
          simRisks.push({ level: "danger", kind: "unmodeled-outflow", message: UNMODELED_OUTFLOW_MESSAGE });
        }
        stakeDown += unmodeledDown;
      }
      // SOL that left the signer's stake accounts net of what moved into its other stake accounts.
      // Withdrawals to the signer itself show up as a positive solDelta and cancel out in capStatus.
      const stakeOutSol = Math.max(0, stakeDown - stakeUp) / 1e9;
      const watched: WatchedAccount[] = extraKeys.map((key) => {
        const i = watch.findIndex((w) => w.equals(key));
        const before = pre[i] ?? null;
        const after = postAccounts[i] ?? null;
        const afterBytes = after && Array.isArray(after.data) ? Uint8Array.from(atob(after.data[0] as string), (c) => c.charCodeAt(0)) : null;
        const bTok = before && ownerPrograms.includes(before.owner.toBase58()) ? parseTokenAccountState(new Uint8Array(before.data)) : null;
        const aTok = after && ownerPrograms.includes(after.owner) && afterBytes ? parseTokenAccountState(afterBytes) : null;
        return {
          account: key.toBase58(),
          existedBefore: Boolean(before),
          existsAfter: Boolean(after) && (after?.lamports ?? 0) > 0,
          preLamports: before?.lamports ?? 0,
          postLamports: after?.lamports ?? 0,
          mintBefore: bTok?.mint ?? null,
          mintAfter: aTok?.mint ?? null,
          ownerBefore: bTok?.owner ?? null,
          ownerAfter: aTok?.owner ?? null,
          amountBefore: bTok ? bTok.amount.toString() : null,
          amountAfter: aTok ? aTok.amount.toString() : null,
        };
      });
      simulation = { ok: true, solDelta, feeSol, tokenChanges, logs: v.logs ?? [], unitsConsumed: v.unitsConsumed, stakeOutSol, ...(extraKeys.length ? { watched } : {}) };
    }
  } catch (err) {
    simulation = { ok: false, unavailable: true, error: friendlyRpcError(err, network), logs: [] };
    warnings.push(`Simulation unavailable: could not simulate this transaction on ${label}.`);
  }

  return {
    version: tx.version === "legacy" ? "legacy" : 0,
    feePayer,
    signerIsFeePayer,
    programs: [...programs],
    solTransfers,
    decodedOutSol,
    onlyDecodedTransfers,
    lookupTables: msg.addressTableLookups.map((l) => l.accountKey.toBase58()),
    simulation,
    computeBudget,
    numSignatures,
    watchIncomplete,
    warnings,
    risks: mergeRisks(decodedRisks, simRisks),
  };
}

/** Reads mint decimals for tokens leaving the wallet (one batched RPC call; best effort). */
async function addDecimals(connection: Connection, changes: TokenChange[]): Promise<void> {
  const mints = [...new Set(changes.filter((c) => c.delta.startsWith("-")).map((c) => c.mint))];
  if (!mints.length) return;
  try {
    const infos = await connection.getMultipleAccountsInfo(mints.map((m) => new PublicKey(m)));
    const decimals = new Map<string, number>();
    infos.forEach((info, i) => {
      const data = info?.data;
      if (data && data.length >= 45) decimals.set(mints[i]!, data[44]!);
    });
    for (const c of changes) {
      const d = decimals.get(c.mint);
      if (d !== undefined) c.decimals = d;
    }
  } catch {
    /* unknown decimals: the cap treats these outflows as unpriced */
  }
}
