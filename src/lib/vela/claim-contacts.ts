// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim Link Contacts: a name typed at seal time, remembered on this device
 * only, becomes a save prompt after that link is claimed — never a silent save.
 * A claim link is bearer cash: a forwarded or wrong-number claim must not
 * poison the phone book, so the sender explicitly taps Save contact (or
 * Not them) after seeing the address that actually claimed. Saved contacts
 * live in the existing address book (address-book.ts), so Send already taps
 * a name instead of pasting. No phone numbers, no contacts access, no server.
 */
import type { SavedAddress } from "@/lib/vela/address-book";

export const CLAIM_CONTACTS_KEY = "solportal.claim-contacts.v1";
export const CONTACT_NAME_MAX = 32;

export type PendingContact = {
  recordId: string;
  name: string;
  chain: "solana";
  createdAt: number;
};

export type ClaimContactsState = {
  pending: PendingContact[];
  /** Record ids the sender answered Not them / already saved: never prompt again. */
  settled: string[];
};

/** Clean a typed name: collapse space, cap length, refuse control chars. Null = no name. */
export function cleanContactName(raw: string): string | null {
  // eslint-disable-next-line no-control-regex -- refusing control chars in a typed name
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  const name = raw.replace(/\s+/g, " ").trim().slice(0, CONTACT_NAME_MAX).trim();
  return name ? name : null;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

export function parseClaimContacts(raw: string | null): ClaimContactsState | "corrupt" {
  if (!raw) return { pending: [], settled: [] };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return "corrupt";
  }
  if (!isRecord(data) || !Array.isArray(data.pending) || !Array.isArray(data.settled)) return "corrupt";
  const pending: PendingContact[] = [];
  const seen = new Set<string>();
  for (const e of data.pending) {
    if (!isRecord(e)) return "corrupt";
    const name = typeof e.name === "string" ? cleanContactName(e.name) : null;
    if (
      typeof e.recordId !== "string" || !e.recordId || e.recordId.length > 128 ||
      e.chain !== "solana" || !name || name !== e.name ||
      typeof e.createdAt !== "number" || !Number.isFinite(e.createdAt) || e.createdAt <= 0
    ) return "corrupt";
    if (seen.has(e.recordId)) continue;
    seen.add(e.recordId);
    pending.push({ recordId: e.recordId, name, chain: "solana", createdAt: e.createdAt });
  }
  const settled: string[] = [];
  for (const id of data.settled) {
    if (typeof id !== "string" || !id || id.length > 128) return "corrupt";
    if (!settled.includes(id)) settled.push(id);
  }
  return { pending: pending.slice(0, 100), settled: settled.slice(-200) };
}

type KV = Pick<Storage, "getItem" | "setItem">;

export function readClaimContacts(store: KV): ClaimContactsState | "corrupt" {
  try {
    return parseClaimContacts(store.getItem(CLAIM_CONTACTS_KEY));
  } catch {
    return "corrupt";
  }
}

function writeClaimContacts(store: KV, state: ClaimContactsState): boolean {
  try {
    store.setItem(CLAIM_CONTACTS_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/** Remember a pending name for a sealed record. Corrupt store: refuse, preserve. */
export function addPendingContact(store: KV, pending: PendingContact): boolean {
  const state = readClaimContacts(store);
  if (state === "corrupt") return false;
  if (state.settled.includes(pending.recordId)) return false;
  const next = {
    pending: [pending, ...state.pending.filter((p) => p.recordId !== pending.recordId)].slice(0, 100),
    settled: state.settled,
  };
  return writeClaimContacts(store, next);
}

/** Answer a save prompt (saved or Not them): drop pending, never prompt again. */
export function settlePendingContact(store: KV, recordId: string): boolean {
  const state = readClaimContacts(store);
  if (state === "corrupt") return false;
  return writeClaimContacts(store, {
    pending: state.pending.filter((p) => p.recordId !== recordId),
    settled: [...state.settled.filter((id) => id !== recordId), recordId].slice(-200),
  });
}

/** Drop a pending name without settling (take-back: no contact was earned). */
export function dropPendingContact(store: KV, recordId: string): boolean {
  const state = readClaimContacts(store);
  if (state === "corrupt") return false;
  return writeClaimContacts(store, {
    pending: state.pending.filter((p) => p.recordId !== recordId),
    settled: state.settled,
  });
}

/**
 * The text the sender sends from their own Messages app. No amount, no
 * shortener, bearer warning in plain words. The link itself is the money.
 */
export function claimTextMessage(name: string | null, url: string): string {
  const hi = name ? `Hi ${name}, I` : "I";
  return `${hi} sealed a SolPortal claim link for you. Open it to claim to your own wallet address. Please don't forward it — anyone with this link can claim it: ${url}`;
}

/** sms: href that opens the sender's own Messages app with the text ready. No number: sender picks. */
export function claimSmsHref(message: string): string {
  return `sms:?&body=${encodeURIComponent(message)}`;
}

export type SaveDecision =
  | { kind: "save" }
  | { kind: "already"; existing: SavedAddress }
  | { kind: "conflict"; existing: SavedAddress };

/**
 * Decide a save against the address book. Same name + different address is a
 * conflict the sender must resolve explicitly — never a silent overwrite.
 * Same address already saved (any name) is already, with a rename offer only
 * when the name differs.
 */
export function contactSaveDecision(book: SavedAddress[], name: string, address: string): SaveDecision {
  const byAddress = book.find((e) => e.address === address);
  if (byAddress) return { kind: "already", existing: byAddress };
  const byName = book.find((e) => e.name !== null && e.name.toLowerCase() === name.toLowerCase());
  if (byName) return { kind: "conflict", existing: byName };
  return { kind: "save" };
}

export type SweepTxView = {
  keys: string[];
  preLamports: (number | null)[];
  postLamports: (number | null)[];
  tokenPre: { accountIndex: number; mint: string; owner?: string; amountRaw: string }[];
  tokenPost: { accountIndex: number; mint: string; owner?: string; amountRaw: string }[];
};

/**
 * Who claimed, from the sweep transaction alone. For a token claim, the
 * owner whose balance of the exact mint rose most. For SOL, the account
 * whose lamports rose most (the fee leg is smaller than the claim). The
 * claim account itself never counts. A tie or no gain is ambiguous: null,
 * and no save card is shown rather than guessing a person.
 */
export function claimedToFromSweep(tx: SweepTxView, claimAddress: string, mint: string | null): string | null {
  if (mint) {
    const gains = new Map<string, bigint>();
    const pre = new Map<string, bigint>();
    for (const b of tx.tokenPre) {
      if (b.mint !== mint || !b.owner) continue;
      pre.set(b.owner, (pre.get(b.owner) ?? 0n) + BigInt(b.amountRaw || "0"));
    }
    for (const b of tx.tokenPost) {
      if (b.mint !== mint || !b.owner) continue;
      gains.set(b.owner, (gains.get(b.owner) ?? 0n) + BigInt(b.amountRaw || "0"));
    }
    let best: string | null = null;
    let bestGain = 0n;
    let tied = false;
    for (const [owner, post] of gains) {
      if (owner === claimAddress) continue;
      const gain = post - (pre.get(owner) ?? 0n);
      if (gain > bestGain) { best = owner; bestGain = gain; tied = false; }
      else if (gain === bestGain && gain > 0n) tied = true;
    }
    return tied ? null : best;
  }
  let best: string | null = null;
  let bestGain = 0;
  let tied = false;
  tx.keys.forEach((key, i) => {
    if (key === claimAddress) return;
    const gain = (tx.postLamports[i] ?? 0) - (tx.preLamports[i] ?? 0);
    if (gain > bestGain) { best = key; bestGain = gain; tied = false; }
    else if (gain === bestGain && gain > 0) tied = true;
  });
  return tied ? null : best;
}
