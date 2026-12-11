// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Several Mainnet Wallets on one device (pure storage logic, testable with a fake Storage).
 *
 * STORAGE CONTRACT
 * - The first wallet is, and stays, the original vault under MAINNET_VAULT_KEY
 *   ("solportal.mainnet.vault.v1"). It is deleted only by the user's typed-confirmation
 *   "Remove from this device" on that wallet (removeWallet("primary")). The one other write is
 *   rewriteLegacyVault: the SAME wallet (address and kind checked) re-encrypted under the new
 *   SolPortal password during a password change/reset, after the keyring proved the new copy
 *   decrypts, so the old password stops opening the backup copy (audit M12).
 * - Extra wallets live under MAINNET_VAULTS_KEY as a JSON list of {id, name, address, vault}.
 *   Each vault is its own AES-GCM/PBKDF2 blob with its own password (the same password is allowed).
 * - The active wallet id lives under MAINNET_ACTIVE_KEY. Losing it just falls back to the first wallet.
 * - Entries that don't parse are skipped when reading but are written back untouched, never dropped.
 * - Since the one-password update, a wallet added while SolPortal is unlocked has no password vault
 *   of its own: its entry is {id, name, address, kind, store: "mk"} and its secret is sealed under the
 *   master key (see mainnet-keyring.ts). Older app versions skip such entries but keep them on write.
 */
import { parseVaultRecord, MAINNET_VAULT_KEY, type StoredSecret, type VaultRecord } from "@/lib/vela/mainnet-core";

/** Never change these values. */
export const MAINNET_VAULTS_KEY = "solportal.mainnet.vaults.v1";
export const MAINNET_ACTIVE_KEY = "solportal.mainnet.active.v1";
/** Name of the original wallet (v1 key). Safe to lose: the default name shows again. */
export const MAINNET_PRIMARY_NAME_KEY = "solportal.mainnet.primary-name.v1";

export const PRIMARY_WALLET_ID = "primary";
export const MAX_MAINNET_WALLETS = 10;
export const DEFAULT_PRIMARY_NAME = "Mainnet Wallet";
export const MAX_NAME_LENGTH = 32;

export type MainnetWallet = {
  id: string;
  name: string;
  address: string;
  kind: StoredSecret["kind"];
  /** The wallet's own password vault (legacy). null for wallets that only exist under the SolPortal password. */
  vault: VaultRecord | null;
  primary: boolean;
};

export type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type StoredEntry = { id: string; name: string; address: string; kind: StoredSecret["kind"]; vault: VaultRecord | null };
type RawEntry = { id?: unknown; name?: unknown; address?: unknown; kind?: unknown; vault?: unknown; store?: unknown };

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Raw list under MAINNET_VAULTS_KEY, unknown/broken entries included (so a write never drops them). */
function readRawExtras(store: KeyValueStore): unknown[] {
  try {
    const raw = store.getItem(MAINNET_VAULTS_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function parseEntry(item: unknown): StoredEntry | null {
  if (!item || typeof item !== "object") return null;
  const e = item as RawEntry;
  if (typeof e.id !== "string" || !e.id || e.id === PRIMARY_WALLET_ID) return null;
  const name = typeof e.name === "string" && e.name.trim() ? e.name : "Wallet";
  if (e.store === "mk" && e.vault === undefined) {
    if (typeof e.address !== "string" || !ADDRESS_RE.test(e.address)) return null;
    const kind = e.kind === "mnemonic" ? "mnemonic" : "secretKey";
    return { id: e.id, name, address: e.address, kind, vault: null };
  }
  const vault = parseVaultRecord(JSON.stringify(e.vault ?? null));
  if (!vault) return null;
  if (typeof e.address === "string" && e.address !== vault.address) return null;
  return { id: e.id, name, address: vault.address, kind: vault.kind, vault };
}

function writeExtras(store: KeyValueStore, list: unknown[]): void {
  const json = JSON.stringify(list);
  store.setItem(MAINNET_VAULTS_KEY, json);
  if (store.getItem(MAINNET_VAULTS_KEY) !== json) throw new Error("This browser wouldn't save the wallet (private mode?).");
}

export function cleanName(name: string, fallback: string): string {
  const n = name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
  return n || fallback;
}

/** Every Mainnet Wallet on this device. The original v1 vault is always first. */
export function listWallets(store: KeyValueStore): MainnetWallet[] {
  const out: MainnetWallet[] = [];
  let primary: VaultRecord | null = null;
  try {
    primary = parseVaultRecord(store.getItem(MAINNET_VAULT_KEY));
  } catch {
    primary = null;
  }
  if (primary) {
    let name = DEFAULT_PRIMARY_NAME;
    try {
      name = cleanName(store.getItem(MAINNET_PRIMARY_NAME_KEY) ?? "", DEFAULT_PRIMARY_NAME);
    } catch {
      /* default name */
    }
    out.push({ id: PRIMARY_WALLET_ID, name, address: primary.address, kind: primary.kind, vault: primary, primary: true });
  }
  const seen = new Set(out.map((w) => w.address));
  for (const item of readRawExtras(store)) {
    const e = parseEntry(item);
    if (!e || seen.has(e.address)) continue;
    seen.add(e.address);
    out.push({ ...e, primary: false });
  }
  // Two wallets with the same name look like one wallet on Home and in the switcher. Tell them apart.
  const used = new Set<string>();
  for (const w of out) {
    let name = w.name;
    if (used.has(name.toLowerCase())) name = `${w.name.slice(0, MAX_NAME_LENGTH - 7)} ${w.address.slice(0, 4)}…`;
    used.add(name.toLowerCase());
    w.name = name;
  }
  return out;
}

export function readActiveId(store: KeyValueStore): string | null {
  try {
    return store.getItem(MAINNET_ACTIVE_KEY);
  } catch {
    return null;
  }
}

/** The wallet features act on: the stored active id if it still exists, else the first wallet. */
export function activeWallet(store: KeyValueStore): MainnetWallet | null {
  const list = listWallets(store);
  const id = readActiveId(store);
  return list.find((w) => w.id === id) ?? list[0] ?? null;
}

export function setActiveWallet(store: KeyValueStore, id: string): MainnetWallet {
  const w = listWallets(store).find((x) => x.id === id);
  if (!w) throw new Error("That wallet isn't on this device.");
  store.setItem(MAINNET_ACTIVE_KEY, id);
  return w;
}

export function canAddWallet(store: KeyValueStore): boolean {
  return listWallets(store).length < MAX_MAINNET_WALLETS;
}

function newId(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `w_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Adds a wallet and makes it active. Pass `vault` for a wallet with its own password vault (legacy
 * format), or `address` + `kind` for one sealed under the SolPortal password. Never touches the
 * v1 key. Refuses an 11th wallet and an address that is already on this device.
 */
export function addWallet(
  store: KeyValueStore,
  input: { name: string; vault: VaultRecord } | { name: string; address: string; kind: StoredSecret["kind"] },
): MainnetWallet {
  const list = listWallets(store);
  const address = "vault" in input ? input.vault.address : input.address;
  if (list.length >= MAX_MAINNET_WALLETS) throw new Error(`You can keep up to ${MAX_MAINNET_WALLETS} mainnet wallets on this device. Remove one first.`);
  const dup = list.find((w) => w.address === address);
  if (dup) throw new Error(`This wallet is already on this device as "${dup.name}".`);
  const id = newId();
  const name = cleanName(input.name, `Wallet ${list.length + 1}`);
  const stored =
    "vault" in input
      ? { id, name, address, vault: input.vault }
      : { id, name, address, kind: input.kind, store: "mk" as const };
  writeExtras(store, [...readRawExtras(store), stored]);
  store.setItem(MAINNET_ACTIVE_KEY, id);
  const kind = "vault" in input ? input.vault.kind : input.kind;
  return { id, name, address, kind, vault: "vault" in input ? input.vault : null, primary: false };
}

export function renameWallet(store: KeyValueStore, id: string, name: string): void {
  if (id === PRIMARY_WALLET_ID) {
    store.setItem(MAINNET_PRIMARY_NAME_KEY, cleanName(name, DEFAULT_PRIMARY_NAME));
    return;
  }
  const raw = readRawExtras(store);
  let found = false;
  const next = raw.map((item) => {
    const e = parseEntry(item);
    if (!e || e.id !== id) return item;
    found = true;
    return { ...(item as object), name: cleanName(name, e.name) };
  });
  if (!found) throw new Error("That wallet isn't on this device.");
  writeExtras(store, next);
}

/**
 * Deletes ONE wallet's encrypted key from this device. Only called from the typed REMOVE
 * confirmation. The primary id deletes the v1 key (as the single-wallet app always did).
 */
export function removeWallet(store: KeyValueStore, id: string): void {
  if (id === PRIMARY_WALLET_ID) {
    store.removeItem(MAINNET_VAULT_KEY);
    try {
      store.removeItem(MAINNET_PRIMARY_NAME_KEY);
    } catch {
      /* name only */
    }
  } else {
    const raw = readRawExtras(store);
    const next = raw.filter((item) => parseEntry(item)?.id !== id);
    if (next.length === raw.length) throw new Error("That wallet isn't on this device.");
    if (next.length === 0) store.removeItem(MAINNET_VAULTS_KEY);
    else writeExtras(store, next);
  }
  if (readActiveId(store) === id) store.removeItem(MAINNET_ACTIVE_KEY);
}

/** True when any Mainnet Wallet (v1 or extra) is stored. Cheap check for first paint. */
export function hasAnyMainnetWallet(store: KeyValueStore): boolean {
  return listWallets(store).length > 0;
}

/**
 * The wallet-list writes a forgot-password reset makes (mainnet-keyring.ts's RecoveryWalletOps),
 * handed to the keystore module so it never imports this one. The primary wallet is never removed
 * here; a reset may only re-encrypt the ACTIVE wallet's own legacy copy under the new password
 * (rewriteLegacyVault), never delete it or touch another wallet's.
 */
/**
 * Replaces ONE wallet's legacy password vault with the same wallet re-encrypted under a new
 * password (audit M12: a password change/reset must revoke the old password's backup copy, not
 * leave it opening forever). The caller (mainnet-keyring.ts) proves the new record decrypts to
 * this wallet before calling; this only refuses anything that isn't the same wallet (same id,
 * address and kind as the stored entry) and reads the write back. Never deletes a vault, never
 * touches another entry (unknown entries included), and the v1 key stays the v1 key.
 */
export function rewriteLegacyVault(store: KeyValueStore, wallet: Pick<MainnetWallet, "id" | "address">, record: VaultRecord): void {
  if (record.address !== wallet.address) throw new Error("That backup copy is for a different wallet. Nothing was changed.");
  if (wallet.id === PRIMARY_WALLET_ID) {
    const current = parseVaultRecord(store.getItem(MAINNET_VAULT_KEY));
    if (!current || current.address !== record.address || current.kind !== record.kind)
      throw new Error("The original wallet changed. Nothing was changed.");
    const json = JSON.stringify(record);
    store.setItem(MAINNET_VAULT_KEY, json);
    if (store.getItem(MAINNET_VAULT_KEY) !== json) throw new Error("This browser wouldn't save the wallet (private mode?).");
    return;
  }
  const raw = readRawExtras(store);
  let found = false;
  const next = raw.map((item) => {
    const e = parseEntry(item);
    if (!e || e.id !== wallet.id) return item;
    if (!e.vault || e.vault.address !== record.address || e.vault.kind !== record.kind)
      throw new Error("That wallet changed. Nothing was changed.");
    found = true;
    return { ...(item as object), vault: record };
  });
  if (!found) throw new Error("That wallet isn't on this device.");
  writeExtras(store, next);
}

/** The legacy-vault write a password change/reset may make, handed to the keystore module. */
export function legacyVaultOps(store: KeyValueStore): { keys: string[]; rewriteVault: (wallet: Pick<MainnetWallet, "id" | "address">, record: VaultRecord) => void } {
  return {
    keys: [MAINNET_VAULT_KEY, MAINNET_VAULTS_KEY],
    rewriteVault: (wallet, record) => rewriteLegacyVault(store, wallet, record),
  };
}

export function recoveryWalletOps(store: KeyValueStore): { keys: string[]; removeWallet: (id: string) => void; setActive: (id: string) => void; rewriteVault: (wallet: Pick<MainnetWallet, "id" | "address">, record: VaultRecord) => void } {
  return {
    keys: [MAINNET_VAULT_KEY, MAINNET_VAULTS_KEY, MAINNET_ACTIVE_KEY],
    rewriteVault: (wallet, record) => rewriteLegacyVault(store, wallet, record),
    removeWallet: (id) => {
      if (id === PRIMARY_WALLET_ID) throw new Error("The original wallet is never removed by a password reset.");
      removeWallet(store, id);
    },
    setActive: (id) => {
      setActiveWallet(store, id);
    },
  };
}
