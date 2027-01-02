// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * What a game/channel partner sees about their own referrals (bot /partner and the /partner page).
 * Built from the same per-ref monthly totals as /api/xchain/admin, cut down to one ref and to counts and
 * USD sums: never other partners, wallet addresses, txids or owner tokens.
 *
 * Earnings shown = the partner's own Sub-Partner Fee (Instaswap X-Sub-Affiliate-Id) on completed swaps,
 * estimated from the quote at swap creation. SolPortal's own fee is not part of it.
 */
import { summarizeMonth, type SwapRecord } from "@/lib/vela/xchain";
import { claimFeesFor, formatRawAmount, type ClaimFeeRecord, type MonthClaimFees } from "@/lib/vela/claim-fee-aggregate";

export const BOT_LINK = "https://t.me/SolPortalWalletbot";
export const APP_LINK = "https://app.solportalwallet.com";

export type MonthStats = {
  month: string;
  swapsStarted: number;
  swapsCompleted: number;
  volumeUsd: number;
  earningsUsd: number;
  /** Claim-link fee split earnings, verified on-chain (claim-fee-stats.ts). */
  claimFees: MonthClaimFees;
};

export type PartnerStats = {
  ref: string;
  links: { telegram: string; web: string };
  thisMonth: MonthStats;
  lastMonth: MonthStats;
};

export function partnerLinks(ref: string): PartnerStats["links"] {
  const c = encodeURIComponent(ref);
  return { telegram: `${BOT_LINK}?start=${c}`, web: `${APP_LINK}/?ref=${c}` };
}

/** One ref's numbers for one month. Records for other refs are ignored. */
export function monthStatsFor(ref: string, month: string, records: SwapRecord[], claimFeeRecords: ClaimFeeRecord[] = []): MonthStats {
  const own = records.filter((r) => r.ref === ref);
  const t = summarizeMonth(own).refs.find((x) => x.ref === ref);
  return {
    month,
    swapsStarted: t?.swaps ?? 0,
    swapsCompleted: t?.completedSwaps ?? 0,
    volumeUsd: t?.completedVolumeUsd ?? 0,
    earningsUsd: t?.subFeeUsd ?? 0,
    claimFees: claimFeesFor(ref, month, claimFeeRecords),
  };
}

/** "0.00125 SOL + 0.5 USDC" — only the tokens actually earned; "0" when none. */
export function claimFeesLabel(m: MonthStats): string {
  const parts: string[] = [];
  if (BigInt(m.claimFees.solRaw) > 0n) parts.push(`${formatRawAmount(BigInt(m.claimFees.solRaw), 9)} SOL`);
  if (BigInt(m.claimFees.usdcRaw) > 0n) parts.push(`${formatRawAmount(BigInt(m.claimFees.usdcRaw), 6)} USDC`);
  if (BigInt(m.claimFees.bonkRaw) > 0n) parts.push(`${formatRawAmount(BigInt(m.claimFees.bonkRaw), 5)} BONK`);
  if (BigInt(m.claimFees.pumpRaw ?? "0") > 0n) parts.push(`${formatRawAmount(BigInt(m.claimFees.pumpRaw), 6)} PUMP`);
  return parts.length ? parts.join(" + ") : "0";
}

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function monthName(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

function block(label: string, m: MonthStats): string {
  return [
    `${label} (${monthName(m.month)}):`,
    `• Swaps started: ${m.swapsStarted}`,
    `• Swaps completed: ${m.swapsCompleted}`,
    `• Volume (completed): ${usd(m.volumeUsd)}`,
    `• Est. earnings: ${usd(m.earningsUsd)}`,
    `• Claim fees earned: ${claimFeesLabel(m)} (${m.claimFees.claims} claim link${m.claimFees.claims === 1 ? "" : "s"})`,
  ].join("\n");
}

/** Plain-text bot reply (no parse_mode, so nothing needs escaping). */
export function partnerMessage(s: PartnerStats): string {
  return [
    `SolPortal partner: ${s.ref}`,
    "",
    "Your SOL → GRAM links:",
    s.links.telegram,
    s.links.web,
    "",
    block("This month", s.thisMonth),
    "",
    block("Last month", s.lastMonth),
    "",
    "Months are UTC. Earnings are your Sub-Partner Fee on completed swaps, estimated from quotes; Instaswap's Partners Dashboard is final. Claim fees are paid to your wallet in the claim transaction itself.",
  ].join("\n");
}

export const NOT_A_PARTNER_TEXT = "This Telegram account isn't set up as a SolPortal partner. Message @solportalwallet if you'd like a partner link.";
