// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Partner claim-fee stats: what a partner earned from the claim-link fee split.
 *
 * After a split claim link is confirmed, the sender's client posts
 * {ref, token, partnerFeeRaw, signature} (claim-fee-stats-client.ts). That
 * post is a CLAIM, not proof: the server fetches the transaction on-chain and
 * only records it when the transaction itself proves a real split funding —
 * the exact partner leg to the code-pinned wallet, the matching SolPortal leg
 * to the pinned fee wallet (the two sum to the 0.5% fee), and the claim leg
 * whose amount that fee is exactly 0.5% of. A fake post cannot mint stats;
 * the only way in is a real funded claim link that really paid the partner.
 *
 * Link-level only, like the swap ledger: records carry the ref, token, raw
 * partner amount, signature (for dedupe) and month. No sender address is
 * stored, ever.
 */
import { getAssociatedTokenAddressSync } from "@/lib/vela/spl-lite";
import { PublicKey } from "@solana/web3.js";
import { base58Decode } from "@/lib/vela/crypto";
import { DEFAULT_FEE_WALLET } from "@/lib/vela/fee-wallet";
import { BONK_CLAIM_UNIT_CEILING_RAW, CLAIM_CAP_LAMPORTS, PUMP_CLAIM_UNIT_CEILING_RAW, SWEEP_FEE_RESERVE_LAMPORTS, claimFeeRaw, claimSplAsset, type ClaimToken } from "@/lib/vela/claim-link";
import { pinnedPartnerWallet } from "@/lib/vela/partner-wallets";
import { isMonthKey, monthKey, parseRefCode } from "@/lib/vela/xchain";
import type { ClaimFeeRecord } from "@/lib/vela/claim-fee-aggregate";

export { claimFeesFor, EMPTY_CLAIM_FEES, type ClaimFeeRecord, type MonthClaimFees } from "@/lib/vela/claim-fee-aggregate";

export type ClaimFeePost = {
  ref: string;
  token: ClaimToken;
  partnerFeeRaw: bigint;
  signature: string;
};


/** Sanity bounds before any chain read: a split partner leg can never exceed these. */
const MAX_PARTNER_FEE_RAW: Record<ClaimToken, bigint> = {
  // 0.5 SOL cap -> fee <= 2_500_000 lamports -> partner half <= 1_250_000.
  SOL: claimFeeRaw(BigInt(CLAIM_CAP_LAMPORTS)) / 2n,
  // USDC value cap rides the SOL price; this loose bound only stops nonsense posts.
  USDC: 50_000_000n,
  // BONK unit ceiling binds exactly: partner half of the fee on a ceiling link.
  BONK: claimFeeRaw(BONK_CLAIM_UNIT_CEILING_RAW) / 2n,
  // PUMP unit ceiling binds exactly: partner half of the fee on a ceiling link.
  PUMP: claimFeeRaw(PUMP_CLAIM_UNIT_CEILING_RAW) / 2n,
};

/** A base58 transaction signature: exactly 64 bytes. */
export function isTxSignature(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 80 || value.length > 90) return false;
  try {
    return base58Decode(value).length === 64;
  } catch {
    return false;
  }
}

/** Parses the client's post. Null for anything malformed; never trusts amounts beyond shape. */
export function parseClaimFeePost(body: unknown): ClaimFeePost | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const ref = parseRefCode(b.ref);
  if (!ref) return null;
  if (b.token !== "SOL" && b.token !== "USDC" && b.token !== "BONK" && b.token !== "PUMP") return null;
  const token = b.token;
  if (typeof b.partnerFeeRaw !== "string" || !/^\d{1,19}$/.test(b.partnerFeeRaw)) return null;
  const partnerFeeRaw = BigInt(b.partnerFeeRaw);
  if (partnerFeeRaw <= 0n || partnerFeeRaw > MAX_PARTNER_FEE_RAW[token]) return null;
  if (!isTxSignature(b.signature)) return null;
  return { ref, token, partnerFeeRaw, signature: b.signature };
}

/* ---------------- on-chain proof ---------------- */

type ParsedIx = { programId?: unknown; parsed?: { type?: unknown; info?: Record<string, unknown> } };

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function rawAmount(v: unknown): bigint | null {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === "string" && /^\d{1,19}$/.test(v)) return BigInt(v);
  return null;
}

/**
 * Verifies a jsonParsed getTransaction result proves the posted split, and
 * returns the record to store (month from block time), or null.
 *
 * Required, all in the one confirmed transaction, all paid by one sender who
 * is neither the partner nor SolPortal:
 * - a leg of exactly partnerFeeRaw to the ref's code-pinned partner wallet
 *   (SOL transfer, or SPL transferChecked into the partner's token account
 *   for the exact pinned mint);
 * - a leg to the pinned SolPortal fee wallet of partnerFeeRaw or
 *   partnerFeeRaw + 1 (the remainder half; the two legs sum to the fee);
 * - the claim leg itself, whose amount the summed fee is exactly
 *   claimFeeRaw() of (SOL: claim-account lamports less the sweep reserve;
 *   USDC: the checked transfer into a third USDC account).
 * Anything else — wrong wallet, wrong amount, missing leg, failed tx, a plain
 * payment to the partner — is not a claim fee and records nothing.
 */
export function verifyClaimFeeTx(
  rpcResult: unknown,
  post: ClaimFeePost,
  now = Date.now(),
  partnerWallets?: Readonly<Record<string, string>>,
): ClaimFeeRecord | null {
  const partnerWallet = pinnedPartnerWallet(post.ref, partnerWallets);
  if (!partnerWallet) return null;
  const result = asRecord(rpcResult);
  if (!result) return null;
  const meta = asRecord(result.meta);
  if (!meta || meta.err !== null) return null;
  const blockTime = result.blockTime;
  if (typeof blockTime !== "number" || !Number.isSafeInteger(blockTime) || blockTime <= 0) return null;
  if (blockTime * 1000 > now + 3_600_000) return null;
  const tx = asRecord(result.transaction);
  const signatures = asArray(tx?.signatures);
  if (signatures[0] !== post.signature) return null;
  const message = asRecord(tx?.message);
  const ixs = asArray(message?.instructions) as ParsedIx[];
  if (!ixs.length || ixs.length > 16) return null;
  for (const group of asArray(meta.innerInstructions)) {
    const g = asRecord(group);
    const parent = typeof g?.index === "number" ? ixs[g.index] : undefined;
    const parentParsed = asRecord(parent?.parsed);
    if (parent?.programId !== "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" ||
        (parentParsed?.type !== "create" && parentParsed?.type !== "createIdempotent")) return null;
    for (const inner of asArray(g?.instructions) as ParsedIx[]) {
      const t = asRecord(inner.parsed)?.type;
      if (t === "transfer" || t === "transferChecked") return null;
    }
  }

  const legs: Array<{ from: string; to: string; amount: bigint }> = [];
  for (const ix of ixs) {
    const parsed = asRecord(ix.parsed);
    const info = asRecord(parsed?.info);
    if (!parsed || !info) return null;
    // SPL funding may create the three ATAs; every other instruction is a fourth leg in disguise.
    if (ix.programId === "ComputeBudget111111111111111111111111111111" &&
        (parsed.type === "setComputeUnitLimit" || parsed.type === "setComputeUnitPrice")) continue;
    if (post.token !== "SOL" && ix.programId === "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" && (parsed.type === "create" || parsed.type === "createIdempotent")) continue;
    if (post.token === "SOL") {
      if (parsed.type !== "transfer") return null;
      const amount = rawAmount(info.lamports);
      if (typeof info.source !== "string" || typeof info.destination !== "string" || amount === null) return null;
      legs.push({ from: info.source, to: info.destination, amount });
    } else {
      if (parsed.type !== "transferChecked") return null;
      const tokenAmount = asRecord(info.tokenAmount);
      const amount = rawAmount(tokenAmount?.amount);
      const asset = claimSplAsset(post.token);
      if (
        !asset ||
        ix.programId !== asset.programId ||
        typeof info.authority !== "string" ||
        typeof info.destination !== "string" ||
        info.mint !== asset.mints.mainnet ||
        tokenAmount?.decimals !== asset.decimals ||
        amount === null
      ) {
        return null;
      }
      legs.push({ from: info.authority, to: info.destination, amount });
    }
  }
  if (legs.length !== 3) return null;

  const asset = claimSplAsset(post.token);
  const mint = new PublicKey(asset?.mints.mainnet ?? "11111111111111111111111111111111");
  const programId = asset ? new PublicKey(asset.programId) : undefined;
  const partnerDest =
    post.token === "SOL" ? partnerWallet : getAssociatedTokenAddressSync(mint, new PublicKey(partnerWallet), false, programId).toBase58();
  const feeDest =
    post.token === "SOL" ? DEFAULT_FEE_WALLET : getAssociatedTokenAddressSync(mint, new PublicKey(DEFAULT_FEE_WALLET), false, programId).toBase58();

  const partnerLeg = legs.find((l) => l.to === partnerDest);
  const feeLeg = legs.find((l) => l.to === feeDest);
  const claimLeg = legs.find((l) => l !== partnerLeg && l !== feeLeg);
  if (!partnerLeg || !feeLeg || !claimLeg) return null;
  if (partnerLeg.amount !== post.partnerFeeRaw) return null;
  if (feeLeg.amount !== post.partnerFeeRaw && feeLeg.amount !== post.partnerFeeRaw + 1n) return null;
  const sender = partnerLeg.from;
  if (feeLeg.from !== sender || claimLeg.from !== sender) return null;
  if (sender === partnerWallet || sender === DEFAULT_FEE_WALLET) return null;
  if (claimLeg.to === partnerDest || claimLeg.to === feeDest) return null;

  const totalFee = partnerLeg.amount + feeLeg.amount;
  const claimAmount =
    post.token === "SOL" ? claimLeg.amount - BigInt(SWEEP_FEE_RESERVE_LAMPORTS) : claimLeg.amount;
  if (claimAmount <= 0n || claimFeeRaw(claimAmount) !== totalFee) return null;
  if (post.token === "SOL" && claimLeg.amount > BigInt(CLAIM_CAP_LAMPORTS)) return null;
  if (post.token === "BONK" && claimAmount > BONK_CLAIM_UNIT_CEILING_RAW) return null;
  if (post.token === "PUMP" && claimAmount > PUMP_CLAIM_UNIT_CEILING_RAW) return null;

  const at = blockTime * 1000;
  const month = monthKey(at);
  if (!isMonthKey(month)) return null;
  return { ref: post.ref, token: post.token, partnerFeeRaw: post.partnerFeeRaw.toString(), signature: post.signature, month, at };
}

/** Validates a stored record row (Redis may hand back anything). */
export function parseClaimFeeRecord(raw: unknown): ClaimFeeRecord | null {
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const r = asRecord(v);
  if (!r) return null;
  const ref = parseRefCode(r.ref);
  if (!ref || (r.token !== "SOL" && r.token !== "USDC" && r.token !== "BONK" && r.token !== "PUMP")) return null;
  if (typeof r.partnerFeeRaw !== "string" || !/^\d{1,19}$/.test(r.partnerFeeRaw) || BigInt(r.partnerFeeRaw) <= 0n) return null;
  if (!isTxSignature(r.signature) || !isMonthKey(r.month)) return null;
  if (typeof r.at !== "number" || !Number.isSafeInteger(r.at) || r.at <= 0) return null;
  return { ref, token: r.token, partnerFeeRaw: r.partnerFeeRaw, signature: r.signature, month: r.month, at: r.at };
}
