// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The contract-pinned jetton registry. Identity is the master address, never a
 * symbol, name, indexer row or market listing, and this list is never fetched at
 * runtime: adding an asset is a reviewed code change (docs/ton-jetton-registry.md).
 *
 * USDT, plus NOT and DOGS (2026-12-13, docs/ton-jetton-registry.md). USDT was
 * already pinned in ton-jetton.ts with Tether/TON-docs provenance before this
 * registry existed. NOT/DOGS identity is triangulated (TonAPI whitelist +
 * on-chain content on the projects' own domains + factory-derived DeDust
 * pools) — no project page naming the contract and no ton-assets commit were
 * found, and those gaps are recorded, not backfilled. They are "read-only"
 * here: trading them in the Telegram trade panel (the id-keyed table in
 * mainnet-core.ts) is NOT sending, and it must not make them plain-sendable
 * or TON Connect-signable. A "read-only" entry has no send cap and therefore
 * no sending path; generic/arbitrary jetton sending does not exist.
 */
import { USDT_DECIMALS, USDT_MASTER, USDT_SEND_CAP_UNITS, USDT_WALLET_CODE_HASH } from "./ton-jetton.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import { TRADABLE_JETTONS } from "./mainnet-core.ts";

export type PinnedJetton = {
  /** Stable local id; server code accepts this, never an arbitrary master. */
  id: string;
  master: string;
  decimals: number;
  symbol: string;
  name: string;
  status: "sendable" | "read-only";
  /** Hardcoded elementary-unit cap per send, or null when sending is not enabled.
   *  Never derived from a price at runtime. The signer keeps its own cap too. */
  sendCapUnits: bigint | null;
  /** Where the master/decimals were proven. Non-empty, human-reviewed. */
  sources: readonly string[];
  /** tonkeeper/ton-assets commit the entry was checked against, if that check was done. */
  tonAssetsCommit: string | null;
  /** ISO date of the last on-chain identity check, if recorded. */
  onChainCheckDate: string | null;
  codeHash: string | null;
};

export const PINNED_JETTONS: readonly PinnedJetton[] = [
  {
    id: "usdt",
    master: USDT_MASTER,
    decimals: USDT_DECIMALS,
    symbol: "USDT",
    name: "Tether USD",
    status: "sendable",
    sendCapUnits: USDT_SEND_CAP_UNITS,
    sources: [
      "Tether supported-protocols page lists this master on TON (pinned in ton-jetton.ts)",
      "TON docs: USDT has 6 decimals",
    ],
    // tonAssetsCommit is still an honest gap: USDT predates the registry checklist
    // and that check was not recorded in that form. The wallet code hash and date
    // are the 2026-12-12 local-derivation proof in ton-usdt-wallet.ts (deployed wallet's
    // on-chain code cell, six get_wallet_address vectors), not backfilled guesses.
    tonAssetsCommit: null,
    onChainCheckDate: "2026-12-12",
    codeHash: USDT_WALLET_CODE_HASH,
  },
  // Built from the tradable table so master/decimals/code can never drift
  // from what the signer pins; status stays read-only (no send cap).
  ...TRADABLE_JETTONS.filter((e) => e.id !== "usdt").map((e) => ({
    id: e.id,
    master: e.master,
    decimals: e.decimals,
    symbol: e.symbol,
    name: e.name,
    status: "read-only" as const,
    sendCapUnits: null,
    sources: [
      "TonAPI whitelist; on-chain content points at the project's own domain (2026-12-13)",
      "DeDust pool/vault factory-derived on-chain twice; wallet code + 4 derivation vectors (2026-12-13, docs/ton-jetton-registry.md)",
      "Gap, plainly: no project page naming the contract found; thin pool; wallet code not audited",
    ],
    tonAssetsCommit: null,
    onChainCheckDate: "2026-12-13",
    codeHash: e.walletCodeHash,
  })),
];

export function pinnedJetton(id: string): PinnedJetton | null {
  return PINNED_JETTONS.find((e) => e.id === id) ?? null;
}

/** Master identities ("0:<hex>"), so EQ/UQ/raw forms of a pinned master all match. */
export function pinnedMasterIdentities(
  entries: readonly PinnedJetton[] = PINNED_JETTONS,
): Set<string> {
  return new Set(
    entries.map((e) => tonAddressIdentity(e.master)).filter((x): x is string => x !== null),
  );
}

/**
 * Registry sanity, checked in tests (and cheap enough to trust at module load):
 * unique ids and masters, workchain-0 friendly masters, sane decimals, provenance
 * present, and a cap exactly when sending is enabled. Returns problems, [] = ok.
 */
export function registryProblems(entries: readonly PinnedJetton[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const masters = new Set<string>();
  for (const e of entries) {
    if (!/^[a-z0-9-]{1,32}$/.test(e.id) || ids.has(e.id))
      problems.push(`bad or duplicate id: ${e.id}`);
    ids.add(e.id);
    const identity = e.master.length === 48 ? tonAddressIdentity(e.master) : null;
    if (!identity) problems.push(`${e.id}: master is not a friendly workchain-0 address`);
    else if (masters.has(identity)) problems.push(`${e.id}: duplicate master`);
    else masters.add(identity);
    if (!Number.isInteger(e.decimals) || e.decimals < 0 || e.decimals > 18)
      problems.push(`${e.id}: bad decimals`);
    if (!e.symbol.trim() || !e.name.trim()) problems.push(`${e.id}: missing symbol/name`);
    if (e.sources.length === 0 || e.sources.some((s) => !s.trim()))
      problems.push(`${e.id}: missing provenance`);
    if (e.status === "sendable" && !(e.sendCapUnits !== null && e.sendCapUnits > 0n))
      problems.push(`${e.id}: sendable without a positive unit cap`);
    if (e.status === "read-only" && e.sendCapUnits !== null)
      problems.push(`${e.id}: read-only must not carry a send cap`);
  }
  return problems;
}

/** Elementary units -> decimal string using registry decimals only (never indexer decimals). */
export function formatPinnedUnits(units: string, decimals: number): string {
  if (!/^\d{1,40}$/.test(units) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18)
    return "—";
  if (decimals === 0) return BigInt(units).toString();
  const n = BigInt(units);
  const base = 10n ** BigInt(decimals);
  const frac = (n % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${n / base}.${frac}` : (n / base).toString();
}

/**
 * Decimal string -> elementary units for pinned decimals only. No exponent,
 * sign, or excess precision; zero refused; whole part bounded so a pasted
 * phone number cannot become an astronomical bigint (caps refuse it later
 * anyway). The USDT parser in ton-jetton.ts stays the send path's own.
 */
export function parsePinnedAmount(input: unknown, decimals: number): bigint | null {
  if (typeof input !== "string" || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const s = input.trim();
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(s) ?? /^()\.(\d+)$/.exec(s);
  if (!m || (m[2] ?? "").length > decimals) return null;
  if (decimals === 0 && m[2] !== undefined) return null;
  const units = BigInt(m[1] || "0") * 10n ** BigInt(decimals) + BigInt((m[2] ?? "").padEnd(decimals, "0") || "0");
  return units > 0n ? units : null;
}
