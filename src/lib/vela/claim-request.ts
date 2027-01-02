// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Request links, pure half: "ask for SOL, they seal it, DM it back."
 *
 * A request link carries ONLY amount/token/optional note/@handle and an opt-in direct-pay address, encoded in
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
import { BONK_CLAIM_UNIT_CEILING_RAW, CLAIM_CAP_LAMPORTS, PUMP_CLAIM_UNIT_CEILING_RAW, SWEEP_FEE_RESERVE_LAMPORTS, parseAmountRaw, tokenDecimals, type ClaimToken } from "@/lib/vela/claim-link";
import { parseXHandle } from "@/lib/vela/claim-x-handle";
import { parseRequestReference } from "@/lib/vela/request-reference";
import { base58Decode, base58Encode } from "@/lib/vela/crypto";

export const CLAIM_REQUEST_NOTE_MAX = 80;

export type ClaimRequest = {
  token: ClaimToken;
  /** Canonical decimal string, e.g. "0.1". */
  amount: string;
  handle: string | null;
  note: string | null;
  /** Opt-in direct-pay recipient (fragment-only, public to link holders), or null = seal-and-DM. */
  address: string | null;
  /**
   * Reconciliation reference (fragment-only), minted on first share/copy/post.
   * Null on old links. Never a secret or payment authority — anyone holding
   * the link can see it. Paired with expiresAt; one without the other refuses.
   */
  reference: string | null;
  /** Soft expiry (unix ms): after it the payer screen asks for an extra confirm. Null on old links. */
  expiresAt: number | null;
};

/** Canonical Solana address: base58 decoding to exactly 32 bytes, re-encodes identically. */
export function cleanSolanaAddress(input: string | null | undefined): string | null | "invalid" {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  if (raw.length < 32 || raw.length > 44) return "invalid";
  try {
    const bytes = base58Decode(raw);
    if (bytes.length !== 32 || base58Encode(bytes) !== raw) return "invalid";
    return raw;
  } catch { return "invalid"; }
}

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
  address?: string | null;
  reference?: string | null;
  expiresAt?: number | null;
  nowMs?: number;
}): ClaimRequest | null {
  const token = input.token === "SOL" || input.token === "USDC" || input.token === "BONK" || input.token === "PUMP" ? input.token : null;
  if (!token) return null;
  const amount = (input.amount ?? "").trim();
  if (!AMOUNT_RE.test(amount) || amount.length > 20) return null;
  const raw = parseAmountRaw(amount, tokenDecimals(token));
  if (raw === null || raw <= 0n) return null;
  if (token === "SOL" && raw + BigInt(SWEEP_FEE_RESERVE_LAMPORTS) > BigInt(CLAIM_CAP_LAMPORTS)) return null;
  // USDC hard ceiling so a request is never absurd; exact cap is seal-time at live price.
  if (token === "USDC" && raw > 10_000_000_000n) return null;
  // BONK/PUMP unit ceilings bind at decode too; the value cap is seal-time at a fresh price.
  if (token === "BONK" && raw > BONK_CLAIM_UNIT_CEILING_RAW) return null;
  if (token === "PUMP" && raw > PUMP_CLAIM_UNIT_CEILING_RAW) return null;
  const handleParsed = parseXHandle(input.handle ?? "");
  if (handleParsed.kind === "invalid") return null;
  const note = cleanRequestNote(input.note);
  if (note === "invalid") return null;
  const address = cleanSolanaAddress(input.address);
  if (address === "invalid") return null;
  // Direct pay is SOL-only (no guarded USDC/BONK/PUMP send path yet); a token address would mislead.
  if (address && token !== "SOL") return null;
  // Reference + expiry ride together or not at all: a reference stripped of
  // its expiry (or an expiry with no reference) is a tampered link, never a
  // silent downgrade to an old no-reference request.
  const reference = input.reference ?? null;
  const expiresAt = input.expiresAt ?? null;
  if ((reference === null) !== (expiresAt === null)) return null;
  if (reference !== null) {
    // Asset tag must match the token: a USDC reference on a SOL request refuses whole.
    if (!parseRequestReference(reference, token)) return null;
    const now = input.nowMs ?? Date.now();
    if (!Number.isInteger(expiresAt) || expiresAt! < Date.UTC(2020, 0, 1) || expiresAt! > now + 366 * 86_400_000) return null;
  }
  return { token, amount, handle: handleParsed.kind === "ok" ? handleParsed.handle : null, note, address, reference, expiresAt };
}

/** Shareable request link. Public amount/token/handle/direct mode ride the
 * query only so unfurlers can render the request card. Note and recipient
 * address stay fragment-only, and the fragment remains authoritative. */
export function buildClaimRequestUrl(req: ClaimRequest, origin = "https://app.solportalwallet.com"): string {
  // Fail closed: a reference without its expiry (or the reverse, or a
  // reference for another asset) must never silently drop to an old
  // no-reference link the payer believes is reconciled.
  if ((req.reference === null) !== (req.expiresAt === null) ||
      (req.reference !== null && (!parseRequestReference(req.reference, req.token) || !Number.isInteger(req.expiresAt)))) {
    throw new Error("This request reference could not be shared. Nothing was shared — make the request again.");
  }
  const params = new URLSearchParams({ token: req.token, amount: req.amount });
  if (req.handle) params.set("handle", req.handle.slice(1));
  if (req.note) params.set("note", req.note);
  if (req.address) params.set("to", req.address);
  // Reference + expiry are fragment-only: never the query, card, or OG path.
  if (req.reference && req.expiresAt) {
    params.set("ref", req.reference);
    params.set("exp", String(Math.floor(req.expiresAt / 1000)));
  }
  const encoded = [req.token.toLowerCase(), req.amount.replace(".", "_"), req.handle ? req.handle.slice(1) : "-", req.address ? "direct" : "seal"].join(".");
  const card = new URLSearchParams({ v: "5", request: "1", card: encoded });
  return `${origin}/claim-links?${card.toString()}#request&${params.toString()}`;
}

export type ClaimRequestDecode = { kind: "none" } | { kind: "ok"; request: ClaimRequest } | { kind: "invalid" };

/** Parses a location.hash. Non-request hashes are "none"; bad requests are "invalid", never guessed. */
export function decodeClaimRequestHash(hash: string | null | undefined): ClaimRequestDecode {
  const raw = (hash ?? "").replace(/^#/, "");
  if (!raw.startsWith("request")) return { kind: "none" };
  if (raw !== "request" && !raw.startsWith("request&")) return { kind: "none" };
  if (raw.length > 2000) return { kind: "invalid" };
  const params = new URLSearchParams(raw.slice("request".length).replace(/^&/, ""));
  // Unknown or duplicate keys are a smuggling smell: reject whole rather
  // than pick one (same allowlist the ETH/BNB/BTC decoders already use).
  for (const key of params.keys()) {
    if (!["token", "amount", "handle", "note", "to", "ref", "exp"].includes(key) || params.getAll(key).length > 1)
      return { kind: "invalid" };
  }
  const expRaw = params.get("exp");
  const expSeconds = expRaw === null ? null : /^\d{1,12}$/.test(expRaw) ? Number(expRaw) : Number.NaN;
  const request = validateClaimRequest({
    token: params.get("token"),
    amount: params.get("amount"),
    handle: params.get("handle"),
    note: params.get("note"),
    address: params.get("to"),
    reference: params.get("ref"),
    expiresAt: expSeconds === null ? null : expSeconds * 1000,
  });
  return request ? { kind: "ok", request } : { kind: "invalid" };
}

/** Copy-ready DM/post text for sharing a request. The request link itself is safe to post. */
export function claimRequestMessage(req: ClaimRequest, url: string): string {
  const who = req.handle ? ` ${req.handle}` : "";
  const note = req.note ? ` — ${req.note}` : "";
  if (req.address) return `SolPortal request${who}: ${req.amount} ${req.token}${note}. Tap to pay me directly 📩 ${url}`;
  return `SolPortal request${who}: ${req.amount} ${req.token}${note}. Seal it in a claim link and DM it back, no address needed 📩 ${url}`;
}

/** Public-post intent for a request. Requests carry no secret, so posting is
 * safe; the whole message (link included) is encoded into a fixed X intent
 * host — nothing user-typed can change the destination. */
export function claimRequestPostOnXUrl(req: ClaimRequest, url: string): string {
  // Refuse anything that is not a request link — a bearer claim URL must
  // never ride a public post intent, even if a future caller passes one.
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("Not a request link."); }
  if (parsed.origin !== "https://app.solportalwallet.com" || parsed.pathname !== "/claim-links" || parsed.searchParams.get("v") !== "5" || parsed.searchParams.get("request") !== "1" || !parsed.searchParams.get("card") || !parsed.hash.startsWith("#request&")) throw new Error("Not a request link.");
  // The link being posted must decode to exactly this request — reference
  // included — so a swapped fragment can never ride a public post.
  const decoded = decodeClaimRequestHash(parsed.hash);
  if (decoded.kind !== "ok" || JSON.stringify(decoded.request) !== JSON.stringify(req)) throw new Error("Not a request link.");
  return `https://x.com/intent/post?text=${encodeURIComponent(claimRequestMessage(req, url))}`;
}
