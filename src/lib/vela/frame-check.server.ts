// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * /api/frame-check: fetches a public page's headers to tell the in-app browser whether it can be
 * framed. Hardened against SSRF (audit M1): redirects are followed by hand (max 3) and every hop's
 * host is re-checked; hostnames that resolve to private, loopback, link-local or other reserved
 * addresses are refused; bodies are never read; results and per-IP counts are bounded in memory.
 * HTTPS on the default port only, first URL and every redirect hop (the wallet browser only
 * loads HTTPS anyway), so this can never be pointed at plain-http or odd-port services.
 * Residual: DNS is checked, then fetch resolves again, so a hostile name could rebind between
 * the two; TLS bounds that to a host holding a valid certificate for the name.
 */
import { lookup } from "node:dns/promises";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { isIP } from "node:net";
import { frameAllowed, isPublicHost } from "@/lib/vela/frame-policy";
import { safeHttpUrl } from "@/lib/vela/open-url";

export const FRAME_MAX_REDIRECTS = 3;
export const FRAME_TIMEOUT_MS = 6_000;
export const FRAME_CACHE_TTL_MS = 60 * 60_000;
export const FRAME_CACHE_MAX = 2_000;
export const FRAME_RATE_LIMIT = 30;
export const FRAME_RATE_WINDOW_MS = 60_000;
/** M9 global budget: distributed callers cannot turn this into an open fetcher. */
export const FRAME_GLOBAL_RATE_LIMIT = 300;

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";

function expandIpv6(host: string): number[] | null {
  const sides = host.split("::");
  if (sides.length > 2) return null;
  const parse = (side: string) =>
    side === "" ? [] : side.split(":").map((part) => (/^[0-9a-f]{1,4}$/.test(part) ? Number.parseInt(part, 16) : NaN));
  const left = parse(sides[0]!);
  const right = sides.length === 2 ? parse(sides[1]!) : [];
  if ([...left, ...right].some((g) => Number.isNaN(g))) return null;
  if (sides.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  return missing >= 1 ? [...left, ...Array<number>(missing).fill(0), ...right] : null;
}

/** True for any address that isn't ordinary public unicast (v4 and v6, incl. v4-mapped v6). */
export function isPrivateAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // link-local, cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) || // 192.0.0.0/24, 192.0.2.0/24
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51) || (a === 203 && b === 0)
    );
  }
  if (kind === 6) {
    // L32: classify on expanded groups, not string prefixes — expanded
    // forms (2001:0db8:..., 0:0:...:1, hex-mapped ::ffff:7f00:1) must
    // not slip past a regex written for compressed spellings.
    let host: string;
    try {
      host = new URL(`http://[${address}]/`).hostname.slice(1, -1).toLowerCase();
    } catch {
      return true;
    }
    const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]!);
    const groups = expandIpv6(host);
    if (!groups) return true;
    const [a, b] = groups as [number, number, ...number[]];
    if (groups.every((g) => g === 0)) return true; // ::
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true; // ::1
    if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
      // Hex IPv4-mapped form.
      return isPrivateAddress(`${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`);
    }
    if (a === 0x0064 && (b === 0xff9b)) return true; // 64:ff9b::/96 + 64:ff9b:1::/48 NAT64
    if (a === 0x0100 && b === 0 && groups[2] === 0 && groups[3] === 0) return true; // 100::/64 discard
    if (a === 0x2001 && (b & 0xfe00) === 0) return true; // 2001::/23 special (Teredo/benchmark/AMT/AS112/ORCHID/doc)
    if (a === 0x2001 && b === 0x0db8) return true; // documentation (also in /23, kept explicit)
    if (a === 0x2002) return true; // 6to4
    if (a === 0x3fff && (b & 0xf000) === 0) return true; // 3fff::/20 documentation
    if (a === 0x5f00) return true; // SRv6 SIDs
    if ((a & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((a & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((a & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
    if ((a & 0xff00) === 0xff00) return true; // multicast
    if (a === 0) return true; // ::/8 reserved/compatible forms
    return false;
  }
  return true;
}

export type Resolver = (host: string) => Promise<string[]>;
const dnsResolve: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((r) => r.address);

/** A host is fetchable when it passes the name rules and every address it resolves to is public. */
export async function hostIsSafe(hostname: string, resolve: Resolver = dnsResolve): Promise<boolean> {
  if (!isPublicHost(hostname)) return false;
  try {
    const addrs = await resolve(hostname);
    return addrs.length > 0 && addrs.every((a) => !isPrivateAddress(a));
  } catch {
    return false;
  }
}

/** A frame-check target: safe http(s) shape, narrowed to https with no explicit non-default port. */
export function frameCheckUrl(input: string): string | null {
  const safe = safeHttpUrl(input);
  if (!safe) return null;
  const url = new URL(safe);
  // URL normalizes an explicit :443 away, so any port left here is non-default.
  return url.protocol === "https:" && !url.port ? url.toString() : null;
}

const cache = new Map<string, { at: number; embeddable: boolean }>();

export function resetFrameCheck(): void {
  cache.clear();
  getRateStore().reset("frame:");
}

async function rateOk(ip: string, now: number): Promise<boolean> {
  const result = await getRateStore().consume(now, [
    { key: "frame:global", limit: FRAME_GLOBAL_RATE_LIMIT, windowMs: FRAME_RATE_WINDOW_MS, n: 1 },
    { key: `frame:${ip}`, limit: FRAME_RATE_LIMIT, windowMs: FRAME_RATE_WINDOW_MS, n: 1 },
  ]);
  return result.ok;
}

export type FrameCheckDeps = { fetch?: typeof fetch; resolve?: Resolver; now?: () => number };

export async function handleFrameCheck(request: Request, deps: FrameCheckDeps = {}): Promise<Response> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const resolve = deps.resolve ?? dnsResolve;
  const now = (deps.now ?? Date.now)();
  // M9: first-party only, like the other paid/outbound routes.
  if (!isFirstPartyBrowserRequest(request)) {
    return Response.json({ embeddable: true, uncertain: true, error: "This endpoint is only for the SolPortal app." }, { status: 403 });
  }
  const self = new URL(request.url);
  const target = frameCheckUrl(self.searchParams.get("url") ?? "");
  if (!target) return Response.json({ embeddable: false, error: "invalid url" }, { status: 400 });
  let url = new URL(target);
  if (!isPublicHost(url.hostname)) return Response.json({ embeddable: false, error: "host not allowed" }, { status: 400 });

  // Query-aware cache (M9): ?a and ?b can frame differently.
  const key = url.origin + url.pathname + url.search;
  const hit = cache.get(key);
  if (hit && now - hit.at < FRAME_CACHE_TTL_MS) return Response.json({ embeddable: hit.embeddable });

  const ip = clientIp(request);
  if (!(await rateOk(ip, now))) return Response.json({ embeddable: true, uncertain: true, error: "slow down" }, { status: 429 });

  try {
    for (let hop = 0; ; hop++) {
      if (!(await hostIsSafe(url.hostname, resolve))) {
        return Response.json({ embeddable: false, error: "host not allowed" }, { status: 400 });
      }
      const res = await doFetch(url, { redirect: "manual", headers: { "User-Agent": UA }, signal: AbortSignal.timeout(FRAME_TIMEOUT_MS) });
      void res.body?.cancel().catch(() => {});
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (location) {
        if (hop >= FRAME_MAX_REDIRECTS) return Response.json({ embeddable: true, uncertain: true });
        const next = frameCheckUrl(new URL(location, url).toString());
        if (!next) return Response.json({ embeddable: false, error: "host not allowed" }, { status: 400 });
        url = new URL(next);
        continue;
      }
      const embeddable = frameAllowed({ xFrameOptions: res.headers.get("x-frame-options"), csp: res.headers.get("content-security-policy") }, self.hostname);
      if (cache.size >= FRAME_CACHE_MAX) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: now, embeddable });
      return Response.json({ embeddable });
    }
  } catch {
    // Unknown: let the client try the frame; it shows the Safari fallback beside it.
    return Response.json({ embeddable: true, uncertain: true });
  }
}
