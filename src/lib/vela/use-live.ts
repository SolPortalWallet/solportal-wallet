// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { staleMemeFeed, type MemeFeed } from "@/lib/vela/memecoins";
import {
  BSC_TOKEN_PRICE_IDS,
  displayNativeQuote,
  mergeNativeWireQuotes,
  mergeWireQuotes,
  BIG_FOUR_PRICE_IDS,
  type BigFourPriceId,
  type BscTokenPriceId,
  type DisplayNativeQuote,
  type NativeWireQuote,
} from "@/lib/vela/native-prices";

export type LiveQuote = { priceUsd: number | null; change24hPct: number | null };

/** Run `tick` now and every `ms` while the page is visible and `enabled`; resumes on focus. */
/** `resetKey`: when it changes (e.g. a new list of mints), poll again right away instead of waiting a full interval. */
export function useVisiblePoll(tick: () => void, ms: number, enabled = true, resetKey?: string) {
  const ref = useRef(tick);
  useEffect(() => {
    ref.current = tick;
  });
  useEffect(() => {
    if (!enabled) return;
    let timer: number | null = null;
    const start = () => {
      if (timer !== null) return;
      ref.current();
      timer = window.setInterval(() => ref.current(), ms);
    };
    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => (document.visibilityState === "visible" ? start() : stop());
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ms, enabled, resetKey]);
}

/** Batch prices for a list of mints via /api/prices (Jupiter, free). */
export function useLivePrices(mints: string[], ms = 30_000): Record<string, LiveQuote> {
  const [prices, setPrices] = useState<Record<string, LiveQuote>>({});
  const key = mints.join(",");
  useVisiblePoll(
    () => {
      if (!key) return;
      const load = (retry: boolean) =>
        void fetch(`/api/prices?mints=${encodeURIComponent(key)}`)
          .then((res) => (res.ok ? (res.json() as Promise<{ prices?: Record<string, LiveQuote> }>) : null))
          .then((body) => {
            const got = body?.prices && Object.values(body.prices).some((quote) => quote.priceUsd !== null);
            if (got) setPrices((prev) => ({ ...prev, ...body!.prices }));
            else if (retry) window.setTimeout(() => load(false), 4_000);
          })
          .catch(() => {
            if (retry) window.setTimeout(() => load(false), 4_000);
          });
      load(true);
    },
    ms,
    Boolean(key),
    key,
  );
  return prices;
}

/** A big-four quote for display: delayed quotes show labelled, never totalled as live. */
export type HomeNativeQuote = DisplayNativeQuote;

export type HomeOtherChainPrices = {
  /** Wrapped-mint quotes (ETH/BTC), keyed by mint, freshness-judged like the native legs. */
  mintQuotes: Record<string, LiveQuote & { delayed: boolean }>;
  /** Big-four quotes, state-checked: fresh, bounded delayed, or unknown (dash). */
  nativeQuotes: Record<BigFourPriceId, HomeNativeQuote>;
  /** BNB Market 5 token quotes by registry id, same freshness treatment. */
  bscTokenQuotes: Record<BscTokenPriceId, HomeNativeQuote>;
};

/**
 * Home other-chain prices in one poll (mainnet + Practice): wrapped-mint
 * quotes plus the big-four native/last-good quotes (`/api/prices?native=1`).
 * Price is public data — it never depends on unlock or a known balance.
 * Every leg is handed out fresh inside its window, then labelled delayed
 * inside the bounded stale window, then dashes; a poll that misses a leg
 * never overwrites a still-displayable quote for that coin, and a 10s tick
 * re-renders so the label and the dash land on time, not only on the
 * next poll.
 */
export function useHomeOtherChainPrices(mints: string[], ms = 30_000): HomeOtherChainPrices {
  const [mintWire, setMintWire] = useState<Record<string, NativeWireQuote>>({});
  const [native, setNative] = useState<Record<BigFourPriceId, NativeWireQuote> | null>(null);
  const [bscTokens, setBscTokens] = useState<Record<BscTokenPriceId, NativeWireQuote> | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const key = mints.join(",");
  useVisiblePoll(
    () => {
      setNow(Date.now());
      if (!key) return;
      const load = (retry: boolean) =>
        void fetch(`/api/prices?mints=${encodeURIComponent(key)}&native=1`)
          .then((res) => (res.ok ? (res.json() as Promise<{ prices?: Record<string, LiveQuote>; at?: number; native?: Record<BigFourPriceId, NativeWireQuote> & { bscTokens?: Record<BscTokenPriceId, NativeWireQuote> } }>) : null))
          .then((body) => {
            const at = typeof body?.at === "number" ? body.at : Date.now();
            if (body?.prices) {
              setMintWire((prev) => {
                const next = { ...prev };
                for (const [mint, quote] of Object.entries(body.prices!)) {
                  if (quote.priceUsd === null) continue; // a missed leg keeps its bounded last-good
                  const before = prev[mint];
                  if (!before || before.at === null || at >= before.at) next[mint] = { ...quote, at };
                }
                return next;
              });
            }
            if (body?.native) setNative((prev) => mergeNativeWireQuotes(prev, body.native, Date.now()));
            if (body?.native?.bscTokens)
              setBscTokens((prev) => mergeWireQuotes(BSC_TOKEN_PRICE_IDS, prev, body.native!.bscTokens, Date.now()));
            setNow(Date.now());
            // One bounded retry when ANY leg missed (BNB/GRAM dashing
            // beside priced ETH/BTC was Joe's screenshot); the server's
            // attempt cache makes the re-ask spend nothing upstream.
            const gotMint = body?.prices && key.split(",").every((mint) => body.prices![mint]?.priceUsd != null);
            const gotNative = body?.native && BIG_FOUR_PRICE_IDS.every((id) => body.native![id]?.priceUsd != null);
            if ((!gotMint || !gotNative) && retry) window.setTimeout(() => load(false), 4_000);
          })
          .catch(() => {
            if (retry) window.setTimeout(() => load(false), 4_000);
          });
      load(true);
    },
    ms,
    Boolean(key),
    key,
  );
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);
  const mintQuotes: HomeOtherChainPrices["mintQuotes"] = {};
  for (const mint of mints) mintQuotes[mint] = displayNativeQuote(mintWire[mint], now);
  return {
    mintQuotes,
    nativeQuotes: {
      eth: displayNativeQuote(native?.eth, now),
      btc: displayNativeQuote(native?.btc, now),
      bnb: displayNativeQuote(native?.bnb, now),
      gram: displayNativeQuote(native?.gram, now),
    },
    bscTokenQuotes: Object.fromEntries(
      BSC_TOKEN_PRICE_IDS.map((id) => [id, displayNativeQuote(bscTokens?.[id], now)]),
    ) as Record<BscTokenPriceId, HomeNativeQuote>,
  };
}

export type FeedState = { feed: MemeFeed | null; error: boolean; loading: boolean };

/** The memecoin feed, polled every `ms` while visible and not paused. */
export function useMemeFeed(paused: boolean, ms = 15_000, view: "new" | "trending" = "new"): FeedState {
  const [state, setState] = useState<FeedState>({ feed: null, error: false, loading: true });
  const viewRef = useRef(view);
  const load = () => {
    const wanted = viewRef.current;
    void fetch(wanted === "trending" ? "/api/memecoins?view=trending" : "/api/memecoins")
      .then((res) => (res.ok ? (res.json() as Promise<MemeFeed>) : Promise.reject(new Error("feed"))))
      .then((feed) => {
        if (viewRef.current === wanted) setState({ feed, error: false, loading: false });
      })
      .catch(() => {
        if (viewRef.current === wanted) setState((prev) => ({ feed: staleMemeFeed(prev.feed, Date.now()), error: true, loading: false }));
      });
  };
  useEffect(() => {
    if (viewRef.current === view) return;
    viewRef.current = view;
    setState({ feed: null, error: false, loading: true });
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);
  useVisiblePoll(load, ms, !paused);
  return state;
}

/** A clock that ticks every second, for live ages. */
export function useNow(ms = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}
