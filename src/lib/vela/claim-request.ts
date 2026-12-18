// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Request links, pure half: "ask for SOL, they seal it, DM it back."
 *
 * A request link carries ONLY amount/token/optional note/@handle, encoded in
 * the URL fragment so it never reaches a server. No secret, no wallet
 * address, no tracking. It proves nothing about who made it — anyone can
 * craft one naming any handle — so the payer screen must say check the
 * handle. Paying = sealing a normal claim link (same cap, same 0.5% fee)
 * and DM-ing it back manually; nothing auto-sends, and the requester is
 * paid only when that claim link reaches them and they claim it.
 *
 * Decoding is adversarial: over-cap, negative/NaN/huge amounts, malformed
 * handles and link-bearing notes are rejected whole, never trimmed into
 * something plausible. USDC cap equivalence stays with checkClaimAmount
 * (live SOL price) at seal time; SOL is capped here in lamports.
 */
import { CLAIM_CAP_LAMPORTS, SWEEP_FEE_RESERVE_LAMPORTS, parseAmountRaw, tokenDecimals, type ClaimToken } from "@/lib/vela/claim-link";
import { parseXHandle } from "@/lib/vela/claim-x-handle";

export const CLAIM_REQUEST_NOTE_MAX = 80;

export type ClaimRequest = {
  token: ClaimToken;
  /** Canonical decimal string, e.g. "0.1". */
  amount: string;
  handle: string | null;
  note: string | null;
};

const AMOUNT_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
/** Notes are plain words for a human. Anything link-shaped is phishing surface. */
const NOTE_LINK_RE = /(?:[/\\@]|\b[a-z0-9-]+\.[a-z]{2,}\b|\bdot\s+(?:com|net|org|io|xyz|app|link|gg|me|co)\b)/i;

export function cleanRequestNote(input: string | null | undefined): string | null | "invalid" {
  const raw = [...(input ?? "")].map((c) => { const n = c.charCodeAt(0); return n < 32 || n === 127 || (n >= 0x200b && n <= 0x200f) || (n >= 0x202a && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069) || n === 0xfeff ? " " : c; }).join("").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  if (raw.length > CLAIM_REQUEST_NOTE_MAX || NOTE_LINK_RE.test(raw)) return "invalid";
  return raw;
}

/** Validates raw fields into a request, or null. Used for both building and decoding. */
export function validateClaimRequest(input: {
  token: string | null | undefined;
  amount: string | null | undefined;
  handle?: string | null;
  note?: string | null;
}): ClaimRequest | null {
  const token = input.token === "SOL" || input.token === "USDC" ? input.token : null;
  if (!token) return null;
  const amount = (input.amount ?? "").trim();
  if (!AMOUNT_RE.test(amount) || amount.length > 20) return null;
  const raw = parseAmountRaw(amount, tokenDecimals(token));
  if (raw === null || raw <= 0n) return null;
  if (token === "SOL" && raw + BigInt(SWEEP_FEE_RESERVE_LAMPORTS) > BigInt(CLAIM_CAP_LAMPORTS)) return null;
  // USDC hard ceiling so a request is never absurd; exact cap is seal-time at live price.
  if (token === "USDC" && raw > 10_000_000_000n) return null;
  const handleParsed = parseXHandle(input.handle ?? "");
  if (handleParsed.kind === "invalid") return null;
  const note = cleanRequestNote(input.note);
  if (note === "invalid") return null;
  return { token, amount, handle: handleParsed.kind === "ok" ? handleParsed.handle : null, note };
}

/** Shareable request link. Amount/handle/note stay fragment-only; the generic
 * ?v=4&request=1 marker only busts X's stale bare-URL cache and picks the
 * request OG title — it carries no request data. */
export function buildClaimRequestUrl(req: ClaimRequest, origin = "https://app.solportalwallet.com"): string {
  const params = new URLSearchParams({ token: req.token, amount: req.amount });
  if (req.handle) params.set("handle", req.handle.slice(1));
  if (req.note) params.set("note", req.note);
  return `${origin}/claim-links?v=4&request=1#request&${params.toString()}`;
}

export type ClaimRequestDecode = { kind: "none" } | { kind: "ok"; request: ClaimRequest } | { kind: "invalid" };

/** Parses a location.hash. Non-request hashes are "none"; bad requests are "invalid", never guessed. */
export function decodeClaimRequestHash(hash: string | null | undefined): ClaimRequestDecode {
  const raw = (hash ?? "").replace(/^#/, "");
  if (!raw.startsWith("request")) return { kind: "none" };
  if (raw !== "request" && !raw.startsWith("request&")) return { kind: "none" };
  const params = new URLSearchParams(raw.slice("request".length).replace(/^&/, ""));
  // Duplicate keys are a smuggling smell: reject rather than pick one.
  for (const key of ["token", "amount", "handle", "note"]) {
    if (params.getAll(key).length > 1) return { kind: "invalid" };
  }
  const request = validateClaimRequest({
    token: params.get("token"),
    amount: params.get("amount"),
    handle: params.get("handle"),
    note: params.get("note"),
  });
  return request ? { kind: "ok", request } : { kind: "invalid" };
}

/** Copy-ready DM/post text for sharing a request. The request link itself is safe to post. */
export function claimRequestMessage(req: ClaimRequest, url: string): string {
  const who = req.handle ? ` ${req.handle}` : "";
  const note = req.note ? ` — ${req.note}` : "";
  return `Request${who}: ${req.amount} ${req.token}${note}. Seal it in a claim link and DM it back, no address needed 📩 ${url}`;
}
