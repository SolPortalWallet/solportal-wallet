// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * "My GRAM dispatches": sender's Telegram claim links, this device only.
 * Every record is network-tagged and its addresses must carry that
 * network's flag — a testnet row can never render or act as mainnet.
 * Secret always sealed (vault or device key), never
 * plain, never Telegram CloudStorage. Corrupt top level preserved verbatim;
 * invalid entries preserved undisplayed (same rule as claim-store.ts).
 */
import { parseTonFriendlyAddress, type TonClaimNetwork } from "./ton-address-codec.ts";
import { TON_CLAIM_MAX_AMOUNT_NANO, TON_CLAIM_MIN_AMOUNT_NANO } from "./ton-claim-link.ts";

export const TG_CLAIM_LINKS_KEY = "solportal.tg-claim-links.v1";
export const TG_CLAIM_CANARY_KEY = "solportal.tg-claim-links.canary.v1";
export const TG_CLAIM_STORE_CORRUPT_MESSAGE =
  "Saved GRAM claim links in this Telegram could not be read, so nothing was changed. The saved data was left exactly as it is.";
export const TG_CLAIM_SAVED_DISCLOSURE =
  "Saved only in this Telegram on this phone. Lose this phone or clear Telegram and take-back is gone — the link still works for whoever holds it.";

export type TgSealedBlob = { iv: string; ct: string };
export type TgClaimSecret = { kind: "sealed"; blob: TgSealedBlob } | { kind: "device"; blob: TgSealedBlob };

export type TgClaimRecord = {
  v: 1;
  id: string;
  network: TonClaimNetwork;
  amountNano: string;
  handle: string | null;
  note: string | null;
  createdAt: number;
  claimAddress: string;
  /** Review-snapshot sender (record network form). Take-back sweeps only here. */
  senderAddress: string;
  funding: "pending" | "confirmed" | "failed";
  takenBack: boolean;
  /** Signed funding expiry (unix seconds), stamped before broadcast. Optional:
   *  records saved before this field fall back to createdAt on Refresh. */
  validUntil?: number;
  /** Broadcast attempt time (ms epoch), stamped with validUntil. */
  broadcastAt?: number;
  secret: TgClaimSecret;
};

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const RESERVED_HANDLES = new Set(["telegram", "wallet", "support", "admin", "solportalwallet", "solportal", "ton", "gram", "solportalwalletbot", "walletbot", "tonkeeper", "mytonwallet"]);

const HANDLE_RE = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
export function isReservedTgHandle(handle: string | null): boolean {
  return Boolean(handle && RESERVED_HANDLES.has(handle.trim().replace(/^@/, "").toLowerCase()));
}
/** Reserved passes only for the server-verified launch username itself
 *  (format-checked here; never typed input/initDataUnsafe as proof), or
 *  on internal read paths (allowReserved: own-device record validation —
 *  creation was the gate). Label only, never a recipient lock. */
export function checkTgHandle(value: string, opts?: { verifiedUsername?: string | null; allowReserved?: boolean; allowReservedHandle?: string | null }): { ok: true; handle: string | null } | { ok: false; error: string } {
  const v = value.trim().replace(/^@/, "");
  if (!v) return { ok: true, handle: null };
  if (!HANDLE_RE.test(v)) return { ok: false, error: "Telegram usernames are 5–32 letters, numbers or underscores, starting with a letter." };
  if (RESERVED_HANDLES.has(v.toLowerCase()) && !opts?.allowReserved) {
    const verified = typeof opts?.verifiedUsername === "string" ? opts.verifiedUsername.trim().replace(/^@/, "") : "";
    // Payer sealing a request-prefilled reserved label: allowance bound to
    // that exact handle only — editing to another reserved name blocks.
    const allowed = typeof opts?.allowReservedHandle === "string" ? opts.allowReservedHandle.trim().replace(/^@/, "") : "";
    if (!((HANDLE_RE.test(verified) && verified.toLowerCase() === v.toLowerCase()) || (HANDLE_RE.test(allowed) && allowed.toLowerCase() === v.toLowerCase())))
      return { ok: false, error: "That name looks official. If it's yours, reopen SolPortal from Telegram so we can check it — or leave it blank." };
  }
  return { ok: true, handle: `@${v}` };
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
function networkAddress(x: unknown, network: TonClaimNetwork): x is string {
  if (typeof x !== "string") return false;
  const p = parseTonFriendlyAddress(x);
  return Boolean(p && p.testOnly === (network === "testnet") && !p.bounceable && p.address === x);
}
/** Legacy testnet links were sealed under the old 25 GRAM placed cap; they
 *  must stay readable/take-backable even though new seals cap at 10. */
const LEGACY_TESTNET_MAX_AMOUNT_NANO = 24_950_000_000n;
function validSecret(s: unknown): s is TgClaimSecret {
  if (!isRecord(s) || (s.kind !== "sealed" && s.kind !== "device") || !isRecord(s.blob)) return false;
  const { iv, ct } = s.blob;
  return typeof iv === "string" && iv.length > 0 && iv.length <= 128 && BASE64.test(iv) &&
    typeof ct === "string" && ct.length > 0 && ct.length <= 512 && BASE64.test(ct);
}
export function validTgClaimRecord(x: unknown): x is TgClaimRecord {
  if (!isRecord(x) || x.v !== 1 || (x.network !== "testnet" && x.network !== "mainnet")) return false;
  if (typeof x.id !== "string" || !x.id || x.id.length > 128) return false;
  if (typeof x.amountNano !== "string" || !/^\d{1,20}$/.test(x.amountNano)) return false;
  const amount = BigInt(x.amountNano);
  const maxAmount = x.network === "testnet" ? LEGACY_TESTNET_MAX_AMOUNT_NANO : TON_CLAIM_MAX_AMOUNT_NANO;
  if (amount < TON_CLAIM_MIN_AMOUNT_NANO || amount > maxAmount) return false;
  if (x.handle !== null && typeof x.handle !== "string") return false;
  if (typeof x.handle === "string") { const c = checkTgHandle(x.handle, { allowReserved: true }); if (!c.ok || c.handle !== x.handle) return false; }
  if (x.note !== null && (typeof x.note !== "string" || x.note.length > 80)) return false;
  if (typeof x.createdAt !== "number" || !Number.isFinite(x.createdAt) || x.createdAt <= 0) return false;
  if (!networkAddress(x.claimAddress, x.network) || !networkAddress(x.senderAddress, x.network)) return false;
  if (x.id !== x.claimAddress) return false;
  if (x.funding !== "pending" && x.funding !== "confirmed" && x.funding !== "failed") return false;
  if (typeof x.takenBack !== "boolean") return false;
  if (x.validUntil !== undefined && (typeof x.validUntil !== "number" || !Number.isSafeInteger(x.validUntil) || x.validUntil <= 0)) return false;
  if (x.broadcastAt !== undefined && (typeof x.broadcastAt !== "number" || !Number.isFinite(x.broadcastAt) || x.broadcastAt <= 0)) return false;
  return validSecret(x.secret);
}

type Raw = { kind: "empty" | "ok"; entries: unknown[] } | { kind: "corrupt" };
function readRaw(store: KV): Raw {
  let raw: string | null;
  try { raw = store.getItem(TG_CLAIM_LINKS_KEY); } catch { return { kind: "corrupt" }; }
  if (!raw) return { kind: "empty", entries: [] };
  let list: unknown;
  try { list = JSON.parse(raw); } catch { return { kind: "corrupt" }; }
  if (!Array.isArray(list)) return { kind: "corrupt" };
  return list.length ? { kind: "ok", entries: list } : { kind: "empty", entries: [] };
}
export function readTgClaimState(store: KV): { kind: "empty" | "ok"; records: TgClaimRecord[] } | { kind: "corrupt" } {
  const raw = readRaw(store);
  if (raw.kind === "corrupt") return raw;
  const seen = new Set<string>();
  const records: TgClaimRecord[] = [];
  for (const e of raw.entries) {
    if (!validTgClaimRecord(e) || seen.has(e.id)) continue;
    seen.add(e.id);
    records.push(e);
  }
  return { kind: raw.kind, records };
}

/**
 * Writability canary before money moves: write a probe, read it back exact,
 * remove it. Telegram webview storage partitions can silently drop writes;
 * a failed canary refuses creation instead of funding an unsaved link.
 */
export function assertTgClaimStoreWritable(store: KV): void {
  if (readRaw(store).kind === "corrupt") throw new Error(TG_CLAIM_STORE_CORRUPT_MESSAGE);
  const probe = `canary-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    store.setItem(TG_CLAIM_CANARY_KEY, probe);
    if (store.getItem(TG_CLAIM_CANARY_KEY) !== probe) throw new Error("mismatch");
    store.removeItem(TG_CLAIM_CANARY_KEY);
  } catch {
    try { store.removeItem(TG_CLAIM_CANARY_KEY); } catch { /* probe only */ }
    throw new Error("This Telegram can't save the claim link on this phone, so nothing was sent. Open SolPortal in Telegram and try again.");
  }
}

function write(store: KV, entries: unknown[]): void {
  const text = JSON.stringify(entries);
  store.setItem(TG_CLAIM_LINKS_KEY, text);
  let back: string | null;
  try { back = store.getItem(TG_CLAIM_LINKS_KEY); } catch { back = null; }
  if (back !== text) throw new Error("Saved GRAM claim links could not be verified on this phone, so the change was not trusted.");
}
function writable(store: KV): unknown[] {
  const raw = readRaw(store);
  if (raw.kind === "corrupt") throw new Error(TG_CLAIM_STORE_CORRUPT_MESSAGE);
  return raw.entries;
}
function trustedIndex(entries: unknown[], id: string): number {
  return entries.findIndex((e) => validTgClaimRecord(e) && e.id === id);
}
export function addTgClaimLink(store: KV, rec: TgClaimRecord): void {
  if (!validTgClaimRecord(rec)) throw new Error("This GRAM claim link record could not be saved.");
  const entries = writable(store);
  const at = trustedIndex(entries, rec.id);
  write(store, [rec, ...entries.filter((_, i) => i !== at)]);
}
/** Conditional transition: re-reads the current record and applies only from
 * an allowed funding state, so a stale Refresh loop can never overwrite a
 * confirmed record with failed (or the reverse). Returns whether it applied. */
function update(store: KV, id: string, patch: Partial<TgClaimRecord>, from: TgClaimRecord["funding"][]): boolean {
  const entries = writable(store);
  const at = trustedIndex(entries, id);
  if (at < 0) return false;
  const cur = entries[at] as TgClaimRecord;
  if (!from.includes(cur.funding) || cur.takenBack) return false;
  write(store, entries.map((e, i) => (i === at ? { ...(e as TgClaimRecord), ...patch } : e)));
  return true;
}
export function markTgClaimBroadcast(store: KV, id: string, validUntil: number, broadcastAt: number): void {
  if (!update(store, id, { validUntil, broadcastAt }, ["pending"]))
    throw new Error("Couldn't save this claim link before sending, so nothing was sent.");
}
export function markTgFundingConfirmed(store: KV, id: string): boolean { return update(store, id, { funding: "confirmed" }, ["pending"]); }
export function markTgFundingFailed(store: KV, id: string): boolean { return update(store, id, { funding: "failed" }, ["pending"]); }
export function markTgTakenBack(store: KV, id: string): boolean { return update(store, id, { takenBack: true }, ["confirmed"]); }
