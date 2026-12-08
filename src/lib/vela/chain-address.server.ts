// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server-only address checks that need a hash function, run after the shared format check
 * (validateXchainRecipient in xchain.ts) whenever it reports needsServerCheck:
 * - EVM mixed-case addresses must match their EIP-55 checksum (keccak-256).
 * - Legacy Bitcoin base58 addresses (1… / 3…) must pass base58check (double SHA-256).
 * keccak is loaded with import() so this file never adds @noble/hashes to a client bundle.
 */
import { createHash } from "node:crypto";
import { base58Decode } from "@/lib/vela/chain-address";
import { XCHAIN_CHAINS, type XchainChainId } from "@/lib/vela/xchain-targets";

export type StrictCheck = { ok: true } | { ok: false; error: string };

async function eip55(address: string): Promise<string> {
  const { keccak_256 } = await import("@noble/hashes/sha3.js");
  const lower = address.slice(2).toLowerCase();
  const h = Buffer.from(keccak_256(new TextEncoder().encode(lower))).toString("hex");
  let out = "0x";
  for (let i = 0; i < 40; i++) out += parseInt(h[i]!, 16) >= 8 ? lower[i]!.toUpperCase() : lower[i]!;
  return out;
}

function base58CheckOk(address: string): boolean {
  const bytes = base58Decode(address);
  if (!bytes || bytes.length !== 25) return false;
  const body = bytes.subarray(0, 21);
  const sum = createHash("sha256").update(createHash("sha256").update(body).digest()).digest();
  return sum.subarray(0, 4).equals(Buffer.from(bytes.subarray(21)));
}

/** Hash-based check for an address that already passed the format check for network `chain`. */
export async function strictRecipientCheck(chain: XchainChainId, address: string): Promise<StrictCheck> {
  const net = XCHAIN_CHAINS[chain];
  if (net.addressKind === "evm") {
    const body = address.slice(2);
    if (body === body.toLowerCase() || body === body.toUpperCase()) return { ok: true };
    return (await eip55(address)) === address ? { ok: true } : { ok: false, error: `That ${net.name} address has a typo (checksum failed). Copy it again from your wallet.` };
  }
  if (net.addressKind === "btc") {
    if (address.toLowerCase().startsWith("bc1")) return { ok: true };
    return base58CheckOk(address) ? { ok: true } : { ok: false, error: "That Bitcoin address has a typo (checksum failed). Copy it again from your wallet." };
  }
  return { ok: true };
}
