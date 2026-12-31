// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { isSolanaAddress } from "@/lib/vela/address";
import { fetchJupiterPrices } from "@/lib/vela/helius.server";
import { parseMintList } from "@/lib/vela/market-tickers";
import { PORTAL_BTC_MINT, PORTAL_ETH_MINT } from "@/lib/vela/mainnet-portfolio";
import { loadNativePrices, type NativePrices } from "@/lib/vela/native-prices.server";
import { limitPerIp } from "@/lib/api-guard.server";

type Quote = { priceUsd: number | null; change24hPct: number | null };
const TTL_MS = 10_000;
const cache = new Map<string, { at: number; value: Record<string, Quote> }>();

/**
 * Batch live prices: GET /api/prices?mints=a,b,c (max 50) → { prices: { [mint]: {priceUsd, change24hPct} } }.
 * `&native=1` (mainnet + Practice Home) also returns the big-four quotes
 * (ETH/BTC Portal-mint, BNB/GRAM native) with their fetch times, all four
 * under the same bounded labelled last-good rules (native-prices.server.ts);
 * the client labels them delayed past the fresh window, then dashes.
 */
export const Route = createFileRoute("/api/prices")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const params = new URL(request.url).searchParams;
        const mints = parseMintList(params.get("mints")).filter(isSolanaAddress);
        if (!mints.length) return Response.json({ error: "no valid mints" }, { status: 400 });
        const wantNative = params.get("native") === "1";
        // Public prices only (no address/user data): let the CDN collapse
        // 30s polls from many tabs into one origin answer per ~10s window.
        // `at` travels with the body, so clients still label delayed quotes
        // honestly. Errors below stay no-store via refuse/limitPerIp.
        const respond = (prices: Record<string, Quote>, at: number, native?: NativePrices) =>
          Response.json(
            { prices, at, ...(native ? { native } : {}) },
            { headers: { "cache-control": "public, s-maxage=10, stale-while-revalidate=30" } },
          );
        const key = [...mints].sort().join(",");
        const now = Date.now();
        const hit = cache.get(key);
        // Cached mint answers stay free for plain callers. A native=1 poll can
        // spend the shared GeckoTerminal budget, so it goes through the per-IP
        // limit first — an unauthenticated IP must never reach that spend
        // unthrottled. A limited native caller still gets cache-only big-four
        // quotes (stored last-good, zero upstream spend) plus any mint hit,
        // so no leg dashes beside the others just for being limited.
        if (hit && now - hit.at < TTL_MS && !wantNative) return respond(hit.value, hit.at);
        const limited = await limitPerIp(request, "prices", 60, 900, now);
        if (limited) {
          if (!wantNative) return hit ? respond(hit.value, hit.at) : limited;
          const cachedNative = await loadNativePrices(undefined, { cacheOnly: true }).catch(() => undefined);
          return respond(hit?.value ?? {}, hit?.at ?? now, cachedNative);
        }
        let prices: Record<string, Quote>;
        let pricesAt: number;
        if (hit && now - hit.at < TTL_MS) {
          prices = hit.value;
          pricesAt = hit.at;
        } else {
          const quotes = await fetchJupiterPrices(mints).catch(() => []);
          if (!quotes.length && hit) {
            prices = hit.value;
            pricesAt = hit.at;
          } else {
            prices = {};
            for (const mint of mints) {
              const quote = quotes.find((item) => item.mint === mint);
              prices[mint] = { priceUsd: quote && quote.priceUsd > 0 ? quote.priceUsd : null, change24hPct: quote?.change24hPct ?? null };
            }
            pricesAt = now;
            // Never cache an empty upstream answer: the next poll should try again.
            if (quotes.length) cache.set(key, { at: now, value: prices });
            if (cache.size > 200) cache.delete(cache.keys().next().value!);
          }
        }
        const native: NativePrices | undefined = wantNative
          ? await loadNativePrices(undefined, {
              mintQuotes: {
                eth: prices[PORTAL_ETH_MINT] ? { ...prices[PORTAL_ETH_MINT], at: pricesAt } : null,
                btc: prices[PORTAL_BTC_MINT] ? { ...prices[PORTAL_BTC_MINT], at: pricesAt } : null,
              },
            }).catch(() => undefined)
          : undefined;
        return respond(prices, pricesAt, native);
      },
    },
  },
});
