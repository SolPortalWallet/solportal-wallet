// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GRAM claim sender orchestration, one network at a time: canary → legs
 * (fee leg to the pinned wallet) → pending record BEFORE signing → sign exact
 * legs → fee check → one broadcast → confirm by body hash + every leg.
 * Ambiguous broadcast stays pending, never resent. The network is named by
 * the caller; sender/plan/fragment/record/route all follow it, and a
 * wrong-network sender address is refused, never converted.
 */
import {
  TON_CLAIM_FEE_RESERVE_NANO,
  buildTonClaimFundingLegs, buildTonClaimUrl, encodeTonClaimFragment, guardTonClaimFundingLegs,
  newTonClaimSeed, planTonClaimFunding, tonClaimAddress,
  type TonClaimFundingLeg, type TonClaimFundingPlan, type TonClaimPins,
} from "./ton-claim-link.ts";
import { tonClaimApi, type TonClaimApi, type TonClaimState, type TonClaimStatus } from "./ton-claim-engine.ts";
import {
  addTgClaimLink, assertTgClaimStoreWritable, checkTgHandle, markTgClaimBroadcast, markTgFundingConfirmed, markTgFundingFailed,
  type TgClaimRecord, type TgClaimSecret,
} from "./ton-claim-store.ts";
import { parseTonFriendlyAddress, sameTonAccount, tonFriendlyAddress, type TonClaimNetwork } from "./ton-address-codec.ts";
import { tonValidUntil, type TonLandedTx } from "./ton-send.ts";
import { tonAddressIdentity } from "./ton-parse.ts";

/** Decimal GRAM string → nanotons. Null for anything malformed/excess precision. */
export function parseGramAmount(input: string): bigint | null {
  const v = input.trim();
  if (!/^(\d+(\.\d{0,9})?|\.\d{1,9})$/.test(v)) return null;
  const [whole = "", frac = ""] = v.split(".");
  const nano = BigInt(whole || "0") * 1_000_000_000n + BigInt(frac.padEnd(9, "0") || "0");
  return nano > 0n ? nano : null;
}
export function formatGram(nano: bigint): string {
  const whole = nano / 1_000_000_000n;
  const frac = (nano % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Testnet form of the sender's TON account (same account id, testnet flag). */
export function tonTestnetForm(address: string): string | null {
  const p = parseTonFriendlyAddress(address);
  if (!p) return null;
  return p.testOnly ? p.address : tonFriendlyAddress(p.accountId, { testOnly: true });
}

export type TonClaimFundingSignArgs = {
  network: TonClaimNetwork;
  legs: TonClaimFundingLeg[];
  seqno: number;
  validUntil: number;
  deploy: boolean;
};
export type SignedTonClaimFunding = { boc: string; estimateBody: string; bodyHash: string; initCode: string | null; initData: string | null; from: string };

export type CreateTgClaimDeps = {
  store: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** Seal fragment under vault/device key; returns stored secret. */
  seal: (fragment: string, claimAddress: string) => Promise<TgClaimSecret>;
  signFunding: (args: TonClaimFundingSignArgs) => Promise<SignedTonClaimFunding>;
  api?: TonClaimApi;
  sleep?: (ms: number) => Promise<void>;
  nowSeconds?: () => number;
  seed?: Uint8Array;
  /** Test-only pin override; production uses the code pin (null → refuse). */
  pins?: TonClaimPins;
  polls?: number;
};

export type CreateTgClaimResult =
  | { status: "confirmed"; record: TgClaimRecord; url: string; plan: TonClaimFundingPlan }
  | { status: "unknown"; record: TgClaimRecord; url: string; plan: TonClaimFundingPlan; reason: "rate_limited" | "unknown" };

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let creating = false;

/**
 * Create one GRAM claim link on the named network. Throws only pre-broadcast / explicit
 * refusal (nothing sent, and if a pending record was saved it stays visible).
 * "unknown" = broadcast may have landed; record stays pending, never resent.
 */
export async function createTgClaimLink(
  input: { amountNano: bigint; handle: string; note: string; senderAddress: string; network?: TonClaimNetwork; verifiedUsername?: string | null; allowReservedHandle?: string | null },
  deps: CreateTgClaimDeps,
): Promise<CreateTgClaimResult> {
  if (creating) throw new Error("A GRAM claim link is already being made. Nothing was sent.");
  const handle = checkTgHandle(input.handle, { verifiedUsername: input.verifiedUsername, allowReservedHandle: input.allowReservedHandle });
  if (!handle.ok) throw new Error(handle.error);
  const network: TonClaimNetwork = input.network ?? "testnet";
  const parsedSender = parseTonFriendlyAddress(input.senderAddress);
  // Mainnet sender must arrive mainnet-flagged (dedicated sender account);
  // testnet keeps the legacy same-account testnet-form derivation.
  const sender = network === "mainnet"
    ? (parsedSender && !parsedSender.testOnly && !parsedSender.bounceable ? parsedSender.address : null)
    : tonTestnetForm(input.senderAddress);
  if (!sender) throw new Error("Unlock your TON wallet first. Nothing was sent.");
  const note = input.note.trim().slice(0, 80) || null;
  assertTgClaimStoreWritable(deps.store);
  const seed = deps.seed ?? newTonClaimSeed();
  const plan = planTonClaimFunding(seed, network, input.amountNano, { from: sender, mainnetEnabled: network === "mainnet" });
  // Legs first: refuse-until-pinned must not leave a junk pending record.
  const legs = buildTonClaimFundingLegs(plan, { ...deps.pins, seed, mainnetEnabled: network === "mainnet" });
  guardTonClaimFundingLegs(legs, plan, { ...deps.pins, seed, mainnetEnabled: network === "mainnet" });
  const fragment = encodeTonClaimFragment({ network, seed }, network === "mainnet");
  const url = buildTonClaimUrl(fragment);
  const claimAddress = tonClaimAddress(seed, network);
  const secret = await deps.seal(fragment, claimAddress);
  const record: TgClaimRecord = {
    v: 1, id: claimAddress, network, amountNano: input.amountNano.toString(),
    handle: handle.handle, note, createdAt: Date.now(), claimAddress, senderAddress: sender,
    funding: "pending", takenBack: false, secret,
  };
  creating = true;
  let broadcastAttempted = false;
  const api = deps.api ?? tonClaimApi(network);
  const sleep = deps.sleep ?? sleepReal;
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  try {
    // Pending BEFORE signing: a crash/ambiguous broadcast never loses the link.
    addTgClaimLink(deps.store, record);
    const state = (await api({ action: "state", address: sender })) as TonClaimState;
    if (state.state === "frozen") throw new Error("This TON account is frozen, so it can't send. Nothing was sent.");
    const balance = /^\d{1,40}$/.test(state.balanceNano) ? BigInt(state.balanceNano) : null;
    if (balance === null || balance < plan.totalNano + 100_000_000n)
      throw new Error(`Not enough ${network === "testnet" ? "testnet " : ""}GRAM in the claim sender. You need about ${formatGram(plan.totalNano + 100_000_000n)} GRAM (link + fee + network). Nothing was sent.`);
    // Chain-anchored expiry: refuses >60s device/chain clock disagreement, so a
    // fast phone clock can't make a still-valid message look expired later.
    const validUntil = tonValidUntil(typeof state.syncUtime === "number" ? state.syncUtime : null, nowSeconds());
    const signed = await deps.signFunding({ network, legs, seqno: state.seqno, validUntil, deploy: state.state !== "active" });
    if (!sameTonAccount(signed.from, sender)) throw new Error("Wallet mismatch. Nothing was sent.");
    let feeNano: bigint | null = null;
    for (let attempt = 0; attempt < 3 && feeNano === null; attempt++) {
      if (attempt) await sleep(1_100);
      const fee = (await api({ action: "fee", address: sender, body: signed.estimateBody, initCode: signed.initCode, initData: signed.initData, purpose: "seal" }).catch(() => null)) as { feeNano?: unknown } | null;
      if (typeof fee?.feeNano === "string" && /^\d{1,40}$/.test(fee.feeNano)) feeNano = BigInt(fee.feeNano);
    }
    if (feeNano === null) throw new Error("Couldn't check the TON network fee, so nothing was sent. Try again in a minute.");
    if (feeNano > 100_000_000n) throw new Error("The estimated network fee is unusually high, so nothing was sent.");
    // Stamp expiry BEFORE broadcast: if this write fails, nothing is sent and
    // the record is marked failed instead of Pending forever.
    const broadcastAt = Date.now();
    markTgClaimBroadcast(deps.store, record.id, validUntil, broadcastAt);
    record.validUntil = validUntil; record.broadcastAt = broadcastAt;
    broadcastAttempted = true;
    const broadcast = (await api({ action: "broadcast", boc: signed.boc, purpose: "seal" }).catch(() => null)) as { outcome?: unknown; code?: unknown } | null;
    if (broadcast?.outcome === "not_sent") throw new Error("Too many TON requests right now. Nothing was sent — wait a minute, then try again.");
    if (broadcast?.outcome === "rejected") throw new Error("TON refused the message. Nothing was sent.");
    const polls = Math.min(Math.max(deps.polls ?? 12, 1), 40);
    for (let i = 0; i < polls; i++) {
      if (i) await sleep(2_500);
      const confirm = (await api({ action: "confirm", address: sender, baselineLt: state.lastLt }).catch(() => null)) as { txs?: TonLandedTx[] } | null;
      const tx = confirm?.txs?.find((t) =>
        /^\d+$/.test(t.lt) && BigInt(t.lt) > BigInt(state.lastLt || "0") && t.inBodyHash === signed.bodyHash &&
        legs.every((leg) => t.outs.some((o) => tonAddressIdentity(o.destination) === tonAddressIdentity(leg.to) && o.valueNano === leg.valueNano.toString())));
      if (tx) {
        markTgFundingConfirmed(deps.store, record.id);
        return { status: "confirmed", record: { ...record, funding: "confirmed" }, url, plan };
      }
    }
    return { status: "unknown", record, url, plan, reason: broadcast?.code === "rate_limited" ? "rate_limited" : "unknown" };
  } catch (e) {
    // Provably-not-sent (pre-broadcast refusal, not_sent, rejected) marks the
    // record failed so it can never be copied/taken back as if funded.
    // Ambiguous broadcast outcomes stay pending.
    const msg = e instanceof Error ? e.message : "";
    if (!broadcastAttempted || /Nothing was sent/.test(msg)) {
      try { markTgFundingFailed(deps.store, record.id); } catch { /* keep original error */ }
    }
    throw e;
  } finally {
    creating = false;
  }
}

/** Copy text for the sealed DM. Warning word-for-word basic. */
export function tgClaimDmText(amountNano: bigint, url: string, network: TonClaimNetwork = "testnet"): string {
  return `I sent you ${formatGram(amountNano)} ${network === "testnet" ? "testnet " : ""}GRAM on SolPortal 🧧 Claim it here — anyone with this link can claim it, so don't forward it: ${url}`;
}

/**
 * Refresh reconciliation for one saved dispatch: an ambiguous broadcast that
 * actually landed leaves the record "pending", and Copy DM / Take back both
 * require funding==="confirmed" — without this, they stay blocked forever.
 * A pending record whose claim account proves funded (waiting with balance
 * >= amount + reserve, the exact placed amount) confirms, and funded wins
 * over expiry. Marking failed ("Not sent") needs proof: a chain-synced
 * empty read (syncUtime past expiry, account nonexist/uninit) after every
 * deadline bound — max(validUntil+5m, createdAt+15m, broadcastAt+7m), which
 * also resolves records saved before validUntil. A stale/null sync, an
 * active-but-drained account, dust, frozen or unexpired stay Pending. A failed
 * read never reaches here, so it can never mark failed. Pure: the page
 * applies confirm/fail and refreshes records.
 */
export type TgClaimRefreshOutcome = {
  confirm: boolean;
  fail: boolean;
  label: "Pending" | "Waiting" | "Claimed" | "Taken back" | "Not sent" | "Check failed";
};
export function tgClaimRefreshOutcome(
  rec: Pick<TgClaimRecord, "funding" | "takenBack" | "amountNano" | "createdAt" | "validUntil" | "broadcastAt">,
  status: TonClaimStatus,
  nowMs: number = Date.now(),
): TgClaimRefreshOutcome {
  if (rec.takenBack) return { confirm: false, fail: false, label: "Taken back" };
  if (rec.funding === "failed") return { confirm: false, fail: false, label: "Not sent" };
  if (rec.funding === "confirmed") {
    // Frozen is unknown, never Claimed: only a proved empty account is terminal.
    if (status.kind === "frozen") return { confirm: false, fail: false, label: "Check failed" };
    return { confirm: false, fail: false, label: status.kind === "waiting" ? "Waiting" : "Claimed" };
  }
  // Funded and already swept before sender confirmation: active + 0 + seqno>=1
  // is terminal Claimed (no-destroy sweep), never Pending forever / Not sent.
  if (status.kind === "empty" && status.accountState === "active" && status.seqno >= 1)
    return { confirm: false, fail: false, label: "Claimed" };
  if (status.kind === "waiting" && /^\d{1,20}$/.test(rec.amountNano)
    && status.balanceNano >= BigInt(rec.amountNano) + TON_CLAIM_FEE_RESERVE_NANO)
    return { confirm: true, fail: false, label: "Waiting" };
  if (status.kind === "empty" && (status.accountState === "nonexist" || status.accountState === "uninit")) {
    // "Not sent" needs proof, not a device clock + one empty read: the read
    // itself must be chain-synced past expiry, the account never deployed
    // (active+0 was funded and drained), and every deadline bound passed —
    // max(validUntil+5m, createdAt+15m, broadcastAt+7m) also covers records
    // saved before validUntil and tampered/early stamps.
    const validUntil = typeof rec.validUntil === "number" && Number.isSafeInteger(rec.validUntil) && rec.validUntil > 0
      ? rec.validUntil : null;
    const sync = status.syncUtime;
    const chainPastExpiry = typeof sync === "number" && Number.isSafeInteger(sync)
      && (validUntil !== null ? sync > validUntil : sync * 1_000 > rec.createdAt + 15 * 60_000);
    const deadline = Math.max(
      validUntil !== null ? validUntil * 1_000 + 5 * 60_000 : 0,
      rec.createdAt + 15 * 60_000,
      typeof rec.broadcastAt === "number" && Number.isSafeInteger(rec.broadcastAt) ? rec.broadcastAt + 7 * 60_000 : 0,
    );
    if (chainPastExpiry && nowMs > deadline) return { confirm: false, fail: true, label: "Not sent" };
  }
  return { confirm: false, fail: false, label: "Pending" };
}
