// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Live X people suggestions for claim links, pure half.
 * The house @SolPortalWallet account searches; the sender never connects X.
 * A suggestion is only a label helper — anyone with the claim link can claim.
 */
import { parseXHandle } from "@/lib/vela/claim-x-handle";

export const X_SEARCH_MIN_CHARS = 3;
export const X_SEARCH_MAX_RESULTS = 5;

export type XUserSuggestion = {
  handle: string;
  name: string;
  avatar: string | null;
  verified: boolean;
  followers: number | null;
  createdAt: string | null;
};

/** Query rule: 3-50 chars of letters/digits/space/_/' after stripping one leading @. */
export function normalizeXSearchQuery(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const q = input.trim().replace(/^@/, "").replace(/\s+/g, " ");
  if (q.length < X_SEARCH_MIN_CHARS || q.length > 50) return null;
  if (!/^[A-Za-z0-9_ ']+$/.test(q)) return null;
  return q;
}

function text(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return [...v].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join("").trim().slice(0, max);
}

/** Strip an upstream user object to the suggestion shape; invalid handles drop out. */
export function stripXUser(raw: unknown): XUserSuggestion | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const parsed = parseXHandle(typeof u.username === "string" ? u.username : "");
  if (parsed.kind !== "ok") return null;
  const metrics = (u.public_metrics ?? {}) as Record<string, unknown>;
  const followers = typeof metrics.followers_count === "number" && Number.isFinite(metrics.followers_count)
    ? Math.max(0, Math.floor(metrics.followers_count)) : null;
  const avatar = typeof u.profile_image_url === "string" && /^https:\/\/[a-z0-9.-]+\.twimg\.com\//i.test(u.profile_image_url)
    ? u.profile_image_url : null;
  const created = typeof u.created_at === "string" && /^\d{4}-\d{2}-\d{2}T/.test(u.created_at) ? u.created_at : null;
  return {
    handle: parsed.handle,
    name: text(u.name, 50) || parsed.handle,
    avatar,
    verified: u.verified === true,
    followers,
    createdAt: created,
  };
}

/** Exact handle pinned, verified (blue check) next, then followers; dedupe, cap 5. */
export function rankXSuggestions(users: XUserSuggestion[], query: string): XUserSuggestion[] {
  const q = query.toLowerCase();
  const byHandle = new Map<string, XUserSuggestion>();
  for (const u of users) {
    const k = u.handle.toLowerCase();
    const prev = byHandle.get(k);
    if (!prev || (u.verified && !prev.verified)) byHandle.set(k, u);
  }
  const out = [...byHandle.values()];
  const exact = (u: XUserSuggestion) => Number(u.handle.slice(1).toLowerCase() === q);
  out.sort((a, b) => exact(b) - exact(a) || Number(b.verified) - Number(a.verified) || (b.followers ?? -1) - (a.followers ?? -1));
  return out.slice(0, X_SEARCH_MAX_RESULTS);
}

export function formatFollowers(n: number | null): string | null {
  if (n === null) return null;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M followers`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K followers`;
  return `${n} followers`;
}
