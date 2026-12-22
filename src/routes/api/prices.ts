// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { isSolanaAddress } from "@/lib/vela/address";
import { fetchJupiterPrices } from "@/lib/vela/helius.server";
import { parseMintList } from "@/lib/vela/market-tickers";
import { loadNativePrices, type NativePrices } from "@/lib/vela/native-prices.server";
import { limitPerIp } from "@/lib/api-guard.server";

type Quote = { priceUsd: number | null; change24hPct: number | null };
const TTL_MS = 10_000;
const cache = new Map<string, { at: number; value: Record<string, Quote> }>();

/**
 * Batch live prices: GET /api/prices?mints=a,b,c (max 50) → { prices: { [mint]: {priceUsd, change24hPct} } }.
 * `&native=1` (mainnet Home) also returns native BNB/GRAM quotes with their fetch times
 * (native-prices.server.ts, own 45s cache); the client dashes them past the fresh window.
 */
export const Route = createFileRoute("/api/prices")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const params = new URL(request.url).searchParams;
        const mints = parseMintList(params.get("mints")).filter(isSolanaAddress);
        if (!mints.length) return Response.json({ error: "no valid mints" }, { status: 400 });
        const wantNative = params.get("native") === "1";
        const respond = (prices: Record<string, Quote>, at: number, native?: NativePrices) =>
          Response.json({ prices, at, ...(native ? { native } : {}) }, { headers: { "cache-control": "no-store" } });
        const key = [...mints].sort().join(",");
        const now = Date.now();
        const hit = cache.get(key);
        // Cached mint answers stay free for plain callers. A native=1 poll can
        // spend the shared GeckoTerminal budget, so it goes through the per-IP
        // limit first — an unauthenticated IP must never reach that spend
        // unthrottled. A limited caller with a mint hit still gets the hit
        // plus the cache-only native quote (stored last-good, zero upstream
        // spend), so BNB/GRAM show bounded-delayed instead of dashing beside
        // priced ETH/BTC.
        if (hit && now - hit.at < TTL_MS && !wantNative) return respond(hit.value, hit.at);
        const limited = await limitPerIp(request, "prices", 60, 900, now);
        if (limited) {
          if (!hit) return limited;
          const cachedNative = wantNative
            ? await loadNativePrices(undefined, { cacheOnly: true }).catch(() => undefined)
            : undefined;
          return respond(hit.value, hit.at, cachedNative);
        }
        const native: NativePrices | undefined = wantNative
          ? await loadNativePrices().catch(() => undefined)
          : undefined;
        if (hit && now - hit.at < TTL_MS) return respond(hit.value, hit.at, native);
        const quotes = await fetchJupiterPrices(mints).catch(() => []);
        if (!quotes.length && hit) return respond(hit.value, hit.at, native);
        const prices: Record<string, Quote> = {};
        for (const mint of mints) {
          const quote = quotes.find((item) => item.mint === mint);
          prices[mint] = { priceUsd: quote && quote.priceUsd > 0 ? quote.priceUsd : null, change24hPct: quote?.change24hPct ?? null };
        }
        // Never cache an empty upstream answer: the next poll should try again.
        if (quotes.length) cache.set(key, { at: now, value: prices });
        if (cache.size > 200) cache.delete(cache.keys().next().value!);
        return respond(prices, now, native);
      },
    },
  },
});
