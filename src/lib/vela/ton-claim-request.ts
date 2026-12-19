// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram GRAM request links: "ask for GRAM, they seal it, DM it back."
 *
 * A request is PUBLIC data by design — amount, an @username label and an
 * optional note the requester posts in a group anyway — so it travels the
 * signed Telegram door that actually opens the wallet:
 *
 *   https://t.me/SolPortalWalletbot?startapp=req1_<base64url payload>
 *
 * No secret, no address, no storage, no tracking, no server route. The
 * payload rides Telegram + the existing signed-initData verification
 * (telegram-auth does not log it); the intent is read ONLY from the
 * server-verified start_param, never the unsigned copy. This is the
 * opposite of a claim link, whose bearer secret stays fragment-only and
 * must never enter startapp. A request proves nothing about who made it:
 * anyone can craft one naming any @username, so the payer screen must say
 * label only. Paying = sealing a normal claim link (cap 10 GRAM placed
 * incl. 0.05 reserve, 0.5% fee on top) and DM-ing it back manually;
 * nothing auto-sends.
 *
 * Decoding is adversarial: over-cap, malformed handle, link-bearing note,
 * unknown/extra/duplicate fields and oversize payloads are rejected
 * whole, never trimmed into something plausible.
 *
 * Deliberately light (app.tsx imports it): no ton-claim-link/store imports
 * (they pull signing crypto into the main bundle). The cap/handle/note
 * rules below mirror the real ones and are pinned against them in tests.
 */

/** Mirrors TON_CLAIM_MIN_AMOUNT_NANO / TON_CLAIM_MAX_AMOUNT_NANO (pinned in tests). */
export const TON_REQUEST_MIN_NANO = 100_000_000n; // 0.1 GRAM
export const TON_REQUEST_MAX_NANO = 9_950_000_000n; // 9.95 GRAM (10 placed incl. reserve)
export const TON_REQUEST_NOTE_MAX = 80;
/** Telegram startapp values cap at 512 chars; stay well inside. */
export const TON_REQUEST_PAYLOAD_MAX = 400;

export type TonClaimRequest = {
  amountNano: bigint;
  /** "@username" label only, or null. Never identity proof. */
  handle: string | null;
  note: string | null;
};

/** Mirrors checkTgHandle's reserved set (pinned in tests). */
const RESERVED_HANDLES = new Set(["telegram", "wallet", "support", "admin", "solportalwallet", "solportal", "ton", "gram", "solportalwalletbot", "walletbot", "tonkeeper", "mytonwallet"]);

const HANDLE_RE = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
export function isReservedRequestHandle(handle: string | null): boolean {
  return Boolean(handle && RESERVED_HANDLES.has(handle.trim().replace(/^@/, "").toLowerCase()));
}
/** Creation: reserved only for the verified launch username itself.
 *  Decode/share (allowReserved): a payload can't prove its creator, so a
 *  format-valid reserved name prefills with a stronger payer banner —
 *  never an auto-DM (redirect stays verified-own only in ton-claim-view). */
export function checkRequestHandle(value: string, opts?: { verifiedUsername?: string | null; allowReserved?: boolean }): { ok: true; handle: string | null } | { ok: false; error: string } {
  const v = value.trim().replace(/^@/, "");
  if (!v) return { ok: true, handle: null };
  if (!HANDLE_RE.test(v)) return { ok: false, error: "Telegram usernames are 5–32 letters, numbers or underscores, starting with a letter." };
  if (RESERVED_HANDLES.has(v.toLowerCase()) && !opts?.allowReserved) {
    const verified = typeof opts?.verifiedUsername === "string" ? opts.verifiedUsername.trim().replace(/^@/, "") : "";
    if (!(HANDLE_RE.test(verified) && verified.toLowerCase() === v.toLowerCase()))
      return { ok: false, error: "That name looks official. If it's yours, reopen SolPortal from Telegram so we can check it — or leave it blank." };
  }
  return { ok: true, handle: `@${v}` };
}

const NOTE_LINK_RE = /(?:[/\\@]|\b[a-z0-9-]+\.[a-z]{2,}\b|\bdot\s+(?:com|net|org|io|xyz|app|link|gg|me|co)\b)/i;

/** Same rules as Solana cleanRequestNote (pinned in tests): plain words only. */
export function cleanTonRequestNote(input: string | null | undefined): string | null | "invalid" {
  const raw = [...(input ?? "")].map((c) => { const n = c.charCodeAt(0); return n < 32 || n === 127 || (n >= 0x200b && n <= 0x200f) || (n >= 0x202a && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069) || n === 0xfeff ? " " : c; }).join("").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  if (raw.length > TON_REQUEST_NOTE_MAX || NOTE_LINK_RE.test(raw)) return "invalid";
  return raw;
}

/** Decimal GRAM string → nanotons, same grammar as parseGramAmount (pinned in tests). */
export function parseRequestGramAmount(input: string): bigint | null {
  const v = input.trim();
  if (!/^(\d+(\.\d{0,9})?|\.\d{1,9})$/.test(v)) return null;
  const [whole = "", frac = ""] = v.split(".");
  const nano = BigInt(whole || "0") * 1_000_000_000n + BigInt(frac.padEnd(9, "0") || "0");
  return nano > 0n ? nano : null;
}

export function formatRequestGram(nano: bigint): string {
  const whole = nano / 1_000_000_000n;
  const frac = (nano % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Validates raw fields into a request, or null. Used for building and decoding. */
export function validateTonClaimRequest(input: {
  amountNano: bigint | null | undefined;
  handle?: string | null;
  note?: string | null;
  verifiedUsername?: string | null;
  allowReserved?: boolean;
}): TonClaimRequest | null {
  const amountNano = input.amountNano;
  if (typeof amountNano !== "bigint") return null;
  if (amountNano < TON_REQUEST_MIN_NANO || amountNano > TON_REQUEST_MAX_NANO) return null;
  const checked = checkRequestHandle(input.handle ?? "", { verifiedUsername: input.verifiedUsername, allowReserved: input.allowReserved });
  if (!checked.ok) return null;
  const note = cleanTonRequestNote(input.note);
  if (note === "invalid") return null;
  const req: TonClaimRequest = { amountNano, handle: checked.handle, note };
  // A request that cannot fit the startapp payload is not a request.
  if (encodeTonClaimRequestPayload(req).length > TON_REQUEST_PAYLOAD_MAX) return null;
  return req;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function base64UrlDecode(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "="));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    // Canonical only: re-encoding must reproduce the input exactly, so
    // padded/aliased encodings of the same bytes are rejected whole.
    return base64UrlEncode(bytes) === text ? bytes : null;
  } catch { return null; }
}

/** `req1_` + base64url(compact JSON). Amount as exact nano digits, never float. */
export function encodeTonClaimRequestPayload(req: TonClaimRequest): string {
  const body: Record<string, string> = { a: req.amountNano.toString() };
  if (req.handle) body.h = req.handle.slice(1);
  if (req.note) body.n = req.note;
  return `req1_${base64UrlEncode(new TextEncoder().encode(JSON.stringify(body)))}`;
}

export type TonClaimRequestDecode = { kind: "none" } | { kind: "ok"; request: TonClaimRequest } | { kind: "invalid" };

/**
 * Reads a request intent from a signed start_param. Non-request params are
 * "none" (coin_/tonconnect-/referrals pass through untouched); anything
 * req-shaped but malformed is "invalid", never guessed or prefilled.
 */
export function decodeTonClaimRequestStartParam(value: unknown): TonClaimRequestDecode {
  if (typeof value !== "string" || !/^req\d/.test(value)) return { kind: "none" };
  if (!value.startsWith("req1_")) return { kind: "invalid" };
  const payload = value.slice("req1_".length);
  if (!payload || value.length > TON_REQUEST_PAYLOAD_MAX) return { kind: "invalid" };
  const bytes = base64UrlDecode(payload);
  if (!bytes) return { kind: "invalid" };
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return { kind: "invalid" }; }
  // Duplicate keys are a smuggling smell JSON.parse would silently merge.
  const keys = [...text.matchAll(/"([A-Za-z]+)"\s*:/g)].map((m) => m[1]);
  if (new Set(keys).size !== keys.length) return { kind: "invalid" };
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { kind: "invalid" }; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { kind: "invalid" };
  const body = parsed as Record<string, unknown>;
  // Exact schema: amount required, handle/note optional, nothing else —
  // an address/secret-shaped extra field rejects the whole payload.
  for (const key of Object.keys(body)) if (key !== "a" && key !== "h" && key !== "n") return { kind: "invalid" };
  if (typeof body.a !== "string" || !/^(0|[1-9]\d*)$/.test(body.a) || body.a.length > 20) return { kind: "invalid" };
  if (body.h !== undefined && typeof body.h !== "string") return { kind: "invalid" };
  if (body.n !== undefined && typeof body.n !== "string") return { kind: "invalid" };
  const request = validateTonClaimRequest({
    amountNano: BigInt(body.a),
    handle: typeof body.h === "string" ? body.h : null,
    note: typeof body.n === "string" ? body.n : null,
    allowReserved: true,
  });
  if (!request) return { kind: "invalid" };
  // Canonical round-trip: a payload our encoder would never emit (note
  // needing cleanup, handle case kept is fine, spacing, key order) is
  // rejected rather than normalized into something plausible.
  if (encodeTonClaimRequestPayload(request) !== value) return { kind: "invalid" };
  return { kind: "ok", request };
}

/** The one public link for a request: constant bot host, no tracking. */
export function tonClaimRequestUrl(req: TonClaimRequest): string {
  return `https://t.me/SolPortalWalletbot?startapp=${encodeTonClaimRequestPayload(req)}`;
}

/** Copy-ready public text. Refuses anything that is not a request link —
 * a bearer claim URL must never ride a public share, even by caller error. */
export function tonClaimRequestMessage(req: TonClaimRequest, url: string): string {
  // Exactness, not prefix: the URL must be exactly this validated
  // request's link, so nothing extra (a bearer claim URL in a second
  // param, an unvalidated note/handle) can ride a public share.
  const valid = validateTonClaimRequest({ amountNano: req.amountNano, handle: req.handle, note: req.note, allowReserved: true });
  if (!valid || valid.handle !== req.handle || valid.note !== req.note || url !== tonClaimRequestUrl(valid))
    throw new Error("Not a request link.");
  const who = req.handle ? ` ${req.handle}` : "";
  const note = req.note ? ` — ${req.note}` : "";
  return `SolPortal request${who}: ${formatRequestGram(req.amountNano)} GRAM${note}. Tap, seal it, DM it back, no address needed 📩 ${url}`;
}

/* ---- page-load intent holder: memory only, consume-once ---- */

let pendingIntent: TonClaimRequestDecode = { kind: "none" };

/** Called once by app.tsx from the VERIFIED start_param only. */
export function setTonClaimRequestIntent(decode: TonClaimRequestDecode): void {
  pendingIntent = decode;
}
/** Claim GRAM page consumes on mount; a second read is always "none". */
export function takeTonClaimRequestIntent(): TonClaimRequestDecode {
  const intent = pendingIntent;
  pendingIntent = { kind: "none" };
  return intent;
}
