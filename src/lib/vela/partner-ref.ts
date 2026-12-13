// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Partner referral codes for SOL -> GRAM.
 *
 * A partner shares one of:
 *   https://app.solportalwallet.com/?ref=<code>
 *   https://t.me/SolPortalWalletbot?start=<code>   (the bot's Open button carries ?ref=<code> into the Mini App)
 *   a Mini App direct link with startapp=<code>    (arrives as tgWebAppStartParam in the launch hash)
 *
 * The first valid code seen on a device is kept (first touch) in localStorage and attached to every
 * SOL -> GRAM swap from that device. A later link does not overwrite it.
 */
import { isReservedRefCode, parseRefCode, refFromStartParam } from "@/lib/vela/xchain";
import { isWalletRefCode } from "@/lib/vela/wallet-ref";
import { referralLinksEnabled } from "@/lib/vela/claim-flags";

export const PARTNER_REF_KEY = "solportal.partner-ref.v1";

export type StoredRef = { code: string; at: number; source: "url" | "telegram" };

type Loc = { search: string; hash: string };
type KV = Pick<Storage, "getItem" | "setItem">;

/** The ref code a launch URL carries, if any. ?ref= wins over Telegram's start param. */
export function refFromLocation(loc: Loc, referralsEnabled: boolean = referralLinksEnabled()): { code: string; source: StoredRef["source"] } | null {
  try {
    const q = new URLSearchParams(loc.search);
    const fromQuery = parseRefCode(q.get("ref"));
    // With wallet referral links on (VITE_REFERRAL_LINKS), sp-… codes belong to wallet-ref.ts, never
    // to the partner slot. With the flag off this behaves exactly as before referral links existed.
    // Reserved namespaces (coin links, TON Connect) are never refs, in a query either.
    if (fromQuery && !isReservedRefCode(fromQuery) && !(referralsEnabled && isWalletRefCode(fromQuery))) return { code: fromQuery, source: "url" };
    const hash = new URLSearchParams(loc.hash.replace(/^#/, ""));
    const fromTg = refFromStartParam(hash.get("tgWebAppStartParam") ?? q.get("tgWebAppStartParam"));
    if (fromTg) return { code: fromTg, source: "telegram" };
  } catch {
    /* malformed URL: no ref */
  }
  return null;
}

export function readPartnerRef(store: KV | null = safeLocal()): StoredRef | null {
  if (!store) return null;
  try {
    const raw = store.getItem(PARTNER_REF_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredRef>;
    const code = parseRefCode(v.code);
    // A reserved value stored before coin links existed never poisons the slot.
    if (!code || isReservedRefCode(code)) return null;
    return { code, at: typeof v.at === "number" ? v.at : 0, source: v.source === "telegram" ? "telegram" : "url" };
  } catch {
    return null;
  }
}

/** Store the launch URL's ref code unless this device already has one. Returns the code in effect. */
export function capturePartnerRef(loc: Loc | null = safeLocation(), store: KV | null = safeLocal(), now = Date.now()): string | null {
  const existing = readPartnerRef(store);
  if (existing) return existing.code;
  const found = loc ? refFromLocation(loc) : null;
  if (!found || !store) return null;
  try {
    store.setItem(PARTNER_REF_KEY, JSON.stringify({ code: found.code, at: now, source: found.source } satisfies StoredRef));
  } catch {
    /* storage full or blocked: the ref simply isn't kept */
  }
  return found.code;
}

function safeLocal(): KV | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function safeLocation(): Loc | null {
  return typeof window === "undefined" ? null : { search: window.location.search, hash: window.location.hash };
}
