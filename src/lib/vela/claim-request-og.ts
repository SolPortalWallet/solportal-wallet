// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Public request-preview fields. A request is safe to post, so amount, token,
 * optional handle and direct-pay mode may ride the query for unfurlers.
 * Note and recipient address stay fragment-only; bearer claim data never
 * belongs here. Query values are display-only and revalidated whole: the
 * fragment remains authoritative on the payer screen.
 */
import { validateClaimRequest, type ClaimRequest } from "@/lib/vela/claim-request";
import { validateEthClaimRequest, type EthClaimRequest } from "@/lib/vela/eth-claim-request";
import { validateBnbClaimRequest, type BnbClaimRequest } from "@/lib/vela/bnb-claim-request";
import { validateBtcClaimRequest, type BtcClaimRequest } from "@/lib/vela/btc-claim-request";

export type ClaimRequestCard = { token: "SOL" | "USDC" | "ETH" | "BNB" | "BTC" | "BONK" | "PUMP"; amount: string; handle: string | null; direct: boolean };

const CARD_KEYS = new Set(["v", "card"]);

export function claimRequestCardFromRequest(req: ClaimRequest): ClaimRequestCard {
  return { token: req.token, amount: req.amount, handle: req.handle, direct: Boolean(req.address) };
}

export function ethClaimRequestCardFromRequest(req: EthClaimRequest): ClaimRequestCard {
  return { token: "ETH", amount: req.amount, handle: req.handle, direct: Boolean(req.address) };
}

export function bnbClaimRequestCardFromRequest(req: BnbClaimRequest): ClaimRequestCard {
  return { token: "BNB", amount: req.amount, handle: req.handle, direct: Boolean(req.address) };
}

export function btcClaimRequestCardFromRequest(req: BtcClaimRequest): ClaimRequestCard {
  return { token: "BTC", amount: req.amount, handle: req.handle, direct: Boolean(req.address) };
}

export function encodeClaimRequestCard(card: ClaimRequestCard): string {
  return [card.token.toLowerCase(), card.amount.replace(".", "_"), card.handle ? card.handle.slice(1) : "-", card.direct ? "direct" : "seal"].join(".");
}

/** Parse an OG query. One encoded card field avoids router JSON number parsing. */
export function parseClaimRequestCard(search: string | URLSearchParams): ClaimRequestCard | null {
  const params = typeof search === "string" ? new URLSearchParams(search.replace(/^\?/, "")) : search;
  for (const key of params.keys()) if (!CARD_KEYS.has(key) || params.getAll(key).length !== 1) return null;
  // v2 = ETH stamp-envelope art cache-bust; v1 links already shared keep
  // parsing and serve current art on cache miss (v1 never guarantees old art).
  if (params.get("v") !== "1" && params.get("v") !== "2") return null;
  const parts = (params.get("card") ?? "").split(".");
  if (parts.length !== 4) return null;
  const [tokenRaw, amountRaw, handleRaw, mode] = parts;
  if (mode !== "direct" && mode !== "seal") return null;
  if (tokenRaw === "btc") {
    const btc = validateBtcClaimRequest({
      amount: amountRaw?.replace("_", "."),
      handle: handleRaw === "-" ? null : handleRaw,
      address: mode === "direct" ? "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" : null,
    });
    return btc ? { token: "BTC", amount: btc.amount, handle: btc.handle, direct: mode === "direct" } : null;
  }
  if (tokenRaw === "bnb") {
    const bnb = validateBnbClaimRequest({
      amount: amountRaw?.replace("_", "."),
      handle: handleRaw === "-" ? null : handleRaw,
      address: mode === "direct" ? "0x0000000000000000000000000000000000000100" : null,
    });
    return bnb ? { token: "BNB", amount: bnb.amount, handle: bnb.handle, direct: mode === "direct" } : null;
  }
  if (tokenRaw === "eth") {
    const eth = validateEthClaimRequest({
      amount: amountRaw?.replace("_", "."),
      handle: handleRaw === "-" ? null : handleRaw,
      address: mode === "direct" ? "0x0000000000000000000000000000000000000100" : null,
    });
    return eth ? { token: "ETH", amount: eth.amount, handle: eth.handle, direct: mode === "direct" } : null;
  }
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
  return `/api/claim-request/og?v=2&card=${encodeClaimRequestCard(card)}`;
}

export function claimRequestCardTitle(card: ClaimRequestCard): string {
  return `Request ${card.amount} ${card.token}${card.handle ? ` — ${card.handle}` : ""} · SolPortal`;
}

export function claimRequestCardDescription(card: ClaimRequestCard): string {
  const who = card.handle ? ` ${card.handle}` : "";
  const cap = card.token === "ETH"
    ? (card.direct ? "Beta cap 0.04 ETH and 1 SOL of value." : "Beta cap 0.04 ETH and 0.5 SOL of value.")
    : card.token === "BNB"
      ? (card.direct ? "Beta cap 0.2 BNB and 1 SOL of value." : "Beta cap 0.2 BNB and 0.5 SOL of value.")
      : card.token === "BTC"
        ? (card.direct ? "Beta cap 0.002 BTC and 1 SOL of value." : "Beta cap 0.002 BTC and 0.5 SOL of value.")
        : card.token === "BONK"
          ? "Beta cap 1,500,000 BONK and 0.5 SOL of value."
          : card.token === "PUMP"
            ? "Beta cap 7,500 PUMP and 0.5 SOL of value."
            : "Beta cap 0.5 SOL.";
  const network = card.token === "ETH" ? " on Ethereum" : card.token === "BNB" ? " on BNB Chain" : card.token === "BTC" ? " on Bitcoin" : "";
  return card.direct
    ? `Tap to pay${who} ${card.amount} ${card.token}${network} directly. Check the handle and amount before paying. ${cap}`
    : `Seal ${card.amount} ${card.token}${network} in a claim link and DM it back${who ? ` to${who}` : ""}. Check the handle and amount before paying. ${cap}`;
}

export function claimRequestCardAlt(card: ClaimRequestCard): string {
  return `${card.token === "ETH" ? "Black envelope with a gold ETH stamp" : card.token === "BNB" ? "Black envelope with a gold BNB stamp" : card.token === "BTC" ? "Black envelope with a gold BTC stamp" : "Solomon the SolPortal mail carrier"} beside the words Request ${card.amount} ${card.token}. ${card.direct ? "Tap to pay directly." : "Seal it in a claim link and DM it back."}`;
}
