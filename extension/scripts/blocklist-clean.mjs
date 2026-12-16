// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure cleaning for the downloaded phishing blocklist. The size floor applies AFTER
 * filtering, so a junk-padded reply can never shrink the shipped list to a stub.
 * Hostname shape is deliberately permissive about labels (the real list holds punycode
 * and a leading-hyphen label): lowercase DNS labels and dots only, no schemes, ports,
 * paths, credentials, spaces or empty labels.
 */
export const BLOCKLIST_MIN = 100;
export const BLOCKLIST_MAX = 50_000;

export function isBlocklistHost(host) {
  if (typeof host !== "string") return false;
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h.length < 4 || h.length > 253 || !h.includes(".")) return false;
  return h.split(".").every((label) => /^[a-z0-9-]{1,63}$/.test(label) && /[a-z0-9]/.test(label));
}

/** Sorted unique clean hosts, or a thrown error when the cleaned list is out of bounds. */
export function cleanBlocklist(hosts) {
  if (!Array.isArray(hosts)) throw new Error("unexpected blocklist: not an array");
  const clean = [...new Set(hosts.filter(isBlocklistHost).map((h) => h.toLowerCase().replace(/\.$/, "")))].sort();
  if (clean.length < BLOCKLIST_MIN || clean.length > BLOCKLIST_MAX) {
    throw new Error(`unexpected cleaned blocklist size: ${clean.length} of ${hosts.length}`);
  }
  return clean;
}
