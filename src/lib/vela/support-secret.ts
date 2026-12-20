// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Shared support-secret detector for the web support form and the Telegram
 * support bot: one rule, both doors, so a key refused in Telegram cannot be
 * emailed from the web form instead. Kept out of support-kb.ts so its
 * consumers do not drag in the xchain address validator.
 */
import { validateTonAddress } from "@/lib/vela/xchain";

/**
 * Key-shaped secrets, labelled or not. Fail closed: a 32-byte key in hex,
 * base58 or base64 cannot be told from some public values, so long runs in a
 * secret alphabet are refused rather than forwarded. Whitespace is not a
 * secret boundary: every shape is scanned as a substring, so punctuation
 * (key:<hex>, JSON, a URL host or path, brackets) cannot hide one, and hex
 * grouped with any punctuation separator still counts as one key. The one
 * exception is a 48-character TON address that passes the real tag,
 * workchain and CRC16 check, which listing questions need.
 */
export function looksLikeSecret(text: string): boolean {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return true;
  if (/(?<![0-9])\d{6,}:[A-Za-z0-9_-]{30,}/.test(text)) return true; // bot-token shape
  if (/\[\s*\d{1,3}(?:\s*[,;]\s*\d{1,3}){31,}\s*\]/.test(text)) return true; // raw key byte array
  // Drop only CRC-valid TON addresses, bounded outside their own alphabet so
  // an address glued inside a longer secret cannot carve a hole in it.
  const scanned = text.replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{48}(?![A-Za-z0-9_-])/g,
    (c) => (validateTonAddress(c).ok ? " " : c));
  // Hex, whole or grouped with any punctuation/space separator.
  for (const run of scanned.match(/[0-9a-fA-F]+(?:[^A-Za-z0-9]+[0-9a-fA-F]+)*/g) ?? [])
    if (run.replace(/[^0-9a-fA-F]/g, "").length >= 64) return true;
  // Base58/base64url/WIF runs and standard-base64 runs, wherever they sit.
  if (/[A-Za-z0-9_-]{43,}/.test(scanned)) return true;
  if (/[A-Za-z0-9+/]{43,}={0,2}/.test(scanned)) return true;
  // A labelled value, however it is punctuated: password=…, {"privateKey":"…"}.
  const label = "(?:private|secret|signing|api|access|auth|session)[\\s_-]?(?:key|token|secret)|password|passwd|keypair|mnemonic|seed|key";
  if (new RegExp(`\\b(?:${label})["']?\\s*[:=]\\s*["']?[^\\s"',}]{6,}`, "i").test(scanned)) return true;
  if (new RegExp(`\\b(?:${label})\\b`, "i").test(scanned))
    for (const c of scanned.match(/[A-Za-z0-9+/_-]+/g) ?? [])
      if (c.length >= 6 && /\d/.test(c)) return true;
  return false;
}

