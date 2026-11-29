/**
 * Mainnet wallet (beta): storage, the in-memory session and RPC calls through SolPortal's own
 * /api/rpc proxy (Helius key stays server-side). HTTP only, so confirmation is polled.
 * The decrypted key lives only in this module's memory: never in storage, never logged.
 */
import { Buffer } from "buffer";
import {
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
  parseVaultRecord,
  type VaultRecord,
} from "@/lib/vela/mainnet-core";

if (typeof globalThis !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

export const IDLE_LOCK_MS = 15 * 60 * 1000;

/* ---------------- storage (ciphertext only) ---------------- */

export function readVault(): VaultRecord | null {
  try {
    return parseVaultRecord(localStorage.getItem(MAINNET_VAULT_KEY));
  } catch {
    return null;
  }
}

/** Refuses to overwrite an existing vault: the user must remove it explicitly first. */
export function writeVault(record: VaultRecord): void {
  if (localStorage.getItem(MAINNET_VAULT_KEY)) throw new Error("A mainnet wallet already exists on this device.");
  localStorage.setItem(MAINNET_VAULT_KEY, JSON.stringify(record));
  if (localStorage.getItem(MAINNET_VAULT_KEY) === null) throw new Error("This browser wouldn't save the wallet (private mode?).");
  void navigator.storage?.persist?.().catch(() => false);
}

/** The ONLY place the vault is deleted. Called from the typed-confirmation Remove flow. */
export function removeVaultFromDevice(): void {
  lock();
  localStorage.removeItem(MAINNET_VAULT_KEY);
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

export type Prepared = {
  tx: Transaction;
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

/** Builds the transfer, asks the real fee, and simulates it (no signature needed). */
export async function prepareTransfer(from: string, to: string, lamports: number): Promise<Prepared> {
  if (overCap(lamports)) throw new Error(OVER_CAP_MESSAGE);
  const payer = new PublicKey(from);
  const { blockhash, lastValidBlockHeight } = await conn().getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(
    SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(to), lamports }),
  );
  const message = tx.compileMessage();
  let feeLamports = DEFAULT_FEE_LAMPORTS;
  try {
    const fee = await conn().getFeeForMessage(message, "confirmed");
    if (typeof fee.value === "number") feeLamports = fee.value;
  } catch {
    /* fall back to the base fee */
  }
  let sim: Prepared["sim"];
  try {
    const res = await conn().simulateTransaction(new VersionedTransaction(message), { sigVerify: false, commitment: "confirmed" });
    sim = res.value.err ? { ok: false, error: simError(res.value.err, res.value.logs) } : { ok: true, unitsConsumed: res.value.unitsConsumed ?? null };
  } catch (error) {
    sim = { ok: false, error: `Couldn't simulate: ${errText(error)}` };
  }
  return { tx, lastValidBlockHeight, feeLamports, sim };
}

/** Signs with the in-memory key, sends once through /api/rpc, then polls until confirmed. */
export async function signAndSend(p: Prepared, onSent?: (sig: string) => void): Promise<string> {
  const kp = getSession();
  if (!kp) throw new Error("Wallet locked. Unlock and try again; nothing was sent.");
  // Re-check the cap on the exact bytes about to be signed (System transfer: u32 index, u64 lamports).
  for (const ix of p.tx.instructions) {
    if (!ix.programId.equals(SystemProgram.programId) || ix.data.length < 12 || ix.data.readUInt32LE(0) !== 2) {
      throw new Error("Only plain SOL transfers are allowed in the beta. Nothing was sent.");
    }
    if (overCap(Number(ix.data.readBigUInt64LE(4)))) throw new Error(OVER_CAP_MESSAGE);
  }
  p.tx.sign(kp);
  touch();
  const sig = await conn().sendRawTransaction(p.tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 });
  onSent?.(sig);
  return waitForConfirmation(sig, p.lastValidBlockHeight);
}

/** Polls (HTTP only) until confirmed, failed, expired or 90 s. */
export async function waitForConfirmation(sig: string, lastValidBlockHeight: number): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < 90_000) {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    let status;
    try {
      ({ value: [status] } = await conn().getSignatureStatuses([sig]));
    } catch {
      continue;
    }
    if (status?.err) throw new Error(`Transaction failed on mainnet: ${JSON.stringify(status.err).slice(0, 120)}`);
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return sig;
    if (!status) {
      try {
        const height = await conn().getBlockHeight("confirmed");
        if (height > lastValidBlockHeight) throw new Error("expired");
      } catch (error) {
        if (error instanceof Error && error.message === "expired")
          throw new Error("The network dropped it before confirming (blockhash expired). Check Solscan; if it isn't there, nothing was sent.");
      }
    }
  }
  throw new Error("Still confirming after 90 seconds. Check the Solscan link before trying again.");
}

/** The shared mainnet connection (same-origin /api/rpc). For previews and simulations. */
export function mainnetConnection(): Connection {
  return conn();
}

/**
 * Signs an already-simulated v0/legacy transaction with the in-memory key and sends it once.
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
  const sig = await conn().sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 });
  onSent?.(sig);
  return waitForConfirmation(sig, lastValidBlockHeight);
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
