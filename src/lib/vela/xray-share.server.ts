/**
 * Signs and verifies Wallet X-ray share links (HMAC-SHA256, truncated). The key never leaves the server:
 * XRAY_SHARE_SECRET when set, otherwise one derived from a hash of HELIUS_API_KEY so no new setup is needed.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  canonicalShareString,
  parseShareParams,
  summaryToParams,
  type XrayShareParams,
  type XrayShareSummary,
} from "@/lib/vela/xray-share";

const SIG_CHARS = 22; // 132 bits of base64url

function shareKey(): Buffer | null {
  const secret = process.env.XRAY_SHARE_SECRET?.trim();
  if (secret) return createHash("sha256").update(`solportal-xray-share|secret|${secret}`).digest();
  const helius = process.env.HELIUS_API_KEY?.trim();
  if (helius) return createHash("sha256").update(`solportal-xray-share|helius|${helius}`).digest();
  return null;
}

export function signShareSummary(summary: XrayShareSummary): string | null {
  const key = shareKey();
  if (!key) return null;
  return createHmac("sha256", key).update(canonicalShareString(summary)).digest("base64url").slice(0, SIG_CHARS);
}

/** Share params plus `sig`, or null when no signing key is configured. */
export function signedShareParams(summary: XrayShareSummary): XrayShareParams | null {
  const sig = signShareSummary(summary);
  return sig ? { ...summaryToParams(summary), sig } : null;
}

/** The verified summary, or null for anything unsigned, malformed, inconsistent or forged. */
export function verifyShareParams(params: XrayShareParams): XrayShareSummary | null {
  const sig = params.sig ?? "";
  if (sig.length !== SIG_CHARS || !/^[A-Za-z0-9_-]+$/.test(sig)) return null;
  const summary = parseShareParams(params);
  if (!summary) return null;
  const expected = signShareSummary(summary);
  if (!expected) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b) ? summary : null;
}
