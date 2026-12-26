// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solomon Pass tiers. Locked with Joe 2026-12-25: Bronze first as a badge
 * record enabled for the earning address — no NFT mint for Bronze (mint
 * rent is Joe-paid per earner), Gold and Diamond are paid-NFT tiers coming
 * soon on a 12-month season. Utility only; monthly caps reset on the 1st
 * (UTC). Beta safety caps are unchanged for every tier — a pass waives
 * fees, it never raises send/swap/claim caps.
 */
export type SolomonPassTier = {
  id: "earned" | "gold" | "diamond";
  name: string;
  price: string;
  perks: string[];
  /** Per-tier art card (Joe's 2026-12-25 art: Tier 1 reads "Bronze badge"). */
  art: string;
  /** Bronze ships first; Gold and Diamond stay coming soon (Joe 2026-12-25). */
  comingSoon: boolean;
};

export const SOLOMON_PASS_SEASON_MONTHS = 12;

export const SOLOMON_PASS_TIERS: SolomonPassTier[] = [
  {
    id: "earned",
    art: "/solomon-pass-tier-earned.svg",
    comingSoon: false,
    name: "Tier 1 · Earned",
    price: "Free — earned, not bought",
    perks: [
      "Bronze Status activates after a mainnet reclaim or swap",
      "Bronze Status by your address — no NFT",
      "1 free burn/reclaim transaction every month (up to 10 accounts, fee cap 0.0005 SOL)",
      "Community events",
    ],
  },
  {
    id: "gold",
    art: "/solomon-pass-tier-gold.svg",
    comingSoon: true,
    name: "Tier 2 · Gold",
    price: "0.25 SOL · 12-month season",
    perks: [
      "0 fees on up to 5 SOL of swaps every month",
      "Fee caps on reclaims and claim links (5 SOL/month each)",
      "Gold badge by your address",
      "Events + Creator Kit",
    ],
  },
  {
    id: "diamond",
    art: "/solomon-pass-tier-diamond.svg",
    comingSoon: true,
    name: "Tier 3 · Diamond",
    price: "1 SOL · 12-month season",
    perks: [
      "Unlimited fee-free reclaims",
      "0 fees on up to 25 SOL a month of swaps and claim links",
      "Diamond badge by your address",
      "VIP events",
    ],
  },
];

export const SOLOMON_PASS_FOOTER =
  "Bronze Status activation is coming soon: after a mainnet reclaim or swap (normal fee applies), it activates for the earning address — no NFT. It includes 1 free burn/reclaim transaction every month, up to 10 accounts, fee waived up to 0.0005 SOL. Gold + Diamond coming soon. Utility only. Not an investment. No profit promised.";
