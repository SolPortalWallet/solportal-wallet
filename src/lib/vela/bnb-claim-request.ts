// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BNB request links, pure half: "ask for BNB, they seal it, DM it back"
 * or opt-in direct pay to a public BNB Chain address. No secret. Amount,
 * handle and mode ride the query for the OG card; note and direct-pay
 * address stay fragment-only and the fragment is authoritative.
 * Distinct #request-bnb prefix: Solana and Ethereum decoders refuse each
 * other's links (cross-chain confusion = wrong-network payment).
 * Amount hard-bounded 0.001-0.2 BNB here; exact SOL-value caps are
 * enforced at payer seal/pay time with fresh price by the existing
 * capped intents (seal 0.5 SOL-equiv, direct 1 SOL-equiv). Address is
 * shape-checked here; mixed-case EIP-55 checksum is verified in the
 * keystore signer before any direct-pay signature.
 */
import { cleanRequestNote } from "@/lib/vela/claim-request";
import { parseXHandle } from "@/lib/vela/claim-x-handle";
import { parseRequestReference } from "@/lib/vela/request-reference";
// Local decimal parse/format: importing eth-send would pull keystore
// signer rules into the shell chunk (key-bundle guard).
function parseBnbWei(value: string): bigint | null {
  const v = value.trim();
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  const [whole, frac = ""] = v.split(".");
  if (frac.length > 18) return null;
  return BigInt(whole!) * 10n ** 18n + BigInt(frac.padEnd(18, "0") || "0");
}
function formatBnbWei(wei: bigint): string {
  const base = 10n ** 18n;
  const frac = (wei % base).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? `${wei / base}.${frac}` : (wei / base).toString();
}

export const BNB_REQUEST_MIN_WEI = 1_000_000_000_000_000n; // 0.001 BNB
export const BNB_REQUEST_MAX_WEI = 200_000_000_000_000_000n; // 0.2 BNB

/**
 * A direct-pay review confirms exactly once. Once its signer attempt has
 * started (reviewSpent) the same review can never confirm again — the
 * signer intent is used, so a pay-again must go through a fresh review
 * with a fresh intent instead of writing a second receipt that the
 * signer then refuses.
 */
export function directReviewConfirmable(input: {
  busy: string | null;
  ambiguousHash: string | null;
  reviewSpent: boolean;
}): boolean {
  return input.busy !== "direct-send" && input.ambiguousHash === null && !input.reviewSpent;
}

export type BnbClaimRequest = {
  amount: string;
  handle: string | null;
  note: string | null;
  address: string | null;
  /**
   * Reconciliation reference (fragment-only, SP-BNB-…), minted on first
   * share/copy/post. Null on old links. Never a secret or payment
   * authority — anyone holding the link can see it. Paired with
   * expiresAt; one without the other refuses whole.
   */
  reference: string | null;
  /** Soft expiry (unix ms): after it the payer screen asks for an extra confirm. Null on old links. */
  expiresAt: number | null;
};

export function cleanBnbRequestAddress(input: string | null | undefined): string | null | "invalid" {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) return "invalid";
  if (BigInt(raw) < 256n) return "invalid"; // zero + precompiles, signer refuses too
  return raw;
}

export function validateBnbClaimRequest(input: {
  amount: string | null | undefined;
  handle?: string | null;
  note?: string | null;
  address?: string | null;
  reference?: string | null;
  expiresAt?: number | null;
  nowMs?: number;
}): BnbClaimRequest | null {
  const wei = parseBnbWei((input.amount ?? "").trim());
  if (wei === null || wei < BNB_REQUEST_MIN_WEI || wei > BNB_REQUEST_MAX_WEI) return null;
  const handleParsed = parseXHandle(input.handle ?? "");
  if (handleParsed.kind === "invalid") return null;
  const note = cleanRequestNote(input.note);
  if (note === "invalid") return null;
  const address = cleanBnbRequestAddress(input.address);
  if (address === "invalid") return null;
  // Reference + expiry ride together or not at all: a stripped reference
  // is a tampered link, never a silent downgrade to an old request. The
  // asset tag must be BNB — a SOL/USDC/ETH reference here refuses whole,
  // even though BNB Chain addresses look like Ethereum ones.
  const reference = input.reference ?? null;
  const expiresAt = input.expiresAt ?? null;
  if ((reference === null) !== (expiresAt === null)) return null;
  if (reference !== null) {
    if (!parseRequestReference(reference, "BNB")) return null;
    const now = input.nowMs ?? Date.now();
    if (!Number.isInteger(expiresAt) || expiresAt! < Date.UTC(2020, 0, 1) || expiresAt! > now + 366 * 86_400_000) return null;
  }
  return {
    amount: formatBnbWei(wei),
    handle: handleParsed.kind === "ok" ? handleParsed.handle : null,
    note,
    address,
    reference,
    expiresAt,
  };
}

export function buildBnbClaimRequestUrl(req: BnbClaimRequest, origin = "https://app.solportalwallet.com"): string {
  // Fail closed: an unpaired or wrong-asset reference must never silently
  // drop to an old no-reference link the payer believes is reconciled.
  if ((req.reference === null) !== (req.expiresAt === null) ||
      (req.reference !== null && (!parseRequestReference(req.reference, "BNB") || !Number.isInteger(req.expiresAt)))) {
    throw new Error("This request reference could not be shared. Nothing was shared — make the request again.");
  }
  const params = new URLSearchParams({ amount: req.amount });
  if (req.handle) params.set("handle", req.handle.slice(1));
  if (req.note) params.set("note", req.note);
  if (req.address) params.set("to", req.address);
  // Reference + expiry are fragment-only: never the query, card, or OG path.
  if (req.reference && req.expiresAt) {
    params.set("ref", req.reference);
    params.set("exp", String(Math.floor(req.expiresAt / 1000)));
  }
  const card = ["bnb", req.amount.replace(".", "_"), req.handle ? req.handle.slice(1) : "-", req.address ? "direct" : "seal"].join(".");
  const query = new URLSearchParams({ v: "5", request: "1", card });
  return `${origin}/claim-links?${query.toString()}#request-bnb&${params.toString()}`;
}

export type BnbClaimRequestDecode = { kind: "none" } | { kind: "ok"; request: BnbClaimRequest } | { kind: "invalid" };

export function decodeBnbClaimRequestHash(hash: string | null | undefined): BnbClaimRequestDecode {
  const raw = (hash ?? "").replace(/^#/, "");
  if (!raw.startsWith("request-bnb")) return { kind: "none" };
  if (raw !== "request-bnb" && !raw.startsWith("request-bnb&")) return { kind: "none" };
  if (raw.length > 2000) return { kind: "invalid" };
  const params = new URLSearchParams(raw.slice("request-bnb".length).replace(/^&/, ""));
  for (const key of params.keys()) {
    if (!["amount", "handle", "note", "to", "ref", "exp"].includes(key) || params.getAll(key).length > 1)
      return { kind: "invalid" };
  }
  const expRaw = params.get("exp");
  const expSeconds = expRaw === null ? null : /^\d{1,12}$/.test(expRaw) ? Number(expRaw) : Number.NaN;
  const request = validateBnbClaimRequest({
    amount: params.get("amount"),
    handle: params.get("handle"),
    note: params.get("note"),
    address: params.get("to"),
    reference: params.get("ref"),
    expiresAt: expSeconds === null ? null : expSeconds * 1000,
  });
  return request ? { kind: "ok", request } : { kind: "invalid" };
}

export function bnbClaimRequestMessage(req: BnbClaimRequest, url: string): string {
  const who = req.handle ? ` ${req.handle}` : "";
  const note = req.note ? ` — ${req.note}` : "";
  if (req.address) return `SolPortal request${who}: ${req.amount} BNB on BNB Chain${note}. Tap to pay me directly 📩 ${url}`;
  return `SolPortal request${who}: ${req.amount} BNB on BNB Chain${note}. Seal it in a claim link and DM it back, no address needed 📩 ${url}`;
}

export function bnbClaimRequestPostOnXUrl(req: BnbClaimRequest, url: string): string {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("Not a request link."); }
  if (
    parsed.origin !== "https://app.solportalwallet.com" ||
    parsed.pathname !== "/claim-links" ||
    parsed.searchParams.get("v") !== "5" ||
    parsed.searchParams.get("request") !== "1" ||
    !(parsed.searchParams.get("card") ?? "").startsWith("bnb.") ||
    !parsed.hash.startsWith("#request-bnb&")
  ) throw new Error("Not a request link.");
  // The link being posted must decode to exactly this request — reference
  // included — so a swapped fragment can never ride a public post.
  const decoded = decodeBnbClaimRequestHash(parsed.hash);
  if (decoded.kind !== "ok" || JSON.stringify(decoded.request) !== JSON.stringify(req))
    throw new Error("Not a request link.");
  return `https://x.com/intent/post?text=${encodeURIComponent(bnbClaimRequestMessage(req, url))}`;
}
