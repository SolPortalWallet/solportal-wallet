// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server half of the dApp domain-risk check: Phantom's public phishing blocklist
 * (github.com/phantom/blocklist), cached in memory, combined with the local lookalike rules.
 * The list is fetched at most every 6 hours per instance; when GitHub is unreachable the last
 * good copy (or only the built-in list) is used, never an error.
 */
import { assessDomain, hostOf, onBlocklist, parseBlocklistYaml, type DomainRisk } from "../../../extension/src/shared/domain-risk.ts";

export const PHANTOM_BLOCKLIST_URL = "https://raw.githubusercontent.com/phantom/blocklist/master/blocklist.yaml";
const TTL_MS = 6 * 60 * 60_000;
const RETRY_MS = 5 * 60_000;

let cache: { at: number; list: Set<string> } | null = null;
let lastAttempt = 0;
let inflight: Promise<Set<string>> | null = null;

export function resetDomainRiskCache(): void {
  cache = null;
  lastAttempt = 0;
  inflight = null;
}

async function load(fetchImpl: typeof fetch): Promise<Set<string>> {
  const res = await fetchImpl(PHANTOM_BLOCKLIST_URL, { signal: AbortSignal.timeout(4_000), headers: { accept: "text/plain" } });
  if (!res.ok) throw new Error(`blocklist ${res.status}`);
  const text = await res.text();
  if (text.length > 5_000_000) throw new Error("blocklist too large");
  const list = parseBlocklistYaml(text);
  if (list.size < 100) throw new Error("blocklist looks truncated");
  return list;
}

export async function remoteBlocklist(fetchImpl: typeof fetch = (...a) => fetch(...a), now = Date.now()): Promise<Set<string>> {
  if (cache && now - cache.at < TTL_MS) return cache.list;
  if (now - lastAttempt < RETRY_MS && !inflight) return cache?.list ?? new Set();
  lastAttempt = now;
  inflight ??= load(fetchImpl)
    .then((list) => {
      cache = { at: now, list };
      return list;
    })
    .catch(() => cache?.list ?? new Set<string>())
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function domainRiskFor(input: string, fetchImpl?: typeof fetch): Promise<DomainRisk & { listed: boolean; listSize: number }> {
  const host = hostOf(input);
  const list = await remoteBlocklist(fetchImpl);
  const risk = assessDomain(input, list);
  return { ...risk, host, listed: Boolean(onBlocklist(host, list)), listSize: list.size };
}
