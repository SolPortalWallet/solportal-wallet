// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim-link design, pure half: amount presets and saved-row age.
 *
 * A preset only fills the existing amount field. It carries no price, no cap
 * decision and no balance knowledge, so every existing checkClaimAmount,
 * fresh-price, balance and simulation check still runs unchanged.
 * Row age is a local reminder only — claim links have no expiry and no
 * auto-return, and nothing here may be worded as either.
 */
import type { ClaimToken } from "@/lib/vela/claim-link";

export type ClaimPreset = { label: string; value: string };

export function claimPresets(token: ClaimToken): readonly ClaimPreset[] {
  return token === "USDC"
    ? [
        { label: "$1", value: "1" },
        { label: "$5", value: "5" },
        { label: "$10", value: "10" },
        { label: "$25", value: "25" },
      ]
    : [
        { label: "0.01 SOL", value: "0.01" },
        { label: "0.05 SOL", value: "0.05" },
        { label: "0.1 SOL", value: "0.1" },
        { label: "0.25 SOL", value: "0.25" },
      ];
}

const DAY_MS = 86_400_000;
/** Unclaimed this long earns a local take-back reminder. A reminder, never an expiry. */
export const CLAIM_REMINDER_DAYS = 3;

export function claimAgeDays(createdAt: number, now: number): number {
  if (!Number.isFinite(createdAt) || !Number.isFinite(now)) return 0;
  return Math.max(0, Math.floor((now - createdAt) / DAY_MS));
}

export function claimRowAge(createdAt: number, now: number): string {
  if (!Number.isFinite(createdAt) || !Number.isFinite(now) || now <= createdAt) return "made just now";
  const minutes = Math.floor((now - createdAt) / 60_000);
  if (minutes < 1) return "made just now";
  if (minutes < 60) return `made ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `made ${hours}h ago`;
  const days = claimAgeDays(createdAt, now);
  if (days === 1) return "made yesterday";
  return `made ${days} days ago`;
}

/**
 * Fixed copy-message template. Built only inside the copy tap and handed
 * straight to the sensitive clipboard path — never rendered, toasted or shared.
 */
export function claimCopyMessage(amount: string, token: ClaimToken, url: string): string {
  return `I sent you ${amount} ${token} on SolPortal 🧧 Claim it here — anyone with this link can claim it, so don't forward it: ${url}`;
}

/** Only a link the chain still shows unclaimed gets the reminder. */
export function claimTakeBackReminder(createdAt: number, now: number, unclaimed: boolean): string | null {
  return unclaimed && claimAgeDays(createdAt, now) >= CLAIM_REMINDER_DAYS ? "Still waiting — take it back?" : null;
}

/** Same generic preview for every claim link. No amount, sender, handle or secret can ride it. */
export const CLAIM_OG_PATH = "/api/claim/og?v=4";
/** Sender-page preview only; the receiver keeps CLAIM_OG_PATH above. */
export const CLAIM_LINKS_OG_PATH = "/api/claim-links/og?v=1";
