// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Safe X @handle for claim links, pure half.
 *
 * The handle is a label for the sender's own eyes and a shortcut to that
 * person's X profile. It is NOT a recipient lock: anyone holding the claim
 * link can claim it, whatever handle is typed here. No X API, no OAuth, no
 * server — recent handles live only in this device's localStorage.
 *
 * The profile URL is rebuilt from a re-validated handle, never from raw
 * input, so a pasted URL can never smuggle a path, query, fragment (where a
 * claim secret could ride) or a different host into the link.
 */

/** Device-only recent handles. A contact-like record: domain-migration lists it. */
export const CLAIM_RECENT_HANDLES_KEY = "solportal.claim-recent-handles.v1";
export const CLAIM_RECENT_HANDLES_MAX = 8;

const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
/** x.com paths that are pages, not people. Opening one would not reach a DM. */
const RESERVED = new Set([
  "about", "account", "compose", "download", "explore", "hashtag", "help", "home", "i",
  "intent", "jobs", "login", "logout", "messages", "notifications", "privacy", "search",
  "settings", "share", "signup", "tos", "welcome",
]);

export type XHandleParse = { kind: "empty" } | { kind: "ok"; handle: string } | { kind: "invalid" };

/**
 * Accepts "@friend", "friend", or a pasted profile URL
 * ("https://x.com/friend", "www.x.com/friend/"). Anything with an extra
 * path, query or fragment is invalid rather than trimmed: a status URL is
 * not a person, and silently guessing could send money to a lookalike.
 */
export function parseXHandle(input: string | null | undefined): XHandleParse {
  const raw = (input ?? "").trim();
  if (!raw) return { kind: "empty" };
  let name = raw;
  const url = /^(?:https?:\/\/)?(?:www\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]+)\/?$/i.exec(raw);
  if (url) name = url[1];
  else if (/[/:?#\s]/.test(raw)) return { kind: "invalid" };
  name = name.replace(/^@/, "");
  if (!HANDLE_RE.test(name) || RESERVED.has(name.toLowerCase())) return { kind: "invalid" };
  return { kind: "ok", handle: `@${name}` };
}

/** Fixed profile link for a validated handle, or null. No query, no fragment, ever. */
export function xProfileUrl(handle: string | null | undefined): string | null {
  const parsed = parseXHandle(handle);
  return parsed.kind === "ok" ? `https://x.com/${parsed.handle.slice(1)}` : null;
}

/** Reads the stored recent list defensively: corrupt or hostile entries drop out. */
export function parseRecentHandles(raw: string | null | undefined): string[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const parsed = parseXHandle(entry);
    if (parsed.kind !== "ok") continue;
    if (out.some((h) => h.toLowerCase() === parsed.handle.toLowerCase())) continue;
    out.push(parsed.handle);
    if (out.length >= CLAIM_RECENT_HANDLES_MAX) break;
  }
  return out;
}

/** Newest first, case-insensitive dedupe (latest casing wins), capped. Invalid handles never store. */
export function addRecentHandle(list: readonly string[], handle: string | null | undefined): string[] {
  const parsed = parseXHandle(handle);
  if (parsed.kind !== "ok") return parseRecentHandles(JSON.stringify(list));
  const rest = parseRecentHandles(JSON.stringify(list)).filter(
    (h) => h.toLowerCase() !== parsed.handle.toLowerCase(),
  );
  return [parsed.handle, ...rest].slice(0, CLAIM_RECENT_HANDLES_MAX);
}

/** Autocomplete from recents only: prefix of what is typed, exact match excluded. */
export function recentHandleSuggestions(list: readonly string[], typed: string): string[] {
  const needle = typed.trim().replace(/^@/, "").toLowerCase();
  return parseRecentHandles(JSON.stringify(list)).filter((h) => {
    const name = h.slice(1).toLowerCase();
    return name !== needle && name.startsWith(needle);
  });
}
