// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Signs and verifies Wallet X-ray share links (HMAC-SHA256, truncated). The key never leaves the server:
 * XRAY_SHARE_SECRET when set, otherwise one derived from a hash of HELIUS_API_KEY so no new setup is needed.
 * Once XRAY_SHARE_SECRET is set, new links are signed with it only, and links signed earlier with the
 * HELIUS-derived key keep verifying (audit L2), so setting the secret doesn't break shared links.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  canonicalShareString,
  parseShareParams,
  summaryToParams,
  type XrayShareParams,
  type XrayShareSummary,
} from "@/lib/vela/xray-share";
import { gradeWallet } from "@/lib/vela/xray";

const SIG_CHARS = 22; // 132 bits of base64url

function secretKey(): Buffer | null {
  const secret = process.env.XRAY_SHARE_SECRET?.trim();
  return secret ? createHash("sha256").update(`solportal-xray-share|secret|${secret}`).digest() : null;
}

function heliusKey(): Buffer | null {
  const helius = process.env.HELIUS_API_KEY?.trim();
  return helius ? createHash("sha256").update(`solportal-xray-share|helius|${helius}`).digest() : null;
}

/** The signing key: XRAY_SHARE_SECRET when set, else the HELIUS-derived fallback. */
function shareKey(): Buffer | null {
  return secretKey() ?? heliusKey();
}

/** Keys a link may be signed with: the current one, plus the HELIUS-derived one for links made before the secret was set. */
function verifyKeys(): Buffer[] {
  return [secretKey(), heliusKey()].filter((k): k is Buffer => k !== null);
}

function sigWith(key: Buffer, summary: XrayShareSummary): string {
  return createHmac("sha256", key).update(canonicalShareString(summary)).digest("base64url").slice(0, SIG_CHARS);
}

export function signShareSummary(summary: XrayShareSummary): string | null {
  const key = shareKey();
  return key ? sigWith(key, summary) : null;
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
  const a = Buffer.from(sig);
  let ok = false;
  for (const key of verifyKeys()) {
    const b = Buffer.from(sigWith(key, summary));
    if (a.length === b.length && timingSafeEqual(a, b)) ok = true;
  }
  if (!ok) return null;
  // The signature covers the grade as signed; show the grade today's rules give. A legacy link has unknown
  // permanent delegates / completeness, so it is capped as partly checked and can never read clean.
  const grade = gradeWallet(summary).grade;
  return grade === summary.grade ? summary : { ...summary, grade };
}
