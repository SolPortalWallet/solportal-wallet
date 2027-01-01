// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleBigFourChart } from "@/lib/vela/big-four-chart.server";

/** Big-four + pinned ERC-20 coin page candles: GET /api/big-four-chart?coin=btc|eth|bnb|gram|usdt-eth|usdc-eth|link-eth|uni-eth|pepe-eth|aave-eth|shib-eth&tf=15m|1H|4H|1D. See big-four-chart.server.ts. */
/** Big-four coin page candles: GET /api/big-four-chart?coin=btc|eth|bnb|gram|usdt-eth|usdc-eth|usdt-bsc|usdc-bsc|aster-bsc|cake-bsc|twt-bsc&tf=15m|1H|4H|1D. See big-four-chart.server.ts. */
export const Route = createFileRoute("/api/big-four-chart")({
  server: { handlers: { GET: ({ request }) => handleBigFourChart(request) } },
});
