// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * What may load in the in-app browser, and what may talk to the Mainnet bridge.
 *
 * Approval guards do not make a page load safe: a live page can imitate SolPortal or ask for
 * a recovery phrase before any approval sheet. So loading is decided first, here:
 *
 * - Bad schemes and URLs with a username/password never open (`safeHttpUrl`).
 * - A listed Discover / directory origin opens directly. Exact `URL.origin` only, HTTPS
 *   only — never a substring, a parent domain, or a lookalike subdomain. Listing is
 *   convenience, not a safety verdict; connect/signing still runs the full domain check.
 * - Everything else stops on a warning gate showing the full host and the risk, and the
 *   gate checks the phishing blocklist before the page can load.
 * - A danger site (reported phishing, brand lookalike) does not load in SolPortal at all,
 *   and neither does plain http. Http can still be handed to the user's own browser.
 *
 * The bridge is narrower than loading: HTTPS, a public named host, and no mainnet domain
 * block. News never comes through here at all (news-section.tsx opens the user's browser).
 *
 * SolPortal itself is neither listed nor external (2026-12-16): the exact app and marketing
 * HTTPS origins get a `self` plan — no iframe, no bridge. Our own headers say
 * `frame-ancestors 'none'` / X-Frame-Options DENY, so an iframe was a blank white page, and
 * those headers are right; the fix is recognising home, never weakening them.
 */
import { DAPPS } from "@/lib/vela/dapps";
import { DISCOVER_APPS } from "@/lib/vela/discover";
import { isPublicHost } from "@/lib/vela/frame-policy";
import { safeHttpUrl } from "@/lib/vela/open-url";
import {
  assessDomain,
  blocklistDownloader,
  domainBlocksOnMainnet,
  pickBlocklist,
  type DomainRisk,
} from "../../../extension/src/shared/domain-risk.ts";

function httpsOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** Exact HTTPS origins SolPortal itself lists: every Discover app and every listed directory dApp. */
export const LISTED_BROWSER_ORIGINS: ReadonlySet<string> = new Set(
  [...DISCOVER_APPS.map((app) => app.url), ...DAPPS.filter((dapp) => dapp.listed).map((dapp) => dapp.origin)]
    .map(httpsOrigin)
    .filter((origin): origin is string => origin !== null),
);

/** True only for an exact listed origin. `https://jup.ag.evil.example` and `http://jup.ag` are not. */
export function isListedBrowserOrigin(url: string): boolean {
  const origin = httpsOrigin(url);
  return origin !== null && LISTED_BROWSER_ORIGINS.has(origin);
}

/** The only two origins that are SolPortal itself. No www, no Vercel host, no subdomains. */
export const SELF_BROWSER_ORIGINS = {
  app: "https://app.solportalwallet.com",
  marketing: "https://solportalwallet.com",
} as const;

export type SelfSite = {
  site: "app" | "marketing";
  url: string;
  /** App only: a validated same-origin path safe to navigate to, or null (see below). */
  internalPath: string | null;
};

/**
 * Is this exact URL SolPortal itself? Exact `URL.origin` against the two origins above, HTTPS
 * with no username/password (`httpsOrigin`). Honest normalization: the URL parser lower-cases
 * the host and drops the default :443, so `APP.SOLPORTALWALLET.COM` and `:443` ARE the exact
 * origin and are self. A trailing dot, any other port, credentials, http, www or any other
 * subdomain, a punycode/homoglyph host and `app.solportalwallet.com.evil.example` are different
 * origins and are not — they keep the ordinary gate and its risk verdict.
 */
export function selfSiteForUrl(url: string): SelfSite | null {
  const origin = httpsOrigin(url);
  if (origin === null) return null;
  const site = origin === SELF_BROWSER_ORIGINS.app ? "app" : origin === SELF_BROWSER_ORIGINS.marketing ? "marketing" : null;
  if (!site) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  // An internal route only when the path cannot leave the origin: one leading slash, never
  // "//" (protocol-relative — the parser also folds "/\\evil.example" into that), no backslash
  // or control character anywhere in path/query/hash. Anything else is still self, it just
  // gets no in-app route and the screen offers Go back only.
  const rest = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  const hasUnsafeChar = [...rest].some((ch) => ch === "\\" || ch.charCodeAt(0) <= 0x1f || ch.charCodeAt(0) === 0x7f);
  const safePath =
    site === "app" && parsed.pathname.startsWith("/") && !parsed.pathname.startsWith("//") && !hasUnsafeChar
      ? rest
      : null;
  return { site, url: parsed.toString(), internalPath: safePath };
}

export type BrowserOpenPlan =
  | { kind: "reject" }
  | { kind: "self"; url: string; bridge: false; self: SelfSite }
  | { kind: "live"; url: string; bridge: boolean }
  | { kind: "gate"; url: string; risk: DomainRisk; canLoad: boolean; bridge: boolean };

/**
 * May this URL load live inside SolPortal under the local rules? HTTPS and not danger.
 * The gate adds the blocklist check on top before a gated site loads.
 */
export function liveLoadAllowed(url: string, risk: DomainRisk = assessDomain(url)): boolean {
  // Self never loads in an iframe either, so no store transition can talk it live.
  return selfSiteForUrl(url) === null && httpsOrigin(url) !== null && risk.level !== "danger";
}

/**
 * May the Mainnet bridge be mounted for this URL at all? HTTPS, a public named host (no
 * localhost, raw IP or internal name), and no mainnet domain block under the given risk.
 */
export function bridgeAllowedForUrl(url: string, risk: DomainRisk = assessDomain(url)): boolean {
  if (selfSiteForUrl(url) !== null || httpsOrigin(url) === null || domainBlocksOnMainnet(risk)) return false;
  try {
    return isPublicHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Decide a typed, tapped or upstream URL before anything loads. Local rules only; see above. */
export function planExternalOpen(input: string): BrowserOpenPlan {
  const url = safeHttpUrl(input);
  if (!url) return { kind: "reject" };
  // Home first, before listed and before the gate: own-host trust is not listed-dApp trust.
  const self = selfSiteForUrl(url);
  if (self) return { kind: "self", url: self.url, bridge: false, self };
  const risk = assessDomain(url);
  // A listed origin that local rules call danger (a future bad listing) still gates.
  if (isListedBrowserOrigin(url) && risk.level !== "danger") {
    return { kind: "live", url, bridge: bridgeAllowedForUrl(url, risk) };
  }
  const canLoad = liveLoadAllowed(url, risk);
  return { kind: "gate", url, risk, canLoad, bridge: canLoad && bridgeAllowedForUrl(url, risk) };
}

/**
 * A bridge message counts only from the exact iframe the host mounted, still on the exact
 * origin it was opened with. A redirect or navigation to another origin — or any other
 * window posting the same shape — gets no wallet, whatever the page now shows.
 */
export function bridgeMessageFromFrame(input: {
  frameOrigin: string | null;
  eventOrigin: string;
  sourceIsFrame: boolean;
}): boolean {
  return Boolean(input.frameOrigin) && input.sourceIsFrame && input.eventOrigin === input.frameOrigin;
}

/**
 * The web wallet's blocklist: the fresh whole-list download over the same shipped snapshot
 * the extension uses, so an outage, an empty answer or a short download can never shrink
 * the check to local rules alone. Empty only when neither could be read, which
 * `checkDomainRisk` treats as unavailable and fails closed on mainnet.
 */
export async function loadWebBlocklist(
  download: () => Promise<string[] | null>,
  loadSnapshot: () => Promise<readonly string[]>,
): Promise<string[]> {
  const [fresh, snapshot] = await Promise.all([
    download().catch(() => null),
    loadSnapshot().catch(() => [] as readonly string[]),
  ]);
  return pickBlocklist(fresh, null, snapshot);
}

let webBlocklistLoad: Promise<string[]> | null = null;

/**
 * One list per page load. The snapshot is a dynamic import, so its chunk loads only when a
 * browser gate or approval actually checks a site. A failed fresh download is not cached:
 * the snapshot answers now and the next check asks the server again.
 */
export function webBlocklist(): Promise<string[]> {
  webBlocklistLoad ??= (async () => {
    let freshOk = false;
    const list = await loadWebBlocklist(
      async () => {
        const fresh = await blocklistDownloader("")();
        freshOk = Boolean(fresh?.length);
        return fresh;
      },
      async () => (await import("../../../extension/src/shared/blocklist-snapshot.ts")).BLOCKLIST_SNAPSHOT,
    );
    if (!freshOk) webBlocklistLoad = null;
    return list;
  })();
  return webBlocklistLoad;
}

/**
 * Framed-page chrome (audit A-M1): cross-origin code cannot read where an iframe went after
 * it loaded, so SolPortal never claims a current host and never shows a lock for framed
 * content. The chrome names only what SolPortal itself opened, and says pages can move.
 * Display only — bridge eligibility stays the exact-origin checks above.
 */
export const FRAMED_PAGE_WARNING = "Pages can move after opening. Never type your recovery phrase here.";

export function openedHostLabel(url: string): string {
  try {
    return `Opened: ${new URL(url).host}`;
  } catch {
    return `Opened: ${url}`;
  }
}
