// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleSolanaCoinChart } from "@/lib/vela/solana-coin-chart.server";

/** Coin-sheet candles for one exact mint: GET /api/solana-coin-chart?mint=<mint>&tf=15m|1H|4H|1D. See solana-coin-chart.server.ts. */
export const Route = createFileRoute("/api/solana-coin-chart")({
  server: { handlers: { GET: ({ request }) => handleSolanaCoinChart(request) } },
});
