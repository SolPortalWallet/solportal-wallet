// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useState } from "react";
import { combineNewsSnapshot, mergeNewsSnapshot, type NewsSnapshot } from "@/lib/vela/social";
import { useVisiblePoll } from "@/lib/vela/use-live";

export type NewsState = { news: NewsSnapshot | null; failed: boolean };

/** /api/news (RSS headlines + Jupiter 1h trending), polled every 5 minutes while visible. */
export function useNews(ms = 5 * 60_000): NewsState {
  const [state, setState] = useState<NewsState>({ news: null, failed: false });
  useVisiblePoll(() => {
    void fetch("/api/news")
      .then((res) => (res.ok ? (res.json() as Promise<NewsSnapshot>) : Promise.reject(new Error("news"))))
      .then((news) => setState((prev) => ({ news: mergeNewsSnapshot(news, prev.news), failed: false })))
      .catch(() => setState((prev) => ({ news: prev.news ? combineNewsSnapshot({ now: Date.now(), headlines: [], trending: [], previous: prev.news }) : null, failed: true })));
  }, ms);
  return state;
}
