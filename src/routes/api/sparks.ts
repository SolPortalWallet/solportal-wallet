// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { fetchJupiterPrices } from "@/lib/vela/helius.server";
import { TOP_COINS } from "@/lib/vela/market-tickers";
import { parseCoinbaseCandles, pickSparks } from "@/lib/vela/sparks";

/**
 * 24h sparklines for the Top coins list: Coinbase Exchange 15-minute candles (public, keyless).
 * Coinbase is keyed by ticker, so each series is checked against the coin's live Jupiter price
 * and dropped when it belongs to a different asset (see pickSparks).
 */
const TTL_MS = 10 * 60_000;
let cache: { at: number; value: Record<string, number[]> } | null = null;
let inflight: Promise<Record<string, number[]>> | null = null;

async function candles(symbol: string): Promise<number[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6_000);
  try {
    const res = await fetch(`https://api.exchange.coinbase.com/products/${symbol}-USD/candles?granularity=900`, {
      signal: controller.signal,
      headers: { accept: "application/json", "user-agent": "solportal-wallet" },
    });
    if (!res.ok) return [];
    // Keep the last 24h (96 x 15 min), oldest first.
    return parseCoinbaseCandles(await res.json(), 96);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function build(): Promise<Record<string, number[]>> {
  const [lists, quotes] = await Promise.all([
    Promise.all(TOP_COINS.map((coin) => candles(coin.symbol))),
    fetchJupiterPrices(TOP_COINS.map((coin) => coin.mint)).catch(() => []),
  ]);
  const live: Record<string, number> = {};
  for (const quote of quotes) live[quote.mint] = quote.priceUsd;
  return pickSparks(TOP_COINS, lists, live, cache?.value ?? null);
}

export const Route = createFileRoute("/api/sparks")({
  server: {
    handlers: {
      GET: async () => {
        const now = Date.now();
        if (!cache || now - cache.at > TTL_MS) {
          inflight ??= build().finally(() => {
            inflight = null;
          });
          const value = await inflight;
          if (Object.keys(value).length) cache = { at: Date.now(), value };
        }
        return Response.json(
          { sparks: cache?.value ?? {} },
          { headers: { "cache-control": "public, max-age=120, s-maxage=600, stale-while-revalidate=600" } },
        );
      },
    },
  },
});
