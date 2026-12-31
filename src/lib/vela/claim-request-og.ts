// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Public request-preview fields. A request is safe to post, so amount, token,
 * optional handle and direct-pay mode may ride the query for unfurlers.
 * Note and recipient address stay fragment-only; bearer claim data never
 * belongs here. Query values are display-only and revalidated whole: the
 * fragment remains authoritative on the payer screen.
 */
import { validateClaimRequest, type ClaimRequest } from "@/lib/vela/claim-request";

export type ClaimRequestCard = Pick<ClaimRequest, "token" | "amount" | "handle"> & { direct: boolean };

const CARD_KEYS = new Set(["v", "card"]);

export function claimRequestCardFromRequest(req: ClaimRequest): ClaimRequestCard {
  return { token: req.token, amount: req.amount, handle: req.handle, direct: Boolean(req.address) };
}

export function encodeClaimRequestCard(card: ClaimRequestCard): string {
  return [card.token.toLowerCase(), card.amount.replace(".", "_"), card.handle ? card.handle.slice(1) : "-", card.direct ? "direct" : "seal"].join(".");
}

/** Parse an OG query. One encoded card field avoids router JSON number parsing. */
export function parseClaimRequestCard(search: string | URLSearchParams): ClaimRequestCard | null {
  const params = typeof search === "string" ? new URLSearchParams(search.replace(/^\?/, "")) : search;
  for (const key of params.keys()) if (!CARD_KEYS.has(key) || params.getAll(key).length !== 1) return null;
  if (params.get("v") !== "1") return null;
  const parts = (params.get("card") ?? "").split(".");
  if (parts.length !== 4) return null;
  const [tokenRaw, amountRaw, handleRaw, mode] = parts;
  if (mode !== "direct" && mode !== "seal") return null;
  const req = validateClaimRequest({
    token: tokenRaw?.toUpperCase(),
    amount: amountRaw?.replace("_", "."),
    handle: handleRaw === "-" ? null : handleRaw,
    address: mode === "direct" ? "11111111111111111111111111111112" : null,
  });
  if (!req || (req.token === "USDC" && Number(req.amount) > 100)) return null;
  const amount = req.amount.includes(".") ? req.amount.replace(/0+$/, "").replace(/\.$/, "") : req.amount;
  return { token: req.token, amount, handle: req.handle, direct: mode === "direct" };
}

export function claimRequestOgPath(card: ClaimRequestCard): string {
  return `/api/claim-request/og?v=1&card=${encodeClaimRequestCard(card)}`;
}

export function claimRequestCardTitle(card: ClaimRequestCard): string {
  return `Request ${card.amount} ${card.token}${card.handle ? ` — ${card.handle}` : ""} · SolPortal`;
}

export function claimRequestCardDescription(card: ClaimRequestCard): string {
  const who = card.handle ? ` ${card.handle}` : "";
  return card.direct
    ? `Tap to pay${who} ${card.amount} ${card.token} directly. Check the handle and amount before paying. Beta cap 0.5 SOL.`
    : `Seal ${card.amount} ${card.token} in a claim link and DM it back${who ? ` to${who}` : ""}. Check the handle and amount before paying. Beta cap 0.5 SOL.`;
}

export function claimRequestCardAlt(card: ClaimRequestCard): string {
  return `Solomon the SolPortal mail carrier beside the words Request ${card.amount} ${card.token}. ${card.direct ? "Tap to pay directly." : "Seal it in a claim link and DM it back."}`;
}
