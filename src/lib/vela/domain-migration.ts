// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Old-address migration: a deployment alias is a second wallet, not a second door.
 *
 * The wallet keyring lives in per-origin localStorage and a Face ID passkey is bound to the
 * hostname that created it (mainnet-keyring.ts: rpId = window.location.hostname), so
 * solportal-wallet.vercel.app holds wallets and passkeys app.solportalwallet.com cannot see.
 * A blind redirect would strand anyone whose only copy is on the old address, so the rule is:
 *
 * - Known old production host + storage PROVEN empty -> redirect to the canonical host,
 *   carrying only an allowlisted path and allowlisted public query values.
 * - Known old production host + anything wallet-shaped, corrupt or unreadable -> keep the app
 *   working here and show the migration banner. Never guess empty.
 * - New wallet / new passkey creation is refused on the old hosts, so the trapped population
 *   stops growing. Unlock, recovery and every existing-wallet flow stay open.
 * - Canonical, localhost and every other host (Vercel previews, the Grok preview hosts in
 *   preview-path-prefix.ts, anything unknown) are untouched: previews must stay testable, and
 *   an unknown host is never claimed to be SolPortal production.
 *
 * Pure and dependency-free, so the root, the keystore entry points and the tests all share one
 * rule. Storage VALUES are only classified here (present / proven-empty list / unreadable);
 * nothing is logged, sent or put in a URL.
 */

export const CANONICAL_HOST = "app.solportalwallet.com";
export const CANONICAL_ORIGIN = `https://${CANONICAL_HOST}`;

/**
 * Production hosts that have served (or were configured for) this app besides the canonical
 * one. The same set the RPC proxy trusts (rpc-proxy.server.ts APP_ORIGINS), minus canonical.
 */
const OLD_PRODUCTION_HOSTS = new Set(["solportal-wallet.vercel.app", "solportalwallet.com", "www.solportalwallet.com"]);

export type HostKind = "canonical" | "old-production" | "local" | "other";

/** Exact-host classification. A lookalike or a subdomain of a known host is "other", never old production. */
export function classifyHost(hostname: string): HostKind {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (host === CANONICAL_HOST) return "canonical";
  if (OLD_PRODUCTION_HOSTS.has(host)) return "old-production";
  if (host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "::1" || host === "[::1]") return "local";
  return "other";
}

export const OLD_ADDRESS_CREATION_MESSAGE =
  "You're on SolPortal's old address, so new wallets and Face ID aren't set up here. Open app.solportalwallet.com to create or import a wallet. Anything already saved in this browser here still works.";

/**
 * Refuses NEW wallet/passkey creation on a known old production host. No window (tests, SSR)
 * means no browser origin to trap a wallet on, so it passes. Existing unlock and recovery
 * never call this.
 */
export function assertCreationAllowed(hostname?: string): void {
  const host = hostname ?? (typeof window === "undefined" ? "" : window.location.hostname);
  if (host && classifyHost(host) === "old-production") throw new Error(OLD_ADDRESS_CREATION_MESSAGE);
}

/* ---------------- what this origin holds ---------------- */

/**
 * Keys that ARE a wallet or a claim (current, legacy and archived). Names are copied from the
 * owning modules and must never change there: mainnet-core.ts, mainnet-wallets.ts,
 * mainnet-keyring.ts, claim-store.ts, devnet.ts, store.ts (the sandbox persist name).
 * The Face ID wrap itself lives inside the keyring record; "solportal.mainnet.faceid.v1" is an
 * HKDF label, not a storage key. The sandbox IndexedDB key alone holds no wallet: the sealed
 * phrase it opens is in the sandbox record below.
 */
const WALLET_KEYS = new Set([
  "solportal.mainnet.vault.v1",
  "solportal.mainnet.vaults.v1",
  "solportal.mainnet.keyring.v1",
  "solportal.mainnet.wallets.v2",
  "solportal.mainnet.recovery-archive.v1",
  "solportal.mainnet.faceid-pending.v1",
  "solportal.claim-links.v1",
  "solportal.tg-claim-links.v1",
  "solportal-devnet-key-v1",
  "vela-sandbox-v1",
]);

/** Wallet-adjacent records a redirect would silently leave behind (pending swaps, sessions, books). */
const RECORD_KEYS = new Set([
  "solportal.mainnet.active.v1",
  "solportal.mainnet.primary-name.v1",
  "solportal.mainnet.backup-pending.v1",
  "solportal.mainnet.export-guard.v1",
  "solportal.mainnet.addressbook.v1",
  "solportal.ton.contacts.v1",
  "solportal.claim-recent-handles.v1",
  "solportal.ton-connect.sessions.v1",
  "solportal.xchain.swaps.v1",
  "solportal-devnet-nfts-v1",
  "solportal-devnet-junk-v1",
]);
const RECORD_PREFIXES = ["solportal.ton.send-unknown.v1:", "solportal.ton.unstake-pending.v1:"];

/**
 * Preferences, flags and caches that are safe to lose (each owning module says so or rebuilds
 * them). Anything SolPortal-shaped that is in NEITHER list is unknown, and unknown never
 * redirects: a future wallet key must be added here on purpose, not stranded by default.
 */
const HARMLESS_KEYS = new Set([
  "solportal.mainnet.ack.v1",
  "solportal.mainnet.terms.v1",
  "solportal.mainnet.faceid-offer.v1",
  "solportal.mainnet.faceid-unsupported.v1",
  "solportal.mainnet.password-upgrade.v1",
  "solportal.mainnet.password-upgrade-snooze.v1",
  "solportal.network.pref.v1",
  "solportal.network.pref.reset.v2",
  "solportal.market-network",
  "solportal:sparks:v2",
  "sp-ton-sparks-v1",
  "sp-chunk-reload",
  "solportal:telegram-language",
  "solportal:tg",
  "solportal.partner-ref.v1",
  "solportal.wallet-ref.v1",
  "solportal-explore-banners-dismissed",
  "solportal-home-banners-dismissed",
  "solportal-telegram-ton-banners-dismissed",
  "solportal.tg-claim-links.canary.v1",
]);

/** Keys whose value is a JSON list: an exact "[]" is proven empty, anything else is not. */
const LIST_KEYS = new Set([
  "solportal.mainnet.vaults.v1",
  "solportal.mainnet.wallets.v2",
  "solportal.mainnet.recovery-archive.v1",
  "solportal.claim-links.v1",
  "solportal.tg-claim-links.v1",
  "solportal.mainnet.backup-pending.v1",
  "solportal.mainnet.addressbook.v1",
  "solportal.ton.contacts.v1",
  "solportal.claim-recent-handles.v1",
  "solportal.xchain.swaps.v1",
]);

const SOLPORTAL_KEY = /^(solportal|vela|sp)[.:-]/;

export type OriginStorageState = "empty" | "wallet" | "records" | "unknown";
export type OriginStorage = { state: OriginStorageState; keys: string[] };
export type EnumerableStore = Pick<Storage, "getItem" | "key" | "length">;

/** Present / proven empty / unreadable, from the RAW value. The normal wallet list skips corrupt entries; migration must not. */
function rawState(key: string, raw: string | null): "empty" | "present" | "unknown" {
  if (raw === null || raw === "") return "empty";
  if (key === "vela-sandbox-v1") {
    // Zustand writes this record for an empty Playground too, so presence alone is not a wallet.
    try {
      const parsed = JSON.parse(raw) as { state?: { wallet?: unknown; accounts?: unknown } };
      const state = parsed?.state;
      if (!state || typeof state !== "object" || !Array.isArray(state.accounts)) return "unknown";
      return state.wallet != null || state.accounts.length > 0 ? "present" : "empty";
    } catch {
      return "unknown";
    }
  }
  if (LIST_KEYS.has(key)) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return "unknown";
      return parsed.length > 0 ? "present" : "empty";
    } catch {
      return "unknown";
    }
  }
  // Plain-string records (active wallet id, primary name) and JSON blobs alike: a non-empty
  // value is a record. It is never parsed for content here.
  return "present";
}

/**
 * What this origin's localStorage holds. Enumerates every key, so an unrecognised
 * SolPortal-shaped key reads as unknown instead of being silently left behind. A store that
 * cannot be enumerated or read is unknown, never empty.
 */
export function inspectOriginStorage(store: EnumerableStore | null): OriginStorage {
  if (!store) return { state: "unknown", keys: [] };
  let names: string[];
  try {
    names = [];
    for (let i = 0; i < store.length; i += 1) {
      const name = store.key(i);
      if (name) names.push(name);
    }
  } catch {
    return { state: "unknown", keys: [] };
  }
  const wallet: string[] = [];
  const records: string[] = [];
  const unknown: string[] = [];
  for (const key of names) {
    if (!SOLPORTAL_KEY.test(key) || HARMLESS_KEYS.has(key)) continue;
    const bucket = WALLET_KEYS.has(key) ? wallet : RECORD_KEYS.has(key) || RECORD_PREFIXES.some((p) => key.startsWith(p)) ? records : null;
    if (!bucket) {
      unknown.push(key);
      continue;
    }
    let state: ReturnType<typeof rawState>;
    try {
      state = rawState(key, store.getItem(key));
    } catch {
      state = "unknown";
    }
    if (state === "present") bucket.push(key);
    else if (state === "unknown") unknown.push(key);
  }
  if (wallet.length) return { state: "wallet", keys: wallet };
  if (unknown.length) return { state: "unknown", keys: unknown };
  if (records.length) return { state: "records", keys: records };
  return { state: "empty", keys: [] };
}

/* ---------------- the redirect ---------------- */

/**
 * Paths that may be carried to the canonical host, with the only public query values each page
 * actually reads. /claim and /partner (and /partner/link) are deliberately absent: their URLs
 * carry a claim secret or a signed partner payload in the fragment or query, so they are never
 * auto-redirected and nothing secret-shaped is ever rebuilt into a new URL.
 */
const REDIRECT_QUERY: Record<string, readonly string[]> = {
  "/": ["ref", "source"],
  "/burn": ["connect"],
  "/jetton-check": ["address"],
  "/survival-radar": [],
  "/token-check": ["address"],
  "/ton-connect-demo": [],
  "/ton-nfts": ["address", "own"],
  "/ton-xray": ["address"],
  "/wrapped": ["address"],
  "/xray": ["address", "g", "sc", "d", "s", "e", "r", "sig", "v"],
};

const MAX_QUERY_VALUE = 256;

/**
 * The canonical URL for an allowlisted path, or null when the path must stay where it is.
 * The host is a constant (no open redirect), the fragment is never carried, and a query value
 * is kept only when it is allowlisted, single, short and free of whitespace/control characters.
 */
export function canonicalRedirectUrl(pathname: string, search: string): string | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const allowed = REDIRECT_QUERY[path];
  if (!allowed) return null;
  const from = new URLSearchParams(search);
  const to = new URLSearchParams();
  for (const key of allowed) {
    const values = from.getAll(key);
    if (values.length !== 1) continue;
    const value = values[0]!;
    // eslint-disable-next-line no-control-regex
    if (!value || value.length > MAX_QUERY_VALUE || /[\s\u0000-\u001f\u007f]/.test(value)) continue;
    to.set(key, value);
  }
  const query = to.toString();
  return `${CANONICAL_ORIGIN}${path}${query ? `?${query}` : ""}`;
}

export type MigrationDecision =
  | { action: "none" }
  | { action: "redirect"; url: string }
  | { action: "banner"; storage: OriginStorageState };

/** One decision for the root: only a known old production host ever redirects or banners. */
export function migrationDecision(
  location: { hostname: string; pathname: string; search: string; hash?: string },
  store: EnumerableStore | null,
): MigrationDecision {
  if (classifyHost(location.hostname) !== "old-production") return { action: "none" };
  const storage = inspectOriginStorage(store);
  if (storage.state !== "empty") return { action: "banner", storage: storage.state };
  // A fragment is never carried and never dropped: it can hold a claim secret, a signed
  // partner payload or Telegram launch data, so a URL with one stays exactly where it is.
  if (location.hash && location.hash.length > 1) return { action: "none" };
  const url = canonicalRedirectUrl(location.pathname, location.search);
  return url ? { action: "redirect", url } : { action: "none" };
}
