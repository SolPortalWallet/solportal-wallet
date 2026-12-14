// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { heliusApiKey, heliusRpc } from "@/lib/vela/helius.server";
import { asArray, asRecord } from "@/lib/vela/helius-parse";
import {
  mergeFeed,
  parseDexPairs,
  parseDexProfiles,
  parseGeckoNewPools,
  parseMintCheck,
  staleMemeFeed,
  withMintChecks,
  type MemeCoin,
  type MemeFeed,
  type MintCheck,
} from "@/lib/vela/memecoins";
import { requireUpstream } from "@/lib/upstream-budget.server";

/** Free, keyless sources only. */
const GECKO_NEW_POOLS = "https://api.geckoterminal.com/api/v2/networks/solana/new_pools?include=base_token&page=1";
const GECKO_TRENDING = "https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?include=base_token&page=1&duration=6h";
const DEX_PROFILES = "https://api.dexscreener.com/token-profiles/latest/v1";
const DEX_TOKENS = "https://api.dexscreener.com/tokens/v1/solana";
const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

const FEED_TTL_MS = 18_000;
const SAFETY_TTL_MS = 5 * 60_000;

type Entry<T> = { at: number; value: T };

const GECKO_KEEP_MS = 3 * 60_000;
const GECKO_BACKOFF_MS = 30_000;

export type MemeView = "new" | "trending";

const feedCache = new Map<MemeView, Entry<MemeFeed>>();
/** Last good GeckoTerminal list per view, reused for a few minutes when it rate-limits us. */
const geckoCache = new Map<MemeView, Entry<MemeCoin[]>>();
const geckoBackoffUntil = new Map<MemeView, number>();
const inflight = new Map<MemeView, Promise<MemeFeed>>();
const safetyCache = new Map<string, Entry<MintCheck | null>>();

async function getJson(url: string, timeoutMs = 7_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await requireUpstream(url);
    const res = await fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`http ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function rpc(method: string, params: unknown): Promise<unknown> {
  // Helius when the deploy has a key; the public mainnet RPC (free) otherwise.
  if (heliusApiKey()) return heliusRpc(method, params);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7_000);
  try {
    const res = await fetch(PUBLIC_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "solportal-memes", method, params }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`http ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mint account for every card in one batched call (the feed is capped well under the RPC's
 * 100 keys): proven decimals plus mint/freeze authority and risky Token-2022 extensions.
 * A mint the RPC could not read stays "not-checked" only when the feed carried decimals.
 */
async function attachMintChecks(coins: MemeCoin[]): Promise<MemeCoin[]> {
  const now = Date.now();
  const todo = coins
    .map((coin) => coin.mint)
    .filter((mint) => {
      const hit = safetyCache.get(mint);
      return !hit || now - hit.at > SAFETY_TTL_MS;
    });
  if (todo.length) {
    try {
      const payload = asRecord(await rpc("getMultipleAccounts", [todo, { encoding: "jsonParsed", commitment: "confirmed" }]));
      const values = asArray(asRecord(payload?.result)?.value);
      if (values.length === todo.length) {
        todo.forEach((mint, i) => safetyCache.set(mint, { at: now, value: parseMintCheck(values[i]) }));
      }
    } catch {
      // Unread mints stay unproven this cycle; withMintChecks decides what may show.
    }
  }
  if (safetyCache.size > 2000) {
    for (const [mint, entry] of safetyCache) if (now - entry.at > SAFETY_TTL_MS) safetyCache.delete(mint);
  }
  return withMintChecks(
    coins,
    new Map(coins.map((coin) => {
      const hit = safetyCache.get(coin.mint);
      return [coin.mint, hit && now - hit.at <= SAFETY_TTL_MS ? hit.value : undefined] as const;
    })),
  );
}

async function buildFeed(view: MemeView): Promise<MemeFeed> {
  const sources: string[] = [];
  const now = Date.now();
  const trending = view === "trending";
  const [geckoRaw, profilesRaw] = await Promise.all([
    now < (geckoBackoffUntil.get(view) ?? 0)
      ? Promise.resolve(null)
      : getJson(trending ? GECKO_TRENDING : GECKO_NEW_POOLS).catch(() => {
          geckoBackoffUntil.set(view, Date.now() + GECKO_BACKOFF_MS);
          return null;
        }),
    trending ? Promise.resolve(null) : getJson(DEX_PROFILES).catch(() => null),
  ]);
  let gecko = geckoRaw ? parseGeckoNewPools(geckoRaw) : [];
  const cached = geckoCache.get(view);
  let geckoAt: number | null = null;
  if (gecko.length) {
    geckoCache.set(view, { at: now, value: gecko });
    geckoAt = now;
  } else if (cached && now - cached.at < GECKO_KEEP_MS) {
    gecko = cached.value;
    geckoAt = cached.at;
  }
  const profiles = profilesRaw ? parseDexProfiles(profilesRaw) : [];
  if (gecko.length) sources.push("geckoterminal");
  if (profiles.length) sources.push("dexscreener");

  // DexScreener pair data (socials, gaps) for every mint, 30 per request.
  const mints = [...new Set([...gecko.map((coin) => coin.mint), ...profiles.map((profile) => profile.mint)])];
  const chunks: string[][] = [];
  for (let i = 0; i < mints.length && chunks.length < 2; i += 30) chunks.push(mints.slice(i, i + 30));
  const pairPayloads = await Promise.all(chunks.map((chunk) => getJson(`${DEX_TOKENS}/${chunk.join(",")}`).catch(() => null)));
  const pairs = parseDexPairs(pairPayloads.flatMap((payload) => asArray(payload)));
  if (pairs.size && !sources.includes("dexscreener")) sources.push("dexscreener");

  let merged = mergeFeed(gecko, profiles, pairs);
  if (trending) {
    // Keep GeckoTerminal's trending rank instead of newest-first.
    const rank = new Map(gecko.map((coin, i) => [coin.mint, i]));
    merged = merged.sort((a, b) => (rank.get(a.mint) ?? 99) - (rank.get(b.mint) ?? 99));
  }
  if (!merged.length) throw new Error("feed empty");
  const coins = await attachMintChecks(merged);
  if (!coins.length) throw new Error("feed empty");
  const sourceUpdatedAt = {
    geckoterminal: gecko.length ? geckoAt : null,
    dexscreener: profiles.length || pairs.size ? now : null,
  };
  const stamps = Object.values(sourceUpdatedAt).filter((at): at is number => at !== null);
  return { coins, updatedAt: stamps.length ? Math.min(...stamps) : now, sources, stale: false, sourceUpdatedAt };
}

/** Cached ~18 s per view and de-duplicated across concurrent requests so upstreams never see a burst. */
export async function loadMemeFeed(view: MemeView = "new"): Promise<MemeFeed> {
  const now = Date.now();
  const hit = feedCache.get(view);
  if (hit && now - hit.at < FEED_TTL_MS) return hit.value;
  const running = inflight.get(view);
  if (running) return running;
  const job = buildFeed(view)
    .then((feed) => {
      feedCache.set(view, { at: Date.now(), value: feed });
      return feed;
    })
    .catch((err: unknown) => {
      // Rate limited or down: the last good feed, marked stale, only inside its hard expiry.
      const stale = staleMemeFeed(feedCache.get(view)?.value, Date.now());
      if (stale) return stale;
      throw err;
    })
    .finally(() => {
      inflight.delete(view);
    });
  inflight.set(view, job);
  return job;
}
