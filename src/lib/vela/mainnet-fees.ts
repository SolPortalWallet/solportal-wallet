// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet fee switch. OFF unless VITE_MAINNET_FEES_ENABLED (or MAINNET_FEES_ENABLED on the server)
 * is "true". While off, mainnet Swap charges no platform fee and the mainnet Incinerator takes no
 * cut of reclaimed rent. Devnet and the sandbox are unaffected.
 *
 * Kept off until the LLC exists and the wallet has had a security audit.
 */
export function mainnetFeesEnabled(): boolean {
  const raw = readEnv("VITE_MAINNET_FEES_ENABLED") ?? readEnv("MAINNET_FEES_ENABLED");
  return raw?.toLowerCase() === "true";
}

function readEnv(name: string): string | undefined {
  const candidates: Array<string | undefined> = [];
  try {
    const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
    candidates.push(env?.[name]);
  } catch {
    // import.meta.env is optional in unit tests.
  }
  if (typeof process !== "undefined") candidates.push(process.env[name]);
  for (const value of candidates) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}
