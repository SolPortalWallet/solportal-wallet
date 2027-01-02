// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BTC request links, pure half: "ask for BTC, they seal it, DM it
 * back" or opt-in direct pay to a public Bitcoin address. No
 * secret. Amount, handle and mode ride the query for the OG card;
 * note and direct-pay address stay fragment-only and the fragment
 * is authoritative. Distinct #request-btc prefix: other chains'
 * decoders refuse it (cross-chain confusion = wrong-network
 * payment). Amount hard-bounded 0.00005–0.002 BTC here; exact
 * SOL-value caps are enforced at payer seal/pay time with fresh
 * price by the existing capped intents (seal 0.5 SOL-equiv, direct
 * 1 SOL-equiv, both fee-free). Address checksum is verified here
 * (bech32/bech32m polymod + base58check, local pure code) so a
 * Solana-shaped or mistyped address refuses at decode; the
 * keystore signer re-verifies script/destination before signing.
 */
import { sha256 } from "@/lib/vela/sha256";
import { cleanRequestNote } from "@/lib/vela/claim-request";
import { parseXHandle } from "@/lib/vela/claim-x-handle";
import { parseRequestReference } from "@/lib/vela/request-reference";
// Local decimal parse/format: importing btc-send would pull keystore
// signer rules into the shell chunk (key-bundle guard).
function parseBtcSats(value: string): bigint | null {
  const v = value.trim();
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  const [whole, frac = ""] = v.split(".");
  if (frac.length > 8) return null;
  return BigInt(whole!) * 100_000_000n + BigInt(frac.padEnd(8, "0") || "0");
}
function formatBtcSats(sats: bigint): string {
  const base = 100_000_000n;
  const frac = (sats % base).toString().padStart(8, "0").replace(/0+$/, "");
  return frac ? `${sats / base}.${frac}` : (sats / base).toString();
}

export const BTC_REQUEST_MIN_SATS = 5_000n; // 0.00005 BTC
export const BTC_REQUEST_MAX_SATS = 200_000n; // 0.002 BTC

/**
 * A direct-pay review confirms exactly once. Once its signer attempt has
 * started (reviewSpent) the same review can never confirm again — the
 * signer intent is used, so a pay-again must go through a fresh review
 * with a fresh intent instead of writing a second receipt that the
 * signer then refuses.
 */
export function directReviewConfirmable(input: {
  busy: string | null;
  ambiguousTxid: string | null;
  reviewSpent: boolean;
}): boolean {
  return input.busy !== "direct-send" && input.ambiguousTxid === null && !input.reviewSpent;
}

export type BtcClaimRequest = {
  amount: string;
  handle: string | null;
  note: string | null;
  address: string | null;
  /**
   * Reconciliation reference (fragment-only, SP-BTC-…), minted on first
   * share/copy/post. Null on old links. Never a secret or payment
   * authority — anyone holding the link can see it. Paired with
   * expiresAt; one without the other refuses whole.
   */
  reference: string | null;
  /** Soft expiry (unix ms): after it the payer screen asks for an extra confirm. Null on old links. */
  expiresAt: number | null;
};

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function bech32Polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= gen[i]!;
  }
  return chk >>> 0;
}
function validSegwitAddress(raw: string): boolean {
  const lower = raw.toLowerCase();
  if (raw !== lower && raw !== raw.toUpperCase()) return false;
  const pos = lower.lastIndexOf("1");
  if (pos !== 2 || lower.slice(0, pos) !== "bc" || lower.length > 90) return false;
  const data: number[] = [];
  for (const ch of lower.slice(pos + 1)) {
    const idx = BECH32_CHARSET.indexOf(ch);
    if (idx < 0) return false;
    data.push(idx);
  }
  const hrp: number[] = [];
  for (const ch of "bc") hrp.push(ch.charCodeAt(0) >> 5);
  hrp.push(0);
  for (const ch of "bc") hrp.push(ch.charCodeAt(0) & 31);
  const polymod = bech32Polymod([...hrp, ...data]);
  const version = data[0]!;
  if (version === 0) return polymod === 1 && (lower.length === 42 || lower.length === 62);
  if (version === 1) return polymod === 0x2bc830a3 && lower.length === 62;
  return false;
}
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function validBase58Address(raw: string): boolean {
  if (!/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(raw)) return false;
  let n = 0n;
  for (const ch of raw) n = n * 58n + BigInt(BASE58.indexOf(ch));
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const body: number[] = [];
  for (const ch of raw) { if (ch === "1") body.push(0); else break; }
  for (let i = 0; i < hex.length; i += 2) body.push(parseInt(hex.slice(i, i + 2), 16));
  if (body.length !== 25) return false;
  const payload = new Uint8Array(body.slice(0, 21));
  if (payload[0] !== 0x00 && payload[0] !== 0x05) return false;
  const check = sha256(sha256(payload)).subarray(0, 4);
  return check.every((b, i) => b === body[21 + i]);
}

/**
 * Mainnet addresses only, checksum-verified: bc1q/bc1p segwit/
 * taproot or legacy 1…/3… base58check. Testnet (tb1/bcrt1),
 * Ethereum/BNB 0x, Solana base58 and mistyped addresses refuse.
 */
export function cleanBtcRequestAddress(input: string | null | undefined): string | null | "invalid" {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  if (/^(tb1|bcrt1)/i.test(raw)) return "invalid";
  if (/^bc1/i.test(raw)) return validSegwitAddress(raw) ? raw.toLowerCase() : "invalid";
  return validBase58Address(raw) ? raw : "invalid";
}

export function validateBtcClaimRequest(input: {
  amount: string | null | undefined;
  handle?: string | null;
  note?: string | null;
  address?: string | null;
  reference?: string | null;
  expiresAt?: number | null;
  nowMs?: number;
}): BtcClaimRequest | null {
  const sats = parseBtcSats((input.amount ?? "").trim());
  if (sats === null || sats < BTC_REQUEST_MIN_SATS || sats > BTC_REQUEST_MAX_SATS) return null;
  const handleParsed = parseXHandle(input.handle ?? "");
  if (handleParsed.kind === "invalid") return null;
  const note = cleanRequestNote(input.note);
  if (note === "invalid") return null;
  const address = cleanBtcRequestAddress(input.address);
  if (address === "invalid") return null;
  // Reference + expiry ride together or not at all: a stripped reference
  // is a tampered link, never a silent downgrade to an old request. The
  // asset tag must be BTC — a SOL/USDC/ETH/BNB reference here refuses whole.
  const reference = input.reference ?? null;
  const expiresAt = input.expiresAt ?? null;
  if ((reference === null) !== (expiresAt === null)) return null;
  if (reference !== null) {
    if (!parseRequestReference(reference, "BTC")) return null;
    const now = input.nowMs ?? Date.now();
    if (!Number.isInteger(expiresAt) || expiresAt! < Date.UTC(2020, 0, 1) || expiresAt! > now + 366 * 86_400_000) return null;
  }
  return {
    amount: formatBtcSats(sats),
    handle: handleParsed.kind === "ok" ? handleParsed.handle : null,
    note,
    address,
    reference,
    expiresAt,
  };
}

export function buildBtcClaimRequestUrl(req: BtcClaimRequest, origin = "https://app.solportalwallet.com"): string {
  // Fail closed: an unpaired or wrong-asset reference must never silently
  // drop to an old no-reference link the payer believes is reconciled.
  if ((req.reference === null) !== (req.expiresAt === null) ||
      (req.reference !== null && (!parseRequestReference(req.reference, "BTC") || !Number.isInteger(req.expiresAt)))) {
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
  const card = ["btc", req.amount.replace(".", "_"), req.handle ? req.handle.slice(1) : "-", req.address ? "direct" : "seal"].join(".");
  const query = new URLSearchParams({ v: "5", request: "1", card });
  return `${origin}/claim-links?${query.toString()}#request-btc&${params.toString()}`;
}

export type BtcClaimRequestDecode = { kind: "none" } | { kind: "ok"; request: BtcClaimRequest } | { kind: "invalid" };

export function decodeBtcClaimRequestHash(hash: string | null | undefined): BtcClaimRequestDecode {
  const raw = (hash ?? "").replace(/^#/, "");
  if (!raw.startsWith("request-btc")) return { kind: "none" };
  if (raw !== "request-btc" && !raw.startsWith("request-btc&")) return { kind: "none" };
  if (raw.length > 2000) return { kind: "invalid" };
  const params = new URLSearchParams(raw.slice("request-btc".length).replace(/^&/, ""));
  for (const key of params.keys()) {
    if (!["amount", "handle", "note", "to", "ref", "exp"].includes(key) || params.getAll(key).length > 1)
      return { kind: "invalid" };
  }
  const expRaw = params.get("exp");
  const expSeconds = expRaw === null ? null : /^\d{1,12}$/.test(expRaw) ? Number(expRaw) : Number.NaN;
  const request = validateBtcClaimRequest({
    amount: params.get("amount"),
    handle: params.get("handle"),
    note: params.get("note"),
    address: params.get("to"),
    reference: params.get("ref"),
    expiresAt: expSeconds === null ? null : expSeconds * 1000,
  });
  return request ? { kind: "ok", request } : { kind: "invalid" };
}

export function btcClaimRequestMessage(req: BtcClaimRequest, url: string): string {
  const who = req.handle ? ` ${req.handle}` : "";
  const note = req.note ? ` — ${req.note}` : "";
  if (req.address) return `SolPortal request${who}: ${req.amount} BTC on Bitcoin${note}. Tap to pay me directly 📩 ${url}`;
  return `SolPortal request${who}: ${req.amount} BTC on Bitcoin${note}. Seal it in a claim link and DM it back, no address needed 📩 ${url}`;
}

export function btcClaimRequestPostOnXUrl(req: BtcClaimRequest, url: string): string {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("Not a request link."); }
  if (
    parsed.origin !== "https://app.solportalwallet.com" ||
    parsed.pathname !== "/claim-links" ||
    parsed.searchParams.get("v") !== "5" ||
    parsed.searchParams.get("request") !== "1" ||
    !(parsed.searchParams.get("card") ?? "").startsWith("btc.") ||
    !parsed.hash.startsWith("#request-btc&")
  ) throw new Error("Not a request link.");
  // The link being posted must decode to exactly this request — reference
  // included — so a swapped fragment can never ride a public post.
  const decoded = decodeBtcClaimRequestHash(parsed.hash);
  if (decoded.kind !== "ok" || JSON.stringify(decoded.request) !== JSON.stringify(req))
    throw new Error("Not a request link.");
  return `https://x.com/intent/post?text=${encodeURIComponent(btcClaimRequestMessage(req, url))}`;
}
