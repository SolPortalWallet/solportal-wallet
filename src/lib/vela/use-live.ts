// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { staleMemeFeed, type MemeFeed } from "@/lib/vela/memecoins";
import { nativeQuoteState, NO_NATIVE_QUOTE, type NativePriceId, type NativeQuote } from "@/lib/vela/native-prices";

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
        void fetch(`/api/prices?mints=${encodeURIComponent(key)}`, { cache: "no-store" })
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

/** A native quote for display: delayed quotes show labelled, never totalled as live. */
export type HomeNativeQuote = NativeQuote & { delayed: boolean };

export type HomeOtherChainPrices = {
  /** Wrapped-mint quotes (ETH/BTC), keyed by mint. */
  mintQuotes: Record<string, LiveQuote>;
  /** Native BNB/GRAM quotes, state-checked: fresh, bounded delayed, or unknown (dash). */
  nativeQuotes: Record<NativePriceId, HomeNativeQuote>;
};

type NativeWireQuote = NativeQuote & { at: number | null };

/**
 * Home other-chain prices in one poll (mainnet + Practice): wrapped-mint
 * quotes plus native BNB/GRAM (`/api/prices?native=1`). Price is public
 * data — it never depends on unlock or a known balance. A native quote is
 * handed out fresh inside its window, then labelled delayed inside the
 * bounded stale window, then dashes; a 10s tick re-renders so the label
 * and the dash land on time, not only on the next poll.
 */
export function useHomeOtherChainPrices(mints: string[], ms = 30_000): HomeOtherChainPrices {
  const [mintQuotes, setMintQuotes] = useState<Record<string, LiveQuote>>({});
  const [native, setNative] = useState<Record<NativePriceId, NativeWireQuote> | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const key = mints.join(",");
  useVisiblePoll(
    () => {
      setNow(Date.now());
      if (!key) return;
      const load = (retry: boolean) =>
        void fetch(`/api/prices?mints=${encodeURIComponent(key)}&native=1`, { cache: "no-store" })
          .then((res) => (res.ok ? (res.json() as Promise<{ prices?: Record<string, LiveQuote>; native?: Record<NativePriceId, NativeWireQuote> }>) : null))
          .then((body) => {
            const gotMint = body?.prices && Object.values(body.prices).some((quote) => quote.priceUsd !== null);
            const gotNative = body?.native && Object.values(body.native).some((quote) => quote.priceUsd !== null);
            if (gotMint) setMintQuotes((prev) => ({ ...prev, ...body!.prices }));
            if (body?.native) setNative(body.native);
            setNow(Date.now());
            // One bounded retry when either leg missed (BNB/GRAM dashing
            // beside priced ETH/BTC was Joe's screenshot); the server's
            // attempt cache makes the re-ask spend nothing upstream.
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
  const display = (id: NativePriceId): HomeNativeQuote => {
    const wire = native?.[id];
    const state = nativeQuoteState(wire, wire?.at, now);
    return state === "none" ? { ...NO_NATIVE_QUOTE, delayed: false } : { priceUsd: wire!.priceUsd, change24hPct: wire!.change24hPct, delayed: state === "delayed" };
  };
  return {
    mintQuotes,
    nativeQuotes: { bnb: display("bnb"), gram: display("gram") },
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
