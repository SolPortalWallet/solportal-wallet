// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import type { PickerToken } from "@/lib/vela/token-picker";

export const SEARCH_DEBOUNCE_MS = 250;
const searchCache = new Map<string, PickerToken[]>();

export type TokenSearchState = { results: PickerToken[]; searching: boolean; error: boolean };

/** Debounced Solana token search (name, symbol or mint) via /api/token-search, with a small shared cache. */
export function useTokenSearch(query: string): TokenSearchState {
  const [results, setResults] = useState<PickerToken[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      setError(false);
      return;
    }
    const cached = searchCache.get(q.toLowerCase());
    if (cached) {
      setResults(cached);
      setSearching(false);
      setError(false);
      return;
    }
    setSearching(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(`/api/token-search?q=${encodeURIComponent(q)}`, { signal: controller.signal })
        .then(async (res) => {
          const body = (await res.json().catch(() => null)) as { tokens?: PickerToken[] } | null;
          const tokens = Array.isArray(body?.tokens) ? body.tokens : [];
          if (res.ok) {
            searchCache.set(q.toLowerCase(), tokens);
            if (searchCache.size > 100) searchCache.delete(searchCache.keys().next().value!);
          }
          setResults(tokens);
          setError(!res.ok);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query]);

  return { results, searching, error };
}
