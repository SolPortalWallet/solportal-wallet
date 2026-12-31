// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Encrypted recall backup: export sender claim records (with opened fragments) under a
 * user passphrase, import on another device and re-seal locally. No server, no custody.
 * File is bearer-equivalent if passphrase is weak/shared — UI must say so plainly.
 */
import { claimKeypair, decodeClaimFragment } from "@/lib/vela/claim-link";
import type { ClaimLinkRecord } from "@/lib/vela/claim-store";

export const RECALL_BACKUP_KIND = "solportal-claim-recall-backup";
const AAD = new TextEncoder().encode("solportal.claim-recall-backup.v1");
const ITERATIONS = 600_000;
export type RecallBackupRecord = Omit<ClaimLinkRecord, "secret"> & { fragment: string };
export type RecallBackupFile = { kind: typeof RECALL_BACKUP_KIND; v: 1; kdf: "PBKDF2-SHA256"; iterations: number; salt: string; iv: string; ct: string };

const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (t: string) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));

async function derive(passphrase: string, salt: Uint8Array, iterations: number, min = 10): Promise<CryptoKey> {
  passphrase = passphrase.normalize("NFC");
  if ([...passphrase].length < min) throw new Error(`Use a backup passphrase of at least ${min} characters.`);
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function encryptRecallBackup(records: RecallBackupRecord[], passphrase: string): Promise<RecallBackupFile> {
  if (!records.length) throw new Error("No claim links to back up yet.");
  for (const r of records) {
    const decoded = decodeClaimFragment(r.fragment);
    if (!decoded || decoded.network !== r.network || claimKeypair(decoded.seed).publicKey.toBase58() !== r.claimAddress || r.id !== r.claimAddress) throw new Error("A claim link could not be backed up safely. Nothing was exported.");
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(passphrase, salt, ITERATIONS, 16);
  const plain = new TextEncoder().encode(JSON.stringify({ v: 1, exportedAt: Date.now(), records }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: AAD as BufferSource }, key, plain as BufferSource));
  return { kind: RECALL_BACKUP_KIND, v: 1, kdf: "PBKDF2-SHA256", iterations: ITERATIONS, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

export async function decryptRecallBackup(fileText: string, passphrase: string): Promise<RecallBackupRecord[]> {
  let file: RecallBackupFile;
  try { file = JSON.parse(fileText) as RecallBackupFile; } catch { throw new Error("That backup file could not be read. Nothing was imported."); }
  if (file.kind !== RECALL_BACKUP_KIND || file.v !== 1 || file.kdf !== "PBKDF2-SHA256" || !Number.isInteger(file.iterations) || file.iterations !== ITERATIONS) {
    throw new Error("That is not a SolPortal recall backup. Nothing was imported.");
  }
  try { if (unb64(file.salt).length !== 16 || unb64(file.iv).length !== 12 || file.ct.length > 2_000_000) throw new Error("bad"); } catch { throw new Error("That backup file could not be read. Nothing was imported."); }
  let plain: ArrayBuffer;
  try {
    const key = await derive(passphrase, unb64(file.salt), file.iterations);
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(file.iv) as BufferSource, additionalData: AAD as BufferSource }, key, unb64(file.ct) as BufferSource);
  } catch (e) {
    if (e instanceof Error && e.message.includes("at least")) throw e;
    throw new Error("Wrong passphrase or damaged backup file. Nothing was imported.");
  }
  let payload: { v?: unknown; records?: unknown };
  try { payload = JSON.parse(new TextDecoder().decode(plain)); } catch { throw new Error("That backup file could not be read. Nothing was imported."); }
  if (payload.v !== 1 || !Array.isArray(payload.records) || !payload.records.length || payload.records.length > 500) {
    throw new Error("That backup file could not be read. Nothing was imported.");
  }
  const out: RecallBackupRecord[] = [];
  const seen = new Set<string>();
  for (const raw of payload.records) {
    const r = raw as RecallBackupRecord;
    if (!r || typeof r.id !== "string" || seen.has(r.id) || typeof r.fragment !== "string") throw new Error("That backup file could not be read. Nothing was imported.");
    const decoded = decodeClaimFragment(r.fragment);
    if (!decoded || decoded.network !== r.network || claimKeypair(decoded.seed).publicKey.toBase58() !== r.claimAddress || r.id !== r.claimAddress) throw new Error("That backup file could not be read. Nothing was imported.");
    seen.add(r.id);
    out.push({ v: 1, id: r.id, network: r.network, token: r.token, amount: r.amount, handle: r.handle ?? null, note: r.note ?? null, createdAt: r.createdAt, claimAddress: r.claimAddress, ref: r.ref ?? null, takenBack: r.takenBack, ...(r.funding ? { funding: r.funding } : {}), ...(r.restored === true ? { restored: true } : {}), ...(typeof r.expiresAt === "number" && r.expiresAt > r.createdAt ? { expiresAt: r.expiresAt } : {}), fragment: r.fragment });
  }
  return out;
}

/** Ask browser to keep local storage; best-effort, never a guarantee. */
export async function requestStoragePersist(): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch { return false; }
}
