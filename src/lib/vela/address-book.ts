// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet address book: recipients the user chose to save after a send, with an optional name.
 * Plain localStorage (public addresses only, never keys), fixed key, capped size.
 */
export const ADDRESS_BOOK_KEY = "solportal.mainnet.addressbook.v1";
export const ADDRESS_BOOK_MAX = 50;
export const ADDRESS_NAME_MAX = 32;
const BOOK_EVENT = "solportal:address-book";

export type SavedAddress = { address: string; name: string | null; savedAt: number };

/** Parses whatever is stored; drops junk entries and duplicates (first one wins). */
export function parseAddressBook(
  raw: string | null,
  isAddress: (v: string) => boolean,
): SavedAddress[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const out: SavedAddress[] = [];
  for (const e of data) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    const address = typeof r.address === "string" ? r.address.trim() : "";
    if (!isAddress(address) || seen.has(address)) continue;
    seen.add(address);
    const name =
      typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, ADDRESS_NAME_MAX) : null;
    out.push({ address, name, savedAt: typeof r.savedAt === "number" ? r.savedAt : 0 });
  }
  return out.slice(0, ADDRESS_BOOK_MAX);
}

/** Adds (or renames) an entry; newest first, capped. Pure. */
export function addToAddressBook(
  book: SavedAddress[],
  address: string,
  name: string | null,
  now: number,
): SavedAddress[] {
  const clean = name && name.trim() ? name.trim().slice(0, ADDRESS_NAME_MAX) : null;
  const rest = book.filter((e) => e.address !== address);
  return [{ address, name: clean, savedAt: now }, ...rest].slice(0, ADDRESS_BOOK_MAX);
}

export function isSavedAddress(book: SavedAddress[], address: string): boolean {
  return book.some((e) => e.address === address);
}

export function readAddressBook(isAddress: (v: string) => boolean): SavedAddress[] {
  try {
    return parseAddressBook(localStorage.getItem(ADDRESS_BOOK_KEY), isAddress);
  } catch {
    return [];
  }
}

export function saveToAddressBook(
  address: string,
  name: string | null,
  isAddress: (v: string) => boolean,
): SavedAddress[] {
  const next = addToAddressBook(readAddressBook(isAddress), address, name, Date.now());
  try {
    localStorage.setItem(ADDRESS_BOOK_KEY, JSON.stringify(next));
  } catch {
    /* private mode: nothing saved */
  }
  window.dispatchEvent(new Event(BOOK_EVENT));
  return next;
}

/** Removes one entry by exact address (Claim Link Contacts delete / replace). */
export function removeFromAddressBook(
  address: string,
  isAddress: (v: string) => boolean,
): SavedAddress[] {
  const next = readAddressBook(isAddress).filter((e) => e.address !== address);
  try {
    localStorage.setItem(ADDRESS_BOOK_KEY, JSON.stringify(next));
  } catch {
    /* private mode: nothing saved */
  }
  window.dispatchEvent(new Event(BOOK_EVENT));
  return next;
}

export function onAddressBookChange(fn: () => void): () => void {
  window.addEventListener(BOOK_EVENT, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(BOOK_EVENT, fn);
    window.removeEventListener("storage", fn);
  };
}
