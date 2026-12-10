// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Makes a key for a private partner stats link (/partner/link#k=<key>).
 *
 *   node scripts/partner-link-key.mjs <key-file> [ref]
 *
 * Writes the raw key (32 random bytes, base64url) to <key-file> (mode 600; refuses to overwrite) and prints
 * only its sha256 hex and the XCHAIN_PARTNER_KEYS JSON entry. The raw key never goes to stdout or logs.
 * Add the entry to XCHAIN_PARTNER_KEYS (merge with existing entries), then send the partner
 * https://app.solportalwallet.com/partner/link#k=<contents of key-file> privately and delete the file.
 * To revoke a link, remove its hash from XCHAIN_PARTNER_KEYS.
 */
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const REF_RE = /^[A-Za-z0-9_-]{2,32}$/;

export function makePartnerKey() {
  const key = randomBytes(32).toString("base64url");
  return { key, hash: createHash("sha256").update(key, "utf8").digest("hex") };
}

function main(argv) {
  const [file, refArg = "<ref>"] = argv;
  if (!file) {
    console.error("usage: node scripts/partner-link-key.mjs <key-file> [ref]");
    return 2;
  }
  if (refArg !== "<ref>" && !REF_RE.test(refArg)) {
    console.error("ref must be 2-32 letters, digits, _ or -");
    return 2;
  }
  const { key, hash } = makePartnerKey();
  try {
    writeFileSync(file, `${key}\n`, { mode: 0o600, flag: "wx" });
  } catch (e) {
    console.error(`could not write key file: ${e && typeof e === "object" && "code" in e ? e.code : "error"}`);
    return 1;
  }
  console.log(`sha256: ${hash}`);
  console.log(`XCHAIN_PARTNER_KEYS entry: ${JSON.stringify({ [hash]: refArg.toLowerCase() })}`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = main(process.argv.slice(2));
