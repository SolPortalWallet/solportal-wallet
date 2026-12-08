// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Audit L4: the sandbox wallet's demo phrase is no longer written to localStorage in plain text.
 *
 * Each phrase is sealed with AES-GCM-256 under a per-browser key that is generated with
 * WebCrypto as NON-EXTRACTABLE and kept in IndexedDB. Only `{ v, iv, ct }` reaches localStorage, so
 * a copied localStorage dump, a synced profile or a storage-reading extension no longer shows the
 * words. Script running on the SolPortal origin can still ask the browser to decrypt (the key
 * never leaves the browser, but it can be used there); this is defence in depth for demo phrases
 * that are never funded and never valid BIP39 (crypto.ts), not a mainnet keystore.
 *
 * Hydration stays synchronous: the persisted state loads with `phrase: null` plus `phraseSealed`,
 * and `restoreSealedPhrases` fills the words back in a moment later. Older saves with a plain
 * phrase still load and are re-saved sealed on the next write. If IndexedDB or WebCrypto is
 * unavailable, the old plain-text behaviour is kept so the sandbox keeps working.
 */
import type { StateStorage } from "zustand/middleware";

export type SealedPhrase = { v: 1; iv: string; ct: string };

type WalletLike = { address?: unknown; phrase?: unknown; phraseSealed?: unknown };

/** Resolves the device key, or null when sealing isn't possible in this browser. */
export type PhraseKeyProvider = () => Promise<CryptoKey | null>;

const DB_NAME = "solportal-sandbox";
const DB_STORE = "keys";
const KEY_ID = "phrase-v1";

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
}

function unb64(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function aad(address: string): Uint8Array<ArrayBuffer> {
  const bytes = new TextEncoder().encode(`solportal-sandbox-phrase-v1:${address}`);
  const out = new Uint8Array(new ArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
}

export function newPhraseKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** Seals the words, bound to the wallet address (a sealed phrase can't be moved to another wallet). */
export async function sealPhrase(
  words: string[],
  address: string,
  key: CryptoKey,
): Promise<SealedPhrase> {
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const pt = new TextEncoder().encode(words.join(" "));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(address) }, key, pt),
  );
  return { v: 1, iv: b64(iv), ct: b64(ct) };
}

/** The words, or null when the blob is malformed, for another wallet, or under another key. */
export async function openPhrase(
  sealed: unknown,
  address: string,
  key: CryptoKey,
): Promise<string[] | null> {
  if (!isSealedPhrase(sealed)) return null;
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(sealed.iv), additionalData: aad(address) },
      key,
      unb64(sealed.ct),
    );
    const words = new TextDecoder().decode(pt).split(" ").filter(Boolean);
    return words.length ? words : null;
  } catch {
    return null;
  }
}

export function isSealedPhrase(value: unknown): value is SealedPhrase {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<SealedPhrase>;
  return v.v === 1 && typeof v.iv === "string" && typeof v.ct === "string";
}

/* ---------------- device key in IndexedDB ---------------- */

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbKey(): Promise<CryptoKey | null> {
  if (typeof indexedDB === "undefined" || typeof crypto === "undefined" || !crypto.subtle)
    return null;
  const open = indexedDB.open(DB_NAME, 1);
  open.onupgradeneeded = () => {
    if (!open.result.objectStoreNames.contains(DB_STORE)) open.result.createObjectStore(DB_STORE);
  };
  const db = await idbRequest(open);
  try {
    const existing = await idbRequest(
      db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(KEY_ID),
    );
    if (existing instanceof CryptoKey) return existing;
    const key = await newPhraseKey();
    const tx = db.transaction(DB_STORE, "readwrite");
    // `add` fails if another tab created the key first; then read theirs.
    try {
      await idbRequest(tx.objectStore(DB_STORE).add(key, KEY_ID));
      return key;
    } catch {
      const theirs = await idbRequest(
        db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(KEY_ID),
      );
      return theirs instanceof CryptoKey ? theirs : null;
    }
  } finally {
    db.close();
  }
}

let keyPromise: Promise<CryptoKey | null> | null = null;
let provider: PhraseKeyProvider = () => {
  keyPromise ??= idbKey().catch(() => null);
  return keyPromise;
};

/** Test hook: swap the key source (Node has no IndexedDB). Pass null to restore the default. */
export function setPhraseKeyProvider(next: PhraseKeyProvider | null): void {
  keyPromise = null;
  cache.clear();
  provider =
    next ??
    (() => {
      keyPromise ??= idbKey().catch(() => null);
      return keyPromise;
    });
}

/* ---------------- sealing storage for zustand persist ---------------- */

/** phrase + address -> its sealed blob, so routine saves don't re-encrypt. */
const cache = new Map<string, SealedPhrase>();
const cacheKey = (words: string[], address: string) => `${address}\u0000${words.join(" ")}`;

function wallets(state: Record<string, unknown>): WalletLike[] {
  const out: WalletLike[] = [];
  const top = state.wallet as WalletLike | null | undefined;
  if (top && typeof top === "object") out.push(top);
  if (Array.isArray(state.accounts)) {
    for (const account of state.accounts as Array<{ wallet?: WalletLike | null }>) {
      if (account?.wallet && typeof account.wallet === "object") out.push(account.wallet);
    }
  }
  return out;
}

function plainWords(w: WalletLike): string[] | null {
  return Array.isArray(w.phrase) &&
    w.phrase.every((x) => typeof x === "string") &&
    w.phrase.length > 0
    ? (w.phrase as string[])
    : null;
}

/** Replaces cached plain phrases with their sealed blobs. Returns the phrases still to seal. */
function sealFromCache(
  state: Record<string, unknown>,
): Array<{ words: string[]; address: string }> {
  const missing: Array<{ words: string[]; address: string }> = [];
  for (const w of wallets(state)) {
    const words = plainWords(w);
    if (!words) continue;
    const address = typeof w.address === "string" ? w.address : "";
    const sealed = cache.get(cacheKey(words, address));
    if (sealed) {
      w.phrase = null;
      w.phraseSealed = sealed;
    } else {
      missing.push({ words, address });
    }
  }
  return missing;
}

const pending = new Map<string, string>();
let writes: Promise<void> = Promise.resolve();

/** Resolves once every queued sealed write has reached storage (tests, and before a reload). */
export function flushPhraseWrites(): Promise<void> {
  return writes;
}

/**
 * A zustand StateStorage over `base` (localStorage) that never writes a plain sandbox phrase
 * when the device key is available. Writes that need a new seal wait for it, newest value wins.
 */
export function sealedPhraseStorage(
  base: () => Pick<Storage, "getItem" | "setItem" | "removeItem">,
): StateStorage {
  const writeNow = (name: string, value: string): boolean => {
    let parsed: { state?: Record<string, unknown> } | null = null;
    try {
      parsed = JSON.parse(value) as { state?: Record<string, unknown> };
    } catch {
      base().setItem(name, value);
      return true;
    }
    const state = parsed?.state;
    if (!state || typeof state !== "object") {
      base().setItem(name, value);
      return true;
    }
    if (sealFromCache(state).length > 0) return false;
    base().setItem(name, JSON.stringify(parsed));
    return true;
  };

  return {
    getItem: (name) => base().getItem(name),
    removeItem: (name) => {
      pending.delete(name);
      base().removeItem(name);
    },
    setItem: (name, value) => {
      if (writeNow(name, value)) {
        pending.delete(name);
        return;
      }
      const first = !pending.has(name);
      pending.set(name, value);
      if (!first) return; // a seal for this key is already running; it writes the newest value
      writes = writes.then(async () => {
        try {
          const key = await provider();
          for (;;) {
            const latest = pending.get(name);
            if (latest === undefined) return;
            if (!key) {
              // No IndexedDB/WebCrypto here: keep the pre-L4 behaviour so the sandbox still works.
              pending.delete(name);
              base().setItem(name, latest);
              return;
            }
            const parsed = JSON.parse(latest) as { state: Record<string, unknown> };
            for (const { words, address } of sealFromCache(parsed.state)) {
              cache.set(cacheKey(words, address), await sealPhrase(words, address, key));
            }
            if (pending.get(name) !== latest) continue; // newer state arrived while sealing
            pending.delete(name);
            writeNow(name, latest);
            return;
          }
        } catch {
          const latest = pending.get(name);
          pending.delete(name);
          if (latest !== undefined) base().setItem(name, latest);
        }
      });
    },
  };
}

/**
 * Opens every sealed phrase among `list` (the top-level wallet and each account's wallet).
 * Returns address -> words for the ones that opened. Each opened phrase is cached, so the next
 * save reuses its blob instead of re-encrypting. Empty when nothing is sealed or no key exists.
 */
export async function openSealedPhrases(
  list: Array<WalletLike | null | undefined>,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const sealed = list.filter((w): w is WalletLike =>
    Boolean(w && !plainWords(w) && isSealedPhrase(w.phraseSealed) && typeof w.address === "string"),
  );
  if (!sealed.length) return out;
  const key = await provider();
  if (!key) return out;
  for (const w of sealed) {
    const address = w.address as string;
    if (out.has(address)) continue;
    const words = await openPhrase(w.phraseSealed, address, key);
    if (!words) continue;
    cache.set(cacheKey(words, address), w.phraseSealed as SealedPhrase);
    out.set(address, words);
  }
  return out;
}
