// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Background-side lookup for the X coin hover card. Read-only public data
 * from the SolPortal app APIs; no keys, no signing, no tracking. */
import { APP_ORIGIN, isMintLike, resolveMint, resolveTicker, type XCoinToken } from "./x-coin-card.ts";

export type XCoinLookupResult =
  | { state: "verified"; token: XCoinToken; change24hPct: number | null }
  | { state: "unverified"; ticker: string }
  | { state: "unverified-mint"; token: XCoinToken }
  | { state: "unknown"; label: string };

type FetchFn = (url: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

function asTokens(raw: unknown): XCoinToken[] {
  const list = (raw as { tokens?: unknown })?.tokens;
  if (!Array.isArray(list)) return [];
  return list.flatMap((t) => {
    const o = t as Record<string, unknown>;
    if (typeof o.mint !== "string" || typeof o.symbol !== "string") return [];
    return [{
      mint: o.mint,
      symbol: o.symbol,
      name: typeof o.name === "string" ? o.name : o.symbol,
      verified: o.verified === true,
      priceUsd: typeof o.priceUsd === "number" && o.priceUsd > 0 ? o.priceUsd : null,
      icon: typeof o.icon === "string" && o.icon.startsWith("https://") ? o.icon : null,
    }];
  });
}

export async function lookupXCoin(
  query: { ticker?: unknown; mint?: unknown },
  fetchFn: FetchFn = (url) => fetch(url, { signal: AbortSignal.timeout(8_000) }),
): Promise<XCoinLookupResult> {
  const mint = typeof query.mint === "string" && isMintLike(query.mint) ? query.mint : null;
  const ticker = typeof query.ticker === "string" && /^[A-Za-z][A-Za-z0-9]{1,9}$/.test(query.ticker)
    ? query.ticker.toUpperCase() : null;
  if (!mint && !ticker) return { state: "unknown", label: "" };
  try {
    const url = mint
      ? `${APP_ORIGIN}/api/token-search?mints=${encodeURIComponent(mint)}`
      : `${APP_ORIGIN}/api/token-search?q=${encodeURIComponent(ticker!)}`;
    const res = await fetchFn(url);
    if (!res.ok) throw new Error("search");
    const tokens = asTokens(await res.json());
    const resolved = mint ? resolveMint(mint, tokens) : resolveTicker(ticker!, tokens);
    if (resolved.state !== "verified") return resolved;
    let change24hPct: number | null = null;
    let priceUsd = resolved.token.priceUsd;
    try {
      const p = await fetchFn(`${APP_ORIGIN}/api/prices?mints=${encodeURIComponent(resolved.token.mint)}`);
      if (p.ok) {
        const quote = (await p.json() as { prices?: Record<string, { priceUsd?: unknown; change24hPct?: unknown }> })
          .prices?.[resolved.token.mint];
        if (typeof quote?.priceUsd === "number" && quote.priceUsd > 0) priceUsd = quote.priceUsd;
        if (typeof quote?.change24hPct === "number" && Number.isFinite(quote.change24hPct)) change24hPct = quote.change24hPct;
      }
    } catch { /* price stays as searched / dash */ }
    return { state: "verified", token: { ...resolved.token, priceUsd }, change24hPct };
  } catch {
    return mint ? { state: "unknown", label: mint } : { state: "unverified", ticker: ticker! };
  }
}

/** Only our content script on x.com / twitter.com may ask. */
export function isXCoinSender(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "x.com" || u.hostname === "twitter.com");
  } catch { return false; }
}
