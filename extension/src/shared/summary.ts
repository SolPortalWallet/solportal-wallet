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
import { friendlyRpcError, NETWORKS, type Network } from "./networks.ts";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PCnBxCrPsxbQ8f";

export type TokenChange = { mint: string; account: string; before: string; after: string; delta: string };
export type TxSummary = {
  version: "legacy" | 0;
  feePayer: string;
  signerIsFeePayer: boolean;
  programs: string[];
  solTransfers: Array<{ from: string; to: string; sol: number }>;
  /** Native SOL the decoded System transfers send out of the signer's account (to someone else). */
  decodedOutSol: number;
  lookupTables: string[];
  simulation:
    | { ok: true; solDelta: number; feeSol: number; tokenChanges: TokenChange[]; logs: string[]; unitsConsumed?: number }
    | { ok: false; error: string; logs: string[]; unavailable?: boolean };
  warnings: string[];
};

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
): Promise<TxSummary> {
  const tx = decodeTx(bytes);
  const warnings: string[] = [];
  const label = NETWORKS[network].label;
  const { keys } = await resolveKeys(connection, tx, network);
  const msg = tx.message;
  const all = keys.staticAccountKeys.concat(keys.accountKeysFromLookups?.writable ?? [], keys.accountKeysFromLookups?.readonly ?? []);
  const feePayer = all[0]!.toBase58();
  const signerB58 = signer.toBase58();
  const signerIsFeePayer = feePayer === signerB58;
  const signerIndex = all.findIndex((k) => k.equals(signer));
  if (signerIndex < 0 || signerIndex >= msg.header.numRequiredSignatures) {
    warnings.push("This transaction does not ask your wallet to sign.");
  }

  const programs = new Set<string>();
  const solTransfers: TxSummary["solTransfers"] = [];
  for (const ix of msg.compiledInstructions) {
    const programId = all[ix.programIdIndex];
    if (!programId) continue;
    programs.add(programId.toBase58());
    if (programId.equals(SystemProgram.programId)) {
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
        }
      } catch {
        /* not a decodable system ix */
      }
    }
  }

  const decodedOutSol = solTransfers
    .filter((t) => t.from === signerB58 && t.to !== signerB58)
    .reduce((n, t) => n + t.sol, 0);

  // Writable accounts we care about: the signer + token accounts that may belong to the signer.
  const writable = all.filter((_, i) => msg.isAccountWritable(i));
  const watch = [signer, ...writable.filter((k) => !k.equals(signer))].slice(0, 40);
  let pre: Awaited<ReturnType<Connection["getMultipleAccountsInfo"]>>;
  try {
    pre = await connection.getMultipleAccountsInfo(watch);
  } catch (err) {
    warnings.push(`Simulation unavailable: the ${label} RPC returned an error.`);
    return {
      version: tx.version === "legacy" ? "legacy" : 0,
      feePayer,
      signerIsFeePayer,
      programs: [...programs],
      solTransfers,
      decodedOutSol,
      lookupTables: msg.addressTableLookups.map((l) => l.accountKey.toBase58()),
      simulation: { ok: false, unavailable: true, error: friendlyRpcError(err, network), logs: [] },
      warnings,
    };
  }

  let feeSol = 0;
  try {
    const fee = await connection.getFeeForMessage(msg);
    feeSol = (fee.value ?? 0) / 1e9;
  } catch {
    feeSol = 0;
  }

  let simulation: TxSummary["simulation"];
  try {
    const sim = await connection.simulateTransaction(tx, {
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed",
      accounts: { encoding: "base64", addresses: watch.map((k) => k.toBase58()) },
    });
    const v = sim.value;
    if (v.err) {
      simulation = { ok: false, error: JSON.stringify(v.err), logs: v.logs ?? [] };
      warnings.push(`Simulation failed: this transaction would probably fail on ${label}.`);
    } else {
      const postAccounts = v.accounts ?? [];
      const preLamports = pre[0]?.lamports ?? 0;
      const postLamports = postAccounts[0]?.lamports ?? preLamports;
      const tokenChanges: TokenChange[] = [];
      watch.forEach((key, i) => {
        if (i === 0) return;
        const before = pre[i];
        const after = postAccounts[i];
        const ownerPrograms = [TOKEN_PROGRAM, TOKEN_2022_PROGRAM];
        const beforeTok =
          before && ownerPrograms.includes(before.owner.toBase58()) ? parseTokenAccount(new Uint8Array(before.data)) : null;
        const afterTok =
          after && ownerPrograms.includes(after.owner) && Array.isArray(after.data)
            ? parseTokenAccount(Uint8Array.from(atob(after.data[0] as string), (c) => c.charCodeAt(0)))
            : null;
        const tok = afterTok ?? beforeTok;
        if (!tok || tok.owner !== signerB58) return;
        const b = beforeTok?.amount ?? 0n;
        const a = afterTok?.amount ?? 0n;
        if (a !== b)
          tokenChanges.push({ mint: tok.mint, account: key.toBase58(), before: b.toString(), after: a.toString(), delta: (a - b).toString() });
      });
      // The simulated post-state already has the network fee deducted (verified on devnet).
      const solDelta = (postLamports - preLamports) / 1e9;
      simulation = { ok: true, solDelta, feeSol, tokenChanges, logs: v.logs ?? [], unitsConsumed: v.unitsConsumed };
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
    lookupTables: msg.addressTableLookups.map((l) => l.accountKey.toBase58()),
    simulation,
    warnings,
  };
}
