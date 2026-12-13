// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Devnet wallet: a real ed25519 keypair, real signing, real transactions on Solana devnet.
 * Devnet SOL is free play money. The key lives in memory only, for this page load, and is
 * never written to storage (Manus audit 2026-12-11 H-01: it used to sit in localStorage as
 * plaintext secret bytes). Reloading starts a fresh devnet wallet. Never send mainnet funds to it.
 */
import { Buffer } from "buffer";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  AuthorityType,
  MINT_SIZE,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnCheckedInstruction,
  createCloseAccountInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@/lib/vela/spl-lite";
import { SYSTEM_ACCOUNT_RENT_LAMPORTS } from "@/lib/vela/rent";

if (typeof globalThis !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

export const TOKEN_2022_ID = TOKEN_2022_PROGRAM_ID.toBase58();

/** Pre-H-01 plaintext record. Only ever deleted now, never read or written. */
const LEGACY_KEY_STORE = "solportal-devnet-key-v1";
const NFT_STORE = "solportal-devnet-nfts-v1";

export const DEVNET_ART = [
  { name: "Lantern Knight", image: "/nfts/lantern.webp" },
  { name: "Portal Gate", image: "/nfts/portal.webp" },
  { name: "Crowned Skull", image: "/nfts/crown.webp" },
];

export type DevnetNft = { mint: string; name: string; image: string | null };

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
  connection ??= new Connection(`${window.location.origin}/api/devnet`, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: retryingFetch,
  });
  return connection;
}

/** Shared devnet Connection (through the /api/devnet proxy), for the post-quantum vault beta. */
export function devnetConnection(): Connection {
  return conn();
}

/** Waits for a devnet signature to confirm (same polling as every other devnet action). */
export async function confirmDevnet(signature: string): Promise<void> {
  await waitFor(signature);
}

export function explorerTx(signature: string): string {
  return `https://solscan.io/tx/${signature}?cluster=devnet`;
}
export function explorerAccount(address: string): string {
  return `https://solscan.io/account/${address}?cluster=devnet`;
}

/** The devnet key for this page load. Memory only: no storage copy exists to copy or steal. */
let memoryKeypair: Keypair | null = null;

/** Deletes the old plaintext localStorage record, unread, so no plain copy is left behind. */
function purgeLegacyKey(): void {
  try {
    localStorage.removeItem(LEGACY_KEY_STORE);
  } catch {
    /* no storage (server render, blocked storage): nothing to purge */
  }
}
purgeLegacyKey();

export function loadKeypair(): Keypair | null {
  purgeLegacyKey();
  return memoryKeypair;
}

export function createKeypair(): Keypair {
  purgeLegacyKey();
  discardKeypair();
  memoryKeypair = Keypair.generate();
  return memoryKeypair;
}

/** Drops the in-memory devnet key (best-effort wipe of the bytes web3.js keeps). */
export function discardKeypair(): void {
  const inner = (memoryKeypair as unknown as { _keypair?: { secretKey?: Uint8Array } } | null)?._keypair;
  inner?.secretKey?.fill(0);
  memoryKeypair = null;
}

export function resetKeypair(): void {
  discardKeypair();
  purgeLegacyKey();
  try {
    localStorage.removeItem(NFT_STORE);
  } catch {
    /* no storage */
  }
}

export function isValidAddress(value: string): boolean {
  try {
    new PublicKey(value.trim());
    return value.trim().length >= 32;
  } catch {
    return false;
  }
}

export async function balanceSol(owner: PublicKey): Promise<number> {
  return (await conn().getBalance(owner, "confirmed")) / LAMPORTS_PER_SOL;
}

async function waitFor(signature: string, timeoutMs = 45_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const { value } = await conn().getSignatureStatuses([signature]);
    const status = value[0];
    if (status?.err) throw new Error("Transaction failed on devnet");
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
  }
  throw new Error("Timed out waiting for devnet. Check Solscan in a minute.");
}

async function sendIx(payer: Keypair, ixs: TransactionInstruction[], extraSigners: Keypair[] = []): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn().getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(...ixs);
  tx.sign(payer, ...extraSigners);
  const signature = await conn().sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
  await waitFor(signature);
  return signature;
}

export const PUBLIC_FAUCET = "https://faucet.solana.com";

export async function faucetEnabled(): Promise<boolean> {
  try {
    const res = await fetch("/api/devnet-faucet", { cache: "no-store" });
    return Boolean(((await res.json()) as { enabled?: boolean }).enabled);
  } catch {
    return false;
  }
}

/** In-app faucet (when SolPortal's devnet faucet wallet is configured). */
export async function airdrop(owner: PublicKey): Promise<string> {
  const res = await fetch("/api/devnet-faucet", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address: owner.toBase58() }),
  });
  const body = (await res.json()) as { signature?: string; error?: string };
  if (!res.ok || !body.signature) {
    throw new Error(body.error === "cooldown" ? "faucet cooldown: one drip per hour" : body.error === "faucet-empty" ? "faucet empty" : "faucet unavailable");
  }
  await waitFor(body.signature, 60_000);
  return body.signature;
}

export async function sendSol(payer: Keypair, to: string, sol: number): Promise<string> {
  return sendIx(payer, [
    SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: new PublicKey(to.trim()),
      lamports: Math.round(sol * LAMPORTS_PER_SOL),
    }),
  ]);
}

function savedNames(): Record<string, { name: string; image: string | null }> {
  try {
    return JSON.parse(localStorage.getItem(NFT_STORE) ?? "{}") as Record<string, { name: string; image: string | null }>;
  } catch {
    return {};
  }
}

/** Mints a one-of-one SPL token (0 decimals, supply 1, mint authority removed) to the wallet. */
export async function mintTestNft(payer: Keypair): Promise<{ signature: string; nft: DevnetNft }> {
  const mint = Keypair.generate();
  const owned = Object.keys(savedNames()).length;
  const art = DEVNET_ART[owned % DEVNET_ART.length]!;
  const name = `${art.name} #${Math.floor(100 + Math.random() * 900)}`;
  const rent = await conn().getMinimumBalanceForRentExemption(MINT_SIZE);
  const ata = getAssociatedTokenAddressSync(mint.publicKey, payer.publicKey);
  const signature = await sendIx(
    payer,
    [
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: mint.publicKey,
        space: MINT_SIZE,
        lamports: rent,
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeMint2Instruction(mint.publicKey, 0, payer.publicKey, null),
      createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata, payer.publicKey, mint.publicKey),
      createMintToInstruction(mint.publicKey, ata, payer.publicKey, 1),
      createSetAuthorityInstruction(mint.publicKey, payer.publicKey, AuthorityType.MintTokens, null),
    ],
    [mint],
  );
  const names = savedNames();
  names[mint.publicKey.toBase58()] = { name, image: art.image };
  localStorage.setItem(NFT_STORE, JSON.stringify(names));
  return { signature, nft: { mint: mint.publicKey.toBase58(), name, image: art.image } };
}

/** NFT-shaped holdings: token accounts with 0 decimals and a balance of exactly 1. */
export async function listNfts(owner: PublicKey): Promise<DevnetNft[]> {
  const { value } = await conn().getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID });
  const names = savedNames();
  return value
    .map((item) => {
      const info = (item.account.data as { parsed?: { info?: { mint?: string; tokenAmount?: { decimals?: number; amount?: string } } } }).parsed?.info;
      return info;
    })
    .filter((info): info is { mint: string; tokenAmount: { decimals: number; amount: string } } =>
      Boolean(info?.mint && info.tokenAmount && info.tokenAmount.decimals === 0 && info.tokenAmount.amount === "1"),
    )
    .map((info) => ({
      mint: info.mint,
      name: names[info.mint]?.name ?? `Devnet NFT ${info.mint.slice(0, 4)}…${info.mint.slice(-4)}`,
      image: names[info.mint]?.image ?? null,
    }));
}

export async function sendNft(payer: Keypair, mint: string, to: string): Promise<string> {
  const mintKey = new PublicKey(mint);
  const dest = new PublicKey(to.trim());
  const fromAta = getAssociatedTokenAddressSync(mintKey, payer.publicKey);
  const toAta = getAssociatedTokenAddressSync(mintKey, dest, true);
  return sendIx(payer, [
    createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, toAta, dest, mintKey),
    createTransferCheckedInstruction(fromAta, mintKey, toAta, payer.publicKey, 1, 0),
  ]);
}

export type DevnetTx = { signature: string; at: number | null; ok: boolean };

export async function recentTxs(owner: PublicKey): Promise<DevnetTx[]> {
  const list = await conn().getSignaturesForAddress(owner, { limit: 6 });
  return list.map((item) => ({ signature: item.signature, at: item.blockTime ? item.blockTime * 1000 : null, ok: !item.err }));
}

/* ---------------- Devnet Incinerator ---------------- */

const JUNK_STORE = "solportal-devnet-junk-v1";
const JUNK_NAMES = ["RUGGED", "DUSTY", "GHOST", "BONKLESS", "FROGZ", "AIRDROPX"];
const RENT_EXEMPT_MIN_LAMPORTS = SYSTEM_ACCOUNT_RENT_LAMPORTS;

export type JunkAccount = {
  account: string;
  mint: string;
  symbol: string;
  amountRaw: string;
  uiAmount: number;
  decimals: number;
  rentLamports: number;
  /** One-of-one (0 decimals, balance 1). Never preselected for burning. */
  isNft: boolean;
  /** Unrecognised or known-spam NFT. Devnet has no floor prices, so every NFT shows "No floor". */
  spam: boolean;
  image: string | null;
  /** Owning token program: classic SPL Token or Token-2022. Burn and close must target it. */
  programId: string;
};

const SPAM_NFT_NAMES = ["FREE 500 SOL CLAIM", "Airdrop Voucher (claim now)", "$JUP Bonus Pass", "Mystery Box: visit site"];

function junkNames(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(JUNK_STORE) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

/** Creates three junk tokens: two with worthless dust, one empty account. Real devnet accounts. */
export async function makeJunk(payer: Keypair): Promise<string> {
  const mintRent = await conn().getMinimumBalanceForRentExemption(MINT_SIZE);
  const names = junkNames();
  const used = Object.keys(names).length;
  const mints = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const ixs: TransactionInstruction[] = [];
  mints.forEach((mint, i) => {
    // Most new junk on Solana is Token-2022 (memecoin launchpads), so one dust token uses it.
    const program = i === 1 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
    const ata = getAssociatedTokenAddressSync(mint.publicKey, payer.publicKey, false, program);
    ixs.push(
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: mint.publicKey,
        space: MINT_SIZE,
        lamports: mintRent,
        programId: program,
      }),
      createInitializeMint2Instruction(mint.publicKey, 6, payer.publicKey, null, program),
      createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata, payer.publicKey, mint.publicKey, program),
    );
    // Third one stays empty: just an account holding rent.
    if (i < 2) ixs.push(createMintToInstruction(mint.publicKey, ata, payer.publicKey, Math.floor(1_000 + Math.random() * 90_000_000), [], program));
    names[mint.publicKey.toBase58()] = JUNK_NAMES[(used + i) % JUNK_NAMES.length]!;
  });
  await sendIx(payer, ixs, mints);
  localStorage.setItem(JUNK_STORE, JSON.stringify(names));

  // Plus one scam-style NFT, the kind people get airdropped, so the NFT side can be tested.
  const spam = Keypair.generate();
  const spamAta = getAssociatedTokenAddressSync(spam.publicKey, payer.publicKey);
  const signature = await sendIx(
    payer,
    [
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: spam.publicKey,
        space: MINT_SIZE,
        lamports: mintRent,
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeMint2Instruction(spam.publicKey, 0, payer.publicKey, null),
      createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, spamAta, payer.publicKey, spam.publicKey),
      createMintToInstruction(spam.publicKey, spamAta, payer.publicKey, 1),
      createSetAuthorityInstruction(spam.publicKey, payer.publicKey, AuthorityType.MintTokens, null),
    ],
    [spam],
  );
  names[spam.publicKey.toBase58()] = SPAM_NFT_NAMES[Math.floor(Math.random() * SPAM_NFT_NAMES.length)]!;
  localStorage.setItem(JUNK_STORE, JSON.stringify(names));
  return signature;
}

/** Every token account that isn't an NFT: dust and empty accounts, each holding its actual refundable rent. */
export async function scanJunk(owner: PublicKey): Promise<JunkAccount[]> {
  const [classic, t22] = await Promise.all([
    conn().getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }),
    conn().getParsedTokenAccountsByOwner(owner, { programId: TOKEN_2022_PROGRAM_ID }),
  ]);
  const value = [
    ...classic.value.map((item) => ({ ...item, program: TOKEN_PROGRAM_ID })),
    ...t22.value.map((item) => ({ ...item, program: TOKEN_2022_PROGRAM_ID })),
  ];
  const names = junkNames();
  const mine = savedNames();
  const out: JunkAccount[] = [];
  for (const item of value) {
    const info = (item.account.data as {
      parsed?: { info?: { mint?: string; tokenAmount?: { decimals?: number; amount?: string; uiAmount?: number | null } } };
    }).parsed?.info;
    const amount = info?.tokenAmount;
    if (!info?.mint || !amount) continue;
    const decimals = amount.decimals ?? 0;
    const isNft = decimals === 0 && amount.amount === "1";
    const known = mine[info.mint];
    out.push({
      isNft,
      spam: isNft && !known,
      image: known?.image ?? null,
      account: item.pubkey.toBase58(),
      mint: info.mint,
      symbol: known?.name ?? names[info.mint] ?? (isNft ? `Unknown NFT ${info.mint.slice(0, 4)}…` : `${info.mint.slice(0, 4)}…`),
      amountRaw: amount.amount ?? "0",
      uiAmount: amount.uiAmount ?? 0,
      decimals,
      rentLamports: item.account.lamports,
      programId: item.program.toBase58(),
    });
  }
  return out;
}

export type IncinerateResult = { signatures: string[]; reclaimedSol: number; feeSol: number; feeSkipped: boolean };

/** Burns any dust, closes each account (rent back to the wallet), and pays the SolPortal fee on reclaimed rent. */
export async function incinerate(payer: Keypair, items: JunkAccount[], feeBps: number, feeWallet: string): Promise<IncinerateResult> {
  const rentLamports = items.reduce((sum, item) => sum + item.rentLamports, 0);
  let feeLamports = Math.floor((rentLamports * feeBps) / 10_000);
  let feeSkipped = false;
  if (feeLamports > 0) {
    const feeBalance = await conn().getBalance(new PublicKey(feeWallet));
    // A brand-new system account needs the current rent minimum to exist; skip a smaller first fee on devnet.
    if (feeBalance === 0 && feeLamports < RENT_EXEMPT_MIN_LAMPORTS) {
      feeLamports = 0;
      feeSkipped = true;
    }
  }
  const signatures: string[] = [];
  const BATCH = 6;
  for (let i = 0; i < items.length; i += BATCH) {
    const chunk = items.slice(i, i + BATCH);
    const ixs: TransactionInstruction[] = [];
    for (const item of chunk) {
      const account = new PublicKey(item.account);
      const mint = new PublicKey(item.mint);
      const program = item.programId === TOKEN_2022_PROGRAM_ID.toBase58() ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
      if (item.amountRaw !== "0") {
        ixs.push(createBurnCheckedInstruction(account, mint, payer.publicKey, BigInt(item.amountRaw), item.decimals, [], program));
      }
      ixs.push(createCloseAccountInstruction(account, payer.publicKey, payer.publicKey, [], program));
    }
    if (i + BATCH >= items.length && feeLamports > 0) {
      ixs.push(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: new PublicKey(feeWallet), lamports: feeLamports }));
    }
    signatures.push(await sendIx(payer, ixs));
  }
  return {
    signatures,
    reclaimedSol: (rentLamports - feeLamports) / LAMPORTS_PER_SOL,
    feeSol: feeLamports / LAMPORTS_PER_SOL,
    feeSkipped,
  };
}
