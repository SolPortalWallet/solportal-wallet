// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram GRAM claim reskin view-model (PR0): finished read-only display
 * values for Sender / Review / Sealed. Pure — no secret, no signing, no
 * state decisions. Money math comes from the same pinned constants/fee
 * function the funding plan uses; the plan itself stays the authority at
 * seal time. Network fee is NOT known before signing, so no screen here
 * invents an exact network number: totals read "+ network fee".
 */
import {
  TON_CLAIM_CAP_NANO, TON_CLAIM_FEE_RESERVE_NANO, TON_CLAIM_MAX_AMOUNT_NANO,
  TON_CLAIM_MIN_AMOUNT_NANO, tonClaimFeeNano, type TonClaimFundingPlan,
} from "./ton-claim-link.ts";
import { formatGram } from "./ton-claim-sender.ts";
import { checkTgHandle } from "./ton-claim-store.ts";
import type { TonClaimNetwork } from "./ton-address-codec.ts";

const unit = (network: TonClaimNetwork) => (network === "testnet" ? "testnet GRAM" : "GRAM");

export type TgClaimAmountState = "none" | "too-small" | "over-cap" | "ok";

export function tgClaimAmountState(amountNano: bigint | null): TgClaimAmountState {
  if (amountNano === null || amountNano <= 0n) return "none";
  if (amountNano < TON_CLAIM_MIN_AMOUNT_NANO) return "too-small";
  if (amountNano > TON_CLAIM_MAX_AMOUNT_NANO) return "over-cap";
  return "ok";
}

export type TgClaimSenderView = {
  state: TgClaimAmountState;
  /** Denomination stamp text, ghost before a valid pick. */
  denomination: string;
  /** Live math line, null until a valid amount. */
  mathLine: string | null;
  ctaLabel: string;
  ctaEnabled: boolean;
};

export function tgClaimSenderView(amountNano: bigint | null, senderReady: boolean, network: TonClaimNetwork = "mainnet"): TgClaimSenderView {
  const state = tgClaimAmountState(amountNano);
  if (state !== "ok" || amountNano === null) {
    return {
      state,
      denomination: "GRAM",
      mathLine: state === "too-small" ? `Claim links start at 0.1 ${unit(network)}.`
        : state === "over-cap" ? `Over the beta limit — 9.95 ${unit(network)} max they can get.`
        : null,
      ctaLabel: state === "none" ? "Choose an amount" : "Fix the amount",
      ctaEnabled: false,
    };
  }
  const total = amountNano + TON_CLAIM_FEE_RESERVE_NANO + tonClaimFeeNano(amountNano);
  return {
    state,
    denomination: `${formatGram(amountNano)} GRAM`,
    mathLine: `They get ${formatGram(amountNano)} · You send ${formatGram(total)} ${unit(network)} + network fee`,
    ctaLabel: senderReady ? `Review ${formatGram(amountNano)} ${unit(network)}` : "Checking sender…",
    ctaEnabled: senderReady,
  };
}

export type TgClaimReviewView = {
  theyGet: string;
  fee: string;
  reserve: string;
  placed: string;
  /** Placed vs cap, 0–100 for the slim bar. Display only. */
  placedPct: number;
  youSend: string;
};

export function tgClaimReviewView(plan: TonClaimFundingPlan): TgClaimReviewView {
  return {
    theyGet: `${formatGram(plan.amountNano)} GRAM`,
    fee: `+${formatGram(plan.feeNano)}`,
    reserve: `+${formatGram(plan.feeReserveNano)}`,
    placed: formatGram(plan.placedNano),
    placedPct: Math.min(100, Number((plan.placedNano * 100n) / TON_CLAIM_CAP_NANO)),
    youSend: `${formatGram(plan.totalNano)} ${unit(plan.network)} + network fee`,
  };
}

/**
 * Payload-free DM redirect: opens the labelled chat only. The claim link
 * never rides this URL (no ?text=, no fragment). Null for blank/invalid/
 * reserved handles — then there is no Send button at all.
 */
export function tgClaimDmRedirect(handle: string | null, verifiedUsername?: string | null): string | null {
  if (!handle) return null;
  const checked = checkTgHandle(handle, { verifiedUsername });
  if (!checked.ok || !checked.handle) return null;
  return `https://t.me/${checked.handle.slice(1)}`;
}

export type TgClaimCopyState = "idle" | "copied" | "failed";

/**
 * On-button Copy DM feedback. The notice under the sealed card sits below
 * the fold on a phone, so the button itself must say what the tap did —
 * and it stays tappable: every tap re-copies (Joe, 2026-12-18: "Doesn't
 * let me copy again after first one" was invisible feedback, not a lock).
 */
export function tgClaimCopyLabel(state: TgClaimCopyState, confirmed: boolean): string {
  if (!confirmed) return "1 · Copy DM";
  if (state === "copied") return "Copied ✓ — tap to copy again";
  if (state === "failed") return "Copy failed — tap again";
  return "1 · Copy DM";
}

export type TgClaimSealedView = {
  headline: string;
  denomination: string;
  /** WAITING stamp only on confirmed funding — chain presses the seal. */
  stamp: "WAITING" | "PENDING";
  copyEnabled: boolean;
  copyLabel: string;
  sendEnabled: boolean;
  redirect: string | null;
};

export function tgClaimSealedView(args: {
  amountNano: bigint;
  handle: string | null;
  confirmed: boolean;
  copied: boolean;
  copyState?: TgClaimCopyState;
  network?: TonClaimNetwork;
  verifiedUsername?: string | null;
}): TgClaimSealedView {
  const redirect = tgClaimDmRedirect(args.handle, args.verifiedUsername);
  return {
    headline: `${formatGram(args.amountNano)} ${unit(args.network ?? "mainnet")} sealed.`,
    denomination: `${formatGram(args.amountNano)} GRAM`,
    stamp: args.confirmed ? "WAITING" : "PENDING",
    copyEnabled: args.confirmed,
    copyLabel: tgClaimCopyLabel(args.copyState ?? (args.copied ? "copied" : "idle"), args.confirmed),
    // Send unlocks only after a real clipboard success, and only with a
    // valid labelled username to open.
    sendEnabled: args.confirmed && args.copied && redirect !== null,
    redirect,
  };
}

export type TgClaimDispatchStatus = "Pending" | "Waiting" | "Claimed" | "Taken back" | "Check failed" | "Not sent";

/**
 * Dispatch row view: terminal rows (Claimed / Taken back / Not sent) are dead
 * links — no Copy DM again, no Take back. Copying a dead bearer link only
 * confuses (Joe screenshot 2026-12-18: Taken back row still offered Copy).
 */
export function tgClaimDispatchView(
  rec: { funding: "pending" | "confirmed" | "failed"; takenBack: boolean },
  status: TgClaimDispatchStatus | undefined,
  copyState: TgClaimCopyState = "idle",
): { label: TgClaimDispatchStatus; terminal: boolean; showCopy: boolean; showTakeBack: boolean; copyLabel: string } {
  // Stored terminal facts win over any stale refresh status: a refresh that
  // read pre-sweep state must never resurrect Copy/Take back on a dead row.
  const label: TgClaimDispatchStatus = rec.takenBack ? "Taken back"
    : rec.funding === "failed" ? "Not sent"
    : status ?? (rec.funding === "pending" ? "Pending" : "Waiting");
  const terminal = label === "Claimed" || label === "Taken back" || label === "Not sent";
  const live = rec.funding === "confirmed" && !terminal;
  return {
    label,
    terminal,
    showCopy: live,
    showTakeBack: live,
    copyLabel: copyState === "copied" ? "Copied ✓ — tap to copy again"
      : copyState === "failed" ? "Copy failed — tap again" : "Copy DM again",
  };
}
