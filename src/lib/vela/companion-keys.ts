// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Companion other-chain addresses for a wallet imported from a Solana private key.
 * A fresh, independent BIP39 phrase (never derived from the Solana key) is sealed
 * under the existing master key in a sidecar store. Old builds ignore the sidecar
 * and still unlock the Solana wallet. Phase 1: receive/balance/external-deposit
 * for EVM/BTC; native ETH (PR3) and pinned USDC/USDT ERC-20 (PR4) sending sign
 * with this companion key under beta caps; BNB (PR5) and BTC (PR6) sending sign with this companion key under beta caps.
 */
import { openBlob, sealBlob } from "@/lib/vela/mainnet-keyring";
import { deriveMultichainAddresses, type MultichainAddresses } from "@/lib/vela/mainnet-multichain";
import type { KeyValueStore } from "@/lib/vela/mainnet-wallets";

export const COMPANION_KEY = "solportal.mainnet.companions.v1";
const purpose = (address: string) => `${address}:companion:v1`;

export type CompanionEntry = { v: 1; address: string; iv: string; ct: string; at: number; backupVerified: true };

function rawList(store: KeyValueStore): unknown[] {
  try {
    const raw = store.getItem(COMPANION_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}
function parse(item: unknown): CompanionEntry | null {
  if (!item || typeof item !== "object") return null;
  const e = item as Partial<CompanionEntry>;
  if (e.v !== 1 || typeof e.address !== "string" || typeof e.iv !== "string" || typeof e.ct !== "string" || e.backupVerified !== true) return null;
  return e as CompanionEntry;
}
export function companionFor(store: KeyValueStore, address: string): CompanionEntry | null {
  return rawList(store).map(parse).find((e) => e?.address === address) ?? null;
}
export function hasCompanion(store: KeyValueStore, address: string): boolean {
  return companionFor(store, address) !== null;
}
function writeList(store: KeyValueStore, list: unknown[]): void {
  const json = JSON.stringify(list);
  store.setItem(COMPANION_KEY, json);
  if (store.getItem(COMPANION_KEY) !== json) throw new Error("This browser wouldn't save the companion addresses (private mode?). Nothing was changed.");
}

/** Open the companion phrase. Throws (fail closed) on corrupt/orphaned entries. */
export async function openCompanionPhrase(mk: Uint8Array, store: KeyValueStore, address: string): Promise<string | null> {
  const entry = companionFor(store, address);
  if (!entry) return null;
  let plain: string;
  try { plain = await openBlob(mk, purpose(address), entry); }
  catch { throw new Error("Companion addresses couldn't be opened with your SolPortal password. Nothing was changed."); }
  const parsed = JSON.parse(plain) as { phrase?: unknown };
  if (typeof parsed.phrase !== "string") throw new Error("Companion addresses are damaged. Nothing was changed.");
  deriveMultichainAddresses(parsed.phrase); // validate before any use
  return parsed.phrase;
}
export async function companionAddresses(mk: Uint8Array, store: KeyValueStore, address: string): Promise<MultichainAddresses | null> {
  const phrase = await openCompanionPhrase(mk, store, address);
  return phrase ? deriveMultichainAddresses(phrase) : null;
}

/**
 * Seal a companion phrase after backup verification. Refuses to overwrite a
 * readable existing companion; an entry orphaned by a password recovery (new
 * master key, cannot open) may be replaced by re-attaching the backed-up phrase.
 * Unknown/corrupt entries for other wallets are preserved.
 */
export async function attachCompanion(mk: Uint8Array, store: KeyValueStore, address: string, phrase: string, backupVerified: boolean): Promise<MultichainAddresses> {
  if (!backupVerified) throw new Error("Back up the companion phrase first. Addresses stay hidden until backup is verified.");
  const addresses = deriveMultichainAddresses(phrase); // throws on invalid phrase
  const existing = companionFor(store, address);
  if (existing) {
    let readable = true;
    try { await openCompanionPhrase(mk, store, address); } catch { readable = false; }
    if (readable) throw new Error("This wallet already has companion addresses. They were not replaced.");
  }
  const blob = await sealBlob(mk, purpose(address), JSON.stringify({ phrase: phrase.trim().toLowerCase().replace(/\s+/g, " ") }));
  const entry: CompanionEntry = { v: 1, address, ...blob, at: Date.now(), backupVerified: true };
  const before = store.getItem(COMPANION_KEY);
  try {
    const kept = rawList(store).filter((item) => parse(item)?.address !== address);
    writeList(store, [...kept, entry]);
    const back = await companionAddresses(mk, store, address);
    if (!back || back.evm !== addresses.evm || back.btc !== addresses.btc || back.ton !== addresses.ton) throw new Error("Couldn't verify companion addresses. Nothing was changed.");
  } catch (error) {
    try { if (before === null) store.removeItem(COMPANION_KEY); else store.setItem(COMPANION_KEY, before); } catch { /* best effort */ }
    throw error;
  }
  return addresses;
}

export function removeCompanion(store: KeyValueStore, address: string): void {
  const raw = rawList(store);
  const next = raw.filter((item) => parse(item)?.address !== address);
  if (next.length === raw.length) return;
  if (next.length === 0) store.removeItem(COMPANION_KEY);
  else writeList(store, next);
}
