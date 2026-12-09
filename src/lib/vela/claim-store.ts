// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * "My claim links": the sender's own list, on this device only (localStorage). Never sent anywhere.
 *
 * The link secret is sealed with the SolPortal vault (mainnet.sealDeviceData: AES-GCM under a key
 * derived from the unlocked master key), so viewing or taking back a link needs the app unlocked.
 * Mainnet links are ALWAYS sealed. A devnet link made on a device with no SolPortal password yet
 * is kept unsealed, like the devnet wallet key itself (devnet SOL has no value).
 */
import type { ClaimNetwork, ClaimToken } from "@/lib/vela/claim-link";

export const CLAIM_LINKS_KEY = "solportal.claim-links.v1";

export type SealedBlob = { iv: string; ct: string };
export type StoredClaimSecret = { kind: "sealed"; blob: SealedBlob } | { kind: "plain"; fragment: string };

export type ClaimLinkRecord = {
  v: 1;
  id: string;
  network: ClaimNetwork;
  token: ClaimToken;
  /** Display amount, e.g. "0.05". */
  amount: string;
  /** Optional label: "@handle" and/or a short note. Local only. */
  handle: string | null;
  note: string | null;
  createdAt: number;
  /** The one-time account's public address (status is read from chain with it). */
  claimAddress: string;
  /** Referral code the link carried, if any (public). */
  ref: string | null;
  takenBack: boolean;
  secret: StoredClaimSecret;
};

type KV = Pick<Storage, "getItem" | "setItem">;

export function readClaimLinks(store: KV): ClaimLinkRecord[] {
  try {
    const raw = store.getItem(CLAIM_LINKS_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter((r): r is ClaimLinkRecord => {
      const x = r as Partial<ClaimLinkRecord>;
      return x?.v === 1 && typeof x.id === "string" && typeof x.claimAddress === "string" && (x.network === "mainnet" || x.network === "devnet") && Boolean(x.secret);
    });
  } catch {
    return [];
  }
}

function write(store: KV, list: ClaimLinkRecord[]): void {
  store.setItem(CLAIM_LINKS_KEY, JSON.stringify(list));
}

export function addClaimLink(store: KV, rec: ClaimLinkRecord): void {
  if (rec.network === "mainnet" && rec.secret.kind !== "sealed") throw new Error("A mainnet claim link must be sealed with your SolPortal password.");
  write(store, [rec, ...readClaimLinks(store).filter((r) => r.id !== rec.id)]);
}

export function markTakenBack(store: KV, id: string): void {
  write(
    store,
    readClaimLinks(store).map((r) => (r.id === id ? { ...r, takenBack: true } : r)),
  );
}

export function removeClaimLink(store: KV, id: string): void {
  write(
    store,
    readClaimLinks(store).filter((r) => r.id !== id),
  );
}
