// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleBigFourChart } from "@/lib/vela/big-four-chart.server";

/** Big-four coin page candles: GET /api/big-four-chart?coin=btc|eth|bnb|gram&tf=15m|1H|4H|1D. See big-four-chart.server.ts. */
export const Route = createFileRoute("/api/big-four-chart")({
  server: { handlers: { GET: ({ request }) => handleBigFourChart(request) } },
});
