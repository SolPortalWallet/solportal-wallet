// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway host gate, dependency-free so the server entry CSP predicate
 * never pulls crypto/chunk weight into the document graph.
 */
/** Public entrant origin, separate from wallet keys. Joe DNS/domain taps pending; code stays flag-off. */
export const GIVEAWAY_HOST = "giveaway.solportalwallet.com";
export const GIVEAWAY_ORIGIN = `https://${GIVEAWAY_HOST}`;
export const DROP_TEST_PREVIEW_ALIAS_ORIGIN =
  "https://solportal-wallet-git-test-public-f607b3-joes-projects-ed2853fe.vercel.app";

export type DropTestMode = "preview" | "giveaway" | "local";

/**
 * Full arming predicate shared by server config and document CSP, so the
 * Turnstile allowance can never be wider than the config gate. Production
 * arms only on the exact giveaway host; app/marketing/alias/temp/spoofed
 * hosts refuse. Hostname must come from the server request URL, never a
 * client-supplied forwarding header read directly.
 */
export function dropTestMode(
  env: Record<string, string | undefined>,
  hostname?: string | null,
): DropTestMode | null {
  const trim = (key: string) => (typeof env[key] === "string" ? env[key]!.trim() : "");
  if (trim("DROP_TEST_ENABLED") !== "1") return null;
  if (trim("RATE_STORE_FAIL_OPEN") === "1") return null;
  const vercel = trim("VERCEL_ENV");
  if (vercel === "preview") return "preview";
  if (vercel === "production") return hostname === GIVEAWAY_HOST ? "giveaway" : null;
  if (vercel) return null;
  return trim("NODE_ENV") === "production" ? null : "local";
}
