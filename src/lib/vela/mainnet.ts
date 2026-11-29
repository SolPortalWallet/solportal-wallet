/**
 * Mainnet wallet (beta): storage, the in-memory session and RPC calls through SolPortal's own
 * /api/rpc proxy (Helius key stays server-side). HTTP only, so confirmation is polled.
 * The decrypted key lives only in this module's memory: never in storage, never logged.
 */
import { Buffer } from "buffer";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransaction,
  type Keypair,
} from "@solana/web3.js";
import { friendlyRpcError } from "../../../extension/src/shared/networks.ts";
import {
  DEFAULT_FEE_LAMPORTS,
  MAINNET_ACK_KEY,
  MAINNET_VAULT_KEY,
  RENT_EXEMPT_MIN_LAMPORTS,
  overCap,
  OVER_CAP_MESSAGE,
  type VaultRecord,
} from "@/lib/vela/mainnet-core";
import {
  assertPriorityWithinCap,
  pickPriorityMicroLamports,
  readComputeBudget,
  SEND_PRIORITY_MAX_LAMPORTS,
  sizeComputeUnits,
} from "@/lib/vela/priority-fee";
import { landTransaction, type LandingRpc } from "@/lib/vela/tx-landing";
import {
  activeWallet,
  addWallet,
  listWallets,
  removeWallet,
  renameWallet,
  setActiveWallet,
  type MainnetWallet,
} from "@/lib/vela/mainnet-wallets";
import { chunkErrorText } from "@/lib/vela/chunk-reload";

if (typeof globalThis !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

export const IDLE_LOCK_MS = 15 * 60 * 1000;

/* ---------------- storage (ciphertext only) ---------------- */

/** The ACTIVE Mainnet Wallet's vault (the v1 vault unless the user switched). Everything signs with this one. */
export function readVault(): VaultRecord | null {
  try {
    return activeWallet(localStorage)?.vault ?? null;
  } catch {
    return null;
  }
}

/** Every Mainnet Wallet on this device, the original (v1) first. Addresses only; keys stay encrypted. */
export function readWallets(): MainnetWallet[] {
  try {
    return listWallets(localStorage);
  } catch {
    return [];
  }
}

export function readActiveWallet(): MainnetWallet | null {
  try {
    return activeWallet(localStorage);
  } catch {
    return null;
  }
}

/** Refuses to overwrite an existing vault: the user must remove it explicitly first. Used for the FIRST wallet only. */
export function writeVault(record: VaultRecord): void {
  if (localStorage.getItem(MAINNET_VAULT_KEY)) throw new Error("A mainnet wallet already exists on this device.");
  localStorage.setItem(MAINNET_VAULT_KEY, JSON.stringify(record));
  if (localStorage.getItem(MAINNET_VAULT_KEY) === null) throw new Error("This browser wouldn't save the wallet (private mode?).");
  void navigator.storage?.persist?.().catch(() => false);
}

/**
 * Saves another encrypted wallet next to the first, makes it active and unlocks it with the key
 * that was just derived (the previous wallet's key is wiped first). Never touches the v1 vault.
 */
export function addMainnetWallet(name: string, record: VaultRecord, kp: Keypair): MainnetWallet {
  if (kp.publicKey.toBase58() !== record.address) throw new Error("Key and vault don't match. Nothing was saved.");
  lock();
  const w = addWallet(localStorage, { name, vault: record });
  void navigator.storage?.persist?.().catch(() => false);
  setSession(kp);
  return w;
}

/** Makes another wallet active. Always locks first, so the previous key leaves memory; the target asks for its own password. */
export function switchWallet(id: string): void {
  lock();
  setActiveWallet(localStorage, id);
  listeners.forEach((l) => l());
}

export function renameMainnetWallet(id: string, name: string): void {
  renameWallet(localStorage, id, name);
  listeners.forEach((l) => l());
}

/** The ONLY place a vault is deleted. Called from the typed-confirmation Remove flow, for one wallet. */
export function removeWalletFromDevice(id: string): void {
  lock();
  removeWallet(localStorage, id);
  listeners.forEach((l) => l());
}

export function hasAcked(): boolean {
  try {
    return localStorage.getItem(MAINNET_ACK_KEY) === "1";
  } catch {
    return false;
  }
}
export function setAcked(): void {
  try {
    localStorage.setItem(MAINNET_ACK_KEY, "1");
  } catch {
    /* warning just shows again */
  }
}

/* ---------------- session (memory only) ---------------- */

let session: Keypair | null = null;
let lastActive = Date.now();
const listeners = new Set<() => void>();

export function getSession(): Keypair | null {
  if (session && Date.now() - lastActive > IDLE_LOCK_MS) lock();
  return session;
}
let watching = false;
function watchIdle(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  // Timers pause while iOS has the app hidden, so also check the clock whenever it comes back.
  window.setInterval(lockIfIdle, 30_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") lockIfIdle();
  });
}

export function setSession(kp: Keypair): void {
  session = kp;
  lastActive = Date.now();
  watchIdle();
  listeners.forEach((l) => l());
}
export function touch(): void {
  if (session) lastActive = Date.now();
}
export function lock(): void {
  if (session) {
    // Best effort wipe of the bytes web3.js keeps internally.
    const inner = (session as unknown as { _keypair?: { secretKey?: Uint8Array } })._keypair;
    inner?.secretKey?.fill(0);
  }
  session = null;
  listeners.forEach((l) => l());
}
export function onSessionChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
/** Checks the idle clock (also catches iOS suspending timers while the app is hidden). */
export function lockIfIdle(): boolean {
  if (session && Date.now() - lastActive > IDLE_LOCK_MS) {
    lock();
    return true;
  }
  return false;
}

/* ---------------- RPC ---------------- */

/** iOS Safari drops the odd request ("Load failed"). Retry reads; never resend a transaction blindly. */
const retryingFetch: typeof fetch = async (input, init) => {
  const body = typeof init?.body === "string" ? init.body : "";
  const tries = body.includes('"sendTransaction"') ? 1 : 3;
  let lastError: unknown;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await fetch(input, init);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
  throw lastError;
};

let connection: Connection | null = null;
function conn(): Connection {
  connection ??= new Connection(`${window.location.origin}/api/rpc`, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: retryingFetch,
  });
  return connection;
}

export function errText(error: unknown): string {
  const stale = chunkErrorText(error);
  if (stale) return stale;
  const raw = error instanceof Error ? error.message : String(error);
  if (/load failed/i.test(raw)) return "Connection dropped. Check your signal and try again.";
  if (/insufficient funds for rent|InsufficientFundsForRent/i.test(raw))
    return "Solana rejected it: an account would end up below the rent minimum (about 0.00089 SOL).";
  if (/insufficient (funds|lamports)|0x1\b|Attempt to debit an account but found no record/i.test(raw))
    return "Not enough SOL for this amount plus the network fee.";
  if (/blockhash not found|block height exceeded|expired/i.test(raw))
    return "The network didn't pick it up in time. Nothing was sent; try again.";
  const friendly = friendlyRpcError(error, "mainnet");
  return friendly.length > 180 ? `${friendly.slice(0, 180)}…` : friendly;
}

export function solscanTx(sig: string): string {
  return `https://solscan.io/tx/${sig}`;
}
export function solscanAccount(address: string): string {
  return `https://solscan.io/account/${address}`;
}

export async function getBalanceLamports(address: string): Promise<number> {
  return conn().getBalance(new PublicKey(address), "confirmed");
}

export async function accountExists(address: string): Promise<boolean> {
  const info = await conn().getAccountInfo(new PublicKey(address), "confirmed");
  return info !== null && info.lamports > 0;
}

export async function rentMinLamports(): Promise<number> {
  try {
    return await conn().getMinimumBalanceForRentExemption(0);
  } catch {
    return RENT_EXEMPT_MIN_LAMPORTS;
  }
}

/** Compute budget picked at review time and kept for the send, so the fee shown is the fee paid. */
export type Priority = { microLamports: number; units: number };

export type Prepared = {
  tx: Transaction;
  from: string;
  to: string;
  lamports: number;
  priority: Priority;
  lastValidBlockHeight: number;
  feeLamports: number;
  sim: { ok: true; unitsConsumed: number | null } | { ok: false; error: string };
};

function simError(err: unknown, logs: string[] | null | undefined): string {
  const blob = `${JSON.stringify(err)} ${(logs ?? []).join(" ")}`;
  if (/InsufficientFundsForRent/i.test(blob)) return "Simulation failed: an account would be left below the rent minimum.";
  if (/insufficient lamports|0x1|InsufficientFunds/i.test(blob)) return "Simulation failed: not enough SOL for this amount plus the fee.";
  if (/AccountNotFound/i.test(blob)) return "Simulation failed: this wallet has no SOL on mainnet yet.";
  return `Simulation failed: ${JSON.stringify(err).slice(0, 140)}`;
}

/** Recent prioritization fees (micro-lamports per CU) for these writable accounts; [] on failure. */
export async function recentPriorityFees(writable: string[]): Promise<number[]> {
  try {
    const list = await conn().getRecentPrioritizationFees({ lockedWritableAccounts: writable.slice(0, 128).map((a) => new PublicKey(a)) });
    return list.map((f) => f.prioritizationFee);
  } catch {
    return [];
  }
}

/** Plain transfer CU fallback when simulation can't tell (2 compute budget ixs + 1 transfer ≈ 450). */
const TRANSFER_CU_FALLBACK = 3_000;
const SIM_CU_LIMIT = 200_000;

export function buildTransferTx(from: string, to: string, lamports: number, priority: Priority, blockhash: string, lastValidBlockHeight: number): Transaction {
  const payer = new PublicKey(from);
  return new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: priority.units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority.microLamports }),
    SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(to), lamports }),
  );
}

/**
 * Builds the transfer with a priority fee, sizes its compute limit from simulation, asks the real
 * fee for the final message. Pass `priority` to reuse an earlier pick (send-all re-prepares).
 */
export async function prepareTransfer(from: string, to: string, lamports: number, opts: { priority?: Priority } = {}): Promise<Prepared> {
  if (overCap(lamports)) throw new Error(OVER_CAP_MESSAGE);
  const [{ blockhash, lastValidBlockHeight }, fees] = await Promise.all([
    conn().getLatestBlockhash("confirmed"),
    opts.priority ? Promise.resolve([] as number[]) : recentPriorityFees([from, to]),
  ]);
  let sim: Prepared["sim"];
  let units = opts.priority?.units ?? TRANSFER_CU_FALLBACK;
  const simPrice = opts.priority?.microLamports ?? pickPriorityMicroLamports(fees, TRANSFER_CU_FALLBACK);
  try {
    const probe = buildTransferTx(from, to, lamports, { microLamports: simPrice, units: SIM_CU_LIMIT }, blockhash, lastValidBlockHeight);
    const res = await conn().simulateTransaction(new VersionedTransaction(probe.compileMessage()), { sigVerify: false, commitment: "confirmed" });
    if (res.value.err) sim = { ok: false, error: simError(res.value.err, res.value.logs) };
    else {
      sim = { ok: true, unitsConsumed: res.value.unitsConsumed ?? null };
      if (!opts.priority) units = sizeComputeUnits(res.value.unitsConsumed, TRANSFER_CU_FALLBACK);
    }
  } catch (error) {
    sim = { ok: false, error: `Couldn't simulate: ${errText(error)}` };
  }
  const priority: Priority = opts.priority ?? { units, microLamports: pickPriorityMicroLamports(fees, units) };
  const tx = buildTransferTx(from, to, lamports, priority, blockhash, lastValidBlockHeight);
  let feeLamports = DEFAULT_FEE_LAMPORTS + Math.ceil((priority.units * priority.microLamports) / 1_000_000);
  try {
    const fee = await conn().getFeeForMessage(tx.compileMessage(), "confirmed");
    if (typeof fee.value === "number") feeLamports = fee.value;
  } catch {
    /* fall back to base + priority */
  }
  return { tx, from, to, lamports, priority, lastValidBlockHeight, feeLamports, sim };
}

/** Checks a transfer about to be signed: compute budget within cap + exactly one capped System transfer. */
export function checkTransferTx(tx: Transaction): void {
  const cb = readComputeBudget(tx.instructions.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data })));
  assertPriorityWithinCap(cb, SEND_PRIORITY_MAX_LAMPORTS);
  let transfers = 0;
  for (const ix of tx.instructions) {
    if (ix.programId.equals(ComputeBudgetProgram.programId) && (ix.data[0] === 2 || ix.data[0] === 3)) continue;
    if (!ix.programId.equals(SystemProgram.programId) || ix.data.length < 12 || ix.data.readUInt32LE(0) !== 2) {
      throw new Error("Only plain SOL transfers are allowed in the beta. Nothing was sent.");
    }
    if (overCap(Number(ix.data.readBigUInt64LE(4)))) throw new Error(OVER_CAP_MESSAGE);
    transfers++;
  }
  if (transfers !== 1) throw new Error("Only plain SOL transfers are allowed in the beta. Nothing was sent.");
}

/* ---------------- landing (send + rebroadcast + poll) ---------------- */

type RpcReply = { id?: number; result?: unknown; error?: { message?: string } };

/** getSignatureStatuses + getBlockHeight as ONE batched request (counts once against /api/rpc's limit). */
async function pollBatch(sig: string): Promise<{ status: { err: unknown; confirmationStatus?: string | null } | null; blockHeight: number | null }> {
  const res = await fetch(`${window.location.origin}/api/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    cache: "no-store",
    body: JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "getSignatureStatuses", params: [[sig]] },
      { jsonrpc: "2.0", id: 2, method: "getBlockHeight", params: [{ commitment: "confirmed" }] },
    ]),
  });
  if (!res.ok) throw new Error(`poll HTTP ${res.status}`);
  const body = (await res.json()) as RpcReply[];
  if (!Array.isArray(body)) throw new Error("poll: bad reply");
  const statusReply = body.find((r) => r.id === 1);
  const heightReply = body.find((r) => r.id === 2);
  if (!statusReply || statusReply.error) throw new Error("poll: no status");
  const value = (statusReply.result as { value?: Array<{ err: unknown; confirmationStatus?: string | null } | null> } | undefined)?.value;
  const height = typeof heightReply?.result === "number" ? heightReply.result : null;
  return { status: value?.[0] ?? null, blockHeight: height };
}

function landingRpc(): LandingRpc {
  return {
    send: (raw, { skipPreflight }) =>
      conn().sendRawTransaction(raw, { skipPreflight, preflightCommitment: "confirmed", maxRetries: 0 }),
    poll: pollBatch,
  };
}

/** Sends signed bytes, rebroadcasts every ~2 s and polls until confirmed / failed / expired. */
export async function landSigned(raw: Uint8Array, lastValidBlockHeight: number, onSent?: (sig: string) => void): Promise<string> {
  const { signature } = await landTransaction({ raw, lastValidBlockHeight, rpc: landingRpc(), onSent });
  return signature;
}

/**
 * Signs with the in-memory key and lands it. The blockhash is fetched right here, just before
 * signing (the review could be a minute old); amount, recipient and priority stay as reviewed.
 */
export async function signAndSend(p: Prepared, onSent?: (sig: string) => void): Promise<string> {
  const kp = getSession();
  if (!kp) throw new Error("Wallet locked. Unlock and try again; nothing was sent.");
  if (p.from !== kp.publicKey.toBase58()) throw new Error("This wallet isn't the sender. Nothing was sent.");
  const { blockhash, lastValidBlockHeight } = await conn().getLatestBlockhash("confirmed");
  const tx = buildTransferTx(p.from, p.to, p.lamports, p.priority, blockhash, lastValidBlockHeight);
  // Re-check the cap on the exact bytes about to be signed (System transfer: u32 index, u64 lamports).
  checkTransferTx(tx);
  tx.sign(kp);
  touch();
  return landSigned(tx.serialize(), lastValidBlockHeight, onSent);
}

/** The shared mainnet connection (same-origin /api/rpc). For previews and simulations. */
export function mainnetConnection(): Connection {
  return conn();
}

/**
 * Signs an already-simulated v0/legacy transaction with the in-memory key and lands it
 * (send, rebroadcast every ~2 s, poll). Callers fetch the blockhash right before calling this.
 * `guard` re-checks the exact bytes about to be signed (caps, fee payer); it throws to abort.
 * Refuses a transaction that needs any other signer, or whose fee payer isn't this wallet.
 */
export async function signAndSendVersioned(
  tx: VersionedTransaction,
  lastValidBlockHeight: number,
  guard: (tx: VersionedTransaction) => void,
  onSent?: (sig: string) => void,
): Promise<string> {
  const kp = getSession();
  if (!kp) throw new Error("Wallet locked. Unlock and try again; nothing was sent.");
  const keys = tx.message.staticAccountKeys;
  if (!keys[0]?.equals(kp.publicKey)) throw new Error("This wallet isn't the fee payer. Nothing was sent.");
  if (tx.message.header.numRequiredSignatures !== 1) throw new Error("This transaction needs another signer. Nothing was sent.");
  guard(tx);
  tx.sign([kp]);
  touch();
  return landSigned(tx.serialize(), lastValidBlockHeight, onSent);
}

/** Signs only (dApp signTransaction). Same signer checks as above, minus the fee-payer rule. */
export function signVersionedOnly(tx: VersionedTransaction, guard: (tx: VersionedTransaction) => void): VersionedTransaction {
  const kp = getSession();
  if (!kp) throw new Error("Wallet locked. Unlock and try again.");
  const idx = tx.message.staticAccountKeys.findIndex((k) => k.equals(kp.publicKey));
  if (idx < 0 || idx >= tx.message.header.numRequiredSignatures) throw new Error("This transaction doesn't ask this wallet to sign.");
  guard(tx);
  tx.sign([kp]);
  touch();
  return tx;
}

export type MainnetTokenAccount = {
  account: string;
  mint: string;
  owner: string;
  programId: string;
  amountRaw: string;
  decimals: number;
  uiAmount: number;
  lamports: number;
  state: string;
};

const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];

/** Every SPL Token and Token-2022 account this wallet owns (getTokenAccountsByOwner, jsonParsed). */
export async function getTokenAccounts(address: string): Promise<MainnetTokenAccount[]> {
  const owner = new PublicKey(address);
  const lists = await Promise.all(TOKEN_PROGRAMS.map((p) => conn().getParsedTokenAccountsByOwner(owner, { programId: new PublicKey(p) }, "confirmed")));
  const out: MainnetTokenAccount[] = [];
  lists.forEach((list, i) => {
    for (const item of list.value) {
      const info = (item.account.data as { parsed?: { info?: { mint?: string; owner?: string; state?: string; tokenAmount?: { amount?: string; decimals?: number; uiAmount?: number | null } } } }).parsed?.info;
      if (!info?.mint || !info.tokenAmount) continue;
      out.push({
        account: item.pubkey.toBase58(),
        mint: info.mint,
        owner: info.owner ?? address,
        programId: TOKEN_PROGRAMS[i]!,
        amountRaw: info.tokenAmount.amount ?? "0",
        decimals: info.tokenAmount.decimals ?? 0,
        uiAmount: info.tokenAmount.uiAmount ?? 0,
        lamports: item.account.lamports,
        state: info.state ?? "initialized",
      });
    }
  });
  return out;
}

export type MainnetTx = { signature: string; at: number | null; ok: boolean };

export async function recentTxs(address: string): Promise<MainnetTx[]> {
  const list = await conn().getSignaturesForAddress(new PublicKey(address), { limit: 10 }, "confirmed");
  return list.map((s) => ({ signature: s.signature, at: s.blockTime ? s.blockTime * 1000 : null, ok: !s.err }));
}
