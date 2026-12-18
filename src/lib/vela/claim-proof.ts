// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Dispatch proof: which on-chain transactions sealed and swept one claim link, for the
 * sender's detail sheet and copy-proof text. Pure logic, no RPC of its own.
 *
 * A stored signature is untrusted input (localStorage can be edited), so a signature only
 * becomes a Solscan link after it validates as canonical base58 for exactly 64 bytes.
 * When no signature was saved (older records), the page looks up the claim account's
 * transactions and this module classifies them: funding is the earliest successful
 * transaction that raised the account's SOL balance by at least the expected funding
 * lamports (amount + reserve, or rent + reserve) without the account signing — dust
 * can never reach that floor, even if it pushes the real funding out of the lookup
 * window. The sweep (claim or take-back) is the first successful transaction the
 * account itself signed that drained it to zero; it can stand alone as proof when
 * funding fell out of the window. Top-ups and failed transactions are never labelled. The bearer link and its secret are not
 * inputs here and can never appear in the proof text; the @handle is a label only.
 */
import { base58Decode, base58Encode } from "@/lib/vela/crypto";
import type { ClaimNetwork, ClaimToken } from "@/lib/vela/claim-link";

/** Canonical base58 encoding of exactly 64 bytes, or null. */
export function validTxSignature(x: unknown): string | null {
  if (typeof x !== "string" || x.length < 64 || x.length > 96) return null;
  try {
    const bytes = base58Decode(x);
    if (bytes.length !== 64) return null;
    return base58Encode(bytes) === x ? x : null;
  } catch {
    return null;
  }
}

/** Fixed-host Solscan URL for a validated signature, or null for anything else. */
export function solscanTxUrl(network: ClaimNetwork, signature: unknown): string | null {
  const sig = validTxSignature(signature);
  if (!sig) return null;
  return network === "mainnet" ? `https://solscan.io/tx/${sig}` : `https://solscan.io/tx/${sig}?cluster=devnet`;
}

/** One transaction touching the claim account, normalized by the page from RPC data. */
export type ClaimAccountTx = {
  signature: string;
  /** True when the transaction failed on-chain. */
  failed: boolean;
  /** True when the claim account itself signed (only the sweep does). */
  claimSigned: boolean;
  /** Claim account lamports before / after, null when the account is absent. */
  preLamports: number | null;
  postLamports: number | null;
};

export type ClaimProofTxs = { funding: string | null; sweep: string | null };

/**
 * Classifies claim-account transactions given OLDEST FIRST. Funding: earliest success
 * that raised the balance by at least minFundingLamports without the account signing
 * (no floor, no funding label). Sweep: first success the account signed that drained
 * it to zero, after funding when funding was found, standing alone when it was not.
 */
export function classifyClaimTxs(txs: readonly ClaimAccountTx[], minFundingLamports: number): ClaimProofTxs {
  let funding: string | null = null;
  let fundingAt = -1;
  let sweep: string | null = null;
  txs.forEach((tx, i) => {
    if (tx.failed || !validTxSignature(tx.signature)) return;
    const pre = tx.preLamports ?? 0;
    const post = tx.postLamports ?? 0;
    if (funding === null && minFundingLamports > 0 && !tx.claimSigned && post - pre >= minFundingLamports) {
      funding = tx.signature;
      fundingAt = i;
    }
  });
  txs.forEach((tx, i) => {
    if (sweep !== null || i <= fundingAt) return;
    if (tx.failed || !validTxSignature(tx.signature)) return;
    const pre = tx.preLamports ?? 0;
    const post = tx.postLamports ?? 0;
    if (tx.claimSigned && pre > 0 && post === 0) sweep = tx.signature;
  });
  return { funding, sweep };
}

export type ClaimProofTextInput = {
  amount: string;
  token: ClaimToken;
  network: ClaimNetwork;
  /** "Claimed" | "Taken back" | "Waiting to be claimed" — display status only. */
  statusLabel: string;
  /** Label only, never identity proof. */
  handle: string | null;
  fundingSignature: string | null;
  sweepSignature: string | null;
  /** Wording for the sweep line, e.g. "Claim transaction" / "Taken-back transaction". */
  sweepLabel: string;
  charity?: boolean;
};

/**
 * Plain-text proof a sender can paste anywhere: amount, status, label, Solscan links.
 * Refuses (null) when the amount or handle is not in its strict stored shape, so a
 * corrupted record can never smuggle arbitrary text — let alone a link secret — into
 * the paste. Signatures that do not validate are omitted, never linked.
 */
export function claimProofText(input: ClaimProofTextInput): string | null {
  if (input.token !== "SOL" && input.token !== "USDC") return null;
  if (input.network !== "mainnet" && input.network !== "devnet") return null;
  if (!/^\d+(\.\d+)?$/.test(input.amount) || input.amount.length > 32 || /^0+(\.0+)?$/.test(input.amount)) return null;
  if (input.handle !== null && !/^@[A-Za-z0-9_]{1,15}$/.test(input.handle)) return null;
  if (!/^[A-Za-z][A-Za-z ]{0,39}$/.test(input.statusLabel)) return null;
  if (!/^[A-Za-z][A-Za-z -]{0,39}$/.test(input.sweepLabel)) return null;
  const lines = [
    `SolPortal claim link — ${input.amount} ${input.token} · ${input.statusLabel}${input.network === "devnet" ? " · devnet" : ""}`,
  ];
  if (input.handle) lines.push(`Labelled for ${input.handle} (label only — anyone holding the private link could claim it)`);
  if (input.charity) lines.push("Charity on close: sender added 0.0003 SOL for the public charity pool, paid when the link closes through SolPortal, less if it was drained");
  const fundingUrl = solscanTxUrl(input.network, input.fundingSignature);
  if (fundingUrl) lines.push(`Sealed (funding) transaction: ${fundingUrl}`);
  const sweepUrl = solscanTxUrl(input.network, input.sweepSignature);
  if (sweepUrl) lines.push(`${input.sweepLabel}: ${sweepUrl}`);
  if (!fundingUrl && !sweepUrl) return null;
  return lines.join("\n");
}
