// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure policy for Telegram GRAM liquid staking v1 (Tonstakers tsTON): stake and
 * best-rate unstake only. Instant/standard modes are deliberately absent, and
 * the (1,1) fill-or-kill payload can never be built (the signer hard-codes
 * (1,0)). Ground truth is the 2026-12-13 mainnet vectors: pinned pool/master
 * and code hashes, exact cells, 1 GRAM stake reserve, 1.05 GRAM unstake attach,
 * projected-rate deposit math, withdrawal NFT, and refused unstakes RE-MINTING
 * tsTON rather than bouncing. SolPortal revenue is $0 (no partner code exists
 * in the pool contract, no bolt-on fee). No APY is computed or shown anywhere:
 * the live rate is the honest number. Unknown balances are null ("—"), never 0.
 */
import {
  TONSTAKERS_POOL_CODE_HASH, TSTON_MASTER_CODE_HASH, TSTON_MASTER_RAW,
} from "./mainnet-core.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import type { TonLandedTx } from "./ton-send.ts";

export const STAKING_READ_FRESH_MS = 30_000;
export const JETTON_NOTIFY_OPCODE = 0x7362d09c;
export const BOUNCE_OPCODE = 0xffffffff;
export const WITHDRAWAL_PAYOUT_OPCODE = 0xdb3b8abd;

/** The fields of get_pool_full_data (30 entries) v1 acts on, all exact strings. */
export type TonstakersPool = {
  state: number; halted: boolean; optimistic: boolean; depositsOpen: boolean;
  totalBalanceNano: string; supplyUnits: string;
  projectedBalanceNano: string; projectedSupplyUnits: string;
  /** Share of round profit, /2^24, read live (governor can change it). */
  governanceFeeShare: string;
  jettonMinter: string;
  /** Per-round withdrawal collection, or null when the pool names none. */
  withdrawalPayout: string | null;
  currentRoundId: string;
};
export type GramStakingRead = {
  pool: TonstakersPool;
  poolCodeHash: string; masterCodeHash: string;
  /** User's tsTON wallet, locally derived server-side and getter-agreed; the signer re-derives it and refuses any disagreement. */
  jettonWallet: string;
  /** Proven nano-tsTON; "0" only for an uninitialized wallet. */
  tsTonUnits: string; deployed: boolean;
  readAtMs: number;
};

const digits = (v: unknown): v is string => typeof v === "string" && /^\d{1,40}$/.test(v);
const hash64 = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

/** Our own server answer is untrusted until every field is well-formed. Null = unavailable. */
export function checkedStakingRead(raw: unknown, nowMs: number): GramStakingRead | null {
  const r = raw as GramStakingRead | null;
  const p = r?.pool;
  if (!r || !p || typeof p !== "object") return null;
  if (!Number.isSafeInteger(p.state) || p.state < 0 || typeof p.halted !== "boolean" ||
    typeof p.optimistic !== "boolean" || typeof p.depositsOpen !== "boolean") return null;
  if (![p.totalBalanceNano, p.supplyUnits, p.projectedBalanceNano, p.projectedSupplyUnits, p.governanceFeeShare, p.currentRoundId].every(digits)) return null;
  if (BigInt(p.totalBalanceNano) <= 0n || BigInt(p.supplyUnits) <= 0n || BigInt(p.projectedBalanceNano) <= 0n || BigInt(p.projectedSupplyUnits) <= 0n) return null;
  if (BigInt(p.governanceFeeShare) > 2n ** 24n) return null;
  if (typeof p.jettonMinter !== "string" || !tonAddressIdentity(p.jettonMinter)) return null;
  if (p.withdrawalPayout !== null && (typeof p.withdrawalPayout !== "string" || !tonAddressIdentity(p.withdrawalPayout))) return null;
  if (!hash64(r.poolCodeHash) || !hash64(r.masterCodeHash)) return null;
  if (typeof r.jettonWallet !== "string" || r.jettonWallet.length !== 48 || !tonAddressIdentity(r.jettonWallet)) return null;
  if (!digits(r.tsTonUnits) || typeof r.deployed !== "boolean" || (!r.deployed && r.tsTonUnits !== "0")) return null;
  // Fresh only: a stale or clock-skewed rate never prices a signature.
  if (!Number.isFinite(r.readAtMs) || nowMs - r.readAtMs > STAKING_READ_FRESH_MS || r.readAtMs - nowMs > 5_000) return null;
  return r;
}

/**
 * Pre-sign refusals, run on the read taken immediately before signing (and on
 * the review read). Code hashes fail closed: the server must read both code
 * cells through Toncenter and name their hashes, or there is no read at all.
 * Stake additionally needs NORMAL state, deposits open and optimistic mode
 * (non-optimistic would mint a deposit NFT, not tsTON).
 */
export function stakingRefusal(read: GramStakingRead, side: "stake" | "unstake"): string | null {
  if (read.poolCodeHash !== TONSTAKERS_POOL_CODE_HASH || read.masterCodeHash !== TSTON_MASTER_CODE_HASH)
    return "The Tonstakers contracts changed since SolPortal verified them. Nothing was sent.";
  if (tonAddressIdentity(read.pool.jettonMinter) !== tonAddressIdentity(TSTON_MASTER_RAW))
    return "The pool names a different tsTON contract. Nothing was sent.";
  if (read.pool.halted) return "Tonstakers is halted right now. Nothing was sent.";
  if (read.pool.state !== 0) return "Tonstakers isn't in its normal state right now. Nothing was sent.";
  if (side === "stake" && !read.pool.depositsOpen) return "Tonstakers deposits are closed right now. Nothing was sent.";
  if (side === "stake" && !read.pool.optimistic) return "Tonstakers isn't minting tsTON instantly right now. Nothing was sent.";
  return null;
}

/** Estimated tsTON: floor(deposit x projected_supply / projected_balance). Estimated, never promised. */
export function estimatedTsTon(depositNano: bigint, pool: TonstakersPool): bigint {
  return (depositNano * BigInt(pool.projectedSupplyUnits)) / BigInt(pool.projectedBalanceNano);
}
/** Current-rate GRAM value of tsTON units, floored. Best-rate payout can differ. */
export function tsTonValueNano(units: bigint, pool: TonstakersPool): bigint {
  return (units * BigInt(pool.totalBalanceNano)) / BigInt(pool.supplyUnits);
}
/** Live rate as GRAM per tsTON, 6 decimals, floored BigInt math. No APY anywhere. */
export function formatStakingRate(pool: TonstakersPool): string {
  const scaled = (BigInt(pool.totalBalanceNano) * 1_000_000n) / BigInt(pool.supplyUnits);
  return `${scaled / 1_000_000n}.${(scaled % 1_000_000n).toString().padStart(6, "0")}`;
}
/** Governance share (/2^24) as a percent with 2 decimals, read live. */
export function formatGovernanceFee(pool: TonstakersPool): string {
  const bps = (BigInt(pool.governanceFeeShare) * 10_000n) / 2n ** 24n;
  return `${bps / 100n}.${(bps % 100n).toString().padStart(2, "0")}%`;
}

/**
 * What chain reads prove after the outer message landed, and no more.
 * - minted / reminted: the tsTON wallet's jetton_notify for THIS query id
 *   (stake mints; a refused unstake re-mints — tx success alone is never a
 *   payout, and a re-mint is never called queued).
 * - bounced: a bounce body back from the destination contract.
 * - queued: unstake outer landed, proven tsTON dropped by at least the burned
 *   amount in TWO separated reads (currentUnits, then confirmedUnits), and no
 *   re-mint notify in transactions re-read AFTER the second balance read. One
 *   drop alone is never queued: a refused burn debits the jetton wallet
 *   before the pool re-mints, so the first drop can precede the re-mint
 *   notify. The caller owns that read ordering; this function refuses to
 *   call queued without both legs. The withdrawal NFT itself is NOT directly
 *   proven through the existing Toncenter reads (no trace endpoint in the app
 *   path), so copy says pending check, never "NFT confirmed".
 * - stake balance leg: notify is primary; a proven tsTON increase also proves
 *   a mint landed in this wallet (a concurrent incoming transfer could satisfy
 *   it — same residual as trade confirmation, stated in the PR).
 * Anything else is null: keep polling, then unknown, never resent.
 */
export type StakingProof = "minted" | "reminted" | "bounced" | "queued";
export function stakingProof(args: {
  side: "stake" | "unstake"; txs: TonLandedTx[]; afterLt: string; queryId: bigint;
  jettonWallet: string; destination: string; amountUnits: bigint;
  beforeUnits: bigint; currentUnits: bigint | null;
  /** Second, separated tsTON read; unstake queued needs the drop in both. */
  confirmedUnits?: bigint | null;
}): StakingProof | null {
  if (!/^\d{1,30}$/.test(args.afterLt)) return null;
  const wallet = tonAddressIdentity(args.jettonWallet);
  const dest = tonAddressIdentity(args.destination);
  const later = args.txs.filter((t) => /^\d{1,30}$/.test(t.lt) && BigInt(t.lt) > BigInt(args.afterLt));
  const from = (t: TonLandedTx, id: string | null) => !!id && !!t.inMsg?.source && tonAddressIdentity(t.inMsg.source) === id;
  if (later.some((t) => from(t, dest) && t.inMsg?.opcode === BOUNCE_OPCODE)) return "bounced";
  const notify = later.some((t) => from(t, wallet) && t.inMsg?.opcode === JETTON_NOTIFY_OPCODE && t.inMsg.queryId === args.queryId.toString());
  if (notify) return args.side === "stake" ? "minted" : "reminted";
  if (args.currentUnits === null) return null;
  if (args.side === "stake") return args.currentUnits > args.beforeUnits ? "minted" : null;
  if (args.confirmedUnits === null || args.confirmedUnits === undefined) return null;
  const dropped = (u: bigint) => args.beforeUnits - u >= args.amountUnits;
  return dropped(args.currentUnits) && dropped(args.confirmedUnits) ? "queued" : null;
}

/**
 * A withdrawal payout (op 0xdb3b8abd) after the baseline, ONLY from the
 * recorded per-round collection. The opcode is public — anyone can send it
 * with a dust value — so a null/unknown collection NEVER clears pending,
 * and neither does a spoofed payout from any other source.
 */
export function withdrawalPayoutTx(txs: TonLandedTx[], baselineLt: string, collection: string | null): TonLandedTx | null {
  if (!/^\d{1,30}$/.test(baselineLt) || !collection) return null;
  const id = tonAddressIdentity(collection);
  if (!id) return null;
  return txs.find((t) => /^\d{1,30}$/.test(t.lt) && BigInt(t.lt) > BigInt(baselineLt) &&
    t.inMsg?.opcode === WITHDRAWAL_PAYOUT_OPCODE && digits(t.inMsg.valueNano) && BigInt(t.inMsg.valueNano) > 0n &&
    !!t.inMsg.source && tonAddressIdentity(t.inMsg.source) === id) ?? null;
}

/**
 * Best-rate pending record, this device only, minimal like the Send lock:
 * wallet, baseline lt, and the public per-round collection the pool named
 * after the burn (records without one are never saved, and a legacy null
 * collection never clears). No amount, query id, hash, key, phrase or tracking. Cleared only when a
 * payout transaction is proven; a window that no longer contains it keeps the
 * honest pending state rather than faking confirmation, with the explicit
 * 3-day user recovery below so a wrong record cannot brick unstaking.
 */
export const GRAM_UNSTAKE_PENDING_PREFIX = "solportal.ton.unstake-pending.v1:";
export type UnstakePending = { v: 1; from: string; baselineLt: string; collection: string | null; queuedAtMs: number };
/** Recovery escape (review 2026-12-13): queued is inferred and the recorded
 * collection can be wrong after a round rotation, or a payout can leave the
 * confirm window — without this, in-app unstaking could brick forever. After
 * 3 days (payout is usually within about 18 hours) and a fresh chain check
 * that still finds no payout, the user may explicitly clear the record.
 * Funds never move here; the NFT/tsTON stay the user's either way. */
export const UNSTAKE_PENDING_RECOVERY_MS = 3 * 24 * 60 * 60 * 1000;
export function unstakePendingRecoveryAvailable(p: UnstakePending, nowMs: number): boolean {
  return Number.isSafeInteger(nowMs) && nowMs - p.queuedAtMs >= UNSTAKE_PENDING_RECOVERY_MS;
}
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const local = (): Store | null => { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } };

export function createUnstakePending(getStore: () => Store | null = local) {
  return {
    read(from: string): UnstakePending | null {
      const id = tonAddressIdentity(from);
      if (!id) return null;
      let raw: string | null;
      try { raw = getStore()?.getItem(GRAM_UNSTAKE_PENDING_PREFIX + id) ?? null; } catch { return null; }
      if (!raw) return null;
      try {
        const r = JSON.parse(raw) as Record<string, unknown>;
        if (r.v !== 1 || typeof r.from !== "string" || tonAddressIdentity(r.from) !== id) return null;
        if (typeof r.baselineLt !== "string" || !/^\d{1,30}$/.test(r.baselineLt)) return null;
        if (r.collection !== null && (typeof r.collection !== "string" || !tonAddressIdentity(r.collection))) return null;
        if (!Number.isSafeInteger(r.queuedAtMs) || (r.queuedAtMs as number) <= 0) return null;
        return { v: 1, from: r.from, baselineLt: r.baselineLt, collection: r.collection as string | null, queuedAtMs: r.queuedAtMs as number };
      } catch { return null; }
    },
    set(p: UnstakePending): boolean {
      const id = tonAddressIdentity(p.from);
      if (!id) return false;
      try {
        const s = getStore();
        if (!s) return false;
        s.setItem(GRAM_UNSTAKE_PENDING_PREFIX + id, JSON.stringify(p));
        return s.getItem(GRAM_UNSTAKE_PENDING_PREFIX + id) === JSON.stringify(p);
      } catch { return false; }
    },
    clear(from: string): void {
      const id = tonAddressIdentity(from);
      if (id) { try { getStore()?.removeItem(GRAM_UNSTAKE_PENDING_PREFIX + id); } catch { /* stays pending */ } }
    },
  };
}
export const unstakePending = createUnstakePending();
