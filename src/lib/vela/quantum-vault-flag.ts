// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Post-quantum vault (devnet beta) feature flag + program id. Kept tiny and free of the Falcon
 * library so the Security page can check it without loading the crypto.
 */
import { PublicKey } from "@solana/web3.js";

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

/** The card only shows when VITE_QUANTUM_VAULT_DEVNET is "true". Off by default. */
export function quantumVaultEnabled(): boolean {
  return readEnv("VITE_QUANTUM_VAULT_DEVNET")?.toLowerCase() === "true";
}

/** Devnet program id, set after a devnet deploy (VITE_QUANTUM_VAULT_PROGRAM_ID). Null until then. */
export function quantumVaultProgramId(): PublicKey | null {
  const raw = readEnv("VITE_QUANTUM_VAULT_PROGRAM_ID");
  if (!raw) return null;
  try {
    return new PublicKey(raw);
  } catch {
    return null;
  }
}
