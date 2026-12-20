// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GRAM claim engine, one network at a time. Reads the one-time account
 * through that network's pinned route (/api/ton-claim-mainnet or
 * /api/ton-claim-testnet — never converted, never a fallback), signs the sweep on
 * device with the bearer seed, guards the exact BoC, checks the fee estimate
 * against the reserve, broadcasts ONCE, then polls for the landed transaction.
 * An ambiguous broadcast is never rebuilt or resent: the signed message expires
 * within 180s and polling resolves it; a second attempt for the same account
 * is refused while an ambiguous one is unresolved in this session.
 * The network is named by the caller from the fragment/record; every
 * address, recipient check and route follows it exactly.
 */
import {
  TON_CLAIM_FEE_RESERVE_NANO,
  buildTonClaimSweep,
  checkTonClaimRecipient,
  guardTonClaimSweepBoc,
  tonClaimAddress,
} from "./ton-claim-link.ts";
import { TON_BROADCAST_NOT_SENT, type TonBroadcastResult, type TonLandedTx } from "./ton-send.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import type { TonClaimNetwork } from "./ton-address-codec.ts";

export type TonClaimAccountState = "active" | "uninit" | "nonexist" | "frozen";
export type TonClaimState = {
  state: TonClaimAccountState;
  balanceNano: string;
  lastLt: string;
  syncUtime: number | null;
  seqno: number;
};

/** Honest status: balance 0 is empty whether never funded, claimed, or taken back. */
export type TonClaimStatus =
  | { kind: "waiting"; balanceNano: bigint; deploy: boolean; seqno: number; lastLt: string }
  | { kind: "empty"; accountState: TonClaimAccountState; syncUtime: number | null; seqno: number }
  | { kind: "frozen"; balanceNano: bigint };

export function deriveTonClaimStatus(state: TonClaimState): TonClaimStatus {
  const balanceNano = /^\d{1,40}$/.test(state.balanceNano) ? BigInt(state.balanceNano) : null;
  if (balanceNano === null || !Number.isSafeInteger(state.seqno) || state.seqno < 0)
    throw new Error("Couldn't read the claim link. Try again.");
  if (state.state === "frozen") return { kind: "frozen", balanceNano };
  if (balanceNano === 0n) return { kind: "empty", accountState: state.state, syncUtime: state.syncUtime, seqno: state.state === "active" ? state.seqno : 0 };
  return {
    kind: "waiting",
    balanceNano,
    deploy: state.state !== "active",
    seqno: state.state === "active" ? state.seqno : 0,
    lastLt: state.lastLt,
  };
}

export type TonClaimApi = (body: Record<string, unknown>) => Promise<unknown>;

export function tonClaimApi(network: TonClaimNetwork): TonClaimApi {
  return async (body) => {
  const res = await fetch(`/api/ton-claim-${network}`, {
    method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const j = (await res.json().catch(() => null)) as { error?: string; code?: unknown; outcome?: unknown } | null;
  if (body.action === "broadcast" && (res.status === 429 || res.status === 503) && j?.code === TON_BROADCAST_NOT_SENT && j?.outcome === "not_sent")
    return { outcome: "not_sent" };
  if (!res.ok || !j || j.outcome === "not_sent") throw new Error(j?.error ?? "TON didn't answer. Nothing was sent.");
  return j;
  };
}

export const tonClaimTestnetApi: TonClaimApi = tonClaimApi("testnet");

/** Kill-switch state for the UI; take-back is never paused. */
export async function readTonClaimSwitches(
  network: TonClaimNetwork,
  deps: TonClaimEngineDeps = {},
): Promise<{ sealPaused: boolean; claimPaused: boolean }> {
  const j = (await (deps.api ?? tonClaimApi(network))({ action: "status" })) as
    { sealPaused?: unknown; claimPaused?: unknown };
  return { sealPaused: j.sealPaused === true, claimPaused: j.claimPaused === true };
}

export type TonClaimEngineDeps = {
  api?: TonClaimApi;
  sleep?: (ms: number) => Promise<void>;
  nowSeconds?: () => number;
  /** Confirm polls after broadcast (bounded). */
  polls?: number;
};

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function readTonClaimStatus(seed: Uint8Array, deps: TonClaimEngineDeps = {}, network: TonClaimNetwork = "testnet"): Promise<{ address: string; status: TonClaimStatus; state: TonClaimState }> {
  const address = tonClaimAddress(seed, network);
  const state = (await (deps.api ?? tonClaimApi(network))({ action: "state", address })) as TonClaimState;
  return { address, status: deriveTonClaimStatus(state), state };
}

/**
 * Reserve verdict from measured deploy+sweep fees (testnet trace harness / fixtures):
 * the reserve must cover the worst measured fee plus a 50% margin, or it is raised
 * before wiring. Pure, so the live measurement (Joe-gated, faucet funds) only feeds it.
 */
export function tonClaimReserveVerdict(measuredFeesNano: readonly bigint[]): { ok: boolean; worstNano: bigint; requiredNano: bigint } {
  if (!measuredFeesNano.length || measuredFeesNano.some((f) => f < 0n)) throw new Error("No fee measurements.");
  const worstNano = measuredFeesNano.reduce((a, f) => (f > a ? f : a), 0n);
  const requiredNano = worstNano + worstNano / 2n;
  return { ok: requiredNano <= TON_CLAIM_FEE_RESERVE_NANO, worstNano, requiredNano };
}

export type TonClaimSweepResult =
  | { status: "confirmed"; hash: string; lt: string; bodyHash: string }
  | { status: "unknown"; bodyHash: string };

const ambiguousAccounts = new Set<string>();
let inFlight = false;

/**
 * Claim (or take back — same sweep, recipient and purpose differ) one link.
 * Throws only pre-broadcast or on explicit refusal/not-sent: a throw means
 * nothing was sent. "unknown" means it may have landed; never resend on it.
 */
export async function executeTonClaimSweep(
  input: { seed: Uint8Array; recipient: string; network?: TonClaimNetwork; purpose?: "claim" | "takeback" },
  deps: TonClaimEngineDeps = {},
): Promise<TonClaimSweepResult> {
  if (inFlight) throw new Error("A GRAM claim is already in progress. Nothing was sent.");
  const network: TonClaimNetwork = input.network ?? "testnet";
  const purpose = input.purpose ?? "claim";
  const check = checkTonClaimRecipient(input.recipient, network);
  if (!check.ok) throw new Error(check.error);
  const address = tonClaimAddress(input.seed, network);
  if (ambiguousAccounts.has(address))
    throw new Error("An earlier claim attempt may still land. Check the link status before trying again — nothing was resent.");
  inFlight = true;
  const api = deps.api ?? tonClaimApi(network);
  const sleep = deps.sleep ?? sleepReal;
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  try {
    const { status } = await readTonClaimStatus(input.seed, deps, network);
    if (status.kind === "empty") throw new Error("This claim link is empty — already claimed, taken back, or never funded.");
    if (status.kind === "frozen") throw new Error("This claim account is frozen, so it can't be claimed.");
    const validUntil = nowSeconds() + 120;
    const signed = await buildTonClaimSweep({
      seed: input.seed, network, recipient: check.recipient.address, mainnetEnabled: network === "mainnet",
      seqno: status.seqno, validUntil, deploy: status.deploy, nowSeconds: nowSeconds(),
    });
    await guardTonClaimSweepBoc(signed.boc, {
      seed: input.seed, network, recipient: check.recipient.address, mainnetEnabled: network === "mainnet",
      seqno: status.seqno, deploy: status.deploy, nowSeconds: nowSeconds(),
    });
    // Fee estimate from the zero-signature body; refuse over-reserve rather than
    // silently eating the gift (the reserve measurement gate, slice 2).
    let feeNano: bigint | null = null;
    for (let attempt = 0; attempt < 3 && feeNano === null; attempt++) {
      if (attempt) await sleep(1_100);
      const fee = (await api({
        action: "fee", address, body: signed.estimateBody, initCode: signed.initCode, initData: signed.initData, purpose,
      }).catch(() => null)) as { feeNano?: unknown } | null;
      if (typeof fee?.feeNano === "string" && /^\d{1,40}$/.test(fee.feeNano)) feeNano = BigInt(fee.feeNano);
    }
    if (feeNano === null) throw new Error("Couldn't check the TON network fee, so nothing was sent. Try again in a minute.");
    if (feeNano > TON_CLAIM_FEE_RESERVE_NANO)
      throw new Error("The network fee is above this link's reserve, so nothing was sent.");

    const broadcast = (await api({ action: "broadcast", boc: signed.boc, purpose }).catch(() => null)) as { outcome?: unknown } | null;
    const outcome: TonBroadcastResult =
      broadcast?.outcome === "accepted" || broadcast?.outcome === "rejected" || broadcast?.outcome === "not_sent"
        ? broadcast.outcome : "unknown";
    if (outcome === "not_sent") throw new Error("Too many TON requests right now. Nothing was sent — wait a minute, then try again.");
    if (outcome === "rejected") throw new Error("TON refused the message. Nothing was sent.");

    // Accepted or unknown: poll for THIS body landing. Never rebroadcast.
    const want = tonAddressIdentity(check.recipient.address);
    const polls = Math.min(Math.max(deps.polls ?? 12, 1), 40);
    for (let i = 0; i < polls; i++) {
      if (i) await sleep(2_500);
      const confirm = (await api({ action: "confirm", address, baselineLt: status.lastLt }).catch(() => null)) as
        { txs?: TonLandedTx[] } | null;
      const tx = confirm?.txs?.find((t) => /^\d+$/.test(t.lt) && BigInt(t.lt) > BigInt(status.lastLt || "0") && t.inBodyHash === signed.bodyHash &&
        t.outs.some((o) => tonAddressIdentity(o.destination) === want));
      if (tx) return { status: "confirmed", hash: tx.hash, lt: tx.lt, bodyHash: signed.bodyHash };
    }
    ambiguousAccounts.add(address);
    return { status: "unknown", bodyHash: signed.bodyHash };
  } finally {
    inFlight = false;
  }
}

/** Test hook: forget ambiguous accounts (session state only, never persisted). */
export function resetTonClaimEngineForTests(): void {
  ambiguousAccounts.clear();
  inFlight = false;
}
