// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Executing one Telegram GRAM staking message: verified launch, fresh pool
 * re-read immediately before signing, the persistent Send lock written before
 * the ONE broadcast, then chain proof. An ambiguous broadcast is never retried
 * or rebuilt; unknown/expired keeps the lock until Refresh proves from chain
 * reads that the signed seqno can never land (ton-send-lock.ts rules, device
 * clock never unlocks). Outer-message success alone is never a mint or payout:
 * stakingProof must see the notify/bounce/balance leg.
 */
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { telegramLaunch, telegramLaunchInitData, telegramSigningAllowed, type TelegramLaunchResult } from "@/lib/telegram/mini-app";
import {
  GRAM_STAKE_RESERVE_NANO, GRAM_UNSTAKE_ATTACH_NANO, TONSTAKERS_POOL,
  assertGramStakeCap, assertGramUnstakeCap,
} from "@/lib/vela/mainnet-core";
import {
  checkedStakingRead, estimatedTsTon, stakingProof, stakingRefusal, unstakePending, unstakePendingRecoveryAvailable,
  withdrawalPayoutTx, type GramStakingRead,
} from "@/lib/vela/gram-staking";
import { TON_FEE_RESERVE_NANO, tonConfirmation, tonMatchingTx, tonValidUntil, type TonLandedTx } from "@/lib/vela/ton-send";
import {
  TON_LOCK_EXPIRY_RECHECK_MS, sendLockExpiryCandidate, sendLockResolved, sendLockSeqnoAdvanced,
  tonSendLocks, type SendLocks, type UnknownSendLock,
} from "@/lib/vela/ton-send-lock";
import {
  TON_NOT_SENT_MESSAGE, TON_REJECTED_MESSAGE, beginTonSend, broadcastTonBoc, checkedTonFeeNano,
  endTonSend, tonSendApi, type TonSendApi, type TonTransferPhase, type TonWalletState,
} from "@/lib/vela/ton-send-client";

export type StakingSide = "stake" | "unstake";
export type StakingInput = { from: string; side: StakingSide; amount: bigint };
export type PreparedStaking = StakingInput & { read: GramStakingRead; state: TonWalletState; estimated: bigint };
export type StakingResult =
  | { status: "minted" | "queued" | "reminted" | "bounced" | "failed"; hash?: string }
  | { status: "unknown" | "expired" };
type SignArgs =
  | { side: "stake"; amountNano: bigint; queryId: bigint; seqno: number; validUntil: number; deploy: boolean }
  | { side: "unstake"; units: bigint; jettonWallet: string; totalBalanceNano: bigint; supplyUnits: bigint; queryId: bigint; seqno: number; validUntil: number; deploy: boolean };
export type StakingDeps = {
  api?: TonSendApi;
  sign?: (args: SignArgs) => Promise<{ boc: string; estimateBody: string; bodyHash: string; initCode: string | null; initData: string | null; from: string; destination: string; valueNano: string }>;
  sleep?: (ms: number) => Promise<void>;
  nowSeconds?: () => number; nowMs?: () => number;
  queryId?: () => bigint;
  launch?: () => Promise<TelegramLaunchResult>;
  locks?: SendLocks;
  pending?: typeof unstakePending;
  initData?: () => string | null;
};

async function assertVerifiedTelegram(deps: StakingDeps): Promise<void> {
  const launch = await (deps.launch ?? telegramLaunch)().catch(() => null);
  if (!launch || !telegramSigningAllowed(launch.state))
    throw new Error("GRAM staking is inside Telegram only. Open SolPortal in Telegram. Nothing was sent.");
}

export async function fetchStakingRead(from: string, deps: StakingDeps = {}): Promise<GramStakingRead | null> {
  // The 6-unit read is Telegram-verified on the server (review 2026-12-13):
  // signed initData rides along and is re-verified there before any budget.
  const raw = await (deps.api ?? tonSendApi)({ action: "staking", address: from, telegramInitData: deps.initData?.() ?? telegramLaunchInitData() }).catch(() => null);
  return checkedStakingRead(raw, deps.nowMs?.() ?? Date.now());
}

function checkAmounts(input: StakingInput, read: GramStakingRead, state: TonWalletState): bigint {
  const refusal = stakingRefusal(read, input.side);
  if (refusal) throw new Error(refusal);
  const balance = BigInt(state.balanceNano);
  if (input.side === "stake") {
    assertGramStakeCap(input.amount);
    if (balance < input.amount + GRAM_STAKE_RESERVE_NANO + TON_FEE_RESERVE_NANO)
      throw new Error("Not enough GRAM for the stake, the 1 GRAM reserve and the network fee. Nothing was sent.");
    const est = estimatedTsTon(input.amount, read.pool);
    if (est <= 0n) throw new Error("That stake would mint no tsTON. Nothing was sent.");
    return est;
  }
  const value = assertGramUnstakeCap(input.amount, BigInt(read.pool.totalBalanceNano), BigInt(read.pool.supplyUnits));
  if (!read.deployed || BigInt(read.tsTonUnits) < input.amount)
    throw new Error("Not enough proven tsTON for this unstake. Nothing was sent.");
  if (balance < GRAM_UNSTAKE_ATTACH_NANO + TON_FEE_RESERVE_NANO)
    throw new Error("You need at least 1.1 GRAM for the unstake reserve and network fee. Nothing was sent.");
  return value;
}

/** One best-rate unstake at a time: a pending record blocks a second unstake
 * (its payout proof is per-collection; two claims could clear each other). */
function assertNoPendingUnstake(input: StakingInput, deps: StakingDeps): void {
  if (input.side === "unstake" && (deps.pending ?? unstakePending).read(input.from))
    throw new Error("A best-rate unstake is already pending. Check for its payout first. Nothing was sent.");
}

async function fresh(api: TonSendApi, input: StakingInput, deps: StakingDeps) {
  const state = (await api({ action: "state", address: input.from })) as TonWalletState;
  if (state.state === "frozen") throw new Error("This TON account is frozen, so it can't stake.");
  const read = await fetchStakingRead(input.from, { ...deps, api });
  if (!read) throw new Error("Couldn't read Tonstakers right now. Nothing was sent.");
  return { state, read, estimated: checkAmounts(input, read, state) };
}

/** Fresh pool + wallet state for review. Signs nothing, quotes no APY. */
export async function prepareGramStaking(input: StakingInput, deps: StakingDeps = {}): Promise<PreparedStaking> {
  await assertVerifiedTelegram(deps);
  assertNoPendingUnstake(input, deps);
  if ((deps.locks ?? tonSendLocks).read(input.from).locked)
    throw new Error("An earlier TON message is still unconfirmed. Refresh TON activity first. Nothing was sent.");
  return { ...input, ...(await fresh(deps.api ?? tonSendApi, input, deps)) };
}

export async function executeGramStaking(
  input: PreparedStaking & { onPhase?: (p: TonTransferPhase) => void },
  deps: StakingDeps = {},
): Promise<StakingResult> {
  if (!beginTonSend()) throw new Error("A TON send is already in progress. Nothing was sent.");
  const api = deps.api ?? tonSendApi;
  const locks = deps.locks ?? tonSendLocks;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  let armed: UnknownSendLock | null = null;
  try {
    await assertVerifiedTelegram(deps);
    assertNoPendingUnstake(input, deps);
    if (locks.read(input.from).locked) throw new Error("An earlier TON message is still unconfirmed. Nothing was sent.");
    input.onPhase?.("signing");
    // Pre-sign re-read: halted/closed/non-optimistic/wrong minter/hash change,
    // caps and balances are all judged again on this read, never the review's.
    const { state, read, estimated } = await fresh(api, input, deps);
    if (state.seqno !== input.state.seqno || state.state !== input.state.state)
      throw new Error("The wallet changed since review. Nothing was sent — check activity and try again.");
    if (read.jettonWallet !== input.read.jettonWallet)
      throw new Error("The tsTON wallet changed since review. Nothing was sent.");
    if (estimated * 100n < input.estimated * 99n)
      throw new Error("The staking rate moved since review. Nothing was sent — review the new rate.");
    const validUntil = tonValidUntil(state.syncUtime, nowSeconds());
    const queryId = deps.queryId?.() ?? (() => { let id = 0n; while (id === 0n) id = crypto.getRandomValues(new BigUint64Array(1))[0]!; return id; })();
    const sign = deps.sign ?? (async (a: SignArgs) => (await loadMainnet()).signGramStaking(a));
    const signed = await sign(input.side === "stake"
      ? { side: "stake", amountNano: input.amount, queryId, seqno: state.seqno, validUntil, deploy: state.state === "uninitialized" }
      : { side: "unstake", units: input.amount, jettonWallet: read.jettonWallet, totalBalanceNano: BigInt(read.pool.totalBalanceNano), supplyUnits: BigInt(read.pool.supplyUnits), queryId, seqno: state.seqno, validUntil, deploy: state.state === "uninitialized" });
    const destination = input.side === "stake" ? TONSTAKERS_POOL : read.jettonWallet;
    const value = input.side === "stake" ? input.amount + GRAM_STAKE_RESERVE_NANO : GRAM_UNSTAKE_ATTACH_NANO;
    if (signed.from !== input.from || signed.destination !== destination || signed.valueNano !== value.toString())
      throw new Error("Staking mismatch. Nothing was sent.");
    if ((await checkedTonFeeNano(api, input.from, signed, sleep)) > TON_FEE_RESERVE_NANO)
      throw new Error("The estimated network fee is unusually high, so nothing was sent.");
    // Persistent lock BEFORE the one broadcast; a refused write aborts.
    if (locks.read(input.from).locked) throw new Error("An earlier TON message is still unconfirmed. Nothing was sent.");
    const record: UnknownSendLock = { v: 2, from: input.from, asset: "GRAM", seqno: state.seqno, validUntil };
    if (!locks.set({ from: input.from, asset: "GRAM", seqno: state.seqno, validUntil })) {
      locks.clearIfSame(input.from, record);
      throw new Error("Couldn't save the safety lock on this device. Nothing was sent.");
    }
    armed = record;
    input.onPhase?.("sending");
    const outcome = await broadcastTonBoc(api, signed.boc);
    if (outcome === "not_sent" || outcome === "rejected") {
      locks.clearIfSame(input.from, armed); armed = null;
      throw new Error(outcome === "not_sent" ? TON_NOT_SENT_MESSAGE : TON_REJECTED_MESSAGE);
    }
    input.onPhase?.(outcome === "accepted" ? "confirming" : "confirming_unknown");
    const pollUntil = validUntil + 300;
    for (;;) {
      const c = (await api({ action: "confirm", address: input.from, baselineLt: state.lastLt }).catch(() => ({ seqno: null, txs: [], windowComplete: false }))) as { seqno: number | null; txs: TonLandedTx[]; windowComplete?: boolean };
      const matched = tonMatchingTx(c.txs, state.lastLt, destination, value, signed.bodyHash);
      const outer = tonConfirmation({ signedSeqno: state.seqno, currentSeqno: c.seqno, matched: Boolean(matched), validUntil, nowSeconds: nowSeconds(), windowComplete: c.windowComplete === true });
      if (matched) {
        const now = await fetchStakingRead(input.from, { ...deps, api });
        const proofArgs = {
          side: input.side, afterLt: matched.lt, queryId,
          jettonWallet: read.jettonWallet, destination, amountUnits: input.amount,
          beforeUnits: BigInt(read.tsTonUnits), currentUnits: now ? BigInt(now.tsTonUnits) : null,
        };
        let proof = stakingProof({ ...proofArgs, txs: c.txs });
        let collection: string | null = null;
        if (!proof && input.side === "unstake" && now && BigInt(read.tsTonUnits) - BigInt(now.tsTonUnits) >= input.amount) {
          // A refused burn debits before the pool re-mints, so one drop can
          // precede the re-mint notify. Wait, re-read the balance, THEN
          // re-read transactions after that read: queued needs the drop in
          // both separated reads and still no re-mint. The collection must
          // be the one the pool names after the burn — a null collection
          // could never be proven paid, so keep polling instead of saving it.
          await sleep(12_000);
          const again = await fetchStakingRead(input.from, { ...deps, api });
          const c2 = (await api({ action: "confirm", address: input.from, baselineLt: state.lastLt }).catch(() => null)) as { txs?: TonLandedTx[] } | null;
          collection = again?.pool.withdrawalPayout ?? null;
          // A failed transaction re-read is no evidence of "no re-mint": keep polling.
          proof = c2?.txs ? stakingProof({ ...proofArgs, txs: c2.txs, confirmedUnits: again ? BigInt(again.tsTonUnits) : null }) : null;
          if (proof === "queued" && !collection) proof = null;
        }
        if (proof) {
          if (proof === "queued" && !(deps.pending ?? unstakePending).set({ v: 1, from: input.from, baselineLt: state.lastLt, collection, queuedAtMs: deps.nowMs?.() ?? Date.now() }))
            return { status: "unknown" }; // claim record refused: lock stays, never resent
          locks.clearIfSame(input.from, armed); armed = null;
          return { status: proof, hash: matched.hash };
        }
      } else if (outer === "failed") {
        locks.clearIfSame(input.from, armed); armed = null;
        return { status: "failed" };
      } else if (outer === "expired") {
        return { status: "expired" }; // device-clock only: lock stays, Refresh decides
      }
      if (nowSeconds() > pollUntil) return { status: "unknown" }; // lock stays; never resent
      await sleep(12_000); // paced polls; a budget denial reads as no proof yet, lock stays, never resent
    }
  } finally {
    void armed; // a kept lock is intentional on unknown/expired/throw-after-arm
    endTonSend();
  }
}

/** Chain-proof Refresh for a kept lock, same two-read expiry rule as Send. */
export async function refreshStakingLock(from: string, deps: StakingDeps = {}): Promise<"cleared" | "locked" | "corrupt"> {
  const api = deps.api ?? tonSendApi;
  const locks = deps.locks ?? tonSendLocks;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const held = locks.read(from);
  if (!held.locked) return "cleared";
  if (!held.lock) return "corrupt";
  const readState = async () => {
    const s = (await api({ action: "state", address: from }).catch(() => null)) as TonWalletState | null;
    return s && Number.isSafeInteger(s.seqno) ? { seqno: s.seqno, syncUtime: s.syncUtime } : null;
  };
  const first = await readState();
  if (!first) return "locked";
  if (!sendLockSeqnoAdvanced(held.lock, first)) {
    if (!sendLockExpiryCandidate(held.lock, first)) return "locked";
    await sleep(TON_LOCK_EXPIRY_RECHECK_MS);
    const second = await readState();
    if (!sendLockResolved(held.lock, first, second)) return "locked";
  }
  return locks.clearIfSame(from, held.lock) === "cleared" ? "cleared" : "locked";
}

/** Pending best-rate check: paid only on a proven payout tx; otherwise still pending. */
export async function checkUnstakePending(from: string, deps: StakingDeps = {}): Promise<"none" | "pending" | "paid"> {
  const pending = (deps.pending ?? unstakePending).read(from);
  if (!pending) return "none";
  const c = (await (deps.api ?? tonSendApi)({ action: "confirm", address: from, baselineLt: pending.baselineLt }).catch(() => null)) as { txs?: TonLandedTx[] } | null;
  if (!c?.txs || !withdrawalPayoutTx(c.txs, pending.baselineLt, pending.collection)) return "pending";
  (deps.pending ?? unstakePending).clear(from);
  return "paid";
}

/** Explicit 3-day recovery: fresh chain check first; a proven payout clears
 * as paid, a failed check clears nothing, and only an aged record the user
 * asked to clear is dropped. Never moves funds, never resends anything. */
export async function clearStaleUnstakePending(from: string, deps: StakingDeps = {}): Promise<"none" | "pending" | "paid" | "cleared"> {
  const store = deps.pending ?? unstakePending;
  const pending = store.read(from);
  if (!pending) return "none";
  if (!unstakePendingRecoveryAvailable(pending, deps.nowMs?.() ?? Date.now())) return "pending";
  const c = (await (deps.api ?? tonSendApi)({ action: "confirm", address: from, baselineLt: pending.baselineLt }).catch(() => null)) as { txs?: TonLandedTx[] } | null;
  if (!c?.txs) return "pending";
  const paid = Boolean(withdrawalPayoutTx(c.txs, pending.baselineLt, pending.collection));
  store.clear(from);
  return paid ? "paid" : "cleared";
}
