// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleSurvivalMethodNotAllowed, handleSurvivalPreflight, handleSurvivalRequest } from "@/lib/vela/survival-radar-api.server";

/** Solana Survival Radar: CoinGecko Megafilter launch-survival cohorts. See survival-radar-api.server.ts. */
export const Route = createFileRoute("/api/survival-radar")({
  server: {
    handlers: {
      GET: ({ request }) => handleSurvivalRequest(request),
      OPTIONS: ({ request }) => handleSurvivalPreflight(request),
      POST: ({ request }) => handleSurvivalMethodNotAllowed(request),
      PUT: ({ request }) => handleSurvivalMethodNotAllowed(request),
      PATCH: ({ request }) => handleSurvivalMethodNotAllowed(request),
      DELETE: ({ request }) => handleSurvivalMethodNotAllowed(request),
    },
  },
});
