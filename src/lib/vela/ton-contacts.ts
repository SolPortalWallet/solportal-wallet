// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * TON contacts: public friendly addresses the user saves on this device only.
 * No server, tracking, keys, seeds, comments or memos are stored. EQ… and UQ…
 * forms of one account are one contact; the form saved most recently is kept,
 * because its bounce tag is part of what the user reviews before sending.
 */
import { tonAddressIdentity } from "./ton-parse.ts";
import { checkTonRecipient } from "./ton-send.ts";

export const TON_CONTACTS_KEY = "solportal.ton.contacts.v1";
export const TON_CONTACTS_MAX = 50;
export const TON_CONTACT_NAME_MAX = 32;
const EVENT = "solportal:ton-contacts";

export type TonContact = { address: string; name: string; savedAt: number };

export function cleanTonContactName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value
    .normalize("NFKC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean ? [...clean].slice(0, TON_CONTACT_NAME_MAX).join("") : null;
}

export function parseTonContacts(raw: string | null): TonContact[] {
  if (!raw) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const out: TonContact[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const check = checkTonRecipient(r.address);
    const name = cleanTonContactName(r.name);
    if (!check.ok || !name) continue;
    const id = tonAddressIdentity(check.address);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ address: check.address, name, savedAt: typeof r.savedAt === "number" && Number.isFinite(r.savedAt) ? r.savedAt : 0 });
    if (out.length >= TON_CONTACTS_MAX) break;
  }
  return out;
}

export function upsertTonContact(book: TonContact[], address: string, name: string, now: number): TonContact[] | null {
  const check = checkTonRecipient(address);
  const clean = cleanTonContactName(name);
  if (!check.ok || !clean) return null;
  const id = tonAddressIdentity(check.address);
  return [{ address: check.address, name: clean, savedAt: now }, ...book.filter((c) => tonAddressIdentity(c.address) !== id)].slice(0, TON_CONTACTS_MAX);
}

export function removeTonContact(book: TonContact[], address: string): TonContact[] {
  const id = tonAddressIdentity(address);
  return id ? book.filter((c) => tonAddressIdentity(c.address) !== id) : book;
}

export function tonContactFor(book: TonContact[], address: string | null | undefined): TonContact | null {
  if (!address) return null;
  const id = tonAddressIdentity(address);
  return id ? book.find((c) => tonAddressIdentity(c.address) === id) ?? null : null;
}

export function readTonContacts(): TonContact[] {
  try { return parseTonContacts(localStorage.getItem(TON_CONTACTS_KEY)); } catch { return []; }
}

function write(book: TonContact[]): TonContact[] {
  try { localStorage.setItem(TON_CONTACTS_KEY, JSON.stringify(book)); } catch { /* private mode */ }
  window.dispatchEvent(new Event(EVENT));
  return book;
}

export function saveTonContact(address: string, name: string): TonContact[] | null {
  const next = upsertTonContact(readTonContacts(), address, name, Date.now());
  return next ? write(next) : null;
}

export function deleteTonContact(address: string): TonContact[] {
  return write(removeTonContact(readTonContacts(), address));
}

export function onTonContactsChange(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", fn);
  return () => { window.removeEventListener(EVENT, fn); window.removeEventListener("storage", fn); };
}
