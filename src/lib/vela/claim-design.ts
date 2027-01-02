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
  return token === "PUMP"
    ? [
        { label: "100 PUMP", value: "100" },
        { label: "500 PUMP", value: "500" },
        { label: "1,000 PUMP", value: "1000" },
        { label: "5,000 PUMP", value: "5000" },
      ]
    : token === "BONK"
    ? [
        { label: "10,000 BONK", value: "10000" },
        { label: "50,000 BONK", value: "50000" },
        { label: "100,000 BONK", value: "100000" },
        { label: "500,000 BONK", value: "500000" },
      ]
    : token === "USDC"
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
export const CLAIM_OG_PATH = "/api/claim/og?v=5";
/** Sender-page preview only; the receiver keeps CLAIM_OG_PATH above. */
export const CLAIM_LINKS_OG_PATH = "/api/claim-links/og?v=3";
/** Generic ETH envelope preview (#576); zero input, so nothing personal can ride it. */
export const ETH_CLAIM_LINKS_OG_PATH = "/api/claim-eth/og?v=2";
/** Generic BNB envelope preview (PR2); zero input, so nothing personal can ride it. */
export const BNB_CLAIM_LINKS_OG_PATH = "/api/claim-bnb/og?v=1";
/** Generic BTC envelope preview (PR2); zero input, so nothing personal can ride it. */
export const BTC_CLAIM_LINKS_OG_PATH = "/api/claim-btc/og?v=1";

export type ClaimLinksChain = "solana" | "ethereum" | "bnb" | "btc";

/**
 * Public routing only: the allowlisted deep-link chain values.
 * Anything else — unknown chain, wrong case, array/object/oversize
 * router values — is dropped and falls back to the plain SOL page;
 * the raw value is never reflected into meta or the page.
 */
export function claimLinksChainFromSearch(search: Record<string, unknown>): "eth" | "bnb" | "btc" | undefined {
  return search.chain === "eth" || search.chain === "bnb" || search.chain === "btc" ? search.chain : undefined;
}

/**
 * Which sender tab a visit opens on. An explicit chain=eth/bnb/btc
 * deep link wins; otherwise the in-app coin-detail door token
 * decides (ETH/BNB/BTC doors open their tab, everything else
 * Solana, exactly as before).
 */
export function claimLinksInitialChain(chain: "eth" | "bnb" | "btc" | undefined, claimLinkToken: string | null | undefined): ClaimLinksChain {
  if (chain === "eth") return "ethereum";
  if (chain === "bnb") return "bnb";
  if (chain === "btc") return "btc";
  return claimLinkToken === "ETH" ? "ethereum" : claimLinkToken === "BNB" ? "bnb" : claimLinkToken === "BTC" ? "btc" : "solana";
}

export type ClaimLinksHead = { title: string; description: string; imagePath: string; alt: string; ogUrlSuffix: string };

const SOL_HEAD: ClaimLinksHead = {
  title: "Send SOL by DM · SolPortal",
  description:
    "Seal SOL in a link, DM it privately, they open it, make or connect a wallet, and claim. Anyone with the link can claim it, so private DM only. Beta cap 0.5 SOL.",
  imagePath: CLAIM_LINKS_OG_PATH,
  alt: "Solomon the SolPortal mail carrier beside the words Send SOL by DM. Seal it in a private link; they claim it into their wallet.",
  ogUrlSuffix: "",
};

const ETH_HEAD: ClaimLinksHead = {
  title: "Seal ETH in a link · SolPortal",
  description:
    "Seal ETH in a link, DM it privately, they claim it to their Ethereum address. Anyone with the link can claim it, so private DM only. Beta cap 0.04 ETH and 0.5 SOL of value, 0.5% fee on top.",
  imagePath: ETH_CLAIM_LINKS_OG_PATH,
  alt: "Black envelope with a gold ETH stamp and wax seal. Seal ETH in a private link; they claim it into their Ethereum wallet.",
  ogUrlSuffix: "?chain=eth&v=4",
};

const BNB_HEAD: ClaimLinksHead = {
  title: "Seal BNB in a link · SolPortal",
  description:
    "Seal BNB in a link, DM it privately, they claim it to their BNB Chain address. Anyone with the link can claim it, so private DM only. Beta cap 0.2 BNB and 0.5 SOL of value, 0.5% fee on top.",
  imagePath: BNB_CLAIM_LINKS_OG_PATH,
  alt: "Black envelope with a gold BNB stamp and wax seal. Seal BNB in a private link; they claim it into their BNB Chain wallet.",
  ogUrlSuffix: "?chain=bnb&v=4",
};

const BTC_HEAD: ClaimLinksHead = {
  title: "Seal BTC in a link · SolPortal",
  description:
    "Seal BTC in a link, DM it privately, they claim it to their Bitcoin address. Anyone with the link can claim it, so private DM only. Beta cap 0.002 BTC and 0.5 SOL of value, no SolPortal fee.",
  imagePath: BTC_CLAIM_LINKS_OG_PATH,
  alt: "Black envelope with a gold BTC stamp and wax seal. Seal BTC in a private link; they claim it into their Bitcoin wallet.",
  ogUrlSuffix: "?chain=btc&v=4",
};

const REQUEST_HEAD: ClaimLinksHead = {
  title: "Open request — pay by DM · SolPortal",
  description:
    "Someone asked for SOL. Seal it in a claim link and DM it back — no address needed. Anyone can pay an open request. Beta cap 0.5 SOL.",
  imagePath: CLAIM_LINKS_OG_PATH,
  alt: SOL_HEAD.alt,
  ogUrlSuffix: "?v=5&request=1",
};

/**
 * Sender-page share head. Precedence: a parsed public request card
 * first, then a bare open request, then the chain=eth/bnb/btc deep link, then
 * the plain SOL card byte-identical to before. The request card's own
 * fields are built by claim-request-og; this only decides the rest.
 */
export function claimLinksHead(input: { request: boolean; hasCard: boolean; chain: "eth" | "bnb" | "btc" | undefined }): ClaimLinksHead | null {
  if (input.hasCard) return null;
  if (input.request) return REQUEST_HEAD;
  return input.chain === "eth" ? ETH_HEAD : input.chain === "bnb" ? BNB_HEAD : input.chain === "btc" ? BTC_HEAD : SOL_HEAD;
}
