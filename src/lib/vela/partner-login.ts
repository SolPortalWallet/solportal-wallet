// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Client helpers for the /partner page's Telegram sign-in. Inside the Mini App the page uses
 * Telegram.WebApp.initData; on the web it uses Telegram's login redirect, which comes back either as
 * #tgAuthResult=<base64 JSON> or as Login Widget query fields (id, first_name, …, auth_date, hash).
 * The signed payload is kept in page memory only (never web storage, so a copied payload cannot
 * be lifted from storage and replayed) and is checked by the server on every request.
 */
/** Legacy sessionStorage key, scrubbed on load; the payload is memory-only now. */
export const PARTNER_LOGIN_KEY = "solportal.partner-login.v1";

export type LoginPayload = Record<string, string | number>;

const FIELDS = ["id", "first_name", "last_name", "username", "photo_url", "auth_date", "hash"];

function pickFields(src: Record<string, unknown>): LoginPayload | null {
  const out: LoginPayload = {};
  for (const k of FIELDS) {
    const v = src[k];
    if (typeof v === "string" || typeof v === "number") out[k] = v;
  }
  return out.id !== undefined && typeof out.hash === "string" && out.auth_date !== undefined ? out : null;
}

/** Login data from a return URL, or null. */
export function loginFromLocation(loc: { search: string; hash: string }): LoginPayload | null {
  const hash = new URLSearchParams(loc.hash.replace(/^#/, ""));
  const b64 = hash.get("tgAuthResult");
  if (b64) {
    try {
      const std = b64.replace(/-/g, "+").replace(/_/g, "/");
      const padded = std + "=".repeat((4 - (std.length % 4)) % 4);
      const bin = atob(padded);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return pickFields(JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>);
    } catch {
      return null;
    }
  }
  const q = new URLSearchParams(loc.search);
  if (!q.get("hash") || !q.get("id")) return null;
  return pickFields(Object.fromEntries(q.entries()));
}

export function telegramLoginUrl(botId: string, origin: string): string {
  const p = new URLSearchParams({ bot_id: botId, origin, request_access: "read", return_to: `${origin}/partner` });
  return `https://oauth.telegram.org/auth?${p.toString()}`;
}
