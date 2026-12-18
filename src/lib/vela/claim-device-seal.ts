// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Device seal for claim-link secrets made by an outside-wallet sender, who has no
 * SolPortal master key to seal under. AES-GCM-256 under a per-browser NON-EXTRACTABLE
 * WebCrypto key in IndexedDB, bound (AAD) to the claim address. Only {iv,ct} reaches
 * localStorage. Script on this origin can still ask the browser to decrypt, so this is
 * weaker than the SolPortal-password seal and is used ONLY when that seal is unavailable;
 * it never falls back to plaintext — unavailable IndexedDB/WebCrypto refuses creation.
 */
const DB_NAME = "solportal-claim-links";
const DB_STORE = "keys";
const KEY_ID = "device-seal-v1";
export type DeviceSealed = { iv: string; ct: string };
const b64 = (b: Uint8Array) => { let s=""; for (const x of b) s+=String.fromCharCode(x); return btoa(s); };
const unb64 = (t: string) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
const aad = (claimAddress: string) => new TextEncoder().encode(`solportal.claim-device-seal.v1:${claimAddress}`);
export async function sealWithDeviceKey(fragment: string, claimAddress: string, key: CryptoKey): Promise<DeviceSealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name:"AES-GCM", iv, additionalData: aad(claimAddress) }, key, new TextEncoder().encode(fragment)));
  return { iv: b64(iv), ct: b64(ct) };
}
export async function openWithDeviceKey(blob: DeviceSealed, claimAddress: string, key: CryptoKey): Promise<string> {
  const pt = await crypto.subtle.decrypt({ name:"AES-GCM", iv: unb64(blob.iv), additionalData: aad(claimAddress) }, key, unb64(blob.ct));
  return new TextDecoder().decode(pt);
}
function req<T>(r: IDBRequest<T>): Promise<T> { return new Promise((res, rej)=>{ r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }); }
let keyPromise: Promise<CryptoKey> | null = null;
async function deviceKey(): Promise<CryptoKey> {
  if (typeof indexedDB === "undefined" || !crypto?.subtle) throw new Error("This browser can't save a claim link safely. Open SolPortal in Safari or Chrome and try again. Nothing was sent.");
  const open = indexedDB.open(DB_NAME, 1);
  open.onupgradeneeded = () => { if (!open.result.objectStoreNames.contains(DB_STORE)) open.result.createObjectStore(DB_STORE); };
  const db = await req(open);
  try {
    const existing = await req(db.transaction(DB_STORE,"readonly").objectStore(DB_STORE).get(KEY_ID));
    if (existing instanceof CryptoKey) return existing;
    const key = await crypto.subtle.generateKey({ name:"AES-GCM", length:256 }, false, ["encrypt","decrypt"]);
    try { await req(db.transaction(DB_STORE,"readwrite").objectStore(DB_STORE).add(key, KEY_ID)); return key; }
    catch { const theirs = await req(db.transaction(DB_STORE,"readonly").objectStore(DB_STORE).get(KEY_ID)); if (theirs instanceof CryptoKey) return theirs; throw new Error("This browser can't save a claim link safely. Nothing was sent."); }
  } finally { db.close(); }
}
const key = () => (keyPromise ??= deviceKey().catch((e)=>{ keyPromise=null; throw e; }));
export async function sealClaimFragmentDevice(fragment: string, claimAddress: string): Promise<DeviceSealed> { return sealWithDeviceKey(fragment, claimAddress, await key()); }
export async function openClaimFragmentDevice(blob: DeviceSealed, claimAddress: string): Promise<string> { return openWithDeviceKey(blob, claimAddress, await key()); }
