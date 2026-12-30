// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Domain risk for dApp connect and signing (extension + in-app browser).
 *
 * Local, instant checks: a built-in blocklist, lookalikes of well-known Solana brands (homoglyph
 * folding, edit distance, brand name used on a domain that isn't the brand's), punycode, raw IPs,
 * plain http and bait words. The web app adds Phantom's public blocklist (2,000+ reported phishing
 * domains) through /api/domain-risk; `mergeDomainRisk` combines both.
 *
 * "danger" blocks connect and signing on mainnet. "warning" is shown prominently but allowed.
 * Two blocks are kept beside the level instead of folded into it, so Devnet keeps its old
 * behavior and the screens can say what really happened: `insecure` (plain http — mainnet
 * connect/signing is HTTPS-only, official domains included) and `blocklistUnavailable`
 * (a blocklist check was asked for and no list answered — mainnet fails closed, never
 * silently local-rules-only). `domainBlocksOnMainnet` is the one place that decides.
 */

export type DomainRiskLevel = "trusted" | "unknown" | "warning" | "danger";
export type DomainRisk = {
  host: string;
  level: DomainRiskLevel;
  reasons: string[];
  lookalikeOf?: string;
  /** The input was a plain http:// URL. Bare hosts (the on-device blocklist check) are not. */
  insecure?: boolean;
  /** A blocklist check was requested but no list was available; mainnet must fail closed. */
  blocklistUnavailable?: boolean;
};

/** Official domains of well-known Solana apps (registrable domain, lower case). */
/**
 * `generic`: the name is also an everyday word (drift, orca, phoenix…). Those only escalate to
 * "danger" together with a bait word; alone they are a warning.
 */
export type Brand = {
  name: string;
  labels: string[];
  /** Official registrable domains. Being on one is not, by itself, trusted. */
  domains: string[];
  /** The only exact HTTPS origins that are trusted for this brand. */
  origins: string[];
  generic?: boolean;
  /** Specific labels taken from an official domain (solportalwallet, bonkcoin…), never everyday words. */
  dangerLabels?: string[];
};
export const BRANDS: Brand[] = [
  { name: "Jupiter", labels: ["jupiter", "jup", "jupag"], domains: ["jup.ag", "jupiter.ag"], origins: ["https://jup.ag", "https://www.jup.ag", "https://jupiter.ag", "https://www.jupiter.ag"] },
  { name: "Raydium", labels: ["raydium"], domains: ["raydium.io"], origins: ["https://raydium.io", "https://www.raydium.io"] },
  { name: "Phantom", labels: ["phantom"], domains: ["phantom.app", "phantom.com"], origins: ["https://phantom.app", "https://www.phantom.app", "https://phantom.com", "https://www.phantom.com"] },
  { name: "Solflare", labels: ["solflare"], domains: ["solflare.com"], origins: ["https://solflare.com", "https://www.solflare.com"] },
  { name: "Backpack", labels: ["backpack"], domains: ["backpack.app", "backpack.exchange"], origins: ["https://backpack.app", "https://www.backpack.app", "https://backpack.exchange", "https://www.backpack.exchange"], generic: true },
  { name: "Magic Eden", labels: ["magiceden"], domains: ["magiceden.io", "magiceden.us"], origins: ["https://magiceden.io", "https://www.magiceden.io", "https://magiceden.us", "https://www.magiceden.us"] },
  { name: "Tensor", labels: ["tensor"], domains: ["tensor.trade"], origins: ["https://tensor.trade", "https://www.tensor.trade"], generic: true },
  { name: "Drift", labels: ["drift"], domains: ["drift.trade"], origins: ["https://drift.trade", "https://www.drift.trade", "https://app.drift.trade"], generic: true },
  { name: "Marinade", labels: ["marinade"], domains: ["marinade.finance"], origins: ["https://marinade.finance", "https://www.marinade.finance"] },
  { name: "Jito", labels: ["jito"], domains: ["jito.network", "jito.wtf"], origins: ["https://jito.network", "https://www.jito.network", "https://jito.wtf", "https://www.jito.wtf"], generic: true },
  { name: "Kamino", labels: ["kamino"], domains: ["kamino.finance", "kamino.com"], origins: ["https://kamino.finance", "https://www.kamino.finance", "https://app.kamino.finance", "https://kamino.com", "https://www.kamino.com"], generic: true },
  { name: "Orca", labels: ["orca"], domains: ["orca.so"], origins: ["https://orca.so", "https://www.orca.so"], generic: true },
  { name: "Meteora", labels: ["meteora"], domains: ["meteora.ag"], origins: ["https://meteora.ag", "https://www.meteora.ag", "https://app.meteora.ag"] },
  { name: "Pump.fun", labels: ["pumpfun", "pump"], domains: ["pump.fun"], origins: ["https://pump.fun", "https://www.pump.fun"], generic: true },
  { name: "Solscan", labels: ["solscan"], domains: ["solscan.io"], origins: ["https://solscan.io", "https://www.solscan.io"] },
  { name: "Solana", labels: ["solana"], domains: ["solana.com", "solana.org", "solana.fm", "solanabeach.io"], origins: ["https://solana.com", "https://www.solana.com", "https://solana.org", "https://www.solana.org", "https://solana.fm", "https://www.solana.fm", "https://solanabeach.io", "https://www.solanabeach.io"], dangerLabels: ["solanabeach"] },
  { name: "marginfi", labels: ["marginfi"], domains: ["marginfi.com"], origins: ["https://marginfi.com", "https://www.marginfi.com", "https://app.marginfi.com"] },
  { name: "Sanctum", labels: ["sanctum"], domains: ["sanctum.so"], origins: ["https://sanctum.so", "https://www.sanctum.so", "https://app.sanctum.so"], generic: true },
  { name: "Phoenix", labels: ["phoenix"], domains: ["phoenix.trade"], origins: ["https://phoenix.trade", "https://www.phoenix.trade", "https://app.phoenix.trade"], generic: true },
  // "flash" is an everyday word, so it is deliberately not a domain-derived danger label.
  { name: "Flash Trade", labels: ["flashtrade"], domains: ["flash.trade"], origins: ["https://flash.trade", "https://www.flash.trade"] },
  { name: "SolBlaze", labels: ["solblaze"], domains: ["solblaze.org"], origins: ["https://solblaze.org", "https://www.solblaze.org", "https://stake.solblaze.org"] },
  { name: "Star Atlas", labels: ["staratlas"], domains: ["staratlas.com"], origins: ["https://staratlas.com", "https://www.staratlas.com", "https://play.staratlas.com"] },
  { name: "DexScreener", labels: ["dexscreener"], domains: ["dexscreener.com"], origins: ["https://dexscreener.com", "https://www.dexscreener.com"] },
  { name: "Birdeye", labels: ["birdeye"], domains: ["birdeye.so"], origins: ["https://birdeye.so", "https://www.birdeye.so"], generic: true },
  { name: "Squads", labels: ["squads"], domains: ["squads.so"], origins: ["https://squads.so", "https://www.squads.so"], generic: true },
  { name: "Tiplink", labels: ["tiplink"], domains: ["tiplink.io"], origins: ["https://tiplink.io", "https://www.tiplink.io"] },
  { name: "Bonk", labels: ["bonk"], domains: ["bonkcoin.com"], origins: ["https://bonkcoin.com", "https://www.bonkcoin.com"], generic: true, dangerLabels: ["bonkcoin"] },
  // Home is two exact origins only: no www, and no shared-hosting (Vercel) alias.
  { name: "SolPortal", labels: ["solportal"], domains: ["solportalwallet.com"], origins: ["https://solportalwallet.com", "https://app.solportalwallet.com"], dangerLabels: ["solportalwallet"] },
];
/** Seed blocklist (kept small; the full list comes from /api/domain-risk). */
export const BUILTIN_BLOCKLIST = [
  "sol-rewards.gift",
  "raydium.network",
  "raydlum.io",
  "phantomweb.app",
  "solletweb.io",
  "webjup.cc",
  "jup-ag.claims",
  "jupiter-airdrop.io",
  "solana-airdrop.org",
  "magiceden.live",
];

/** Hosts under these suffixes belong to whoever registered the first label (Vercel, Netlify, …). */
const SHARED_SUFFIXES = [
  "vercel.app", "netlify.app", "pages.dev", "workers.dev", "github.io", "web.app", "firebaseapp.com",
  "webflow.io", "on.fleek.co", "ipfs.dweb.link", "glitch.me", "herokuapp.com", "onrender.com", "replit.app",
];
const TWO_PART_TLDS = new Set(["co.uk", "com.au", "co.jp", "com.br", "co.in", "com.tr", "co.kr"]);

const BAIT_WORDS = ["airdrop", "claim", "giveaway", "free", "bonus", "reward", "rewards", "drop", "mint-now", "validate", "rectify", "sync", "restore", "migrate", "whitelist", "eligib", "unlock"];

const HOMOGLYPHS: Record<string, string> = {
  "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g", "@": "a", $: "s",
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ԁ": "d", "ӏ": "l", "ı": "i",
};

export function hostOf(input: string): string {
  const s = input.trim().toLowerCase();
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/\.$/, "");
  } catch {
    return s.replace(/^[a-z]+:\/\//, "").split(/[/:?#]/)[0] ?? "";
  }
}

/** The part of the host one owner controls (example.com, app.vercel.app → app.vercel.app). */
export function registrableDomain(host: string): string {
  const h = host.toLowerCase();
  for (const suffix of SHARED_SUFFIXES) {
    if (h === suffix) return h;
    if (h.endsWith(`.${suffix}`)) {
      const head = h.slice(0, -suffix.length - 1).split(".");
      return `${head[head.length - 1]}.${suffix}`;
    }
  }
  const parts = h.split(".");
  if (parts.length <= 2) return h;
  const lastTwo = parts.slice(-2).join(".");
  return TWO_PART_TLDS.has(lastTwo) ? parts.slice(-3).join(".") : lastTwo;
}

function fold(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFKC").toLowerCase()) out += HOMOGLYPHS[ch] ?? ch;
  return out.replace(/rn/g, "m").replace(/vv/g, "w").replace(/[^a-z0-9]/g, "");
}

export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

function officialDomain(host: string): { brand: Brand; domain: string } | null {
  for (const b of BRANDS) for (const d of b.domains) if (host === d || host.endsWith(`.${d}`)) return { brand: b, domain: d };
  return null;
}

/**
 * A complete official domain used as labels on somebody else's registrable domain:
 * jup.ag.evil.example, drift.trade.vercel.app, app.solportalwallet.com.co.uk. The host
 * only looks official at a glance; the registrable domain says who really controls it.
 */
function completeDomainImpostor(host: string): { brand: Brand; domain: string } | null {
  const labels = host.split(".");
  const reg = registrableDomain(host);
  for (const b of BRANDS) {
    for (const d of b.domains) {
      if (reg === d) continue;
      const seq = d.split(".");
      for (let i = 0; i + seq.length <= labels.length; i++) {
        if (seq.every((label, j) => labels[i + j] === label)) return { brand: b, domain: d };
      }
    }
  }
  return null;
}

/** Exact host or any parent domain is on the list. */
export function onBlocklist(host: string, list: Iterable<string>): string | null {
  const set = list instanceof Set ? (list as Set<string>) : new Set(list);
  const parts = host.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const candidate = parts.slice(i).join(".");
    if (set.has(candidate)) return candidate;
  }
  return null;
}

export const INSECURE_MESSAGE = "The connection is not HTTPS, so anyone on the network can change this page. SolPortal only connects and signs over HTTPS on Mainnet.";
export const BLOCKLIST_UNAVAILABLE_MESSAGE = "SolPortal couldn't check this site against known scam sites, so it won't connect or sign for it on Mainnet right now.";

/**
 * Protocol, credentials and exact origin of the input. A bare host (the on-device blocklist
 * check) is read as its default HTTPS origin, so a trusted site stays trusted there; a bare
 * non-default port or trailing dot is still seen and is never the listed origin.
 */
function urlFacts(raw: string): { insecure: boolean; credentials: boolean; https: boolean; origin: string | null; port: boolean; trailingDot: boolean } {
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(candidate);
    return {
      insecure: url.protocol === "http:",
      credentials: Boolean(url.username || url.password),
      https: url.protocol === "https:",
      origin: url.origin === "null" ? null : url.origin,
      port: Boolean(url.port),
      trailingDot: url.hostname.endsWith("."),
    };
  } catch {
    return { insecure: raw.startsWith("http:"), credentials: false, https: false, origin: null, port: false, trailingDot: false };
  }
}
/** Instant local assessment of a site origin or host. */
export function assessDomain(input: string, extraBlocklist: Iterable<string> = []): DomainRisk {
  const raw = input.trim().toLowerCase();
  const host = hostOf(raw);
  const { insecure, credentials, https, origin, port, trailingDot } = urlFacts(raw);
  const reasons: string[] = [];
  if (!host) return { host: input, level: "danger", reasons: ["This site has no valid address."], insecure };
  // "https://jup.ag@evil.example" really goes to evil.example. An origin never carries
  // credentials, so this only fires on a full URL that slipped past the URL gate.
  if (credentials)
    return { host, level: "danger", reasons: ["This address hides its real site behind a username or password."], insecure };
  if (isLocalDevHost(host))
    return { host, level: "warning", reasons: [LOCAL_MAINNET_MESSAGE], insecure };

  const blocked = onBlocklist(host, [...BUILTIN_BLOCKLIST, ...extraBlocklist]);
  if (blocked) return { host, level: "danger", reasons: [`${blocked} is on a list of reported phishing sites.`], insecure };

  const official = officialDomain(host);
  if (official) {
    const { brand, domain } = official;
    // Trusted is an exact listed HTTPS origin, nothing wider: an unlisted subdomain, a
    // non-default port, a trailing dot or plain http on the real domain is a warning
    // (never trusted, and never called phishing — the blocklist above already had its say).
    if (https && !trailingDot && origin !== null && brand.origins.includes(origin))
      return { host, level: "trusted", reasons: [`Official ${brand.name} site.`], insecure };
    const why = [
      insecure || !https ? `Official ${brand.name} domain, but the connection is not HTTPS. SolPortal only connects and signs over HTTPS on Mainnet.` : null,
      https && port ? `This is on ${brand.name}'s official domain (${domain}), but on a port SolPortal doesn't list as trusted.` : null,
      https && !port ? `This is on ${brand.name}'s official domain (${domain}), but this exact address isn't one SolPortal lists as trusted. Check it carefully.` : null,
      host.split(".").some((p) => p.startsWith("xn--")) ? "The address uses look-alike international characters (punycode)." : null,
    ].filter((r): r is string => r !== null);
    return { host, level: "warning", reasons: why, insecure };
  }

  const impostor = completeDomainImpostor(host);
  if (impostor) {
    return {
      host,
      level: "danger",
      reasons: [
        `Looks like ${impostor.brand.name} but isn't: ${impostor.domain} is only part of this address, and ${registrableDomain(host)} is the site that really controls it. ${impostor.brand.name}'s real site is ${impostor.brand.domains[0]}.`,
        ...(insecure ? [INSECURE_MESSAGE] : []),
      ],
      lookalikeOf: impostor.brand.name,
      insecure,
    };
  }

  let level: DomainRiskLevel = "unknown";
  let lookalikeOf: string | undefined;
  const reg = registrableDomain(host);
  const regLabel = reg.split(".")[0] ?? reg;
  const folded = fold(regLabel);
  const tokens = host.split(/[.-]/).filter(Boolean).map(fold);
  const joinedHead = fold(host.slice(0, Math.max(0, host.length - reg.length)) + regLabel);

  const bait = BAIT_WORDS.find((w) => host.includes(w));
  for (const b of BRANDS) {
    // A specific label taken from the official domain itself (solportalwallet.co,
    // bonkcoin.evil.example) is danger even when the brand word alone is everyday.
    if (b.dangerLabels?.some((label) => tokens.some((t) => t.includes(label)))) {
      lookalikeOf = b.name;
      level = "danger";
      reasons.push(`Looks like ${b.name} but isn't: ${b.name}'s real site is ${b.domains[0]}. Lookalike domains are a common way to steal wallets.`);
      break;
    }
    for (const label of b.labels) {
      const exact = folded === label || joinedHead === label || tokens.includes(label);
      const near = !b.generic && label.length >= 5 && editDistance(folded, label) <= (label.length >= 8 ? 2 : 1);
      const contains = label.length >= 5 && folded.includes(label);
      if (!exact && !near && !contains) continue;
      const strong = b.generic ? Boolean(bait) && (exact || contains) : exact || near;
      lookalikeOf = b.name;
      if (strong) {
        level = "danger";
        reasons.push(`Looks like ${b.name} but isn't: ${b.name}'s real site is ${b.domains[0]}. Lookalike domains are a common way to steal wallets.`);
      } else {
        level = "warning";
        reasons.push(`Uses the ${b.name} name, but ${b.name}'s real site is ${b.domains[0]}.`);
      }
      break;
    }
    if (lookalikeOf) break;
  }

  if (host.split(".").some((p) => p.startsWith("xn--"))) {
    reasons.push("The address uses look-alike international characters (punycode).");
    if (level !== "danger") level = "warning";
  }
  if (/^[\d.]+$/.test(host) || host.includes(":")) {
    reasons.push("The site is a raw IP address, not a named site.");
    if (level !== "danger") level = "warning";
  }
  if (insecure) {
    reasons.push(INSECURE_MESSAGE);
    if (level !== "danger") level = "warning";
  }
  if (bait) {
    reasons.push(`The address contains "${bait}", a word phishing sites use to lure wallets.`);
    if (level !== "danger") level = "warning";
  }
  if (level === "unknown") reasons.push("SolPortal doesn't know this site. Check the address carefully.");
  return { host, level, reasons, insecure, ...(lookalikeOf ? { lookalikeOf } : {}) };
}

const RANK: Record<DomainRiskLevel, number> = { trusted: 0, unknown: 1, warning: 2, danger: 3 };

/** Combines the local check with a server verdict: the stricter level wins, reasons are joined. */
export function mergeDomainRisk(local: DomainRisk, remote: Partial<DomainRisk> | null | undefined): DomainRisk {
  if (!remote?.level || !(remote.level in RANK)) return local;
  const level = RANK[remote.level] > RANK[local.level] ? remote.level : local.level;
  const remoteReasons = RANK[remote.level] >= RANK[local.level] ? (remote.reasons ?? []) : [];
  const reasons = [...new Set([...remoteReasons, ...local.reasons])];
  return { ...local, level, reasons };
}

/** Parses Phantom's blocklist.yaml ("  - url: host" lines). */
export function parseBlocklistYaml(text: string): Set<string> {
  const out = new Set<string>();
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    const key = /^([A-Za-z_][\w-]*):\s*$/.exec(line);
    if (key) {
      section = key[1]!.toLowerCase();
      continue;
    }
    // Entries under an allow/white list are the opposite of blocked.
    if (section === "whitelist" || section === "allowlist") continue;
    const m = /^\s*-\s*url:\s*["']?([^\s"'#]+)/.exec(line);
    if (!m) continue;
    const host = hostOf(m[1]!);
    if (host && host.includes(".")) out.add(host);
  }
  return out;
}

export type DomainRiskFetch = (host: string) => Promise<Partial<DomainRisk> | null>;

/** Most hosts a downloaded blocklist may hold; anything bigger is treated as a bad download. */
export const MAX_BLOCKLIST_HOSTS = 50_000;

/**
 * Downloads the whole public phishing blocklist from GET {origin}/api/domain-blocklist.
 * The request carries no site, address or wallet data: every user gets the same list and the
 * check happens on the device, so the server never learns which sites the user visits.
 * Resolves null on any failure, an empty list included: the server answers an empty list
 * when its own upstream is down on a cold cache, and that is "unavailable", not "all clear".
 */
export function blocklistDownloader(origin = "", fetchImpl: typeof fetch = (...a) => fetch(...a), timeoutMs = 2500): () => Promise<string[] | null> {
  return async () => {
    try {
      const res = await fetchImpl(`${origin}/api/domain-blocklist`, { signal: AbortSignal.timeout(timeoutMs), credentials: "omit" });
      if (!res.ok) return null;
      const body = (await res.json()) as { hosts?: unknown };
      const hosts = body?.hosts;
      if (!Array.isArray(hosts) || hosts.length > MAX_BLOCKLIST_HOSTS) return null;
      const clean = hosts.filter((h): h is string => typeof h === "string" && h.length > 0 && h.length <= 253).map((h) => h.toLowerCase());
      return clean.length ? clean : null;
    } catch {
      return null;
    }
  };
}

/**
 * A DomainRiskFetch that checks the site on the device against a downloaded blocklist.
 * Nothing about the site leaves the device. Null when no usable list is available (an empty
 * list counts as none); `checkDomainRisk` turns that into a fail-closed mainnet block.
 */
export function localBlocklistRisk(getList: () => Promise<Iterable<string> | null>): DomainRiskFetch {
  return async (host) => {
    const list = await getList().catch(() => null);
    if (!list) return null;
    const hosts = [...list];
    return hosts.length ? assessDomain(host, hosts) : null;
  };
}

/**
 * Local check, upgraded by the blocklist. When a blocklist check was asked for and no list
 * answered (null, or a verdict with no level), the result is marked `blocklistUnavailable`
 * and raised to at least "warning", so mainnet fails closed instead of silently keeping the
 * local rules only. Production callers pass the shipped snapshot under the fresh list
 * (`pickBlocklist`), so unavailable means even the snapshot could not be read. No `remote`
 * at all stays the plain local check for display-only callers; signing always passes one.
 */
export async function checkDomainRisk(origin: string, remote?: DomainRiskFetch): Promise<DomainRisk> {
  const local = assessDomain(origin);
  if (!remote || local.level === "danger") return local;
  const verdict = await remote(local.host);
  if (!verdict?.level || !(verdict.level in RANK)) {
    return {
      ...local,
      level: RANK[local.level] >= RANK.warning ? local.level : "warning",
      reasons: [...local.reasons, BLOCKLIST_UNAVAILABLE_MESSAGE],
      blocklistUnavailable: true,
    };
  }
  return mergeDomainRisk(local, verdict);
}

/**
 * Local / private-network hosts (audit M3): any local process can serve these pages, so they
 * never connect or sign on Mainnet (Devnet keeps working). Covers localhost and every
 * *.localhost, the whole 127.0.0.0/8 loopback range, 0.0.0.0/8 ("this host"), IPv6 loopback
 * and unspecified, and the .local / .internal private suffixes. Brackets and a trailing dot
 * are stripped first so "[::1]" and "localhost." cannot slip past.
 */
export function isLocalDevHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h === "::1" || h === "::" || h === "0:0:0:0:0:0:0:1" || h === "0:0:0:0:0:0:0:0") return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const octets = v4.slice(1).map(Number);
    if (octets.some((o) => o > 255)) return false;
    return octets[0] === 127 || octets[0] === 0;
  }
  return false;
}

export const LOCAL_MAINNET_MESSAGE =
  "Local development site. SolPortal only works with local sites on Devnet: any program on this computer can serve a localhost page.";

/**
 * The mainnet connect/signing block: a danger site, a local dev site, plain http (HTTPS-only,
 * official domains included), or a blocklist check that could not run. Devnet callers do not
 * apply this, so local and http development sites keep working there.
 */
export function domainBlocksOnMainnet(risk: DomainRisk): boolean {
  return risk.level === "danger" || isLocalDevHost(risk.host) || risk.insecure === true || risk.blocklistUnavailable === true;
}

/**
 * Audit M4: approval is only offered once the full domain check (local rules + blocklist) has
 * finished and did not block the site. Until then the swipe / approve button stays disabled.
 */
export function domainAllowsApproval(checked: boolean, risk: DomainRisk): boolean {
  return checked && !domainBlocksOnMainnet(risk);
}

/**
 * Audit M4: run the full domain check again right before signing, whatever the screen showed, and
 * throw when it blocks. A check that can't complete throws too (fails closed).
 */
export async function recheckDomainBeforeSigning(origin: string, remote?: DomainRiskFetch): Promise<DomainRisk> {
  const risk = await checkDomainRisk(origin, remote);
  if (domainBlocksOnMainnet(risk)) throw new Error(domainBlockMessage(risk, "sign"));
  return risk;
}

/**
 * The one wording for a mainnet domain block (item 14). Wording only: `domainBlocksOnMainnet`
 * still decides, and the precedence here is the one `recheckDomainBeforeSigning` always used —
 * local first, then danger, then plain http, then a blocklist that could not answer — so a
 * danger site over http is still called phishing and a local http site is still Devnet-only.
 * Only the trailing sentence is action-aware: a refused connect was never "signed" anything,
 * and an unchecked or http site is never called a phishing site.
 */
export function domainBlockMessage(risk: DomainRisk, action: "connect" | "sign"): string {
  const nothing = action === "connect" ? "Nothing was connected." : "Nothing was signed.";
  if (isLocalDevHost(risk.host)) return `${LOCAL_MAINNET_MESSAGE} ${nothing}`;
  if (risk.level === "danger") return `Blocked: ${risk.host} looks like a phishing site. ${nothing}`;
  if (risk.insecure)
    return `Blocked: ${risk.host} is not HTTPS. SolPortal only connects and signs over HTTPS on Mainnet. ${nothing}`;
  return `${BLOCKLIST_UNAVAILABLE_MESSAGE} ${nothing}`;
}

/**
 * Blocklist to check against: the shipped snapshot, plus a fresh download or, when that fails,
 * the last one saved (even if stale). Never empty, so the check never falls back to local rules
 * alone when SolPortal's server is down or the extension was just installed offline, and a short
 * or empty download can't shrink the list below the snapshot. The extension and the web wallet
 * (browser-gate.ts) both build their list this way.
 */
export function pickBlocklist(fresh: string[] | null, cached: string[] | null, snapshot: readonly string[]): string[] {
  const live = fresh && fresh.length ? fresh : cached ?? [];
  return [...new Set([...snapshot, ...live])];
}
