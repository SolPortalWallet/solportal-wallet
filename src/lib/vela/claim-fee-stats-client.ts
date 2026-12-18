// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Fire-and-forget claim-fee stats post after a split claim link confirms.
 * The server verifies the split on-chain before recording anything, so this
 * post carries no trust: ref, token, the partner's raw share and the funding
 * signature only — never the sender address, never the claim secret. A failed
 * post loses a stats row and nothing else; it never blocks or unseals a link.
 */
import type { FundPlan } from "@/lib/vela/claim-link";

export function claimFeePostBody(plan: FundPlan, signature: string): { ref: string; token: FundPlan["token"]; partnerFeeRaw: string; signature: string } | null {
  if (!plan.partner || !signature || plan.network !== "mainnet") return null;
  return { ref: plan.partner.ref, token: plan.token, partnerFeeRaw: plan.partner.partnerFeeRaw.toString(), signature };
}

export async function postClaimFeeStats(
  plan: FundPlan,
  signature: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const body = claimFeePostBody(plan, signature);
  if (!body) return;
  try {
    await fetchFn("/api/partner/claim-fee", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    });
  } catch {
    /* stats only; the sealed link is already confirmed */
  }
}
